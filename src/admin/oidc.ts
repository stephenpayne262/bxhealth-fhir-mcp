import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import axios from "axios";
import { createRemoteJWKSet, decodeJwt, decodeProtectedHeader, jwtVerify } from "jose";
import { fetchIssuerMetadata, type IssuerMetadata } from "../oauth/discovery.js";
import { debugLog, errorName } from "../logger.js";
import { recordRejectedToken, recordTokenSnapshot } from "../inspector.js";

export interface AdminOidcConfig {
  issuer: string;
  clientId: string;
  clientSecret: string;
  tokenAuthMethod: "client_secret_basic" | "client_secret_post";
  allowedSubjects: string[];
  redirectUri: string;
}

interface AdminMetadata extends IssuerMetadata {
  authorization_endpoint: string;
  token_endpoint: string;
}

interface PendingLogin {
  nonce: string;
  verifier: string;
  createdAt: number;
}

const FLOW_LIFETIME_MS = 5 * 60_000;
const MAX_PENDING_FLOWS = 100;

function endpoint(value: unknown, issuer: string, name: string): string {
  if (typeof value !== "string") throw new Error(`Issuer metadata is missing ${name}`);
  const url = new URL(value);
  const issuerUrl = new URL(issuer);
  const allowHttp = issuerUrl.protocol === "http:" && ["localhost", "127.0.0.1", "::1"].includes(issuerUrl.hostname);
  if (url.protocol !== "https:" && !(allowHttp && url.protocol === "http:")) {
    throw new Error(`Issuer metadata ${name} must use HTTPS`);
  }
  return url.href;
}

function matchesConstantTime(actual: string, expected: string): boolean {
  const left = Buffer.from(actual);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

function safeString(value: unknown, maxLength: number): string | undefined {
  return typeof value === "string" ? value.slice(0, maxLength) : undefined;
}

function safeAudience(value: unknown): string | string[] | undefined {
  if (typeof value === "string") return value.slice(0, 256);
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string").slice(0, 8).map(item => item.slice(0, 256));
  return undefined;
}

function safeVerificationDetails(error: unknown): Record<string, unknown> {
  const details: Record<string, unknown> = { errorName: errorName(error) };
  if (!error || typeof error !== "object") return details;
  const value = error as { code?: unknown; claim?: unknown };
  if (typeof value.code === "string" && /^(ERR_JWT_|ERR_JWS_)[A-Z0-9_]{1,80}$/.test(value.code)) details.code = value.code;
  if (typeof value.claim === "string" && ["iss", "aud", "azp", "exp", "nbf", "iat", "sub"].includes(value.claim)) {
    details.claim = value.claim;
  }
  return details;
}

export class AdminOidcFlow {
  private readonly pending = new Map<string, PendingLogin>();
  private metadataPromise: Promise<AdminMetadata> | null = null;
  private jwks: ReturnType<typeof createRemoteJWKSet> | null = null;

  constructor(private readonly config: AdminOidcConfig) {}

  async authorizationUrl(): Promise<string> {
    const metadata = await this.metadata();
    this.sweepPending();
    while (this.pending.size >= MAX_PENDING_FLOWS) {
      const oldest = this.pending.keys().next().value as string | undefined;
      if (!oldest) break;
      this.pending.delete(oldest);
    }

    const state = randomBytes(32).toString("base64url");
    const nonce = randomBytes(32).toString("base64url");
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    this.pending.set(state, { nonce, verifier, createdAt: Date.now() });

    const url = new URL(metadata.authorization_endpoint);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", this.config.clientId);
    url.searchParams.set("redirect_uri", this.config.redirectUri);
    url.searchParams.set("scope", "openid email profile");
    url.searchParams.set("state", state);
    url.searchParams.set("nonce", nonce);
    url.searchParams.set("code_challenge", challenge);
    url.searchParams.set("code_challenge_method", "S256");
    return url.href;
  }

  async authenticate(code: string, state: string): Promise<{ subject: string }> {
    this.sweepPending();
    const pending = this.pending.get(state);
    this.pending.delete(state);
    if (!pending) throw new Error("Admin OIDC state is missing, expired, or already used");
    if (!/^[A-Za-z0-9._~-]{1,2048}$/.test(code)) throw new Error("Invalid OIDC authorization code");

    const metadata = await this.metadata();
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: this.config.redirectUri,
      code_verifier: pending.verifier,
    });
    const headers: Record<string, string> = {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    };
    if (this.config.tokenAuthMethod === "client_secret_basic") {
      const credentials = `${encodeURIComponent(this.config.clientId)}:${encodeURIComponent(this.config.clientSecret)}`;
      headers.Authorization = `Basic ${Buffer.from(credentials).toString("base64")}`;
    } else {
      body.set("client_id", this.config.clientId);
      body.set("client_secret", this.config.clientSecret);
    }
    const response = await axios.post<Record<string, unknown>>(metadata.token_endpoint, body.toString(), {
      headers,
      timeout: 10_000,
      maxRedirects: 0,
    }).catch((error: unknown) => {
      debugLog("[admin-oidc] token endpoint exchange failed", {
        errorName: errorName(error),
        ...(axios.isAxiosError(error) && error.response?.status ? { status: error.response.status } : {}),
      });
      throw error;
    });
    const idToken = response.data?.id_token;
    if (typeof idToken !== "string") {
      debugLog("[admin-oidc] token response did not contain an ID token");
      throw new Error("OIDC token response has no ID token");
    }

    try {
      // These claims are unverified and diagnostic only; jwtVerify below remains authoritative.
      const header = decodeProtectedHeader(idToken);
      const claims = decodeJwt(idToken);
      debugLog("[admin-oidc] ID token claims (unverified diagnostics)", {
        algorithm: safeString(header.alg, 32),
        issuer: safeString(claims.iss, 512),
        audience: safeAudience(claims.aud),
        authorizedParty: safeString(claims.azp, 256),
        expectedIssuer: this.config.issuer,
        expectedAudience: this.config.clientId,
      });
    } catch (error) {
      debugLog("[admin-oidc] ID token could not be decoded for diagnostics", { errorName: errorName(error) });
    }

    this.jwks ??= createRemoteJWKSet(new URL(metadata.jwks_uri), { timeoutDuration: 5_000 });
    const { payload } = await jwtVerify(idToken, this.jwks, {
      issuer: this.config.issuer,
      audience: this.config.clientId,
      algorithms: ["RS256", "ES256"],
      requiredClaims: ["exp", "iat", "sub"],
      clockTolerance: 30,
    }).catch((error: unknown) => {
      const details = safeVerificationDetails(error);
      debugLog("[admin-oidc] ID token signature or standard claim validation failed", details);
      recordRejectedToken("rejectedAdminIdToken", idToken, `Signature or standard claim validation failed (${details.code ?? details.errorName}${details.claim ? `, claim ${details.claim}` : ""})`);
      throw error;
    });
    const reject = (reason: string, details?: Record<string, unknown>): never => {
      debugLog(`[admin-oidc] ${reason}`, details);
      recordRejectedToken("rejectedAdminIdToken", idToken, reason, payload);
      throw new Error(reason);
    };
    if (typeof payload.nonce !== "string" || !matchesConstantTime(payload.nonce, pending.nonce)) {
      reject("ID token nonce validation failed");
    }
    if (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== this.config.clientId) {
      reject("ID token authorized-party validation failed", { authorizedParty: safeString(payload.azp, 256), expectedAudience: this.config.clientId });
    }
    if (payload.azp !== undefined && payload.azp !== this.config.clientId) {
      reject("ID token authorized-party validation failed", { authorizedParty: safeString(payload.azp, 256), expectedAudience: this.config.clientId });
    }
    if (typeof payload.sub !== "string" || !this.config.allowedSubjects.includes(payload.sub)) {
      reject("ID token subject is not allowlisted", {
        subject: safeString(payload.sub, 256),
        allowedSubjectCount: this.config.allowedSubjects.length,
      });
    }
    recordTokenSnapshot("adminIdToken", payload, "verified");
    debugLog("[admin-oidc] ID token validation succeeded");
    return { subject: payload.sub as string };
  }

  private metadata(): Promise<AdminMetadata> {
    if (!this.metadataPromise) {
      this.metadataPromise = fetchIssuerMetadata(this.config.issuer)
        .then((metadata) => ({
          ...metadata,
          authorization_endpoint: endpoint(metadata.authorization_endpoint, this.config.issuer, "authorization_endpoint"),
          token_endpoint: endpoint(metadata.token_endpoint, this.config.issuer, "token_endpoint"),
          jwks_uri: endpoint(metadata.jwks_uri, this.config.issuer, "jwks_uri"),
        }))
        .catch((error: unknown) => {
          this.metadataPromise = null;
          throw error;
        });
    }
    return this.metadataPromise;
  }

  private sweepPending(): void {
    const cutoff = Date.now() - FLOW_LIFETIME_MS;
    for (const [state, flow] of this.pending) {
      if (flow.createdAt < cutoff) this.pending.delete(state);
    }
  }
}