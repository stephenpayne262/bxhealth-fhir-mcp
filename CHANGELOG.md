# Changelog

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
