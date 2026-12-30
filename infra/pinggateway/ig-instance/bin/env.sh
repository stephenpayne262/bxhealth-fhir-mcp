# Environment for the local PingGateway container (mounted at /var/gateway,
# read by ${IG_INSTANCE_DIR}/bin/env.sh at startup).
#
# Variables MUST be exported: start.sh sources this file as a shell script,
# and only exported variables become environment variables visible to the
# gateway process and to the route's &{...} substitution.
#
# These values feed the route's &{...} property references. Non-secret by
# design: the phase-1/full MCP route needs no credentials (stateless JWKS
# validation against AIC's public keys). If a route later needs a secret
# (introspection, client-credentials PDP), it must NOT be set here; use the
# gateway's secrets store.

# Public base URL clients use to reach the gateway. This is the MCP resource
# identifier stamped into tokens (the AIC token script's allowedResources must
# include it) and the McpProtectionFilter resourceId.
export gatewayBaseUrl=http://localhost:8080

# The local MCP server, on the compose network.
export mcpServerUrl=http://mcp:3000

# rapid-hc AIC alpha issuer, exactly as tokens carry it (includes :443).
export aicIssuer=https://openam-rapid-hc.forgeblocks.com:443/am/oauth2/realms/root/realms/alpha

# AM policy set (PEP application) name for the per-tool policy filter. The
# policy set must exist in the AIC realm before the policy filter is enabled.
export policyApplication=bxhealth-mcp
