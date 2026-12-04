import { networkFailure } from "./openai-compatible-client.ts";

/**
 * Sanitized retrieval diagnostics for Astra DB, Gemini embedding and Neon.
 *
 * Gate: both the response field and the structured log are emitted only when
 * CLEARNOTICE_DIAGNOSTICS === "true" AND the deployment is positively known not to be Production:
 * Netlify CONTEXT is "branch-deploy" or "deploy-preview", or (with no CONTEXT at all) NODE_ENV is
 * "development" for local work. Any other or unknown context keeps diagnostics off.
 *
 * Only symbolic values are ever recorded: an error name, a symbolic code (e.g. ENOTFOUND, SQLSTATE
 * 42P01, a Data API errorCode), an HTTP status, and a fixed category. Raw error messages, URLs,
 * hostnames, keys, tokens, cookies, request bodies and document text are never read into a diagnostic.
 */

export type RetrievalStage =
  | "astra_configuration"
  | "gemini_embedding"
  | "astra_connection"
  | "astra_http"
  | "astra_data_api"
  | "astra_response"
  | "neon_configuration"
  | "neon_connection"
  | "neon_authentication"
  | "neon_schema"
  | "neon_query";

export type RetrievalDiagnostic = {
  source: "astra" | "neon";
  stage: RetrievalStage;
  category: string;
  errorName?: string;
  errorCode?: string;
  httpStatus?: number;
};

type Env = Record<string, string | undefined>;
const NON_PRODUCTION_CONTEXTS = new Set(["branch-deploy", "deploy-preview"]);

export function isDiagnosticsEnabled(env: Env = process.env) {
  if (env.CLEARNOTICE_DIAGNOSTICS !== "true") return false;
  const context = env.CONTEXT?.trim();
  if (context) return NON_PRODUCTION_CONTEXTS.has(context);
  return env.NODE_ENV === "development";
}

const SAFE_NAME = /^[A-Za-z][A-Za-z0-9]{0,47}$/;
const SAFE_CODE = /^[A-Z0-9_]{2,64}$/;

export function safeErrorName(error: unknown) {
  const name = error && typeof error === "object" && "name" in error ? (error as { name?: unknown }).name : undefined;
  return typeof name === "string" && SAFE_NAME.test(name) ? name : undefined;
}

export function safeCode(value: unknown) {
  return typeof value === "string" && SAFE_CODE.test(value) ? value : undefined;
}

export function safeStatus(value: unknown) {
  const status = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isInteger(status) && status >= 100 && status <= 599 ? status : undefined;
}

function compact(diagnostic: RetrievalDiagnostic): RetrievalDiagnostic {
  return Object.fromEntries(Object.entries(diagnostic).filter(([, value]) => value !== undefined)) as RetrievalDiagnostic;
}

/** Gemini embedding failure: SDK ApiError status, or a network failure code. */
export function geminiEmbeddingDiagnostic(error: unknown): RetrievalDiagnostic {
  const status = safeStatus(error && typeof error === "object" ? (error as { status?: unknown }).status : undefined);
  if (status !== undefined) {
    const category = status === 400 ? "invalid_request" : status === 401 || status === 403 ? "authentication" : status === 404 ? "model_not_found" : status === 429 ? "quota_or_rate_limit" : status >= 500 ? "provider_service_failure" : "http_error";
    return compact({ source: "astra", stage: "gemini_embedding", category, errorName: safeErrorName(error), httpStatus: status });
  }
  const failure = networkFailure(error);
  return compact({ source: "astra", stage: "gemini_embedding", category: failure.category, errorName: safeErrorName(error), errorCode: safeCode(failure.errorCode) });
}

export function astraConnectionDiagnostic(error: unknown): RetrievalDiagnostic {
  const failure = networkFailure(error);
  return compact({ source: "astra", stage: "astra_connection", category: failure.category, errorName: safeErrorName(error), errorCode: safeCode(failure.errorCode) });
}

export function astraHttpDiagnostic(status: number): RetrievalDiagnostic {
  const category = status === 401 || status === 403 ? "authentication" : status === 404 ? "endpoint_or_keyspace_not_found" : status === 429 ? "rate_limit" : status >= 500 ? "provider_service_failure" : "http_error";
  return compact({ source: "astra", stage: "astra_http", category, httpStatus: safeStatus(status) });
}

/** Data API errors arrive with HTTP 200 as { errors: [{ errorCode, message }] }; only errorCode is kept. */
export function astraDataApiErrorCode(payload: unknown) {
  if (!payload || typeof payload !== "object" || !("errors" in payload)) return undefined;
  const errors = (payload as { errors?: unknown }).errors;
  if (!Array.isArray(errors) || !errors.length) return undefined;
  const first = errors[0] && typeof errors[0] === "object" ? errors[0] as { errorCode?: unknown } : {};
  return safeCode(first.errorCode) ?? "UNKNOWN_DATA_API_ERROR";
}

const NEON_AUTH_SQLSTATES = new Set(["28P01", "28000"]);
const NEON_SCHEMA_SQLSTATES = new Set(["42P01", "42703", "42883", "3F000", "42704"]);
const SQLSTATE = /^[0-9A-Z]{5}$/;
const NEON_AUTH_MESSAGE = /password authentication failed|role "?[^"\s]*"? does not exist|no pg_hba\.conf entry|authentication failed/i;
const NEON_SCHEMA_MESSAGE = /relation "?[^"\s]*"? does not exist|column "?[^"\s]*"? does not exist/i;

/** Neon failure: missing configuration, connection, authentication, SQL schema, or another query error. */
export function neonDiagnostic(error: unknown, configured: boolean): RetrievalDiagnostic {
  if (!configured) return { source: "neon", stage: "neon_configuration", category: "not_configured" };
  const record = error && typeof error === "object" ? error as { code?: unknown; status?: unknown } : {};
  const sqlState = typeof record.code === "string" && SQLSTATE.test(record.code) ? record.code : undefined;
  const errorName = safeErrorName(error);
  if (sqlState && NEON_AUTH_SQLSTATES.has(sqlState)) return compact({ source: "neon", stage: "neon_authentication", category: "authentication", errorName, errorCode: sqlState });
  if (sqlState && NEON_SCHEMA_SQLSTATES.has(sqlState)) return compact({ source: "neon", stage: "neon_schema", category: "schema_missing_or_mismatched", errorName, errorCode: sqlState });
  if (sqlState) return compact({ source: "neon", stage: "neon_query", category: "sql_error", errorName, errorCode: sqlState });
  const httpStatus = safeStatus(record.status);
  if (httpStatus === 401 || httpStatus === 403) return compact({ source: "neon", stage: "neon_authentication", category: "authentication", errorName, httpStatus });
  // The HTTP driver (@neondatabase/serverless 1.x) reports some server errors as NeonDbError with an
  // empty code and no status (measured: a wrong password). Only the fixed category is kept, never the text.
  if (errorName === "NeonDbError" && error instanceof Error) {
    if (NEON_AUTH_MESSAGE.test(error.message)) return compact({ source: "neon", stage: "neon_authentication", category: "authentication", errorName });
    if (NEON_SCHEMA_MESSAGE.test(error.message)) return compact({ source: "neon", stage: "neon_schema", category: "schema_missing_or_mismatched", errorName });
  }
  // neon() rejects a malformed connection string synchronously with a TypeError/Error and no code.
  if (error instanceof Error && !("cause" in error && error.cause) && /connection string|database url/i.test(error.message)) {
    return compact({ source: "neon", stage: "neon_configuration", category: "invalid_connection_string", errorName });
  }
  const failure = networkFailure(error);
  return compact({ source: "neon", stage: "neon_connection", category: failure.category, errorName, errorCode: safeCode(failure.errorCode), httpStatus });
}

/** Presence only (SET/NOT SET); never values or hostnames. */
export function retrievalConfigPresence(env: Env = process.env) {
  const set = (name: string) => (env[name]?.trim() ? "SET" : "NOT SET");
  return {
    ASTRA_DB_API_ENDPOINT: set("ASTRA_DB_API_ENDPOINT"),
    ASTRA_DB_APPLICATION_TOKEN: set("ASTRA_DB_APPLICATION_TOKEN"),
    ASTRA_DB_KEYSPACE: set("ASTRA_DB_KEYSPACE"),
    ASTRA_DB_COLLECTION: set("ASTRA_DB_COLLECTION"),
    GEMINI_API_KEY: set("GEMINI_API_KEY"),
    DATABASE_URL: set("DATABASE_URL"),
  };
}

export function logRetrievalDiagnostic(requestId: string, diagnostic: RetrievalDiagnostic, env: Env = process.env) {
  if (!isDiagnosticsEnabled(env)) return;
  console.warn("[Retrieval diagnostic]", JSON.stringify({ requestId, ...diagnostic }));
}

/** Returns the body unchanged when diagnostics are off; otherwise adds a `diagnostics` field. */
export function withRetrievalDiagnostics<T extends object>(body: T, diagnostics: RetrievalDiagnostic[], env: Env = process.env): T | (T & { diagnostics: object }) {
  if (!isDiagnosticsEnabled(env)) return body;
  return { ...body, diagnostics: { context: env.CONTEXT ?? "local-development", config: retrievalConfigPresence(env), failures: diagnostics } };
}
