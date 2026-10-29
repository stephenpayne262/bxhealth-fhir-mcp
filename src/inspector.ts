import { createHash, randomUUID } from "node:crypto";
import { decodeJwt } from "jose";

export type InspectorValue = string | number | boolean | string[] | null;

export interface InspectorEvent {
  id: string;
  at: string;
  kind: "agent_request" | "fhir_token" | "fhir_request";
  title: string;
  details: Record<string, InspectorValue>;
}

export type TokenSnapshotKind =
  | "mcpAccessToken"
  | "adminIdToken"
  | "fhirAccessToken"
  | "rejectedMcpAccessToken"
  | "rejectedAdminIdToken";

const TOKEN_SNAPSHOT_KINDS: TokenSnapshotKind[] = [
  "mcpAccessToken",
  "adminIdToken",
  "fhirAccessToken",
  "rejectedMcpAccessToken",
  "rejectedAdminIdToken",
];

export interface TokenSnapshot {
  kind: TokenSnapshotKind;
  observedAt: string;
  format: "JWT" | "Opaque";
  verification: "verified" | "decoded-unverified" | "not-decodable";
  claims: Record<string, unknown> | null;
  rejectionReason?: string;
}

export interface TokenDiagnostics {
  mcpAccessToken: TokenSnapshot | null;
  mcpClientIdToken: { available: false; reason: string };
  adminIdToken: TokenSnapshot | null;
  fhirAccessToken: TokenSnapshot | null;
  rejectedMcpAccessToken: TokenSnapshot | null;
  rejectedAdminIdToken: TokenSnapshot | null;
}

interface VerifiedAuth {
  token?: string;
  clientId?: string;
  scopes?: string[];
  expiresAt?: number;
  extra?: Record<string, unknown>;
}

const MAX_EVENTS = 100;
const events: InspectorEvent[] = [];
const tokenSnapshots: Partial<Record<TokenSnapshotKind, TokenSnapshot>> = {};
const OMITTED_CLAIMS = new Set(["nonce", "access_token", "refresh_token", "id_token", "client_secret", "password", "code_verifier", "authorization"]);

function safeClaimValue(value: unknown, depth = 0): unknown {
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "string") return value.slice(0, 2048);
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (Array.isArray(value)) return value.slice(0, 30).map(item => safeClaimValue(item, depth + 1));
  if (typeof value !== "object" || depth >= 5) return undefined;
  const entries = Object.entries(value as Record<string, unknown>).slice(0, 60);
  return Object.fromEntries(entries
    .filter(([key]) => !OMITTED_CLAIMS.has(key.toLowerCase()))
    .flatMap(([key, item]) => {
      const safe = safeClaimValue(item, depth + 1);
      return safe === undefined ? [] : [[key.slice(0, 128), safe]];
    }));
}

export function recordTokenSnapshot(
  kind: TokenSnapshotKind,
  claims: unknown,
  verification: TokenSnapshot["verification"],
  format: TokenSnapshot["format"] = "JWT",
  rejectionReason?: string
): void {
  const safe = safeClaimValue(claims);
  const sanitizedClaims = typeof safe === "object" && safe !== null && !Array.isArray(safe)
    ? safe as Record<string, unknown>
    : null;
  tokenSnapshots[kind] = {
    kind,
    observedAt: new Date().toISOString(),
    format,
    verification,
    claims: sanitizedClaims,
    ...(rejectionReason ? { rejectionReason: safeText(rejectionReason, 300) } : {}),
  };
}

/** Records claims from a token that failed validation; the signature may not have been checked. */
export function recordRejectedToken(
  kind: "rejectedMcpAccessToken" | "rejectedAdminIdToken",
  token: string,
  reason: string,
  verifiedClaims?: unknown
): void {
  if (verifiedClaims) return recordTokenSnapshot(kind, verifiedClaims, "verified", "JWT", reason);
  if (token.split(".").length !== 3) return recordTokenSnapshot(kind, null, "not-decodable", "Opaque", reason);
  try {
    recordTokenSnapshot(kind, decodeJwt(token), "decoded-unverified", "JWT", reason);
  } catch {
    recordTokenSnapshot(kind, null, "not-decodable", "JWT", reason);
  }
}

export function getTokenDiagnostics(): TokenDiagnostics {
  const copy = (snapshot: TokenSnapshot | undefined): TokenSnapshot | null => snapshot
    ? { ...snapshot, claims: snapshot.claims ? structuredClone(snapshot.claims) : null }
    : null;
  return {
    mcpAccessToken: copy(tokenSnapshots.mcpAccessToken),
    mcpClientIdToken: {
      available: false,
      reason: "The MCP client holds its ID token; it is not sent to the MCP server.",
    },
    adminIdToken: copy(tokenSnapshots.adminIdToken),
    fhirAccessToken: copy(tokenSnapshots.fhirAccessToken),
    rejectedMcpAccessToken: copy(tokenSnapshots.rejectedMcpAccessToken),
    rejectedAdminIdToken: copy(tokenSnapshots.rejectedAdminIdToken),
  };
}

export function clearTokenDiagnostics(): void {
  for (const kind of TOKEN_SNAPSHOT_KINDS) delete tokenSnapshots[kind];
}

function safeText(value: unknown, max = 160): string | undefined {
  if (typeof value !== "string") return undefined;
  return value.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, max);
}

function fingerprint(token: string): string {
  return createHash("sha256").update(token).digest("hex").slice(0, 16);
}

function expiryTime(value: number | undefined): string | null {
  if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > 8_640_000_000_000) return null;
  return new Date(value * 1000).toISOString();
}

function addEvent(event: Omit<InspectorEvent, "id" | "at">): void {
  events.unshift({ id: randomUUID(), at: new Date().toISOString(), ...event });
  if (events.length > MAX_EVENTS) events.length = MAX_EVENTS;
}

function rpcMessages(body: unknown): Record<string, unknown>[] {
  const candidates = Array.isArray(body) ? body.slice(0, 20) : [body];
  return candidates.filter(
    (value): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)
  );
}

export function recordAgentRequest(
  request: { method: string; userAgent?: string; sessionPresent: boolean; body: unknown },
  auth?: VerifiedAuth
): void {
  const messages = rpcMessages(request.body);
  const methods = [...new Set(messages.map((message) => safeText(message.method, 80)).filter((v): v is string => Boolean(v)))];
  const toolNames = [...new Set(messages.map((message) => {
    const params = message.params;
    if (typeof params !== "object" || params === null || Array.isArray(params)) return undefined;
    return safeText((params as Record<string, unknown>).name, 100);
  }).filter((v): v is string => Boolean(v)))];
  const argumentKeys = [...new Set(messages.flatMap((message) => {
    const params = message.params;
    if (typeof params !== "object" || params === null || Array.isArray(params)) return [];
    const args = (params as Record<string, unknown>).arguments;
    if (typeof args !== "object" || args === null || Array.isArray(args)) return [];
    return Object.keys(args).slice(0, 30).map((key) => safeText(key, 64)).filter((v): v is string => Boolean(v));
  }))].slice(0, 30);
  const issuer = safeText(auth?.extra?.iss, 200);
  const details: Record<string, InspectorValue> = {
    transportMethod: request.method,
    rpcMethods: methods,
    toolNames,
    argumentKeys,
    userAgent: safeText(request.userAgent) ?? null,
    sessionHeaderPresent: request.sessionPresent,
    tokenVerified: Boolean(auth?.token),
    tokenFormat: auth?.token ? (auth.token.split(".").length === 3 ? "JWT" : "Opaque") : null,
    tokenFingerprint: auth?.token ? fingerprint(auth.token) : null,
    issuer: issuer ?? null,
    clientId: safeText(auth?.clientId, 200) ?? null,
    scopes: (auth?.scopes ?? []).slice(0, 15).map((scope) => safeText(scope, 100)).filter((v): v is string => Boolean(v)),
    tokenExpiresAt: expiryTime(auth?.expiresAt),
  };
  addEvent({ kind: "agent_request", title: "Incoming agent request", details });
}

export function recordFhirToken(token: string, tokenType: string, expiresIn: number, scope?: string): void {
  const isJwt = token.split(".").length === 3;
  let claims: unknown;
  let verification: TokenSnapshot["verification"] = isJwt ? "decoded-unverified" : "not-decodable";
  if (isJwt) {
    try {
      claims = decodeJwt(token);
    } catch {
      verification = "not-decodable";
    }
  }
  recordTokenSnapshot("fhirAccessToken", claims, verification, isJwt ? "JWT" : "Opaque");
  addEvent({
    kind: "fhir_token",
    title: "FHIR access token acquired",
    details: {
      issuerRole: "FHIR authorization server",
      grantType: "client_credentials",
      tokenType: safeText(tokenType, 40) ?? "unknown",
      tokenFormat: isJwt ? "JWT" : "Opaque",
      tokenFingerprint: fingerprint(token),
      expiresInSeconds: expiresIn,
      scope: safeText(scope, 300) ?? null,
      rawTokenRetained: false,
    },
  });
}

export function recordFhirRequest(method: string, path: string, token?: string | null): void {
  const segments = path.split("/").filter(Boolean);
  const resource = /^[A-Z][A-Za-z]+$/.test(segments[0] ?? "") ? segments[0] : "system";
  const operation = segments.find((segment) => segment.startsWith("$")) ?? (segments.includes("_history") ? "history" : "resource");
  addEvent({
    kind: "fhir_request",
    title: "MCP request to FHIR",
    details: {
      method: safeText(method, 12) ?? "unknown",
      resource,
      action: operation,
      bearerAttached: Boolean(token),
      tokenFingerprint: token ? fingerprint(token) : null,
    },
  });
}

export function getInspectorEvents(): InspectorEvent[] {
  return events.map((event) => ({ ...event, details: { ...event.details } }));
}

export function clearInspectorEvents(): void {
  events.length = 0;
}