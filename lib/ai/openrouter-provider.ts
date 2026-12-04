import * as Sentry from "@sentry/nextjs";
import { AIProviderError, type AIErrorCategory } from "./types.ts";
import { logDiagnostic, postChatCompletion } from "./openai-compatible-client.ts";

const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
const FREE_ROUTER = "openrouter/free";
// Measured with the production analysis payload (2026-11-27): ernie returned schema-valid JSON in
// ~7-11s. particle-ai/particle-1:free was removed from OpenRouter's model list (checked 2026-12-02),
// so it is no longer a default. The openrouter/free router can pick slow reasoning models or models
// that spend the whole token budget on reasoning, so it is not a default either.
const DEFAULT_MODELS = ["baidu/ernie-5.5-flash-preview:free"];
const MAX_MODELS = 3;
export const OPENROUTER_REQUEST_TIMEOUT_MS = 45_000;

type JsonSchema = Record<string, unknown>;
export type OpenRouterJsonResult = { text: string; modelId: string; finishReason?: string };

/** Ordered free-only model list from OPENROUTER_MODEL (comma-separated) or the measured default. */
export function getOpenRouterModels() {
  const configured = process.env.OPENROUTER_MODEL?.split(",").map((item) => item.trim()).filter(Boolean) ?? [];
  const models = configured.length ? configured : DEFAULT_MODELS;
  const allFree = models.every((model) => model === FREE_ROUTER || /^[a-z0-9_.-]+\/[a-z0-9_.-]+:free$/i.test(model));
  if (!allFree || models.length > MAX_MODELS) {
    throw new AIProviderError(`OpenRouter model must be openrouter/free or up to ${MAX_MODELS} explicit :free models.`, "openrouter", "configuration", 503, undefined, undefined, "configuration");
  }
  return models;
}

export function getOpenRouterModelId() {
  return getOpenRouterModels().join(",");
}


/**
 * OpenRouter's free tier has an account-wide daily cap (50 free-model requests/day without credits,
 * observed 2026-11-27) that is separate from a single model being rate-limited upstream. Only the
 * limit source and reset time are read; the provider message is never forwarded.
 */
function dailyLimit(payload: unknown): { message: string; retryAt?: string } | undefined {
  const error = payload && typeof payload === "object" && "error" in payload ? (payload as { error?: unknown }).error : undefined;
  const metadata = error && typeof error === "object" && "metadata" in error ? (error as { metadata?: unknown }).metadata : undefined;
  if (!metadata || typeof metadata !== "object") return undefined;
  const { limit_source: limitSource, headers } = metadata as { limit_source?: unknown; headers?: Record<string, unknown> };
  if (limitSource !== "openrouter_free_tier_daily") return undefined;
  const limit = Number(headers?.["X-RateLimit-Limit"]);
  const reset = Number(headers?.["X-RateLimit-Reset"]);
  const retryAt = Number.isFinite(reset) && reset > 0 ? new Date(reset).toISOString().replace(".000Z", "Z") : undefined;
  return {
    message: `The OpenRouter free-tier daily request limit for this server${Number.isFinite(limit) && limit > 0 ? ` (${limit} requests per day)` : ""} has been reached.${retryAt ? ` It resets at ${retryAt}.` : ""}`,
    retryAt,
  };
}

/** Inlines $defs and closes every object (additionalProperties: false), as strict JSON-schema modes require. */
export function closeSchema(input: JsonSchema): JsonSchema {
  const definitions = input.$defs && typeof input.$defs === "object" ? input.$defs as Record<string, JsonSchema> : {};
  const visit = (schema: unknown, depth = 0): unknown => {
    if (!schema || typeof schema !== "object" || depth > 20) return schema;
    const value = schema as JsonSchema;
    if (typeof value.$ref === "string" && value.$ref.startsWith("#/$defs/")) {
      const definition = definitions[value.$ref.slice("#/$defs/".length)];
      return definition ? visit(definition, depth + 1) : schema;
    }
    const output: JsonSchema = { ...value };
    if (value.properties && typeof value.properties === "object") {
      output.properties = Object.fromEntries(Object.entries(value.properties as Record<string, unknown>).map(([key, child]) => [key, visit(child, depth + 1)]));
    }
    if (value.items) output.items = visit(value.items, depth + 1);
    if (value.type === "object") output.additionalProperties = false;
    delete output.$defs;
    delete output.$ref;
    return output;
  };
  return visit(input) as JsonSchema;
}

function publicProviderMessage(category: AIErrorCategory, status: number) {
  switch (category) {
    case "invalid_request_or_config": return `OpenRouter rejected the request configuration (HTTP ${status}).`;
    case "authentication_or_permission": return `OpenRouter authentication or permission failed (HTTP ${status}).`;
    case "payment_required": return "OpenRouter returned HTTP 402. ClearNotice is restricted to free models and will not purchase credits or use a paid model.";
    case "model_or_endpoint_not_found": return `The configured OpenRouter model or endpoint was not found (HTTP ${status}).`;
    case "usage_limit": return "The OpenRouter free model is temporarily rate-limited (HTTP 429). This is a short-term limit, not the daily quota; try again in a few minutes.";
    case "timeout": return "OpenRouter did not respond before its request timeout.";
    case "request_too_large": return `OpenRouter rejected the request as too large (HTTP ${status}).`;
    default: return `OpenRouter free model service failed (HTTP ${status}).`;
  }
}

const LABEL = "OpenRouter";

export async function generateOpenRouterJson(
  systemInstruction: string,
  userContent: string,
  schema: JsonSchema,
  requestId: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = OPENROUTER_REQUEST_TIMEOUT_MS,
): Promise<OpenRouterJsonResult> {
  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  const models = getOpenRouterModels();
  const modelId = models.join(",");
  if (!apiKey) throw new AIProviderError("OpenRouter is not configured on the server.", "openrouter", "configuration", 503, undefined, undefined, "configuration");
  Sentry.getIsolationScope().setTag("ai_provider", "openrouter");
  const response = await postChatCompletion({
    provider: "openrouter",
    label: LABEL,
    url: OPENROUTER_URL,
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "X-OpenRouter-Title": "ClearNotice AI" },
    body: {
      // A multi-model list uses OpenRouter's ordered fallback (e.g. when the first model is rate-limited).
      ...(models.length > 1 ? { models } : { model: models[0] }),
      messages: [
        { role: "system", content: systemInstruction },
        { role: "user", content: userContent },
      ],
      temperature: 0.1,
      // Free models are reasoning models whose reasoning tokens count against max_tokens; with default
      // effort, reasoning could use the whole budget before any JSON was written (finish_reason=length,
      // empty content). Low effort keeps reasoning short and exclude keeps it out of the response.
      // ernie-5.5-flash-preview:free lists `reasoning` among its supported parameters (checked
      // 2026-12-02; low effort: 82 reasoning tokens on a probe), and require_parameters makes
      // OpenRouter refuse a model that would ignore it instead of silently dropping it.
      reasoning: { effort: "low", exclude: true },
      max_tokens: 12_000,
      provider: { require_parameters: true },
      response_format: { type: "json_schema", json_schema: { name: "clearnotice_analysis", strict: true, schema: closeSchema(schema) } },
    },
    requestId,
    modelId,
    fetchImpl,
    timeoutMs,
    publicMessage: publicProviderMessage,
    // OpenRouter sends HTTP 200 headers immediately and keeps the connection open while a model reasons,
    // so a timeout while reading the body means the model was still generating.
    bodyTimeoutMessage: (seconds) => `OpenRouter accepted the request, but the free model did not finish within ${seconds} seconds. Free reasoning models can be slow or queued; please retry.`,
    onHttpError: (status, payload, startedAt) => {
      const daily = status === 429 ? dailyLimit(payload) : undefined;
      if (!daily) return undefined;
      logDiagnostic(LABEL, { requestId, modelId, durationMs: Math.round(performance.now() - startedAt), providerStatus: 429, category: "quota_exhausted", errorStage: "http", errorCode: "FREE_TIER_DAILY_LIMIT" });
      const error = new AIProviderError(daily.message, "openrouter", "quota_exhausted", 429, 429, "FREE_TIER_DAILY_LIMIT", "http");
      error.retryAt = daily.retryAt;
      return error;
    },
  });
  const { text, finishReason, details, providerStatus, startedAt } = response;
  const durationMs = () => Math.round(performance.now() - startedAt);
  const actualModel = response.responseModel ?? models[0];
  const confirmedFree = models.includes(actualModel) || (models.includes(FREE_ROUTER) && actualModel.endsWith(":free"));
  if (!confirmedFree) {
    logDiagnostic(LABEL, { requestId, modelId: actualModel, durationMs: durationMs(), providerStatus, category: "invalid_response", errorStage: "response", ...details });
    throw new AIProviderError("OpenRouter returned a model that cannot be confirmed as a free model; the response was rejected.", "openrouter", "invalid_response", 502, providerStatus, undefined, "response");
  }
  if (!text) {
    logDiagnostic(LABEL, { requestId, modelId: actualModel, durationMs: durationMs(), providerStatus, category: "invalid_response", errorStage: "response", ...details });
    const message = finishReason === "length"
      ? `The free model ${actualModel} used its whole output budget (mostly on reasoning) before writing the analysis. Please retry.`
      : "OpenRouter returned no analysis content.";
    throw new AIProviderError(message, "openrouter", "invalid_response", 502, providerStatus, undefined, "response");
  }
  logDiagnostic(LABEL, { requestId, modelId: actualModel, durationMs: durationMs(), providerStatus, category: "provider_success", ...details });
  return { text, modelId: actualModel, finishReason };
}

export type OpenRouterChatResult = {
  text: string;
  modelId: string;
  durationMs: number;
};

export async function generateOpenRouterChat(
  systemInstruction: string,
  userContent: string,
  requestId: string,
  timeoutMs = OPENROUTER_REQUEST_TIMEOUT_MS,
): Promise<OpenRouterChatResult> {
  const startedAt = performance.now();
  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  const models = getOpenRouterModels();

  if (!apiKey) {
    throw new AIProviderError(
      "OpenRouter is not configured on the server.",
      "openrouter",
      "configuration",
      503,
      undefined,
      undefined,
      "configuration",
    );
  }

  Sentry.getIsolationScope().setTag("ai_provider", "openrouter");

  const response = await postChatCompletion({
    provider: "openrouter",
    label: LABEL,
    url: OPENROUTER_URL,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "X-OpenRouter-Title": "ClearNotice AI",
    },
    body: {
      ...(models.length > 1 ? { models } : { model: models[0] }),
      messages: [
        { role: "system", content: systemInstruction },
        { role: "user", content: userContent },
      ],
      temperature: 0.2,
      max_tokens: 4000,
    },
    requestId,
    modelId: models.join(","),
    fetchImpl: fetch,
    timeoutMs,
    publicMessage: publicProviderMessage,
    bodyTimeoutMessage: (seconds) =>
      `OpenRouter did not finish generating within ${seconds} seconds.`,
    onHttpError: (status, payload, requestStartedAt) => {
      const daily = status === 429 ? dailyLimit(payload) : undefined;

      if (!daily) return undefined;

      logDiagnostic(LABEL, {
        requestId,
        modelId: models.join(","),
        durationMs: Math.round(performance.now() - requestStartedAt),
        providerStatus: 429,
        category: "quota_exhausted",
        errorStage: "http",
        errorCode: "FREE_TIER_DAILY_LIMIT",
      });

      const error = new AIProviderError(
        daily.message,
        "openrouter",
        "quota_exhausted",
        429,
        429,
        "FREE_TIER_DAILY_LIMIT",
        "http",
      );

      error.retryAt = daily.retryAt;
      return error;
    },
  });

  const actualModel = response.responseModel ?? models[0];
  const confirmedFree =
    models.includes(actualModel) ||
    (models.includes(FREE_ROUTER) && actualModel.endsWith(":free"));

  if (!confirmedFree) {
    throw new AIProviderError(
      "OpenRouter returned a model that cannot be confirmed as free.",
      "openrouter",
      "invalid_response",
      502,
      response.providerStatus,
      undefined,
      "response",
    );
  }

  if (!response.text?.trim()) {
    throw new AIProviderError(
      "OpenRouter returned an empty chat response.",
      "openrouter",
      "invalid_response",
      502,
      response.providerStatus,
      undefined,
      "response",
    );
  }

  logDiagnostic(LABEL, {
    requestId,
    modelId: actualModel,
    durationMs: Math.round(performance.now() - startedAt),
    providerStatus: response.providerStatus,
    category: "provider_success",
  });

  return {
    text: response.text.trim(),
    modelId: actualModel,
    durationMs: Math.round(performance.now() - startedAt),
  };
}
