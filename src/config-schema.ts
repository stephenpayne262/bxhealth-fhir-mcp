import { z } from "zod";
import { patternProblem, type ClientPolicy } from "./oauth/client-policy.js";

/**
 * Pure parsing and validation of the environment into a typed config.
 * Kept free of side effects (no .env loading, no process.env access) so the
 * startup rules can be tested directly; config.ts applies it to process.env.
 */

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

// Asymmetric algorithms only. `none` and HS* are never accepted: with a
// remote JWKS, HS* would let anyone holding the public key forge tokens.
const ALLOWED_ALGORITHMS = ["RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512", "EdDSA"] as const;

const positiveInt = (fallback: number) => z.coerce.number().int().positive().default(fallback);
const optionalString = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? v : undefined));
const list = (separator: RegExp) =>
  z
    .string()
    .optional()
    .transform((v) => (v ?? "").split(separator).map((s) => s.trim()).filter(Boolean));
const bool = (fallback: boolean) =>
  z
    .enum(["true", "false"])
    .optional()
    .transform((v) => (v === undefined ? fallback : v === "true"));

/** An absolute URL that must be https unless it points at this machine. */
function secureUrl(name: string) {
  return z.string().trim().superRefine((value, ctx) => {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${name} must be an absolute URL` });
      return;
    }
    if (url.hash) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${name} must not contain a #fragment` });
    }
    if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname))) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `${name} must use https (http is allowed only for localhost)`,
      });
    }
  });
}

const EnvSchema = z
  .object({
    MCP_TRANSPORT: z.enum(["stdio", "http"]).default("stdio"),
    MCP_LOG_LEVEL: z.enum(["info", "debug"]).default("info"),
    PORT: positiveInt(3000),
    HOST: z.string().default("0.0.0.0"),
    MCP_SESSION_IDLE_MINUTES: positiveInt(30),
    MCP_MAX_SESSIONS: positiveInt(100),
    MCP_READ_ONLY: bool(true),
    MCP_ALLOWED_ORIGINS: list(/,/),

    MCP_PUBLIC_URL: secureUrl("MCP_PUBLIC_URL").optional(),
    MCP_CIMD_BASE_URL: secureUrl("MCP_CIMD_BASE_URL").optional(),
    OAUTH_ISSUER: secureUrl("OAUTH_ISSUER").optional(),
    OAUTH_AUDIENCE: optionalString,
    OAUTH_REQUIRED_SCOPES: z
      .string()
      .default("fhir-mcp:read")
      .transform((v) => v.split(/\s+/).filter(Boolean)),
    OAUTH_JWKS_URI: secureUrl("OAUTH_JWKS_URI").optional(),
    OAUTH_ALGORITHMS: z
      .string()
      .default("RS256,ES256")
      .transform((v) => v.split(",").map((s) => s.trim()).filter(Boolean))
      .pipe(z.array(z.enum(ALLOWED_ALGORITHMS)).min(1)),
    OAUTH_CLOCK_SKEW_SECONDS: z.coerce.number().int().min(0).max(300).default(30),
    OAUTH_CLIENT_MODE: z.enum(["public", "cimd"]).default("public"),
    OAUTH_ALLOWED_CLIENT_IDS: list(/,/),
    OAUTH_CIMD_CLIENT_ID_PATTERNS: list(/,/),
    MCP_PATIENT_SCOPED: bool(true),
    MCP_ADMIN: optionalString,
    MCP_ADMIN_PASSWORD: z.string().optional().transform((v) => (v ? v : undefined)),
    MCP_ADMIN_OIDC_CLIENT_SECRET: z.string().optional().transform((v) => (v ? v : undefined)),
    MCP_ADMIN_OIDC_ALLOWED_SUBJECTS: list(/,/),
    MCP_ADMIN_OIDC_TOKEN_AUTH_METHOD: z.enum(["client_secret_basic", "client_secret_post"]).default("client_secret_basic"),
    MCP_DATA_DIR: optionalString,
    OAUTH_PATIENT_CLAIM: z.string().trim().min(1).default("patient"),

    FHIR_BASE_URL: z.string().trim().url(),
    FHIR_AUTH: z.enum(["none", "client_credentials"]).default("none"),
    FHIR_TOKEN_URL: secureUrl("FHIR_TOKEN_URL").optional(),
    FHIR_CLIENT_ID: optionalString,
    FHIR_CLIENT_SECRET: optionalString,
    FHIR_SCOPE: optionalString,
    FHIR_TOKEN_AUTH_METHOD: z.enum(["client_secret_basic", "client_secret_post"]).default("client_secret_basic"),
    // Replaced by the FHIR_* names above; rejected so an old .env fails loudly.
    PINGONE_ENV_ID: optionalString,
    PINGONE_CLIENT_ID: optionalString,
    PINGONE_CLIENT_SECRET: optionalString,
  })
  .superRefine((env, ctx) => {
    // Fail closed: there is deliberately no switch that runs HTTP without auth.
    if (env.MCP_TRANSPORT === "http") {
      for (const name of ["MCP_PUBLIC_URL", "OAUTH_ISSUER"] as const) {
        if (!env[name]) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [name],
            message: `${name} is required when MCP_TRANSPORT=http (the HTTP transport always requires OAuth)`,
          });
        }
      }
      checkClientMode(env, ctx);
      if (env.MCP_PATIENT_SCOPED && !env.MCP_READ_ONLY) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["MCP_READ_ONLY"],
          message: "must be true when MCP_PATIENT_SCOPED=true (write tools are not patient-scoped)",
        });
      }
    }
    if (Boolean(env.MCP_ADMIN) !== Boolean(env.MCP_ADMIN_PASSWORD)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["MCP_ADMIN"],
        message: "MCP_ADMIN and MCP_ADMIN_PASSWORD must be set together",
      });
    }
    if (env.MCP_ADMIN_PASSWORD && env.MCP_ADMIN_PASSWORD.length < 12) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["MCP_ADMIN_PASSWORD"],
        message: "must be at least 12 characters",
      });
    }
    const adminOidcConfigured = Boolean(env.MCP_ADMIN_OIDC_CLIENT_SECRET || env.MCP_ADMIN_OIDC_ALLOWED_SUBJECTS.length);
    if (adminOidcConfigured) {
      if (!env.MCP_ADMIN_OIDC_CLIENT_SECRET) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["MCP_ADMIN_OIDC_CLIENT_SECRET"],
          message: "is required when MCP_ADMIN_OIDC_ALLOWED_SUBJECTS is configured",
        });
      }
      if (!env.MCP_ADMIN_OIDC_ALLOWED_SUBJECTS.length) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["MCP_ADMIN_OIDC_ALLOWED_SUBJECTS"],
          message: "must contain at least one allowed OIDC subject when admin OIDC is configured",
        });
      }
      if (env.MCP_TRANSPORT !== "http" || !env.OAUTH_ISSUER) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["MCP_ADMIN_OIDC_CLIENT_SECRET"],
          message: "requires MCP_TRANSPORT=http and OAUTH_ISSUER",
        });
      }
    }
    for (const name of ["PINGONE_ENV_ID", "PINGONE_CLIENT_ID", "PINGONE_CLIENT_SECRET"] as const) {
      if (env[name]) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [name],
          message: "is no longer read; use FHIR_TOKEN_URL, FHIR_CLIENT_ID and FHIR_CLIENT_SECRET",
        });
      }
    }
    if (env.FHIR_AUTH === "client_credentials") {
      for (const name of ["FHIR_TOKEN_URL", "FHIR_CLIENT_ID", "FHIR_CLIENT_SECRET"] as const) {
        if (!env[name]) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [name],
            message: `${name} is required when FHIR_AUTH=client_credentials`,
          });
        }
      }
    }
  });

/**
 * Each client mode has its own variable, and setting the other mode's is an
 * error, so a half-switched .env fails at startup instead of silently
 * accepting the wrong clients.
 */
function checkClientMode(
  env: { OAUTH_CLIENT_MODE: "public" | "cimd"; OAUTH_ALLOWED_CLIENT_IDS: string[]; OAUTH_CIMD_CLIENT_ID_PATTERNS: string[] },
  ctx: z.RefinementCtx
): void {
  const issue = (path: string, message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
  if (env.OAUTH_CLIENT_MODE === "public") {
    if (env.OAUTH_CIMD_CLIENT_ID_PATTERNS.length > 0) {
      issue("OAUTH_CIMD_CLIENT_ID_PATTERNS", "is only used when OAUTH_CLIENT_MODE=cimd");
    }
    for (const id of env.OAUTH_ALLOWED_CLIENT_IDS) {
      if (/^https?:\/\//i.test(id)) {
        issue("OAUTH_ALLOWED_CLIENT_IDS", `"${id}" is a URL; metadata document client IDs need OAUTH_CLIENT_MODE=cimd`);
      }
    }
    return;
  }
  if (env.OAUTH_ALLOWED_CLIENT_IDS.length > 0) {
    issue("OAUTH_ALLOWED_CLIENT_IDS", "is only used when OAUTH_CLIENT_MODE=public");
  }
  if (env.OAUTH_CIMD_CLIENT_ID_PATTERNS.length === 0) {
    issue("OAUTH_CIMD_CLIENT_ID_PATTERNS", "is required when OAUTH_CLIENT_MODE=cimd");
  }
  for (const pattern of env.OAUTH_CIMD_CLIENT_ID_PATTERNS) {
    const problem = patternProblem(pattern);
    if (problem) issue("OAUTH_CIMD_CLIENT_ID_PATTERNS", `"${pattern}" ${problem}`);
  }
}

export interface OAuthConfig {
  /** Exact `iss` value tokens must carry, e.g. AIC's `https://<tenant>:443/am/oauth2/realms/root/realms/alpha`. */
  issuer: string;
  /** Value that must appear in the token's `aud`. Defaults to the public MCP URL. */
  audience: string;
  requiredScopes: string[];
  /** Overrides the jwks_uri from the issuer's discovery document. */
  jwksUri?: string;
  algorithms: string[];
  clockSkewSeconds: number;
  /** Which clients' tokens are accepted (OAUTH_CLIENT_MODE). */
  clientPolicy: ClientPolicy;
  /**
   * Set when MCP_PATIENT_SCOPED=true: the claim holding the caller's FHIR
   * Patient id. Tokens without it are refused, and every tool call is limited
   * to that patient's data (patient-scope.ts).
   */
  patientClaim?: string;
}

export type FhirAuthConfig =
  | { mode: "none" }
  | {
      mode: "client_credentials";
      tokenUrl: string;
      clientId: string;
      clientSecret: string;
      /** Space-separated scopes to request; omitted from the request when unset. */
      scope?: string;
      authMethod: "client_secret_basic" | "client_secret_post";
    };

export interface Config {
  logLevel: "info" | "debug";
  server: {
    transport: "stdio" | "http";
    port: number;
    host: string;
    sessionIdleMinutes: number;
    maxSessions: number;
    /** Canonical URL clients use to reach /mcp; the OAuth resource identifier. */
    publicUrl?: string;
    /** Public directory containing CIMD documents; defaults to /cimd/ under publicUrl. */
    cimdBaseUrl?: string;
    allowedOrigins: string[];
  };
  tools: { readOnly: boolean };
  /** Admin console login; absent means the console is disabled. */
  admin?: {
    username?: string;
    password?: string;
    oidc?: {
      issuer: string;
      clientId: string;
      clientSecret: string;
      tokenAuthMethod: "client_secret_basic" | "client_secret_post";
      allowedSubjects: string[];
    };
  };
  /** Where admin overrides are persisted. */
  dataDir?: string;
  /** Present whenever the HTTP transport is selected; null for stdio. */
  oauth: OAuthConfig | null;
  fhir: { baseUrl: string; version: "R4"; auth: FhirAuthConfig };
}

/**
 * Parses .env contents the way Docker Compose's `env_file` does, so a file
 * means the same under `npm start` and `docker compose`: `#` lines and blank
 * lines are skipped; a quoted value runs to its closing quote; in an unquoted
 * value, whitespace then `#` starts a comment.
 */
export function parseDotEnv(contents: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of contents.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const separator = trimmed.indexOf("=");
    if (separator === -1) continue;

    const key = trimmed.slice(0, separator).trim();
    const raw = trimmed.slice(separator + 1).trim();
    const quote = raw[0];
    const end = quote === '"' || quote === "'" ? raw.indexOf(quote, 1) : -1;
    result[key] = end > 0 ? raw.slice(1, end) : raw.replace(/\s+#.*$/, "");
  }
  return result;
}

export function parseConfig(env: Record<string, string | undefined>): Config {
  const result = EnvSchema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `  - ${issue.path.join(".") || "config"}: ${issue.message}`)
      .join("\n");
    throw new Error(
      `Invalid configuration:\n${problems}\nCopy .env.example to .env and fill in the values.`
    );
  }
  const e = result.data;
  const cimdBaseUrl = e.MCP_CIMD_BASE_URL
    ? new URL(e.MCP_CIMD_BASE_URL.endsWith("/") ? e.MCP_CIMD_BASE_URL : `${e.MCP_CIMD_BASE_URL}/`).href
    : e.MCP_PUBLIC_URL ? new URL("/cimd/", e.MCP_PUBLIC_URL).href : undefined;

  const oauth: OAuthConfig | null =
    e.MCP_TRANSPORT === "http"
      ? {
          issuer: e.OAUTH_ISSUER!,
          audience: e.OAUTH_AUDIENCE ?? e.MCP_PUBLIC_URL!,
          requiredScopes: e.OAUTH_REQUIRED_SCOPES,
          jwksUri: e.OAUTH_JWKS_URI,
          algorithms: e.OAUTH_ALGORITHMS,
          clockSkewSeconds: e.OAUTH_CLOCK_SKEW_SECONDS,
          clientPolicy:
            e.OAUTH_CLIENT_MODE === "cimd"
              ? { mode: "cimd", patterns: e.OAUTH_CIMD_CLIENT_ID_PATTERNS }
              : { mode: "public", allowedClientIds: e.OAUTH_ALLOWED_CLIENT_IDS },
          patientClaim: e.MCP_PATIENT_SCOPED ? e.OAUTH_PATIENT_CLAIM : undefined,
        }
      : null;

  const fhirAuth: FhirAuthConfig =
    e.FHIR_AUTH === "client_credentials"
      ? {
          mode: "client_credentials",
          tokenUrl: e.FHIR_TOKEN_URL!,
          clientId: e.FHIR_CLIENT_ID!,
          clientSecret: e.FHIR_CLIENT_SECRET!,
          scope: e.FHIR_SCOPE,
          authMethod: e.FHIR_TOKEN_AUTH_METHOD,
        }
      : { mode: "none" };

  return {
    logLevel: e.MCP_LOG_LEVEL,
    server: {
      transport: e.MCP_TRANSPORT,
      port: e.PORT,
      host: e.HOST,
      sessionIdleMinutes: e.MCP_SESSION_IDLE_MINUTES,
      maxSessions: e.MCP_MAX_SESSIONS,
      publicUrl: e.MCP_PUBLIC_URL,
      cimdBaseUrl,
      allowedOrigins: e.MCP_ALLOWED_ORIGINS,
    },
    tools: { readOnly: e.MCP_READ_ONLY },
    admin:
      e.MCP_ADMIN && e.MCP_ADMIN_PASSWORD
        ? {
            username: e.MCP_ADMIN,
            password: e.MCP_ADMIN_PASSWORD,
            ...(e.MCP_ADMIN_OIDC_CLIENT_SECRET
              ? {
                  oidc: {
                    issuer: e.OAUTH_ISSUER!,
                    clientId: "mcpadmin",
                    clientSecret: e.MCP_ADMIN_OIDC_CLIENT_SECRET,
                    tokenAuthMethod: e.MCP_ADMIN_OIDC_TOKEN_AUTH_METHOD,
                    allowedSubjects: e.MCP_ADMIN_OIDC_ALLOWED_SUBJECTS,
                  },
                }
              : {}),
          }
        : e.MCP_ADMIN_OIDC_CLIENT_SECRET
          ? {
              oidc: {
                issuer: e.OAUTH_ISSUER!,
                clientId: "mcpadmin",
                clientSecret: e.MCP_ADMIN_OIDC_CLIENT_SECRET,
                tokenAuthMethod: e.MCP_ADMIN_OIDC_TOKEN_AUTH_METHOD,
                allowedSubjects: e.MCP_ADMIN_OIDC_ALLOWED_SUBJECTS,
              },
            }
          : undefined,
    dataDir: e.MCP_DATA_DIR,
    oauth,
    fhir: { baseUrl: e.FHIR_BASE_URL, version: "R4", auth: fhirAuth },
  };
}
