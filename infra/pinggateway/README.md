# PingGateway configuration for BX Health FHIR MCP

This directory holds the PingGateway ("agent gateway") configuration that
fronts the BX Health FHIR MCP server. It is documented and versioned in this
repository because it is part of the demo's security story; deploying it is a
cluster operation.

## What this gateway does

The route in [routes/](routes/) sits between MCP clients (Claude Code,
MCP Inspector, VS Code, the BX Health portal agent) and the MCP server:

1. **Token validation.** `McpProtectionFilter` + `OAuth2ResourceServerFilter`
   validate the bearer JWT against the rapid-hc AIC issuer (stateless JWKS
   validation). The gateway is the OAuth 2.1 resource server; the MCP server
   behind it is defense-in-depth (it keeps its own verifier and patient
   scoping).
2. **Policy enforcement.** `PolicyEnforcementFilter` (behind a
   `ConditionalFilter` so MCP lifecycle methods are exempt) calls the policy
   decision point per MCP method: `tools/call` on resource `tool/<name>`,
   using `McpResourceUriProvider` / `McpActionProvider`.
3. **Audit.** `McpAuditFilter` writes MCP audit events (who called which tool,
   with what result) to the gateway audit log.

CIMD clients keep working unchanged: AIC rapid-hc advertises
`client_id_metadata_document_supported: true`, the CIMD documents stay
published at their existing URLs, and the audience this route demands
(`MCP_PUBLIC_URL`) is exactly what the existing CIMD tokens already carry.

## Files

| Path | Purpose |
| --- | --- |
| [routes/bxhealth-mcp.json](routes/bxhealth-mcp.json) | **The route.** Token validation + MCP validation + audit, with the per-tool policy filter checked in but disabled (`enabled: false`) until the AIC AM policy set and route `AmService` exist. **Running locally now** (see LOCAL-IG.md). |
| [POLICY-SET-SPEC.md](POLICY-SET-SPEC.md) | The ready-to-execute spec for the AIC policy objects (resource type, policy set, starter policies, agent profile) + verification plan. Hand to the Headless project. |
| [routes/bxhealth-mcp-phase1-2026.9.json](routes/bxhealth-mcp-phase1-2026.9.json) | Same validation chain without the disabled policy filter, for the 2026.9 gateway Demo Engineering installed in the GCP `rapid-hc` namespace (policy needs 2026.11+). |
| [LOCAL-IG.md](LOCAL-IG.md) | Local Docker setup (image build, TLS keystore, compose service) and hard-won configuration notes. |
| [DEPLOY.md](DEPLOY.md) | Deployment to a cluster gateway, AIC-side prerequisites, verification, and the PingOne-Authorize-as-PDP alternative. |
| [EVIDENCE-CAPTURE.md](EVIDENCE-CAPTURE.md) | Runbook for the demo verification beats: B1–B3 audit-evidence capture, C2 kill-switch, C4 token-wall ordering, D1 second CIMD client. Evidence lands in `evidence/` (gitignored). |
| [V4-LIVE-DENY.md](V4-LIVE-DENY.md) | Exact AM console steps, timing expectations, and the demo/restore sequence for the live policy-deny flip. |
| [TOKEN-EXCHANGE-DESIGN.md](TOKEN-EXCHANGE-DESIGN.md) | Design for the Bex-through-gateway flow: the `bxhealth-agent` route (gateway performs the RFC 8693 exchange), inputs needed, and open design decisions. |
| [DUAL-AUDIENCE.md](DUAL-AUDIENCE.md) | Plan for array-valued `aud` tokens enabling direct + gateway endpoints simultaneously; verified facts, division of labor, runtime verification procedure. |
| [routes/bxhealth-agent.json](routes/bxhealth-agent.json) | The agent token-exchange route (scaffolded, bytecode-verified filter shape, not yet deployed — see TOKEN-EXCHANGE-DESIGN.md). |
| [ig-instance/](ig-instance/) | The local gateway instance: `config/` (admin.json + installed route copy) and `keystore/` (self-signed PKCS12, password `password`, local only). |

## Requirements

- **Local (running):** Docker image `bxhealth/ig:2026.11.0`, built from the
  zip in `gateway/` with Ping's bundled Dockerfile. Route served at
  `https://localhost:8443/bxhealth-mcp` (TLS required by the MCP protection
  filter), Studio at `http://localhost:8085/studio/`.
- **GCP `rapid-hc` namespace:** standalone IG **2026.9**, installed by Demo
  Engineering, routeless. Reach it with
  `kubectl -n rapid-hc port-forward svc/ig 8085:8085`; Studio is at
  `http://localhost:8085/studio/`. Deploy the phase-1 route there; upgrade
  to 2026.11+ before enabling policy.
- PingGateway **2026.11 or later** for per-tool MCP policy enforcement
  (`McpResourceUriProvider` / `McpActionProvider`); the local image is
  2026.11.0 and carries them (verified in the jar).
- Network reachability from the gateway pod to the MCP server
  (`http://bxhealth-fhir-mcp.<namespace>.svc.cluster.local:3000/mcp` by
  default) and to `openam-rapid-hc.forgeblocks.com:443` (JWKS).
- The MCP server must be deployed with `MCP_PUBLIC_URL` matching the
  resource ID the gateway advertises, so tokens minted for one are accepted
  by both. See DEPLOY.md.
