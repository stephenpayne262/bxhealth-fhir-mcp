# Evidence capture and test plan: gateway policy demo

Runbook for the remaining verification beats. All commands run from the
repo root; timestamps are UTC (container logs) unless noted. Evidence
landed in `infra/pinggateway/evidence/` (gitignored — never commit audit
lines or tokens; the fingerprinted summary below each capture is what goes
in the docs).

**Beat status: B1 ✅ B3 ✅ C4 ✅ C2 ✅ V4 ✅ COMPLETE — remaining: D1
(blocked on the GitHub Pages incident; document fix committed, awaiting
deployment).**

## V4 — live deny: EXECUTED 2026-12-30 (deny half)

With `list-tools-allow` and `read-tools-allow` both set Inactive:

```
22:43:28.694  Policy decision: resource=tools, allowed=false   (session 1)
22:48:44.186  Policy decision: resource=tools, allowed=false   (new chat)
22:49:41.545  Policy decision: resource=tools, allowed=false   (retry)
access audit: 400 (discovery) -> 200 (initialize) -> 202 (initialized) -> 403 (tools/list)
MCP server:   ZERO tool_call lines in the window — nothing crossed the gateway
```

Client-facing evidence (Claude, verbatim): *"the bxhealth FHIR tools are
currently unavailable … I retried the tool search four times … I have not
made up any data: I don't have your PCP name or appointment details."*

Identity context: the fresh login carried `sub=3f8d0a55-…` with
`patient=65622` (Jeffrey) — distinct from the earlier session's
`8351ec88-…/65492` (Stephen). Multi-user identity chaining verified at the
token layer.

Two demo-craft lessons captured (V4-LIVE-DENY.md): (1) a chatbot answers
from conversation memory when it can — force fresh calls with new data
types or a new conversation; (2) the honest-refusal behavior under deny
("I won't guess") is itself part of the demo story.

**Remaining for V4:** ~~restore both policies to Active in the console,
re-ask in the new chat~~ **DONE — V4 COMPLETE (2026-12-30).** The full
permit→deny→permit bracket, all at the policy layer, zero restarts:

```
22:12:48  tools/list                    allowed=true   (permit, pre-flip)
22:43:28  tools/list                    allowed=false  (policies Inactive)
22:48:44  tools/list                    allowed=false  (retry, new chat)
22:49:41  tools/list                    allowed=false  (retry)
22:55:23  tools/list                    allowed=true   (policies restored)
22:55:29  tool/fhir_search_resources    allowed=true   (call permitted)
22:55:30  tool/fhir_search_encounters   allowed=true
22:55:36  tool/fhir_read_resource       allowed=true
```

Two-member proof: the restored calls carried
`sub=3f8d0a55-… / patient=65622` (Jeffrey) — the SECOND member's own
record, not Stephen's (`8351ec88-…/65492`). All four calls returned
`outcome=ok`. One operational note: after the deny episode the client's
stored token had expired — re-authentication (`/mcp` → Authenticate) was
required before the restore half worked; the 401 at 22:52:50 was the
token wall correctly refusing the stale credential.

## Pre-flight (once)

```bash
mkdir -p infra/pinggateway/evidence
# Make audit files readable out of the container for the session:
docker cp bxhealth-fhir-mcp-ig-1:/var/gateway/audit/mcp.audit.json infra/pinggateway/evidence/ig-mcp.audit.json
docker cp bxhealth-fhir-mcp-ig-1:/var/gateway/audit/access.audit.json infra/pinggateway/evidence/ig-access.audit.json
# Keep IG decision debug running (logback already configured):
docker logs bxhealth-fhir-mcp-ig-1 -f > infra/pinggateway/evidence/ig-debug.log 2>&1 &
echo $! > infra/pinggateway/evidence/ig-debug.pid
# MCP server audit (volatile docker logs — copy the whole file):
docker logs bxhealth-fhir-mcp-mcp-1 > infra/pinggateway/evidence/mcp-server.log 2>&1
```

## B1 — audit-evidence capture (gateway PERMIT decisions)

Goal: correlated, timestamped proof that each MCP call produced (a) an AM
policy decision at the gateway and (b) a tool call at the MCP server.

1. Ask Claude one question through `bxhealth-fhir-gateway` (e.g. the PCP
   question).
2. Capture, in this order (all timestamps must overlap):

```bash
# (a) policy decisions from the running debug capture:
rg 'Policy decision' infra/pinggateway/evidence/ig-debug.log | tail -10
# (b) gateway MCP audit events:
tail -10 infra/pinggateway/evidence/ig-mcp.audit.json | jq -c '{t:.timestamp, method:.client.method, tool:.client.param, session:.client.sessionId, err:.internalError}'
# (c) MCP server tool calls:
rg 'tool_call' infra/pinggateway/evidence/mcp-server.log | tail -5
```

3. Write the correlation table (tool, IG-decision time, MCP-call time,
   delta ms, outcome) into the docs. Example already proven earlier:

```
IG decision: 18:47:24.354  tool/fhir_search_resources  allowed=true
IG mcp.audit 18:47:2x     tools/call fhir_search_resources
MCP server:  18:47:24.955  tool_call fhir_search_resources outcome=ok  (Δ ~600ms)
```

## B2 — decision coverage (which resources decided)

Prove per-tool decisions (not one blanket check):

```bash
rg 'Policy decision' infra/pinggateway/evidence/ig-debug.log \
  | jq -R 'capture("resource=(?<r>[^,]+), allowed=(?<a>[a-z]+)")' \
  | sort | uniq -c
```

Expected: `tools` (list) + one line per `tool/<name>` actually invoked.
Cross-check denied-but-real cases (e.g. `tool/fhir_patient_everything`
during the transient window) appear as `allowed=false` — that is the
enforcement point working, not a failure.

## B3 — no-secret / no-PHI evidence hygiene

Verify the captured evidence is safe to keep/share:

```bash
rg -c 'Bearer eyJ' infra/pinggateway/evidence/* || echo "no tokens in evidence"
rg -c '"patient"|65492' infra/pinggateway/evidence/* || echo "no patient ids"
rg -i 'secret|password' infra/pinggateway/evidence/* || echo "no secrets"
```

The IG `mcp.audit.json` events contain method/tool/session only; the MCP
server audit lines contain `sub` (member id — acceptable in a private
demo; redact before sharing outside the team) and `client_id` (the CIMD
URL — public). The IG access.audit contains no bearer tokens. If any
capture fails a check, redact before keeping.

## C2 — stop-ig (kill-switch) — VERIFIED 2026-12-30

Goal: prove the gateway is the only client-facing MCP path.

Executed result:

- `docker compose stop ig` → Claude gateway registration fails to connect
  (kill-switch proven: FHIR/auth unaffected, only the gateway path broke).
- `docker compose start ig` → **crash-loop**: `Identity Gateway PID file
  already exists in '/var/gateway/tmp/ig.pid'` (stale PID from the stopped
  container; LOCAL-IG.md note 2).
- `docker compose up -d --force-recreate ig` → clean start, route loaded,
  and within a minute a live `Policy decision: resource=tools,
  allowed=true` (tools/list) — full recovery including policy.

**Demo guidance:** use `stop` → `up -d --force-recreate` for recovery (or
demonstrate the PID-file crash-loop deliberately — it is a real
operational lesson). Clients may need to re-authenticate if the downtime
outlives their token; expect the transient deny blip right after any
restart (AmService agent session reconnects in seconds).

## C4 — token-wall ordering

Goal: prove token validation happens BEFORE policy (unauthenticated
requests never reach AM).

```bash
# No token: 401 with WWW-Authenticate, and NO 'Policy decision' line in ig-debug:
curl -sk -o /dev/null -w '%{http_code}\n' -X POST https://localhost:8443/bxhealth-mcp \
  -H 'Content-Type: application/json' -d '{}'
rg -c 'Policy decision' <(tail -20 infra/pinggateway/evidence/ig-debug.log) || echo "0 decisions — wall is first"
# Bad signature (valid shape, unknown kid): 401, still no decision:
# (reuse the earlier jose test script if kept; otherwise skip — proven 2026-12-29)
# Valid token, disallowed tool (e.g. ask Claude to call fhir_delete_resource —
# it cannot; instead direct eval shows the policy layer denies it):
#   AM evaluate on tool/fhir_delete_resource -> no 'tools/call' action -> deny
# The chain is: McpAuditFilter -> rewrite -> McpProtectionFilter (token)
#   -> McpValidationFilter -> ConditionalFilter(policy) -> proxy
#   (route JSON is the source of truth).
```

Ordering proof: `401` responses carry `WWW-Authenticate` and produce zero
policy decisions; `403` responses (policy) come only after a valid token
and always have a corresponding `Policy decision` debug line.

## D1 — second CIMD client

Goal: prove CIMD client-independence — a different document (different
client identity) works through the same gateway route and profile
patterns.

Pick **MCP Inspector** (its document `mcp-inspector.json` is already in
the `bxhealth-mcp-local` profile patterns — exact URL, no profile changes
needed):

```bash
npx @modelcontextprotocol/inspector
# Streamable HTTP, URL https://localhost:8443/bxhealth-mcp
# OAuth client ID: https://stephenpayne262.github.io/cimd/mcp-inspector.json
# Scope: fhir-mcp:read — then connect/authenticate (browser, port 6274).
```

Verify:
1. Login completes (consent page shows the BX Health profile name).
2. Decode the token (Inspector shows it): `client_id` is the inspector
   document URL — different from Claude's, same issuer/aud.
3. One tool call works; the IG `mcp.audit.json` events and access audit
   now show the inspector's session; MCP server audit lines show the
   inspector's `client_id`.
4. Policy decisions for the inspector's calls are `allowed=true` under
   the SAME policies (`sub` is the same member; `client_id` differs).

Evidence of client-independence: two `client_id` values in the MCP server
audit, one member `sub`, one policy set, zero config changes between the
two clients.

## Fallbacks

- If the Inspector's browser flow struggles with the self-signed cert,
  run it with `NODE_EXTRA_CA_CERTS` set (same pem as Claude).
- If a transient deny window hits during capture, wait ~60s, retry, and
  note the window in the evidence (it is itself documented behavior).
- `docker cp` the audit files again after each capture round; they rotate
  only on container recreate.
