# Local PingGateway in Docker (Mac)

The local gateway runs from the distribution zip in `gateway/` (untracked;
get it from Ping's download site or Demo Engineering) built with its bundled
Dockerfile. Everything is orchestrated by the root `compose.yaml`: one `ig`
service next to `mcp`.

## One-time image build

```bash
# from the repo root; unzip is extracted OUTSIDE the repo (the zip is 96 MB)
unzip -qo gateway/PingGateway-2026.11.0.zip -d /tmp/ig-build
docker build -t bxhealth/ig:2026.11.0 /tmp/ig-build/ping-gateway-2026.11.0 \
  -f /tmp/ig-build/ping-gateway-2026.11.0/docker/Dockerfile
```

## One-time TLS keystore

`McpProtectionFilter` requires an https resource ID (RFC 9728), so the
gateway needs a TLS connector on 8443 even locally. A self-signed PKCS12
keystore is checked in under `ig-instance/keystore/` (password `password`,
CN=localhost; fine for a laptop demo, regenerate for anything shared):

```bash
docker run --rm --entrypoint keytool -v "$PWD/infra/pinggateway/ig-instance/keystore:/out" \
  bxhealth/ig:2026.11.0 -genkeypair -alias ig -keyalg RSA \
  -keystore /out/keystore.p12 -storepass password -keypass password \
  -dname "CN=localhost,O=BX Health Demo,C=US" -storetype PKCS12
```

## Run

```bash
docker compose up -d --build ig   # builds mcp first if needed
```

| URL | What |
| --- | --- |
| `https://localhost:8443/bxhealth-mcp` | The MCP route (TLS required) |
| `https://localhost:8443/.well-known/oauth-protected-resource/bxhealth-mcp` | Protected-resource metadata |
| `http://localhost:8085/studio/` | Studio (route editor) |

Verify:

```bash
curl -ski -X POST https://localhost:8443/bxhealth-mcp -d '{}' | head -3
# expect: HTTP/1.1 401, www-authenticate: Bearer resource_metadata="https://localhost:8443/.well-known/oauth-protected-resource/bxhealth-mcp"
```

## Configuration model

- Route source of truth: [routes/bxhealth-mcp.json](routes/bxhealth-mcp.json),
  copied to `ig-instance/config/routes/` for the local instance. Edit the
  file in `routes/`, then `cp` (or the python install snippet below) and
  recreate the container: `docker compose up -d --force-recreate ig`.
- Route `properties` resolve environment variables once, with IG's env
  syntax `${env['VAR']}`; the route body references them with `&{name}`
  indirection. The local values come from the `environment:` block on the
  compose `ig` service.
- The per-tool policy `ConditionalFilter` is checked in **disabled**
  (`enabled: false`) and is additionally stripped from the local installed
  copy until the AIC AM policy set and route `AmService` exist.

## Hard-won notes (do not relearn)

1. **Do not mount the whole instance dir read-only.** IG writes `tmp/`
   (`ig.pid`, jetty work) directly under `/var/gateway`; mounting it
   read-only crashes startup. Mount `config/` and `keystore/` only.
2. **A stale `/var/gateway/tmp/ig.pid` from a crashed container blocks the
   next start** (`Identity Gateway PID file already exists`). Recreate the
   container (`--force-recreate`), don't just restart.
3. **Route files are fully token-substituted, including `comment` strings.**
   Writing `&{name}` in prose fails route build with `unresolved variables
   ([name])`. Keep token-like patterns out of comments.
4. **`${env:VAR}` (Spring syntax) is invalid IG EL** and fails parsing.
   Inside `properties`, use `${env['VAR']}`.
5. **A `properties` entry cannot reference itself** (`"x": "&{x}"` cycles).
   Bind the env value to the property; reference the property in the body.
6. **`McpProtectionFilter.resourceId` must be an https URL.** Plain http is
   rejected (`Invalid resource ID`). Hence the TLS connector.
7. **`KeyStoreSecretStore` property is `storePasswordSecretId`** (a secret
   ID resolved from the secrets provider), not `storePassword`. The bundled
   docker README's TLS snippet omits this and fails with `Password
   verification failed` even when the password is right. Prefer PKCS12 over
   JKS (IG warns on both, JKS harder).
8. **`PolicyEnforcementFilter` requires `amService`** at route build; you
   cannot stage it disabled-by-omission. Use `enabled: false` on the
   enclosing filter, or remove it until the policy set exists.
9. **`OAuth2ResourceServerFilter` warns**: with
   `useUnsafeLegacyScopeValidation` unset, an empty scope resolution leaves
   requests accessible. Set it explicitly when scope enforcement matters.
10. **StatelessAccessTokenResolver warns** that its `issuer` property is
    deprecated in favor of the using-component's `issuer` option — harmless
    today, revisit on upgrade.

## First CIMD gateway test: current state (2026-12-29)

The direct-to-Docker baseline has been completed interactively. A new AIC
CIMD profile, `bxhealth-mcp-local`, covers the GitHub-hosted Claude Code,
MCP Inspector, and Gemini documents with exact (non-overlapping) URL
patterns. Its original selection was
`mcpCombinedScript_SMART_AcccessToken_ModifiedAUD`; it now selects the new
`BX Health MCP Access Token Modification v2 (CIMD + PingGateway)` for the
gateway test. The v2 script adds
`https://localhost:8443/bxhealth-mcp` to the resource allowlist and keeps
the existing direct-localhost and ping-devops resource identifiers.

For this test, the MCP server `.env` also sets:

```env
OAUTH_AUDIENCE=https://localhost:8443/bxhealth-mcp
```

This changes only the MCP server's expected token audience after proxying;
it does not route traffic through IG. The client's URL does that:

- `http://localhost:3000/mcp` calls the MCP server directly and bypasses IG.
- `https://localhost:8443/bxhealth-mcp` is the IG route: IG terminates TLS,
  validates the token, and forwards to `http://mcp:3000` on the Compose
  network.

Use a distinct registration so the direct and gateway endpoints remain
distinguishable:

```bash
claude mcp add --transport http \
  --client-id https://stephenpayne262.github.io/cimd/claude-code.json \
  --callback-port 8765 \
  bxhealth-fhir-gateway https://localhost:8443/bxhealth-mcp
```

Keep `OAUTH_AUDIENCE` on either its direct default or this gateway value
throughout a test: a token issued for the other resource does not satisfy
the MCP server's secondary audience check.

### Client TLS trust: per client (learned 2026-12-30)

Which trust mechanism works depends on the client's HTTP stack — one size
does NOT fit all:

| Client | HTTP stack | What works |
| --- | --- | --- |
| Claude Code (CLI or extension) | Node | `NODE_EXTRA_CA_CERTS` (below) |
| VS Code native MCP (1.151) | **Rust (reqwest)** | Ignores `NODE_EXTRA_CA_CERTS` AND keychain trust by default; needs `"http.systemCertificates": true` + `"http.proxySupport": "on"` in settings.json (routes through VS Code's Node proxy, which honors keychain trust) |
| curl | Apple TLS | macOS keychain trust (`security add-trusted-cert -d -r trustRoot -k ~/Library/Keychains/login.keychain-db <pem>`) or `-k` |

Diagnose multi-client confusion via the User-Agent in the gateway's debug
capture (`claude-code/2.1.358 (claude-vscode)`,
`Visual Studio Code/1.151.1`, `curl/8.14.1`). VS Code native MCP also
caches a failed transport state: after fixing TLS, fully quit (`Cmd+Q`)
and reopen, or the Error badge persists with zero network attempts.

### Node client trust for the self-signed gateway certificate

Claude Code makes the HTTPS connection in its own Node process and does
not acquire trust from a browser exception. Before trusting the CA, its
`DEPTH_ZERO_SELF_SIGNED_CERT` error was expected. The current certificate
is self-signed, `CN=localhost`, `O=BX Health Demo`, and I independently
confirmed this fingerprint:

```text
SHA256=B0:A5:1D:D1:55:4C:46:6E:84:FF:DA:51:85:AE:B0:EC:9E:17:A6:D0:EE:D4:8C:7A:7C:A5:D7:CF:4E:0A:6A:8F
```

The extracted certificate (not the private key) is stored at
`~/.claude/certs/bxhealth-gateway.pem`. Trust it only where the demo client
runs rather than changing the machine's trust store. **How the variable
reaches the client matters, and a plain terminal `export` is usually not
enough:**

- **VS Code launched from Dock/Spotlight** does not read shell dotfiles;
  it inherits its environment from `launchd`. Set the variable at the
  launchd level (verified working):
  ```bash
  launchctl setenv NODE_EXTRA_CA_CERTS ~/.claude/certs/bxhealth-gateway.pem
  ```
  `launchctl setenv` does **not** survive a reboot; re-run it at login
  (a LaunchAgent or a login-item script) if persistence is needed.
- **Terminal-launched sessions**: an `export` works only for that one
  session and only if `claude` is launched from that same terminal. The
  persistent fix (in place, in `~/.zshenv`) is:
  ```bash
  export NODE_EXTRA_CA_CERTS="$HOME/.claude/certs/bxhealth-gateway.pem"
  ```
  `~/.zshenv` loads for every zsh invocation (interactive, scripted, and
  VS Code's integrated terminals), which is why it was chosen over
  `.zshrc`/`.zprofile`.
- Either way, **fully quit VS Code (Cmd+Q) and relaunch** — `Developer:
  Reload Window` keeps the old environment for extension-host processes,
  and an already-running `claude` process never picks the variable up.

Current verified state: `launchctl getenv` returns the path, `~/.zshenv`
contains the export, and the cert file's fingerprint matches the gateway's
(`B0:A5:1D:...:6A:8F`, expires 2027-03-29).

To extract it again after rotating the local TLS certificate:

```bash
mkdir -p "$HOME/.claude/certs"
openssl s_client -connect localhost:8443 -showcerts </dev/null 2>/dev/null \
  | openssl x509 -outform PEM -out "$HOME/.claude/certs/bxhealth-gateway.pem"
```

Then compare the fingerprint before using it. With that CA setting, the
HTTPS MCP request returns a clean `401` with the expected
`WWW-Authenticate` header. **That proves TLS setup, discovery, and the
gateway auth challenge; it is not yet a completed gateway OAuth login or
tool call.**

## End-to-end VERIFIED (2026-12-30)

The complete CIMD-through-gateway flow works: Claude Code registered as
`bxhealth-fhir-gateway` (URL `https://localhost:8443/bxhealth-mcp`, same
GitHub CIMD document), interactive AIC login and consent, and member-scoped
FHIR answers. The related-persons refusal confirms patient scoping still
enforces behind the gateway (defense-in-depth).

**Proof of the IG hop** (not inference): IG's `McpAuditFilter` output at
`/var/gateway/audit/mcp.audit.json` in the `ig` container records every
`PING-GATEWAY-MCP` event with the MCP `method` (e.g. `tools/call`), tool
name (`param`), protocol version, session id, and `internalError` flag —
no patient data. Correlated example:

```
IG audit:    15:47:16.371Z  tools/call  fhir_search_resources
MCP audit:   15:47:16.811Z  tool_call   fhir_search_resources  outcome ok
```

Watch it live with
`docker exec bxhealth-fhir-mcp-ig-1 tail -f /var/gateway/audit/mcp.audit.json`
while asking a question. Negative tests: calls through the direct
`http://localhost:3000/mcp` registration produce no IG events;
`docker compose stop ig` breaks only the gateway registration.

Known trade-off while testing: `OAUTH_AUDIENCE` on the MCP server is set
to the gateway resource, so tokens minted for the direct resource now fail
the server's second audience check. To run both paths at once, the AIC
script would need to emit both audiences in the token's `aud` array
(unchecked whether AM supports array-valued aud here; small script change
if so).

## Policy enforcement VERIFIED live (2026-12-30)

The full chain runs with per-tool AM policy decisions:
CIMD login → AIC v2 script → gateway (TLS, JWKS, MCP validation) →
**AM policy decision per MCP call** → MCP server → FHIR. Evidence:

```
IG debug:  Policy decision: resource=tools,                      allowed=true   (tools/list)
           Policy decision: resource=tool/fhir_search_resources, allowed=true   (tools/call)
           Policy decision: resource=tool/fhir_read_resource,    allowed=true   (tools/call)
MCP audit: tool_call outcome=ok  (fresh timestamps, live FHIR data)
```

Debug output requires the logback config in
`ig-instance/config/logback.xml` (DEBUG on
`org.forgerock.openig.openam.PolicyEnforcementFilter`); the
`Policy decision: resource=..., allowed=...` line is the single fastest
diagnostic for "what did the gateway send and what did AM decide".

Live permit map (direct AM evaluation, agent token, tenant cookie header):
PERMIT for `get_metadata`, `read_resource`, `search_resources`,
`search_observations`, `search_conditions`, `search_medication_requests`,
`search_encounters`, `resource_history`, `type_history`,
`patient_everything`; deny-by-absence for `vread_resource`,
`validate_resource`, `execute_operation`, `search_patients` and all write
tools. Policy can be stricter than the server's own tool filtering — the
two layers are independent by design.

### Transient deny window (fail-closed blip)

A ~35-second window (18:53:37–18:54:10) where every policy-gated call
denied, then self-recovered. Direct AM evaluation of the identical
subject/resource/action permitted *throughout* — no policy changed.
Diagnosis: a transient `AmService` agent-session/notification blip;
the PEP fail-closes unreachable-policy as deny, which is the designed
posture. **Operational rule: if the gateway suddenly denies everything,
wait ~30–60s and retry before debugging**; a gateway restart also clears
it. Persisting denies are a real state change — then check the IG debug
`Policy decision` line (what resource was sent) and direct evaluation with
the agent token (whether AM itself denies).

## AmService agent secret (learned 2026-12-30)

The `SystemAndEnvSecretStore` resolves a secret id against environment
variables **by convention, with no mapping block needed**: dots become
underscores and the name is uppercased. Secret id `ig.agent.password`
therefore reads env var `IG_AGENT_PASSWORD`. Verified from bytecode
(`EnvironmentVariableResolver.getProperty`:
`replaceAll("\\.", "_").toUpperCase()`); a `mappings` block is only needed
when the env name cannot follow the convention. The value must be
**Base64Encoded** (declare `format` only inside `mappings`; the default
env-format is raw string, so pass the base64 string as the env value).
Also: `AmService` discovers the real AM version (9.0.0) and warns if
`version` is pinned to something stale — set it to the discovered value.
A wrong/missing agent secret fails route build with
`Unable to start notification service`, not a secret-store error, because
the notification WebSocket authenticates at startup.

## MCP policy resource mapping (learned 2026-12-30)

`McpResourceUriProvider` does NOT send `tool/<name>` for every tool
operation — the mapping (verified in bytecode) is:

| MCP method | Policy resource |
| --- | --- |
| `tools/call` | `tool/<name>` |
| `resources/read` / `resources/subscribe` | `resource/<uri>` |
| `prompts/get` | `prompt/<name>` |
| `tasks/get` / `tasks/result` | `task/<taskId>` |
| `tools/list` | **`tools`** (bare, no slash) |
| `resources/list` | `resources` |
| `resources/templates/list` | `resources/templates` |
| `prompts/list` | `prompts` |
| `tasks/list` | `tasks` |

Policy sets must therefore cover BOTH the prefixed tool resources and the
bare list-resources (`tools`, `resources`, `prompts`, `tasks`). A `tool/*`
pattern does not match `tools`. The debug line
`Policy decision: resource=..., allowed=false` is the fastest way to see
what the provider actually sent.

## AIC tenant SSO cookie name (learned 2026-12-30)

This AIC tenant renames its SSO session cookie: **`5081905b343bcce`**, not
the default `iPlanetDirectoryPro` (frodo's serverinfo `cookieName` and the
authenticate response's `Set-Cookie` both carry it). Consequences:

- `AmService` auto-discovers the cookie name at startup (log line
  "Discovered AM cookie name"), but the policy-evaluation call path can
  still fail — pin `"ssoTokenHeader"` in the `AmService` config (route
  property `amSsoTokenHeader`) so evaluation cannot fall back to the
  default header and get `401 Access Denied`, which the
  `PolicyEnforcementFilter` fail-closes into an empty-body 403.
- Manual policy REST testing: send the token under
  `5081905b343bcce: <tokenId>`. With `iPlanetDirectoryPro` the identical
  call 401s — this masquerades as a privilege problem when it is only a
  header name.
- `serverinfo/*` 404s with `Accept-API-Version: resource=2.1`; use
  `resource=2.0` or omit the header.
- Realm agents hold policy-evaluation rights natively in AIC — no extra
  grant needed.

## Known gaps

- ~~The first authenticated end-to-end gateway login and FHIR tool call~~
  **Done and verified 2026-12-30** (see above).
- ~~Per-tool policy~~ Route loads with policy ENABLED and the SSO cookie
  fix is applied (`ssoTokenHeader` pinned; manual evaluation PERMITs with
  the agent token under the tenant header). **Authenticated V2/V3 retest
  through Claude and the V4 live-deny demo are next** — the token wall is
  the only remaining untested layer.
- SSE streaming: not yet exercised through the route; if clients hang on
  long-lived streams, enable streaming in `admin.json` per the PingGateway
  docs.
- Audit output lands in the container at `/var/gateway/audit/` (not
  mounted out); add a bind mount when the audit trail matters locally.
