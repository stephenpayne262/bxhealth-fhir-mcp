# Deploying the PingGateway MCP route

How to take [routes/bxhealth-mcp.json](routes/bxhealth-mcp.json) from this
repository to the PingGateway instance that fronts the MCP server.

**Local status (2026-12-29): the validation route runs in local Docker.**
The image is built from `gateway/PingGateway-2026.11.0.zip`, the route serves
`https://localhost:8443/bxhealth-mcp`, unauthenticated requests get `401`
with a spec-compliant `WWW-Authenticate`, and a signed JWT with an unknown
`kid` is cryptographically refused (verified against the live rapid-hc
JWKS). See [LOCAL-IG.md](LOCAL-IG.md) for the local setup and the
hard-won configuration notes.

## 0. Topology and decisions

```
MCP client (Claude Code / Inspector / VS Code / portal agent)
   │  bearer token minted by AIC rapid-hc (CIMD or agent client)
   ▼
PingGateway pod  /bxhealth-mcp  ── validates JWT (JWKS), audits, enforces policy
   │  policy decision: AIC AM policy set (per-tool) or PingOne Authorize
   ▼
bxhealth-fhir-mcp pod  :3000/mcp  (still enforces its own OAuth + patient scoping)
```

Decisions this configuration makes:

- **The gateway is the OAuth 2.1 resource server.** Tokens are validated
  statelessly against the issuer's JWKS; no introspection endpoint is needed
  because AIC issues client-based (stateless) JWTs.
- **The MCP server remains defense-in-depth.** It keeps its own verifier,
  CIMD client policy, and patient scoping. A token that passes the gateway
  but fails the server's checks (wrong `aud`, disallowed client, missing
  `patient` claim) is still refused.
- **Per-tool policy** uses the AM policy machinery of the AIC realm
  (`PolicyEnforcementFilter` + `McpResourceUriProvider` /
  `McpActionProvider`, PingGateway 2026.11+). PingOne Authorize's JSON
  decision endpoints are a possible alternative PDP; see "Using PingOne
  Authorize as the PDP" below. **The policy filter is disabled in the
  checked-in route** (`enabled: false` on the ConditionalFilter) until the
  AIC AM policy set exists and an `AmService` heap object is added —
  `PolicyEnforcementFilter` fails route build without `amService`. The
  2026.9 gateway in the `rapid-hc` GCP namespace cannot run the policy
  filter at all until upgraded to 2026.11+.
- **Resource ID** is `https://<gateway host>/bxhealth-mcp`. AIC token
  scripts must stamp `aud` with this value for MCP tokens (the same
  modification script the MCP server uses; add this resource to its
  `allowedResources` alongside the direct `MCP_PUBLIC_URL`).
- **The resource ID must be an HTTPS URL.** `McpProtectionFilter` rejects
  `http://` resource IDs (`Invalid resource ID`) per RFC 9728; that is why
  even the local instance needs the TLS connector on 8443.

## 1. Inputs to collect (fill these before deploying)

| Property | Meaning | Example / current value |
| --- | --- | --- |
| `gatewayBaseUrl` | Public HTTPS base URL of the PingGateway instance in the cluster | `https://<gateway-host>` (the one running the rapid-hc demo assets) |
| `mcpServerUrl` | In-cluster URL of the MCP server | `http://bxhealth-fhir-mcp.<namespace>.svc.cluster.local:3000` |
| `aicIssuer` | rapid-hc alpha issuer, exactly | `https://openam-rapid-hc.forgeblocks.com:443/am/oauth2/realms/root/realms/alpha` |
| `policyApplication` | Name of the AM policy set (PEP application) created in step 3 | `bxhealth-mcp` |

Also provide, via the gateway's environment/secrets (never in the route
file): nothing for validation-only mode — JWKS is public. If you later switch
to introspection or a client-credentials-protected PDP, add those secrets to
the gateway's secret store at that point.

## 2. AIC side: audience and scopes

1. The access token modification script (see `docs/aic-setup.md` section 3,
   `docs/aic-access-token-modification.js`) must set `aud` to
   `https://<gateway host>/bxhealth-mcp` when the client requests that
   resource. Add the URL to the script's `allowedResources` array. Keep the
   direct `MCP_PUBLIC_URL` entry so clients that bypass the gateway keep
   working during migration.
2. Confirm the script still sets the `patient` claim: the MCP server requires
   it regardless of gateway.
3. The required scope stays `fhir-mcp:read`; no new scope needs to be
   created.

## 3. AIC side: policy set for per-tool enforcement

Create in the AIC admin console (native AM console of the alpha realm):

1. A **resource type** whose actions are the MCP methods you want to govern;
   minimally `tools/call` and `tools/list`.
2. A **policy set** named exactly `bxhealth-mcp` (or change
   `policyApplication` in the route to match).
3. **Policies** inside it mapping resources of the form `tool/<name>` to
   decisions. The gateway sends resource `tool/fhir_search_resources`, action
   `tools/call`, for example. Suggested starter policies:
   - Permit `tools/list` for any authenticated subject.
   - Permit `tool/*` for subjects with the appropriate entitlement (start
     permissive for the demo; tighten per tool later).
   - Final catch-all deny.
4. The subject claims the gateway sends are `sub` and `client_id` (from the
   validated access token). CIMD clients carry the document URL as
   `client_id`, so policy can distinguish human clients from the portal
   agent.

## 4. Deploy the route

The IG instance in namespace `rapid-hc` (2026.9, installed by Demo
Engineering) is standalone: no routes, no AIC wiring. Two ways to deploy.

**Option A — Studio (fastest first pass).** Run
`kubectl -n rapid-hc port-forward svc/ig 8085:8085`, open
`http://localhost:8085/studio/`, and build the route from
[routes/bxhealth-mcp-phase1-2026.9.json](routes/bxhealth-mcp-phase1-2026.9.json)
as a reference: same filter chain, same order. Studio is good for the first
working route and live debugging, but keep this repository as the source of
truth — export the final route JSON back here after it works.

**Option B — route file (repeatable).** Copy
`routes/bxhealth-mcp-phase1-2026.9.json` into the gateway's route directory
(`$HOME/.openig/config/routes/` in the container, or the ConfigMap/secret
your cluster uses for route files).

Either way:

1. Set the environment variables the route reads via `&{...}`:
   `gatewayBaseUrl`, `mcpServerUrl`, `aicIssuer`. On 2026.9,
   `policyApplication` is unused (no policy filter in phase 1).
2. Restart or hot-reload PingGateway and confirm the log shows the route
   loaded without errors.
3. Phase-1 route requires no IG agent and no AmService in the heap: token
   validation is stateless against the public JWKS. The `AmService` /
   agent wiring ("set up with your AIC tenant") only becomes necessary with
   the 2026.11+ policy route.
4. If the MCP server uses SSE through this route, enable streaming in
   `admin.json` per the PingGateway docs (the tutorial's Task 3).

## 5. Verify

From a machine that can reach the gateway:

```bash
# 1. The gateway serves protected-resource metadata for the route:
curl -s https://<gateway-host>/bxhealth-mcp/.well-known/oauth-protected-resource | jq .

# 2. An unauthenticated MCP initialize is refused with 401 and a
#    WWW-Authenticate pointing at the metadata above:
curl -si -X POST https://<gateway-host>/bxhealth-mcp \
  -H 'Content-Type: application/json' -d '{}' | head -8

# 3. A CIMD login through Claude Code or the Inspector, using the SAME
#    client documents as before, with the MCP URL now the gateway route:
#    the login succeeds, tools/list and a tool call return data, and the
#    gateway audit log (audit/mcp.audit.json) records the tool calls.

# 4. A tool call while the policy denies (temporarily flip a policy):
#    the gateway returns 401/403 per the PolicyEnforcementFilter posture
#    and the denial shows in the audit log.
```

Client migration note: during phase 1 clients can keep pointing at the MCP
server directly (`MCP_PUBLIC_URL`); after cutover, point them at
`https://<gateway-host>/bxhealth-mcp` and add that URL to the AIC script's
allowed resources (step 2). Both work simultaneously while the script allows
both audiences.

## Using PingOne Authorize as the PDP (alternative)

The route as written uses the AIC AM policy machinery because
`PolicyEnforcementFilter` integrates with it natively and it is where CIMD
logins already happen. PingOne Authorize's JSON decision endpoints can be
used instead by replacing the `PolicyEnforcementFilter` delegate with a
`ScriptableFilter` that:

1. Reads the MCP method + tool name from `contexts.mcp`.
2. POSTs to the decision endpoint with a worker token (client credentials,
   cached) and parameters: `Requestor Sub`, `Agent Client ID`, `Tool Name`,
   `Patient Claim`, mirroring the demo's other decision calls.
3. Forwards on PERMIT; returns 403 on anything else.

Use this only if you specifically want the PingOne Authorize engine for MCP
tool policy; for the demo, the AM policy set is fewer moving parts. Do not
connect both PDPs to the same route.

## Non-goals in this configuration

- **Token exchange at the gateway** (`OAuth2TokenExchangeFilter` for the
  portal agent path) is a separate route, added after this one is verified.
  This file deliberately contains only validation + policy + audit.
- **Throttling and metrics** are documented PingGateway capabilities not yet
  enabled here; add per-route throttling when the demo story needs it.
- **Privilege / Agent Privilege (AI Guard, agent registry)** are separate
  products, out of scope for this route.
