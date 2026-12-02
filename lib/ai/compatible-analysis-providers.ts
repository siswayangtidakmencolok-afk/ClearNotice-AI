import { geminiAnalysisJsonSchema, geminiAnalysisSchema, type GeminiAnalysis } from "@/lib/analysis-schema";
import { AIProviderError, type AIErrorCategory } from "./types";
import { postChatCompletion } from "./openai-compatible-client";
import { closeSchema } from "./openrouter-provider";
import { parseJsonText, validateJsonSchema } from "./response-validation";
import { ANALYSIS_INSTRUCTIONS } from "./analysis-instructions";

/**
 * Announcement analysis through OpenAI-compatible providers (Groq, Cloudflare Workers AI), using the
 * shared HTTP layer in openai-compatible-client.ts. Every result is parsed and validated against the
 * same schema as Gemini/OpenRouter; empty, malformed, truncated or schema-invalid output is a provider
 * failure, never a result. Reasoning text is never requested or returned.
 *
 * Verified 2026-12-02 against the account's live model lists and the full analysis schema:
 *  - Groq openai/gpt-oss-20b (reasoning_effort "low", include_reasoning false): with strict json_schema,
 *    Groq rejected its own generation for the full schema every time (400 json_validate_failed, also
 *    without maxItems), so Groq uses strict:false — the schema still guides the model and ClearNotice's
 *    own validation decides (1 of 2 non-strict probes was schema-valid; the other fails over).
 *  - Cloudflare @cf/mistralai/mistral-small-3.1-24b-instruct (strict json_schema): complete analysis in
 *    ~22 s, every source quote verbatim. @cf/meta/llama-3.3-70b-instruct-fp8-fast was schema-valid but
 *    left eligibility and requirements empty. @cf/openai/gpt-oss-20b returned no JSON content, and
 *    @cf/meta/llama-3.2-3b-instruct is no longer listed; neither is used.
 */

export type CompatibleProviderId = "groq" | "cloudflare";

export type CompatibleProviderConfig = {
  provider: CompatibleProviderId;
  label: string;
  url: string;
  apiKey: string;
  model: string;
  /** Provider-specific request fields (reasoning control, output limit). */
  extraBody: Record<string, unknown>;
  /** Whether the provider enforces the JSON schema strictly (see the module comment). */
  strictSchema: boolean;
};

type Env = Record<string, string | undefined>;

export const GROQ_DEFAULT_BASE_URL = "https://api.groq.com/openai/v1";
export const GROQ_DEFAULT_MODEL = "openai/gpt-oss-20b";
export const CLOUDFLARE_DEFAULT_MODEL = "@cf/mistralai/mistral-small-3.1-24b-instruct";
/** Models that must not be used: deprecated, or verified not to return JSON content. */
export const CLOUDFLARE_REJECTED_MODELS = new Set(["@cf/meta/llama-3.2-3b-instruct", "@cf/openai/gpt-oss-20b"]);

/** Thrown when a provider is not (correctly) configured; the orchestrator skips it without a network call. */
export class ProviderNotConfiguredError extends Error {
  constructor(public readonly provider: CompatibleProviderId, message: string) {
    super(message);
    this.name = "ProviderNotConfiguredError";
  }
}

export function getGroqConfig(env: Env = process.env): CompatibleProviderConfig {
  const apiKey = env.GROQ_API_KEY?.trim();
  if (!apiKey) throw new ProviderNotConfiguredError("groq", "Groq is not configured (GROQ_API_KEY).");
  const base = (env.GROQ_BASE_URL?.trim() || GROQ_DEFAULT_BASE_URL).replace(/\/+$/, "");
  let url: URL;
  try { url = new URL(base); } catch { throw new ProviderNotConfiguredError("groq", "GROQ_BASE_URL is not a valid URL."); }
  if (url.protocol !== "https:") throw new ProviderNotConfiguredError("groq", "GROQ_BASE_URL must use HTTPS.");
  const model = env.GROQ_MODEL?.trim() || GROQ_DEFAULT_MODEL;
  const reasoningModel = /gpt-oss/i.test(model);
  return {
    provider: "groq",
    label: "Groq",
    url: `${base}/chat/completions`,
    apiKey,
    model,
    strictSchema: false,
    extraBody: {
      max_completion_tokens: 8_000,
      // gpt-oss reasons before answering: keep it short and out of the response.
      ...(reasoningModel ? { reasoning_effort: "low", include_reasoning: false } : {}),
    },
  };
}

/**
 * Cloudflare's OpenAI-compatible endpoint is account-specific:
 * https://api.cloudflare.com/client/v4/accounts/<account id>/ai/v1. It is built from
 * CLOUDFLARE_ACCOUNT_ID; CLOUDFLARE_BASE_URL is accepted only when it is exactly that URL.
 */
export function getCloudflareConfig(env: Env = process.env): CompatibleProviderConfig {
  const apiKey = env.CLOUDFLARE_API_TOKEN?.trim();
  const accountId = env.CLOUDFLARE_ACCOUNT_ID?.trim();
  if (!apiKey || !accountId) throw new ProviderNotConfiguredError("cloudflare", "Cloudflare Workers AI is not configured (CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID).");
  if (!/^[0-9a-f]{32}$/i.test(accountId)) throw new ProviderNotConfiguredError("cloudflare", "CLOUDFLARE_ACCOUNT_ID must be the 32-character account id.");
  const expected = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/v1`;
  const configured = env.CLOUDFLARE_BASE_URL?.trim().replace(/\/+$/, "");
  if (configured && configured !== expected) {
    console.warn("[Cloudflare configuration] CLOUDFLARE_BASE_URL is not the account-specific /ai/v1 URL; using the URL built from CLOUDFLARE_ACCOUNT_ID.");
  }
  const model = env.CLOUDFLARE_MODEL?.trim() || CLOUDFLARE_DEFAULT_MODEL;
  if (CLOUDFLARE_REJECTED_MODELS.has(model)) {
    throw new ProviderNotConfiguredError("cloudflare", `CLOUDFLARE_MODEL ${model} is deprecated or does not return JSON; set it to ${CLOUDFLARE_DEFAULT_MODEL} or leave it unset.`);
  }
  return { provider: "cloudflare", label: "Cloudflare Workers AI", url: `${expected}/chat/completions`, apiKey, model, strictSchema: true, extraBody: { max_tokens: 8_000 } };
}

function publicMessage(label: string) {
  return (category: AIErrorCategory, status: number) => {
    switch (category) {
      case "authentication_or_permission": return `${label} authentication or permission failed (HTTP ${status}).`;
      case "usage_limit": return `${label} is rate-limiting requests (HTTP 429).`;
      case "model_or_endpoint_not_found": return `The configured ${label} model or endpoint was not found (HTTP ${status}).`;
      case "invalid_request_or_config": return `${label} rejected the request configuration (HTTP ${status}).`;
      case "payment_required": return `${label} requires payment for this request (HTTP ${status}); ClearNotice does not purchase usage.`;
      case "timeout": return `${label} did not respond before its request timeout.`;
      default: return `${label} service failed (HTTP ${status}).`;
    }
  };
}

/** One analysis request; no retries here (the orchestrator moves to the next provider instead). */
export async function analyzeWithCompatibleProvider(
  config: CompatibleProviderConfig,
  source: string,
  requestId: string,
  timeoutMs: number,
  fetchImpl: typeof fetch = fetch,
): Promise<{ analysis: GeminiAnalysis; modelId: string }> {
  const { provider, label, model } = config;
  const response = await postChatCompletion({
    provider,
    label,
    url: config.url,
    headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" },
    body: {
      model,
      messages: [
        { role: "system", content: ANALYSIS_INSTRUCTIONS },
        { role: "user", content: source },
      ],
      temperature: 0.1,
      response_format: { type: "json_schema", json_schema: { name: "clearnotice_analysis", strict: config.strictSchema, schema: closeSchema(geminiAnalysisJsonSchema as Record<string, unknown>) } },
      ...config.extraBody,
    },
    requestId,
    modelId: model,
    fetchImpl,
    timeoutMs,
    publicMessage: publicMessage(label),
    bodyTimeoutMessage: (seconds) => `${label} did not finish the analysis within ${seconds} seconds.`,
  });
  const modelId = response.responseModel ?? model;
  if (!response.text) {
    const message = response.finishReason === "length" ? `${label} used its whole output budget before writing the analysis.` : `${label} returned no analysis content.`;
    throw new AIProviderError(message, provider, "invalid_response", 502, response.providerStatus, undefined, "response");
  }
  const parsed = parseJsonText(response.text);
  if (!parsed.success) {
    console.info("[AI response validation]", JSON.stringify({ requestId, provider, modelId, finishReason: response.finishReason, outputChars: response.text.length, outcome: parsed.reason }));
    const message = response.finishReason === "length" ? `${label} hit its output limit before finishing the JSON, so the incomplete result was rejected.` : `${label} returned malformed JSON, so the result was rejected.`;
    throw new AIProviderError(message, provider, "invalid_json", 502, response.providerStatus, undefined, "validation");
  }
  const validated = validateJsonSchema(parsed.data, geminiAnalysisSchema);
  if (!validated.success) {
    console.info("[AI response validation]", JSON.stringify({ requestId, provider, modelId, outcome: "schema_invalid" }));
    throw new AIProviderError(`${label}'s analysis did not match the expected schema, so it was rejected.`, provider, "json_validation", 502, response.providerStatus, undefined, "validation");
  }
  console.info("[AI response validation]", JSON.stringify({ requestId, provider, modelId, outcome: "schema_valid" }));
  return { analysis: validated.data, modelId };
}
