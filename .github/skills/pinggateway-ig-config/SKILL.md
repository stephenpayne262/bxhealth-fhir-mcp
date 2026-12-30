---
name: pinggateway-ig-config
description: Configure PingGateway (IG / OpenIG) routes for MCP servers, OAuth 2.1 token validation, and policy enforcement. Use when writing or debugging PingGateway route JSON, IG admin.json, TLS/keystore setup, or when a route fails to build/load with heap, substitution, or filter errors.
---

# PingGateway (IG) configuration

Reference for writing PingGateway route JSON and debugging route build
failures. Learned hands-on configuring a 2026.11.0 gateway in front of an
MCP server (December 2026); the working example lives in
`bxhealth-fhir-mcp/infra/pinggateway/` (routes/, ig-instance/, LOCAL-IG.md).

## Route file semantics that break things silently

1. **The whole file is token-substituted, including `comment` strings.**
   Writing `&{name}` or `${...}` in prose fails the route build with
   `unresolved variables ([name])`. Never write token-like patterns in
   comments or descriptions.
2. **`properties` values are parsed as EL.** `${env:VAR}` (Spring syntax) is
   INVALID IG EL and fails with a tree-parser syntax error. Use
   `${env['VAR']}` to read an environment variable.
3. **A property cannot reference itself.** `"gatewayBaseUrl": "&{gatewayBaseUrl}"`
   fails with "cycles detected". Bind the env value to the property name,
   then use `&{name}` (property indirection) in the route body.
4. Standard pattern for env-configurable routes:
   - properties: `"x": "${env['X']}"` (bind once)
   - body: `"&{x}"` (reference the property), including inside composite
     strings: `"resourceId": "&{gatewayBaseUrl}/bxhealth-mcp"`
5. `&{ig.instance.dir}` is a built-in runtime token, safe to use anywhere.

## admin.json / TLS

- `mode` must be `DEVELOPMENT` or `PRODUCTION` (bare `STANDALONE` fails with
  "Expecting String containing one of: DEVELOPMENT PRODUCTION").
- `McpProtectionFilter.resourceId` MUST be an https URL (RFC 9728). A plain
  `http://` resource ID fails with "Invalid resource ID" — even a local
  gateway needs the TLS connector on 8443.
- Keystore property is **`storePasswordSecretId`** (a secret ID resolved
  through the secrets provider), NOT `storePassword`. The official
  docker/README TLS snippet is wrong on this and fails with "Password
  verification failed" even when the password is correct. Verify by reading
  the heaplet bytecode (`javap -c` on
  `org/forgerock/openig/secrets/AbstractKeyStoreHeaplet` lists
  `storePasswordSecretId`).
- Prefer PKCS12 over JKS; IG logs warnings for both, JKS more.
- Generate a local keystore via the IG image (override the entrypoint —
  the image ENTRYPOINT starts IG and will swallow your command):
  `docker run --rm --entrypoint keytool -v "$PWD/keystore:/out" <ig-image> \
   -genkeypair -alias ig -keyalg RSA -keystore /out/keystore.p12 \
   -storepass password -keypass password -dname "CN=localhost" -storetype PKCS12`

## Filter facts

- `PolicyEnforcementFilter` **requires `amService`** at route-build time;
  you cannot instantiate it without one. To stage a policy filter before the
  policy set exists, either omit the filter or put it inside a
  `ConditionalFilter` with `"enabled": false` (an `enabled: false` filter is
  still parsed but not built — amService inside a disabled filter still
  fails the build in some versions; removing the filter entirely is the
  safe local default).
- MCP chain order (per Ping's tutorial):
  `McpAuditFilter` → `UriPathRewriteFilter` (strip route prefix) →
  `McpProtectionFilter` (OAuth 2.1 RS + aud check) → `McpValidationFilter`
  (JSON-RPC/Origin validation, populates McpContext) → policy
  (`ConditionalFilter` exempting lifecycle methods) → `ReverseProxyHandler`
  with a long `soTimeout` (SSE).
- Per-tool policy needs PingGateway **2026.11+**
  (`McpResourceUriProvider` maps method+params → `tool/<name>`;
  `McpActionProvider` maps method → action, e.g. `tools/call`). The classes
  live in `lib/openig-mcp-*.jar` — check a distribution with
  `unzip -l ... | grep -i mcp` before promising a feature.
- **MCP resource mapping is not `tool/<name>` for everything** (verified in
  bytecode and live): `tools/call` → `tool/<name>`,
  `resources/read` → `resource/<uri>`, `prompts/get` → `prompt/<name>`,
  `tasks/get` → `task/<taskId>`, BUT list methods send BARE strings:
  `tools/list` → `tools`, `resources/list` → `resources`,
  `prompts/list` → `prompts`, `tasks/list` → `tasks`. A policy set pattern
  `tool/*` does NOT match `tools` — list methods deny by absence and
  clients cannot load tool lists. Cover both shapes in resource patterns.
- **AM policy subject for MCP claims**: use `JwtClaim` subject type
  (claims subjects have no AM session — `AuthenticatedUsers` never
  matches). The policy SET's `subjects` list must declare `JwtClaim` or
  claim matching silently fails. Claims subjects resolve only when the
  claim value is a real realm principal.
- **AM policy semantics**: access requires all applicable policies to
  permit (deny-by-absence). With `DenyOverride`, do NOT create an
  always-applicable catch-all deny — it overrides every permit.
- **AIC tenants can rename the SSO cookie** (serverinfo `cookieName`; e.g.
  `5081905b343bcce`). AmService discovers it at startup, but pin
  `"ssoTokenHeader"` in the AmService config anyway: the policy-evaluation
  call path under the default `iPlanetDirectoryPro` header gets `401
  Access Denied` (caller rejected before evaluation), which the PEP
  fail-closes into an empty-body 403 that masquerades as a policy deny.
  Manual testing: send the token under the tenant's cookie name;
  `iPlanetDirectoryPro` 401s identical requests. AIC realm agents hold
  policy-evaluation rights natively.
- **Fail-closed transient denies**: if the gateway suddenly denies ALL
  policy-gated calls, wait 30–60s and retry before debugging — an
  AmService agent-session/notification blip fail-closes, then self-heals.
  Distinguish via: the IG debug `Policy decision: resource=...,
  allowed=false` line (what was sent), and direct AM evaluation with the
  agent token under the tenant header (whether AM itself denies).
- `OAuth2ResourceServerFilter` warns that with
  `useUnsafeLegacyScopeValidation` unset, an empty scope resolution leaves
  requests accessible; set it deliberately.

## Debugging: the two log lines that answer most questions

- IG route debug (logback, DEBUG on
  `org.forgerock.openig.openam.PolicyEnforcementFilter`):
  `Policy decision: resource=X, allowed=Y` — shows the exact resource
  string sent and the decision. If resource looks wrong (`tools` instead
  of `tool/x`), it is a mapping/pattern problem, not AM.
- AM-side check without admin: authenticate the agent
  (`authIndexType=service&authIndexValue=Agent`, headers
  `X-OpenAM-Username`/`X-OpenAM-Password`), then POST
  `/json/realms/root/realms/<realm>/policies?_action=evaluate` with the
  token under the TENANT cookie-name header and the verbatim claims. 200
  with `"actions":{"tools/call":true}` = AM permits; 401 Access Denied =
  caller/cookie problem, not policy. Note `serverinfo/*` 404s with
  `Accept-API-Version: resource=2.1` (use 2.0 or none).

## Node client trust for a self-signed gateway cert

- `NODE_EXTRA_CA_CERTS` must reach the *client's* process. A terminal
  `export` covers only that session; **GUI apps (VS Code from Dock/
  Spotlight) inherit from launchd, not shell dotfiles** — use
  `launchctl setenv NODE_EXTRA_CA_CERTS <pem>` (does not survive reboot)
  and put the `export` in `~/.zshenv` for all zsh sessions.
- Full quit (Cmd+Q) + relaunch is required; "Reload Window" keeps the old
  extension-host environment.

## Docker operational gotchas

- Do NOT mount the instance dir read-only. IG writes `tmp/` (ig.pid, work
  files) directly under `/var/gateway`. Mount `config/` (and `keystore/`)
  individually; leave the rest container-writable.
- A stale `/var/gateway/tmp/ig.pid` from a crashed container blocks the
  next start ("Identity Gateway PID file already exists"). Fix with
  `docker compose up -d --force-recreate ig`, not a plain restart.
- Build the image from the distribution zip's bundled
  `docker/Dockerfile` (base `gcr.io/forgerock-io/java-21`); it expects the
  zip contents as build context and runs as uid 11111.
- Port-forward/Studio convention: gateway 8080, admin/Studio 8085
  (`/studio/`), TLS 8443.

## Verification pattern for a validation-only MCP route

- `POST /<route>` with no token → 401 + `WWW-Authenticate: Bearer
  resource_metadata="<gateway>/<route>/.well-known/..."` (spec-shaped).
- `GET /.well-known/oauth-protected-resource/<route>` → JSON with
  `resource`, `authorization_servers`, `scopes_supported`.
- A JWT with correct issuer/audience but signed by an unknown key → 401
  (proves real JWKS validation, not just header presence).
