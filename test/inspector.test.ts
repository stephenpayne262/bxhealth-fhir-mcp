import { afterEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { clearInspectorEvents, clearTokenDiagnostics, getInspectorEvents, getTokenDiagnostics, recordAgentRequest, recordFhirRequest, recordFhirToken, recordRejectedToken, recordTokenSnapshot } from "../src/inspector.js";

afterEach(() => {
  clearInspectorEvents();
  clearTokenDiagnostics();
});

describe("request inspector", () => {
  test("records verified request metadata without token or argument values", () => {
    const token = "header.patient-secret.signature";
    recordAgentRequest({
      method: "POST",
      userAgent: "demo-agent/1",
      sessionPresent: true,
      body: {
        jsonrpc: "2.0",
        method: "tools/call",
        params: { name: "fhir_read_resource", arguments: { resourceType: "Patient", id: "patient-secret" } },
      },
    }, {
      token,
      clientId: "demo-client",
      scopes: ["fhir-mcp:read"],
      expiresAt: 1_800_000_000,
      extra: { iss: "https://issuer.example.test", sub: "member-secret" },
    });

    const event = getInspectorEvents()[0];
    const serialized = JSON.stringify(event);
    assert.equal(event.details.tokenVerified, true);
    assert.deepEqual(event.details.toolNames, ["fhir_read_resource"]);
    assert.deepEqual(event.details.argumentKeys, ["resourceType", "id"]);
    assert.ok(!serialized.includes(token));
    assert.ok(!serialized.includes("patient-secret"));
    assert.ok(!serialized.includes("member-secret"));
  });

  test("records FHIR token fingerprints and safe request paths only", () => {
    const token = "fhir-token-secret";
    recordFhirToken(token, "Bearer", 900, "system/*.read");
    recordFhirRequest("GET", "/Patient/patient-secret/$everything", token);

    const serialized = JSON.stringify(getInspectorEvents());
    assert.ok(serialized.includes("FHIR access token acquired"));
    assert.ok(serialized.includes("tokenFingerprint"));
    assert.ok(!serialized.includes(token));
    assert.ok(!serialized.includes("patient-secret"));
  });

  test("stores sanitized token claims without tokens or nonces", () => {
    const rawToken = "header.payload.signature";
    recordTokenSnapshot("mcpAccessToken", {
      iss: "https://issuer.example.test",
      aud: ["health_portal", "http://localhost:3000/mcp"],
      sub: "member-subject",
      name: "Member Name",
      nonce: "login-nonce",
      access_token: rawToken,
    }, "verified");

    const snapshot = getTokenDiagnostics().mcpAccessToken!;
    assert.equal(snapshot.verification, "verified");
    assert.deepEqual(snapshot.claims?.aud, ["health_portal", "http://localhost:3000/mcp"]);
    const serialized = JSON.stringify(snapshot);
    assert.ok(!serialized.includes(rawToken));
    assert.ok(!serialized.includes("login-nonce"));
    assert.ok(!serialized.includes("access_token"));
    assert.equal(getTokenDiagnostics().mcpClientIdToken.available, false);

    clearTokenDiagnostics();
    assert.equal(getTokenDiagnostics().mcpAccessToken, null);
  });

  test("rejected tokens keep the reason and are marked unverified when the signature was not checked", () => {
    const payload = Buffer.from(JSON.stringify({ aud: "health_portal", sub: "member" })).toString("base64url");
    recordRejectedToken("rejectedMcpAccessToken", `eyJhbGciOiJSUzI1NiJ9.${payload}.sig`, "ERR_JWT_CLAIM_VALIDATION_FAILED");
    const rejected = getTokenDiagnostics().rejectedMcpAccessToken!;
    assert.equal(rejected.verification, "decoded-unverified");
    assert.equal(rejected.claims?.aud, "health_portal");
    assert.equal(rejected.rejectionReason, "ERR_JWT_CLAIM_VALIDATION_FAILED");

    recordRejectedToken("rejectedMcpAccessToken", "opaque-token", "not a JWT");
    assert.equal(getTokenDiagnostics().rejectedMcpAccessToken?.verification, "not-decodable");
  });

  test("keeps only the latest one hundred events", () => {
    for (let i = 0; i < 105; i++) {
      recordFhirRequest("GET", "/metadata");
    }
    assert.equal(getInspectorEvents().length, 100);
  });
});