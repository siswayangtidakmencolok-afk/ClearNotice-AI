import { ThinkingLevel } from "@google/genai";
import * as Sentry from "@sentry/nextjs";
import { geminiAnalysisJsonSchema, geminiAnalysisSchema, type GeminiAnalysis } from "@/lib/analysis-schema";
import { parseJsonText, validateJsonSchema } from "./ai/response-validation";
import { EXTENDED_FIELD_RULES, QUOTE_RULE } from "./ai/analysis-instructions";
import { geminiErrorDiagnostics, type GeminiErrorDiagnostics } from "./ai/gemini-error-diagnostics";
import { createGeminiClient, geminiBackend } from "./ai/gemini-client";

const DEFAULT_MODEL = "gemini-3.8-flash";
const REQUEST_TIMEOUT_MS = 35_000;
export function getGeminiModelId() {
  return process.env.GEMINI_MODEL?.trim() || DEFAULT_MODEL;
}
type FailureCategory =
  | "configuration"
  | "invalid_request_or_config"
  | "request_too_large"
  | "authentication_or_permission"
  | "model_or_endpoint_not_found"
  | "usage_limit"
  | "quota_exhausted"
  | "provider_service_failure"
  | "network"
  | "timeout"
  | "invalid_json"
  | "json_validation";

export class GeminiServiceError extends Error {
  /** ISO time after which Google says a retry can succeed (from RetryInfo.retryDelay). */
  retryAt?: string;

  constructor(
    message: string,
    public readonly status: number,
    public readonly category: FailureCategory,
    public readonly providerStatus?: number,
    public readonly providerCode?: string,
    public readonly durationMs?: number,
  ) {
    super(message);
    this.name = "GeminiServiceError";
  }
}

function providerStatus(error: unknown) {
  if (!error || typeof error !== "object") return undefined;
  const candidate = "status" in error ? error.status : "statusCode" in error ? error.statusCode : undefined;
  return typeof candidate === "number" ? candidate : undefined;
}

function safeProviderCode(error: unknown): string | undefined {
  const allowedCode = (value: unknown) =>
    typeof value === "string" && /^[A-Z][A-Z0-9_]{1,63}$/.test(value) ? value : undefined;
  if (!error || typeof error !== "object") return undefined;

  if ("error" in error && error.error && typeof error.error === "object") {
    const payload = error.error as Record<string, unknown>;
    const nested = payload.error && typeof payload.error === "object"
      ? payload.error as Record<string, unknown>
      : payload;
    const code = allowedCode(nested.status) ?? allowedCode(nested.reason);
    if (code) return code;
  }

  // The SDK serializes the Google error body into ApiError.message. Only parse
  // its symbolic status; never log or return the raw provider body/message.
  if (error instanceof Error) {
    try {
      const parsed: unknown = JSON.parse(error.message);
      if (parsed && typeof parsed === "object" && "error" in parsed && parsed.error && typeof parsed.error === "object") {
        const payload = parsed.error as Record<string, unknown>;
        return allowedCode(payload.status) ?? allowedCode(payload.reason);
      }
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * Reads only symbolic quota fields from a Google error body: the violated quota IDs and the
 * RetryInfo delay. A free-tier "PerDay" quota means further requests today will be refused.
 */
export function geminiQuotaDetails(error: unknown, now = Date.now()): { daily: boolean; retryAt?: string } {
  if (!(error instanceof Error)) return { daily: false };
  try {
    const parsed = JSON.parse(error.message) as { error?: { details?: Array<{ violations?: Array<{ quotaId?: unknown }>; retryDelay?: unknown }> } };
    const details = Array.isArray(parsed?.error?.details) ? parsed.error.details : [];
    const quotaIds = details.flatMap((detail) => Array.isArray(detail.violations) ? detail.violations.map((violation) => violation.quotaId) : [])
      .filter((id): id is string => typeof id === "string");
    const delay = details.map((detail) => detail.retryDelay).find((value): value is string => typeof value === "string" && /^\d+(\.\d+)?s$/.test(value));
    const retryAt = delay ? new Date(now + Math.ceil(parseFloat(delay)) * 1000).toISOString() : undefined;
    return { daily: quotaIds.some((id) => /PerDay/i.test(id)), retryAt };
  } catch {
    return { daily: false };
  }
}

function hasErrorName(error: unknown, names: string[], depth = 0): boolean {
  if (!error || typeof error !== "object" || depth > 3) return false;
  if ("name" in error && typeof error.name === "string" && names.includes(error.name)) return true;
  return "cause" in error ? hasErrorName(error.cause, names, depth + 1) : false;
}

function logGeminiDiagnostic(values: {
  requestId: string;
  modelId: string;
  /** "vertex" (Vertex AI, ADC) or "api-key" (Gemini Developer API). */
  backend?: string;
  durationMs?: number;
  httpStatus?: number;
  providerCode?: string;
  errorType?: string;
  category: string;
  /** Request sizes (counts only, never content), logged with failures. */
  inputChars?: number;
  systemInstructionChars?: number;
  schemaChars?: number;
} & GeminiErrorDiagnostics) {
  console.info("[Gemini diagnostic]", JSON.stringify(values));
}

function providerCategory(status: number | undefined, error: unknown): FailureCategory {
  if (hasErrorName(error, ["TimeoutError", "AbortError", "APIConnectionTimeoutError", "APIUserAbortError"])) return "timeout";
  if (status === 400) return "invalid_request_or_config";
  if (status === 401 || status === 403) return "authentication_or_permission";
  if (status === 404) return "model_or_endpoint_not_found";
  if (status === 413) return "request_too_large";
  if (status === 429) return "usage_limit";
  if (status === 504) return "timeout";
  if (status !== undefined && status >= 500) return "provider_service_failure";
  if (error instanceof TypeError || hasErrorName(error, ["APIConnectionError"])) return "network";
  return "provider_service_failure";
}

function publicProviderMessage(category: FailureCategory, status?: number, timeoutMs = REQUEST_TIMEOUT_MS) {
  switch (category) {
    case "invalid_request_or_config": return "Gemini rejected the request configuration (HTTP 400).";
    case "authentication_or_permission": return `Gemini authentication or permission failed (HTTP ${status}). Check server credentials and API access.`;
    case "model_or_endpoint_not_found": return `Gemini could not find the configured model or endpoint (HTTP ${status}).`;
    case "request_too_large": return "Gemini rejected the request as too large (HTTP 413).";
    case "usage_limit": return "Gemini is temporarily rate-limited (HTTP 429). Please try again in a few minutes.";
    case "quota_exhausted": return "The Gemini free-tier daily request quota for this server has been used up (HTTP 429).";
    case "provider_service_failure": return `Gemini service returned an error${status ? ` (HTTP ${status})` : ""}. Please try again later.`;
    case "network": return "Could not connect to the Gemini service. Check server network access.";
    case "timeout": return `Gemini did not respond within ${Math.round(timeoutMs / 1000)} seconds (the service may be overloaded). Please try again later.`;
    default: return "Gemini could not complete the analysis. Please try again.";
  }
}

const SYSTEM_INSTRUCTION = [
  "Analyze the supplied public notice for a reader who needs to act on it.",
  "Return only the requested JSON structure. Do not invent facts, dates, eligibility rules, fees, or actions.",
  QUOTE_RULE,
  "For overview.organizer and overview.location, provide a concise detail and one exact source excerpt when stated. If not stated, use detail 'Not stated in the source.' and an empty sourceQuote.",
  "Use 'Not stated in the source.' for an unavailable audience or other requested detail; never infer an organizer, participant group, fee, location, or action.",
  "Keep descriptions concise, distinguish explicit statements from interpretations, and use the notice's language for originalWording.",
  EXTENDED_FIELD_RULES,
].join(" ");
/** The response schema without its keyword `key`, at every level (properties and $defs included). */
function withoutKeyword(node: unknown, key: string): unknown {
  if (Array.isArray(node)) return node.map((item) => withoutKeyword(item, key));
  if (!node || typeof node !== "object") return node;
  return Object.fromEntries(Object.entries(node as Record<string, unknown>)
    .filter(([name]) => name !== key)
    .map(([name, value]) => [name, name === "properties" || name === "$defs"
      ? Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([field, child]) => [field, withoutKeyword(child, key)]))
      : withoutKeyword(value, key)]));
}
/**
 * The schema sent to Gemini: the analysis schema without its `maxItems` limits. With all 14 limits, Gemini
 * rejects the request with HTTP 400 ("The specified schema produces a constraint that has too many states
 * for serving" on the Gemini API, "Request contains an invalid argument" on Vertex AI); measured 2026-12-05
 * with gemini-3.5-flash-lite: every part of the schema and the whole schema without maxItems are accepted.
 * The limits still apply: every response is validated against geminiAnalysisSchema (same item limits)
 * before it is used.
 */
export const GEMINI_RESPONSE_SCHEMA = withoutKeyword(geminiAnalysisJsonSchema, "maxItems") as Record<string, unknown>;
const SCHEMA_CHARS = JSON.stringify(GEMINI_RESPONSE_SCHEMA).length;

export async function analyzeWithGemini(source: string, requestId: string, timeoutMs = REQUEST_TIMEOUT_MS): Promise<GeminiAnalysis> {
  // Gemini Developer API (GEMINI_API_KEY) or Vertex AI (ADC); see lib/ai/gemini-client.ts.
  const client = createGeminiClient();
  const backend = geminiBackend()?.kind;
  if (!client) {
    logGeminiDiagnostic({ requestId, modelId: process.env.GEMINI_MODEL?.trim() || DEFAULT_MODEL, category: "configuration" });
    throw new GeminiServiceError("Gemini is not configured on the server.", 503, "configuration");
  }

  const model = getGeminiModelId();
  let response;
  const requestStartedAt = performance.now();

  try {
    response = await Sentry.startSpan(
      { name: "Gemini generateContent", op: "gen_ai.request" },
      () => client.models.generateContent({
        model,
        contents: source,
        config: {
          systemInstruction: SYSTEM_INSTRUCTION,
          responseMimeType: "application/json",
          responseJsonSchema: GEMINI_RESPONSE_SCHEMA,
          temperature: 0.1,
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          abortSignal: AbortSignal.timeout(timeoutMs),
          httpOptions: { timeout: timeoutMs, retryOptions: { attempts: 1 } },
        },
      }),
    );
  } catch (error) {
    const httpStatus = providerStatus(error);
    const quota = httpStatus === 429 ? geminiQuotaDetails(error) : { daily: false };
    const category: FailureCategory = quota.daily ? "quota_exhausted" : providerCategory(httpStatus, error);
    const code = safeProviderCode(error);
    // HTTP 400: Google's own (sanitised) error text and field violations, plus request sizes, so the cause
    // can be read from the server log. Never the prompt, document, key or headers; not sent to the browser.
    logGeminiDiagnostic({
      requestId, modelId: model, backend, durationMs: Math.round(performance.now() - requestStartedAt), httpStatus, providerCode: code, errorType: error instanceof Error ? error.name : undefined, category,
      inputChars: source.length, systemInstructionChars: SYSTEM_INSTRUCTION.length, schemaChars: SCHEMA_CHARS,
      // The document and the prompt are passed only so that any echo of them is removed from the message.
      ...(httpStatus === 400 ? geminiErrorDiagnostics(error, [source, SYSTEM_INSTRUCTION]) : {}),
    });
    const apiStatus = category === "invalid_request_or_config" ? 400
      : category === "usage_limit" || category === "quota_exhausted" ? 429
        : category === "authentication_or_permission" && httpStatus ? httpStatus
          : category === "provider_service_failure" && httpStatus === 503 ? 503
            : category === "timeout" ? 504
              : category === "network" ? 503
          : category === "configuration" ? 503
            : 502;
    const serviceError = new GeminiServiceError(publicProviderMessage(category, httpStatus, timeoutMs), apiStatus, category, httpStatus, code, Math.round(performance.now() - requestStartedAt));
    serviceError.retryAt = quota.retryAt;
    throw serviceError;
  }

  logGeminiDiagnostic({ requestId, modelId: model, backend, durationMs: Math.round(performance.now() - requestStartedAt), httpStatus: 200, category: "provider_success" });
  const responseText = response.text;
  if (!responseText) {
    logGeminiDiagnostic({ requestId, modelId: model, durationMs: Math.round(performance.now() - requestStartedAt), httpStatus: 200, category: "invalid_json" });
    throw new GeminiServiceError("Gemini returned no analysis content. Please try again.", 502, "invalid_json", 200);
  }

  const validationStartedAt = performance.now();
  return Sentry.startSpan(
    { name: "AI response validation", op: "ai.validation" },
    () => {
      const parsed = parseJsonText(responseText);
      if (!parsed.success) {
        logGeminiDiagnostic({ requestId, modelId: model, durationMs: Math.round(performance.now() - validationStartedAt), httpStatus: 200, category: "invalid_json" });
        throw new GeminiServiceError("Gemini returned unreadable JSON. Please try again.", 502, "invalid_json", 200);
      }
      const validated = validateJsonSchema(parsed.data, geminiAnalysisSchema);
      if (!validated.success) {
        logGeminiDiagnostic({ requestId, modelId: model, durationMs: Math.round(performance.now() - validationStartedAt), httpStatus: 200, category: "json_validation" });
        throw new GeminiServiceError("Gemini returned an analysis that did not match the expected structure.", 502, "json_validation", 200);
      }
      logGeminiDiagnostic({ requestId, modelId: model, durationMs: Math.round(performance.now() - validationStartedAt), httpStatus: 200, category: "json_validation_success" });
      return validated.data;
    },
  );
}
