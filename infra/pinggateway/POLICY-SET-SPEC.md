# Policy set spec: `bxhealth-mcp` (per-tool MCP enforcement)

## Verified runtime deltas (differences between this spec and AM as deployed)

Four runtime findings during bring-up; all four are live-verified. Keep
this list with the spec — future re-creations (environment rebuilds, the
AWS cutover) must include them:

1. **Subjects are `JwtClaim sub=*`, not `AuthenticatedUsers`.** The route
   sends a claims subject (no AM session); claims subjects only resolve
   against real realm principals. Policy set `subjects` list must declare
   `JwtClaim`.
2. **No catch-all-deny — deny-by-absence.** With `DenyOverride`, an
   always-applicable deny overrides every permit. AM default-denies via
   all-applicable-must-permit; the PEP treats a missing/false action
   decision as deny.
3. **Resource patterns must include the bare list-resources.**
   `McpResourceUriProvider` sends `tools` (bare, no slash) for
   `tools/list` — `tool/*` does not match it. Resource type and
   `list-tools-allow` were amended to `tool/*` + `tools` (Headless,
   commit `5ee47c2`); harness-verified PERMIT for `tools/list` on
   resource `tools`, regression DENY on `tool/fhir_delete_resource`.
4. **The deployed permit list differs from the original Task-3 list.**
   Live-verified permit map (2026-12-30, agent-token evaluation): PERMIT
   for `get_metadata`, `read_resource`, `search_resources`,
   `resource_history`, `type_history`, `patient_everything`,
   `search_observations`, `search_conditions`, `search_medication_requests`,
   `search_encounters`; DENY-by-absence for `vread_resource`,
   `validate_resource`, `execute_operation`, `search_patients` (and all
   write tools). Both server and policy must be aligned when this matters
   — the server hides `search_patients` under patient scoping anyway, and
   write tools under read-only, so the practical surface is the permit
   list.

**Transient deny window (18:53:37–18:54:10 local):** the gateway denied
several policy-gated calls, then self-recovered; direct AM evaluation of
the same subject/resource/action permitted throughout and immediately
after. Diagnosis: a transient AmService agent-session/notification blip,
fail-closed by the PEP. Not a policy change (no AIC objects were modified
in that window). If it recurs, check the agent session lifecycle before
suspecting policy state; a gateway restart also clears it.

Environment quirks recorded in LOCAL-IG.md: the tenant's renamed SSO
cookie (`5081905b343bcce`, pinned via `amSsoTokenHeader`) and
`serverinfo/*` rejecting `Accept-API-Version: resource=2.1`.

**CURRENT STATE: fully verified end to end with per-tool policy permits
live (gateway decisions `allowed=true` on `tools` and
`tool/fhir_*` at 18:46–18:55; correlated MCP `tool_call outcome=ok`).**
Remaining: V4 live-deny demo, Bex/gateway token-exchange route, cluster
deployments.

**STATUS 2026-12-30: Tasks 1–4 are DONE in the alpha realm** (created by
the Headless project; see the report in the repo history / use-case-tests.md
§6.9). This file retains the original spec; the deviations Headless proved
necessary are recorded above.

**STATUS 2026-12-30: Tasks 1–4 are DONE in the alpha realm** (created by
the Headless project; see the report in the repo history / use-case-tests.md
§6.9). This file retains the original spec; the deviations Headless proved
necessary are recorded at the bottom.

## Deviations from the original spec (all validated live)

1. **No `catch-all-deny` policy — deny-by-absence instead.** With
   `DenyOverride`, an always-applicable deny overrides every permit
   (T1 would have failed). AM already default-denies: access requires all
   applicable policies to permit, and the filter treats a missing/false
   action decision as deny. Closed posture holds without the catch-all.
2. **Subjects are `JwtClaim sub=*`, not `AuthenticatedUsers`.** The route
   sends a claims subject (`sub` + `client_id`) with no AM session, so
   `AuthenticatedUsers` can never match. Gotchas baked into the created
   objects: the policy set's `subjects` list must declare `JwtClaim`
   (empty list silently fails all claim matching), and a claims subject
   resolves only when `sub` is a real principal in the realm. Verified
   against live traffic: the token `sub` observed in the MCP audit log
   (`8351ec88-67ed-4dde-844f-41872199350f`) is the member's real AIC
   identity id, so resolution works.
3. Policy set uses `DenyOverride`; T1–T4 all passed (permit/permit/
   deny/deny, plus deny for an unresolvable `sub`).

## Original spec (for reference)

Hand this to the Headless project. It creates the AM authorization objects
that the (currently disabled) policy filter in
[routes/bxhealth-mcp.json](routes/bxhealth-mcp.json) needs, plus the exact
route diff to enable them. Nothing here touches scripts, clients, CIMD
profiles, or the direct route — which is retired as a test path; the
gateway is the only client-facing MCP route going forward.

## Context (verified facts)

- Gateway: local PingGateway 2026.11.0, route `https://localhost:8443/bxhealth-mcp`,
  end-to-end verified 2026-12-30 (CIMD login → member-scoped FHIR answer).
- Policy machinery: AM policy sets in the rapid-hc **alpha** realm.
  `PolicyEnforcementFilter` calls the AM policy endpoint; PingOne Authorize
  decision endpoints are NOT involved in this phase.
- What the gateway sends per MCP request:
  - application: `bxhealth-mcp`
  - resource: `tool/<tool-name>` from `McpResourceUriProvider`
    (`initialize`, `ping`, `logging/setLevel`, `notifications/*` map to NO
    resource and are exempted by the route's ConditionalFilter condition)
  - action: the MCP method from `McpActionProvider` — `tools/call` or
    `tools/list`
  - subject claims: `sub` (member's AIC sub) and `client_id` (the CIMD
    document URL, e.g. `https://stephenpayne262.github.io/cimd/claude-code.json`)

## Task 1 — resource type

Create in realm alpha (AM native console or Frodo `authz.resourceType.*`):

| Field | Value |
| --- | --- |
| Name | `bxhealth-mcp-tools` |
| Actions | `tools/call`, `tools/list` (both, exactly these strings) |
| Patterns | `tool/*` (URL pattern form; the gateway sends `tool/<name>`) |

## Task 2 — policy set

| Field | Value |
| --- | --- |
| Name | `bxhealth-mcp` (must match the route's `policyApplication` property exactly) |
| Resource type | `bxhealth-mcp-tools` |
| Resource patterns | `tool/*` |

## Task 3 — policies (starter set, demo posture)

Order matters; AM evaluates applicable policies and the last rule is the
catch-all. Create in this order:

1. **`list-tools-allow`** — action `tools/list`, any resource in the set,
   any authenticated subject → **Permit**. Rationale: listing tool
   metadata is not data access.
2. **`read-tools-allow`** — action `tools/call`, resource in
   `tool/fhir_get_metadata`, `tool/fhir_read_resource`,
   `tool/fhir_search_resources`, `tool/fhir_search_observations`,
   `tool/fhir_search_conditions`, `tool/fhir_search_medication_requests`,
   `tool/fhir_search_encounters`, `tool/fhir_patient_everything`,
   `tool/fhir_resource_history`, `tool/fhir_type_history` → **Permit**.
   Rationale: the read-only tool surface. (With `MCP_READ_ONLY=true` the
   server never exposes the write tools anyway, so they cannot be called;
   see the tool inventory below.)
3. **`catch-all-deny`** — any action, any resource → **Deny**. Default
   closed.

Tool inventory (all 19, from `src/tools.ts`, for future tightening — the
write tools are hidden when `MCP_READ_ONLY=true`, the deployed posture):

```
fhir_get_metadata  fhir_read_resource   fhir_vread_resource
fhir_search_resources                  fhir_create_resource (write)
fhir_update_resource (write)           fhir_patch_resource (write)
fhir_delete_resource (write)           fhir_resource_history
fhir_type_history                      fhir_patient_everything
fhir_validate_resource                 fhir_execute_operation (unsafe by definition)
fhir_transaction (write)               fhir_search_patients (hidden when scoped)
fhir_search_observations               fhir_search_conditions
fhir_search_medication_requests        fhir_search_encounters
```

Future demo story hooks: a policy denying `tool/fhir_execute_operation` and
`tool/fhir_patient_everything` for specific `client_id`s, or permitting
extra tools only when `client_id` is the portal agent's — CIMD human
clients carry document-URL `client_id`s, so the differentiation is
policy-expressible today.

## Task 4 — tests (run BEFORE the route flip, from the console Test tab)

| # | Request | Expected |
| --- | --- | --- |
| T1 | `tools/list`, any subject | PERMIT (policy 1) |
| T2 | `tools/call` on `tool/fhir_search_resources`, subject `sub=<test member>`, `client_id=<claude-code CIMD URL>` | PERMIT (policy 2) |
| T3 | `tools/call` on `tool/fhir_delete_resource` | DENY (catch-all; also unreachable in practice) |
| T4 | `tools/call` on `tool/does_not_exist` | DENY (catch-all) |

Attributes for the Test tab: the AM subject condition should simply be
authenticated (no condition) for the starter set; the claims ride as
attributes only when policies start referencing them.

## Task 5 — route diff to enable enforcement (I apply this locally)

In `infra/pinggateway/routes/bxhealth-mcp.json`:

1. Add to `heap` an `AmService` for the alpha realm:

```json
{
  "name": "AmService",
  "type": "AmService",
  "config": {
    "url": "https://openam-rapid-hc.forgeblocks.com/am",
    "realm": "/alpha",
    "agent": {
      "username": "<IG_AGENT_USERNAME>",
      "passwordSecretId": "ig.agent.password"
    },
    "secretsProvider": "SecretsStore",
    "version": "7.4"
  }
}
```

Needs (Headless to provide): a **Policy Agent profile** in the alpha realm
(agent name + password), delivered as a secret — never in the route file.
Local delivery: a `Base64EncodedSecretStore`/`SystemAndEnvSecretStore`
entry in the route heap, or compose environment + `${env['...']}` binding
(the same pattern the route already uses).

2. Flip the policy `ConditionalFilter` from `"enabled": false` to enabled
   (or re-insert the filter if running the stripped local copy). No other
   filter changes.

3. `docker compose up -d --force-recreate ig` and check the log shows the
   route built with the policy filter.

## Task 6 — verification (after the flip)

| # | Step | Expected |
| --- | --- | --- |
| V1 | `initialize` through the gateway | Works (exempt from policy, token-protected only) |
| V2 | `tools/list` via Claude | Works; IG access audit shows an AM policy decision PERMIT |
| V3 | Ask a member question (`fhir_search_resources`) | Works; IG audit + access.audit show PERMIT |
| V4 | Temporarily flip `read-tools-allow` to Deny in AM | The same question now fails with 401/403 from the GATEWAY (check the response comes from IG, not the MCP server), and the deny is audited. Flip back. |
| V5 | `docker compose stop ig` | Gateway registration breaks; confirms the enforcement point. |

V4 is the demo money-shot: **authorization changing at the policy layer
with zero restarts** — AM policy decisions are live.

## Constraints for Headless

- Create ONLY: one resource type, one policy set, three policies, one
  Policy Agent profile (for the AmService). Nothing else.
- Do NOT modify: scripts, CIMD profiles, OAuth2 clients, the realm
  provider, or any existing policy objects.
- Deliver the agent password out-of-band as a secret (I will place it in
  the local gateway's secret store); do not print it.
- Report back: object names/_ids, the agent username, and Task 4 results.
  The route flip (Task 5) happens on my side afterward.
