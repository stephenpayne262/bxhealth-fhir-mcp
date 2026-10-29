import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from "jose";
import { clearTokenDiagnostics, getTokenDiagnostics } from "../src/inspector.js";

let server: Server;
let issuer: string;
let jwks: object;
let privateKey: CryptoKey;
let expectedNonce = "";
let tokenRequest: { form: URLSearchParams; authorization: string | undefined } | undefined;

before(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey;
  jwks = { keys: [{ ...(await exportJWK(pair.publicKey)), kid: "admin-test", alg: "RS256", use: "sig" }] };
  server = createServer(async (req, res) => {
    if (req.url === "/issuer/.well-known/openid-configuration") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({
        issuer,
        jwks_uri: `${issuer}/jwks`,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
      }));
      return;
    }
    if (req.url === "/issuer/jwks") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(jwks));
      return;
    }
    if (req.url === "/issuer/token" && req.method === "POST") {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      tokenRequest = {
        form: new URLSearchParams(Buffer.concat(chunks).toString()),
        authorization: req.headers.authorization,
      };
      const idToken = await new SignJWT({ nonce: expectedNonce })
        .setProtectedHeader({ alg: "RS256", kid: "admin-test" })
        .setIssuer(issuer)
        .setAudience("mcpadmin")
        .setSubject("admin-subject")
        .setIssuedAt()
        .setExpirationTime("5m")
        .sign(privateKey);
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ access_token: "synthetic-access-token", id_token: idToken, token_type: "Bearer" }));
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}/issuer`;
});

after(() => {
  server.close();
  clearTokenDiagnostics();
});

describe("admin OIDC", () => {
  test("uses authorization code with PKCE and validates the ID token subject", async () => {
    const { AdminOidcFlow } = await import("../src/admin/oidc.js");
    const flow = new AdminOidcFlow({
      issuer,
      clientId: "mcpadmin",
      clientSecret: "synthetic-client-secret",
      tokenAuthMethod: "client_secret_basic",
      allowedSubjects: ["admin-subject"],
      redirectUri: "http://localhost/admin/oidc/callback",
    });
    const authorization = new URL(await flow.authorizationUrl());
    expectedNonce = authorization.searchParams.get("nonce")!;
    const result = await flow.authenticate("synthetic-code", authorization.searchParams.get("state")!);

    assert.deepEqual(result, { subject: "admin-subject" });
    assert.equal(authorization.searchParams.get("client_id"), "mcpadmin");
    assert.equal(authorization.searchParams.get("response_type"), "code");
    assert.equal(authorization.searchParams.get("code_challenge_method"), "S256");
    assert.ok(authorization.searchParams.get("code_challenge"));
    assert.equal(tokenRequest?.form.get("grant_type"), "authorization_code");
    assert.equal(tokenRequest?.form.get("code_verifier")?.length, 43);
    assert.match(tokenRequest?.authorization ?? "", /^Basic /);
    assert.equal(getTokenDiagnostics().adminIdToken?.verification, "verified");
    assert.equal(getTokenDiagnostics().adminIdToken?.claims?.aud, "mcpadmin");
  });

  test("rejects missing or replayed state before exchanging a code", async () => {
    const { AdminOidcFlow } = await import("../src/admin/oidc.js");
    const flow = new AdminOidcFlow({
      issuer,
      clientId: "mcpadmin",
      clientSecret: "synthetic-client-secret",
      tokenAuthMethod: "client_secret_basic",
      allowedSubjects: ["admin-subject"],
      redirectUri: "http://localhost/admin/oidc/callback",
    });
    await assert.rejects(flow.authenticate("synthetic-code", "invalid-state"), /state is missing/);
    const authorization = new URL(await flow.authorizationUrl());
    expectedNonce = authorization.searchParams.get("nonce")!;
    const state = authorization.searchParams.get("state")!;
    await flow.authenticate("synthetic-code", state);
    await assert.rejects(flow.authenticate("synthetic-code", state), /state is missing/);
  });

  test("debug diagnostics include safe claims but never token, subject or nonce values", async () => {
    const { setLogLevel } = await import("../src/logger.js");
    const messages: string[] = [];
    const originalError = console.error;
    console.error = (...args: unknown[]) => messages.push(args.join(" "));
    setLogLevel("debug");
    try {
      const { AdminOidcFlow } = await import("../src/admin/oidc.js");
      const flow = new AdminOidcFlow({
        issuer,
        clientId: "mcpadmin",
        clientSecret: "synthetic-client-secret",
        tokenAuthMethod: "client_secret_basic",
        allowedSubjects: ["admin-subject"],
        redirectUri: "http://localhost/admin/oidc/callback",
      });
      const authorization = new URL(await flow.authorizationUrl());
      expectedNonce = authorization.searchParams.get("nonce")!;
      await flow.authenticate("synthetic-code", authorization.searchParams.get("state")!);
    } finally {
      setLogLevel("info");
      console.error = originalError;
    }
    const output = messages.join("\n");
    assert.match(output, /algorithm.*RS256/);
    assert.match(output, /audience.*mcpadmin/);
    assert.doesNotMatch(output, /admin-subject|synthetic-client-secret|synthetic-access-token/);
    assert.ok(!output.includes(expectedNonce));
  });

  test("a non-allowlisted subject is rejected, logged at debug, and kept as a rejected snapshot", async () => {
    const { setLogLevel } = await import("../src/logger.js");
    const messages: string[] = [];
    const originalError = console.error;
    console.error = (...args: unknown[]) => messages.push(args.join(" "));
    setLogLevel("debug");
    try {
      const { AdminOidcFlow } = await import("../src/admin/oidc.js");
      const flow = new AdminOidcFlow({
        issuer,
        clientId: "mcpadmin",
        clientSecret: "synthetic-client-secret",
        tokenAuthMethod: "client_secret_basic",
        allowedSubjects: ["someone-else"],
        redirectUri: "http://localhost/admin/oidc/callback",
      });
      const authorization = new URL(await flow.authorizationUrl());
      expectedNonce = authorization.searchParams.get("nonce")!;
      await assert.rejects(flow.authenticate("synthetic-code", authorization.searchParams.get("state")!), /not allowlisted/);
    } finally {
      setLogLevel("info");
      console.error = originalError;
    }
    assert.match(messages.join("\n"), /subject is not allowlisted.*admin-subject/);
    const rejected = getTokenDiagnostics().rejectedAdminIdToken!;
    assert.equal(rejected.verification, "verified");
    assert.equal(rejected.rejectionReason, "ID token subject is not allowlisted");
    assert.equal(rejected.claims?.sub, "admin-subject");
    assert.ok(!JSON.stringify(rejected).includes(expectedNonce));
  });
});