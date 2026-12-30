# Changelog

## Unreleased - PingGateway MCP route (local)

Infrastructure work, not yet an application release:

- Add [POLICY-SET-SPEC.md](infra/pinggateway/POLICY-SET-SPEC.md): the
  ready-to-execute AIC policy spec (resource type with `tools/call` /
  `tools/list` actions, `bxhealth-mcp` policy set, three starter policies,
  AM policy agent for `AmService`, console tests, and a post-flip
  verification plan including the policy-deny demo step) for the Headless
  project. The direct (port 3000) client route is retired as an interim
  path; the gateway route is the client-facing MCP path going forward.

- Add `infra/pinggateway/`: the PingGateway (IG) configuration that fronts
  the MCP server — route source files (`routes/`), the local gateway
  instance (`ig-instance/`: admin.json, installed route copy, self-signed
  PKCS12 keystore), [DEPLOY.md](infra/pinggateway/DEPLOY.md) for cluster
  deployment and AIC prerequisites, [LOCAL-IG.md](infra/pinggateway/LOCAL-IG.md)
  for the local Docker setup and configuration gotchas, and
  [README.md](infra/pinggateway/README.md) as the overview.
- Add an `ig` service to `compose.yaml`: PingGateway 2026.11.0, built
  locally from `gateway/PingGateway-2026.11.0.zip` (untracked distribution;
  build steps in LOCAL-IG.md) with Ping's bundled Dockerfile. The route
  serves `https://localhost:8443/bxhealth-mcp` (TLS required: the MCP
  protection filter enforces an https resource ID per RFC 9728); Studio is
  at `http://localhost:8085/studio/`.
- Verified locally: unauthenticated MCP requests get `401` with a
  spec-compliant `WWW-Authenticate` carrying the gateway's protected-resource
  metadata URL; the metadata advertises the rapid-hc issuer and
  `fhir-mcp:read`; a JWT signed by an unknown key (right issuer/audience) is
  cryptographically refused — the gateway validates against the live AIC
  JWKS.
- Interactively verified the direct-to-Docker CIMD baseline via the new
  local AIC profile; a separately named `bxhealth-fhir-gateway` MCP
  registration now targets `https://localhost:8443/bxhealth-mcp`.
  Document the expected-audience setting, exact local CIMD URL patterns,
  script-selection cutover, certificate fingerprint, and
  `NODE_EXTRA_CA_CERTS` client-trust setup. With the CA configured, the
  gateway HTTPS request returns its expected 401 challenge; an
  authenticated gateway tool call remains pending and is not claimed as
  verified.
- **End-to-end verified (2026-12-30):** CIMD login through AIC (v2 token
  script) to the PingGateway route to the MCP server to member-scoped FHIR
  data. The IG hop is proven by correlated `PING-GATEWAY-MCP` audit events
  (`tools/call`, tool name) in the gateway's MCP audit log against the
  MCP server's own `tool_call` lines. Patient scoping still refuses
  non-self references behind the gateway. Remaining: per-tool policy
  enforcement and dual-audience support for direct+gateway coexistence.
- **Per-tool policy enforcement VERIFIED LIVE (2026-12-30):** the full
  chain CIMD → AIC (v2 script) → gateway → **AM policy decision per MCP
  call** → MCP server → FHIR works end to end. IG debug log shows
  `allowed=true` on `tools` (`tools/list`) and on
  `tool/fhir_search_resources` / `tool/fhir_read_resource`
  (`tools/call`); correlated `tool_call outcome=ok` lines on the MCP
  server with member-scoped live data. Three runtime deltas were found
  and fixed during bring-up (claims subjects, deny-by-absence, bare
  `tools` resource for `tools/list`) plus the tenant's renamed SSO cookie
  (`ssoTokenHeader` pinned) — all recorded in POLICY-SET-SPEC.md and
  LOCAL-IG.md. Remaining demo beat: the live-deny flip (V4).
- Document the transient fail-closed deny window (AmService agent-session
  blip, self-recovered in ~35s; AM permitted throughout — wait before
  debugging), the live permit map, and the complete MCP resource-mapping
  table; extend the `pinggateway-ig-config` skill with the policy
  subject/semantics/cookie-name learnings and the two-line debugging
  recipe.
- VS Code native MCP bring-up: document the per-client TLS trust matrix
  (Node clients honor `NODE_EXTRA_CA_CERTS`; the VS Code 1.151 Rust MCP
  client needs `http.systemCertificates` + `http.proxySupport`), VS Code's
  cached-Error behavior after transport fixes, and the VS Code callback
  lesson — the CIMD document must list BOTH `http://127.0.0.1:*` and
  `http://localhost:*` because VS Code alternates between them
  (`redirect_uri_mismatch` otherwise). Template and published doc both
  updated; AIC `vscode` profile confirmed carrying both forms with
  wildcard ports on.
- **C2 kill-switch verified (2026-12-30):** stopping the gateway breaks
  only the MCP path (FHIR/auth unaffected); recovery requires
  `--force-recreate` (stale PID file crash-loop on plain start, matching
  LOCAL-IG.md note 2) — route reload, AmService reconnect, and a live
  policy permit within a minute. Executed results recorded in
  EVIDENCE-CAPTURE.md. D1 paused on the GitHub Pages runner incident
  (document fix committed; awaiting deployment); V4 pending with
  Headless.
- **V4 live-deny verified (2026-12-30, deny half):** with both policies
  Inactive, the gateway denied every policy-gated call (`tools/list` →
  `allowed=false`, 403) across three sessions while the MCP server saw
  zero tool calls; Claude client-facing behavior was honest refusal
  ("I have not made up any data"). Multi-user identity chaining also
  verified at the token layer: a second member's login carried a distinct
  `sub` and `patient` claim (65622 vs 65492). Restore half pending: flip
  policies back Active and confirm the permit returns with the second
  member's own record.
- **V4 COMPLETE (2026-12-30):** full permit→deny→permit bracket executed
  at the policy layer with zero restarts — nine correlated policy
  decisions in the IG debug log, restored calls permitted per-tool
  (`fhir_search_resources`, `fhir_search_encounters`, `fhir_read_resource`
  all `allowed=true`, `outcome=ok`), and the two-member proof closed: the
  restored session served the SECOND member's record (sub 3f8d0a55,
  patient 65622), not the original user's. All verification beats from
  EVIDENCE-CAPTURE.md now pass except D1 (paused on the GitHub Pages
  incident).
- Add V4-LIVE-DENY.md: the exact AM console path
  (Realms > alpha > Authorization > Policy Sets > bxhealth-mcp >
  read-tools-allow), the two flip mechanics (deactivate vs decision→Deny,
  no delete), propagation timing, the five-step demo sequence, and the
  restore checklist for the live policy-deny demo.
- The per-tool policy `ConditionalFilter` was checked in **disabled** and
  is now ENABLED in the running route (AmService wired, policy objects
  live). The checked-in route retains an `enabled: false` variant note for
  fresh environments where the policy set does not exist yet. The
  phase-1 route for the 2026.9 gateway in the GCP `rapid-hc` namespace
  remains separate (no policy support until that gateway is upgraded).

## 1.3.6 - 2026-10-29

- The built-in VS Code CIMD template now lists `http://127.0.0.1:*`, so the
  app-hosted document (Kubernetes) works with AIC's wildcard-port setting.
- Document app-hosted CIMD for Kubernetes, the `mcpadmin` AIC client, token
  diagnostics and debug logging.

## 1.3.5 - 2026-10-29

- Show the latest rejected admin ID token and MCP access token, with the
  rejection reason, on the admin token page.
- Log the `sub` of a rejected admin login at debug level.

## 1.3.4 - 2026-10-29

- Add an admin-only token claims page with in-memory snapshots and clearing.

## 1.3.3 - 2026-10-29

- Add opt-in sanitized admin OIDC diagnostics controlled by `MCP_LOG_LEVEL`.

## 1.3.2 - 2026-10-29

- Separate public CIMD hosting from the MCP endpoint for local Docker use.
- Correct local setup snippets and add CIMD JSON copy controls in the admin console.

## 1.3.1 - 2026-10-28

- Allow AIC's loopback wildcard-port redirect URI in CIMD client metadata.

## 1.3.0 - 2026-10-26

- Add optional Ping OIDC sign-in for the admin console using authorization code
  with PKCE and an explicit admin subject allowlist.

## 1.2.0 - 2026-10-26

- Add a login-only request inspector with redacted agent-token verification and
  FHIR service-token lifecycle events.

## 1.1.2 - 2026-10-25

- Include ChatGPT alongside hosted CIMD clients in the Kubernetes deployment
  allowlist and cluster configuration example.
- Document ChatGPT's requested scopes, independent AIC and MCP allowlists,
  and persistent admin overrides.

## 1.1.1 - 2026-10-23

- Add copy buttons for the agent setup snippets on the public landing page.
- Clarify VS Code OAuth client metadata and dynamic loopback redirect guidance.
- Keep the application, package, and displayed health/dashboard versions in
  sync.
