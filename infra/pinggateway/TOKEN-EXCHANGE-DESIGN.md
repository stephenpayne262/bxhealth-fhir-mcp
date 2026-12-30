# Token-exchange route design: Bex through the gateway

The remaining architecture item from the target topology: the BX Health
portal agent (Bex) goes through PingGateway, and **the gateway performs
the RFC 8693 token exchange** instead of the app minting delegated tokens
itself. Status: route scaffolded and bytecode-verified (`routes/bxhealth-agent.json`),
NOT yet deployed — needs the inputs below and a small Bex change.

## Target flow

```
Bex (portal, bxhealth-demo-base)
   │  member's own access token in X-Subject-Token header
   ▼
PingGateway /bxhealth-agent
   1. OAuth2TokenExchangeFilter: exchange at AIC
      subject_token = member token, client = Bex agent client,
      scopes = agent scopes, audience = target resource
   2. HeaderFilter: swap Authorization to the delegated token
   3. ReverseProxyHandler → MCP server (or FHIR in later variants)
```

The gateway becomes the single trust boundary: the app never holds a
delegated token; the gateway mints, validates, and enforces.

## What exists (verified)

- `routes/bxhealth-agent.json` — scaffolded route with the correct filter
  shape, verified against the PingGateway 2026.11 jar bytecode:
  - `OAuth2TokenExchangeFilter` config keys: `amService` **or** `endpoint`,
    `endpointHandler`, `subjectToken`, `subjectTokenType`,
    `requestedTokenType`, `scopes`, `audience`, `resource`,
    `failureHandler`, `actorToken`/`actorTokenType` (delegation variant).
    **No `clientId`/`clientSecretId` keys** — client authentication rides
    on the `endpointHandler` chain.
  - Client auth via `ClientSecretBasicAuthenticationFilter` inside the
    `ExchangeHandler` chain (class present in openig-oauth2 + chf-oauth2).
  - Issued token: `${contexts.oauth2TokenExchange.issuedToken}`.
- The `AmService-bxhealth` heap object (same wiring as the MCP route).

## Inputs needed (Headless / tenant)

| Input | Meaning | Notes |
| --- | --- | --- |
| Bex **agent client** id + secret | The OAuth client the gateway exchanges as | Separate from the member-portal client and the MCP clients. In AIC this is the `aic.agentClientId/Secret` pair the app used before; if it exists in rapid-hc, reuse — otherwise create (confidential, client_credentials + token exchange grants) |
| `agentScopes` | Scopes to request on the delegated token | Bex default: `openid fhirUser patient/*.read`; must be allowed on the agent client |
| `agentAudience` | Target audience(s) for the delegated token | The resource Bex actually calls; empty omits the parameter |
| Agent secret | Delivered as base64 like the IG agent password | Goes in `.env` as `BXHEALTH_AGENT_PASSWORD_B64` (gitignored) |
| AIC token script | The member-portal/agent clients' script must allow the exchange (may_act or agent-identity privileges per the AI-agents pattern) | The app's token exchange used subject-only + audience; the tenant's `mcpCombinedScript` variant already supports MCP resources — the agent audience must be added to its allowlist |
| `may_act` / May Act script | The member token must authorize the agent to exchange it | docs/agent-identity-setup.md section 3 pattern (script on the member-portal client), OR the AIC **AI agent identity** pattern (agent object + privileges) — decide with Headless which pattern the rapid-hc tenant uses |

## Bex-side change (bxhealth-demo-base, small by design)

`apps/web/lib/assistant/tools.ts` / `run.ts`: replace
`resolveDelegation()` (app-side RFC 8693 via `agent-token.ts`) with a
credential mode that sends the member's subject token to the gateway:

```
POST https://<gateway>/bxhealth-agent/<fhir-path>
X-Subject-Token: <member access token from AuthSession>
```

Everything downstream in Bex (`agentGatewayClient`, decision logging,
family reads) keeps working — only the credential acquisition moves.
Keep the old path behind a settings flag (`kong.agentGatewayUrl` today;
add `agentExchangeUrl` mode) so local demos can run either way.

## Local deployment steps (once inputs exist)

1. Compose `environment` additions on the `ig` service:
   `agentClientId`, `agentScopes`, `agentAudience`,
   `BXHEALTH_AGENT_PASSWORD_B64` (the env-store derives
   `bxhealth.agent.password` by the dots-to-underscores convention).
2. Install the route: `cp routes/bxhealth-agent.json
   ig-instance/config/routes/` and `docker compose up -d --force-recreate ig`.
3. Smoke test without Bex: `curl -X POST https://localhost:8443/bxhealth-agent/Patient/65622
   -H "X-Subject-Token: <member token from Identity Inspector>"` —
   expect the exchange to hit AIC and the downstream call to return
   member-scoped data (or 401/403 with a clear cause in the IG debug log).
4. Then flip Bex's credential mode.

## Open design decisions (record, decide with Headless)

1. **Downstream target for the delegated token**: the MCP server (aud =
   gateway MCP resource) or SmileCDR directly (aud = FHIR)? The MCP route
   expects `aud=gateway resource`; SmileCDR expects SMART scopes. The
   demo story is cleaner through the MCP server — Bex's FHIR reads go
   MCP-tools-shaped, which changes Bex's tools more than we want.
   Alternative: the agent route forwards to FHIR directly and Bex keeps
   its own tool surface — recommended for "no Bex behavior change".
2. **Exchange grant pattern**: subject-only with `audience` (what Bex
   does today, May Act script required) vs AIC **AI agent identity**
   (agent object + privileges, the newer Ping pattern). The tenant
   already runs the subject-only script for MCP; reusing it is less
   tenant churn.
3. **Where family/consent enforcement lives**: through PingOne Authorize
   (Bex's current design) or gateway policy. Keep Authorize for now —
   the gateway policy set here governs MCP tools, not Bex's payment/family
   decisions.

## Relationship to dual-audience support

The agent route is independent of the MCP route's audience question: the
delegated token's audience is whatever the exchange requests. The
dual-audience change (script emitting an `aud` array with both the direct
and gateway MCP resources) applies to the **MCP route only** and is
tracked separately (Headless script edit + this project's verification).
