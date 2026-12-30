# Dual-audience token support

Enable the direct MCP endpoint (`http://localhost:3000/mcp`) and the
gateway route (`https://localhost:8443/bxhealth-mcp`) to both accept the
same tokens, by having the AIC token script emit an **array-valued `aud`**
containing both resource identifiers.

## Current state

- MCP server `.env` pins `OAUTH_AUDIENCE=https://localhost:8443/bxhealth-mcp`
  (the gateway resource), so tokens minted for the direct resource fail the
  server's audience check.
- The direct route is retired as a client-facing path — this item exists so
  the constraint is lifted cleanly when needed (e.g. demo tooling, the AWS
  cutover where both origins serve traffic).

## Verified facts

- **MCP server: array-`aud` already supported.** The verifier
  (`src/oauth/verifier.ts`) checks that `aud` *contains* the expected
  resource identifier ("`aud` (must contain our resource identifier)"),
  which `jose` evaluates correctly for string or array claims. No server
  change needed.
- **Gateway: unverified for array `aud`.** `McpProtectionFilter` validates
  the claim at `resourceIdPointer` (default `/aud`) "to ensure it matches
  the `resourceId`". The docs do not state whether an array containing the
  resource ID passes; the runtime test below settles it.
- **AIC script: trivial change.** The token script's `applyMcpAudience`
  currently does `accessToken.setField("aud", resource)`. Emitting an
  array instead: build a JSON array of all allowed resources (or set the
  `aud` multi-valued field) — the script change itself is Headless-side.

## Division of labor

**Headless (script edit):**

1. In `BX Health MCP Access Token Modification v2 (CIMD + PingGateway)`
   (or its successor), change `applyMcpAudience` to set `aud` as an array
   of **all** `allowedResources` values that match the request context —
   minimally `[requestedResource]` as today, or the full allowlist if AM's
   setField supports arrays natively (verify; if not, use
   `accessToken.addExtraData`/`setField` per element or a JSON-string
   workaround per AM's array API).
2. Confirm the resulting token decodes with
   `"aud": ["http://localhost:3000/mcp", "https://localhost:8443/bxhealth-mcp", ...]`.

**This project (config + verification):**

1. `.env`: `OAUTH_AUDIENCE` stays as-is (the server accepts tokens whose
   aud *contains* it — an array containing the gateway resource passes).
2. Runtime verification once the script ships a token:
   - Gateway accepts an array-`aud` token (the open question): decode a
     fresh token, `curl` the gateway with it — 200/`initialize` success
     proves the filter's pointer check handles arrays; `403/401` with an
     `aud` complaint means the filter requires an exact scalar and the
     dual-audience approach needs a different mechanism (e.g. two token
     variants, or `resourceIdPointer` to a dedicated claim).
   - MCP server accepts the same token: direct-3000 call succeeds.
3. Record results here and in LOCAL-IG.md.

## Runtime verification procedure (run after Headless ships the script)

```bash
# 1. Obtain a fresh token (Claude gateway login, Identity Inspector, or
#    the admin token page), decode and confirm the aud array:
TOKEN=<paste>
printf '%s' "$TOKEN" | cut -d. -f2 | tr '_-' '/+' | python3 -c \
  "import sys,base64,json; s=sys.stdin.read().strip(); s+='='*(-len(s)%4); print(json.loads(base64.b64decode(s)).get('aud'))"

# 2. Gateway accepts it:
curl -sk -o /dev/null -w 'gateway initialize: %{http_code}\n' -X POST \
  https://localhost:8443/bxhealth-mcp \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}'
# expect 200

# 3. MCP server accepts it (audience = gateway resource pinned in .env):
curl -s -o /dev/null -w 'direct MCP initialize: %{http_code}\n' -X POST \
  http://localhost:3000/mcp \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}'
# expect 200 (aud contains OAUTH_AUDIENCE)
```

If step 2 fails while 3 succeeds: the gateway filter requires a scalar
`aud` at the pointer. Fallback options, in order:

1. Keep single-audience tokens and pick the audience per client (current
   state; gateway clients get gateway aud) — zero change, already working.
2. `resourceIdPointer` to a custom claim (e.g. `bxhealth_resource`) the
   script also stamps with the gateway resource — script + route tweak.
3. Two deployments (direct + gateway) with per-origin tokens — already the
   de facto state.

## Recommendation

Defer until needed: the current single-audience state works for every
demonstrated flow, and the dual-audience value is convenience, not
capability. When the AWS cutover serves both origins for real, run the
verification above and pick a fallback only if the gateway rejects arrays.
