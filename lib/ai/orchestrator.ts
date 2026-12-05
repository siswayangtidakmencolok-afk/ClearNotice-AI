import * as Sentry from "@sentry/nextjs";
import { analyzeWithGemini, getGeminiModelId, GeminiServiceError } from "@/lib/gemini";
import type { GeminiAnalysis } from "@/lib/analysis-schema";
import { analyzeWithOpenRouter } from "./analyze-with-openrouter";
import { AIProviderError, type AIAnalysisResult, type AIErrorCategory, type AIProviderId, type ProviderAttempt } from "./types";
import { OPENROUTER_REQUEST_TIMEOUT_MS } from "./openrouter-provider";
import { quotaBlock, recordQuotaExhausted } from "./provider-quota";
import {
  analyzeWithCompatibleProvider, COMPATIBLE_CONFIG, ProviderNotConfiguredError, type CompatibleProviderConfig, type CompatibleProviderId,
} from "./compatible-analysis-providers";
import { getProviderOrder, persistentFailure, recordPersistentFailure } from "./provider-order";
import { ANALYSIS_OUTPUT_TOKENS, estimateTokens, providerRequestLimit, recordRequestTooLarge } from "./request-size";
import { ANALYSIS_INSTRUCTIONS } from "./analysis-instructions";
import { geminiAnalysisJsonSchema } from "@/lib/analysis-schema";
import { isGeminiConfigured } from "./gemini-client";

/**
 * Announcement analysis provider chain. The order comes from AI_PROVIDER_ORDER (provider-order.ts,
 * shared with the AI Assistant); the default is
 *
 *   Ariaseta (ARIASETA_MODEL) → Gemini (GEMINI_MODEL) → Groq (GROQ_MODEL) → Cloudflare Workers AI (CLOUDFLARE_MODEL) → OpenRouter (free models)
 *
 * - A provider whose key was rejected or whose balance ran out is skipped for 10 minutes instead of
 *   being called again on every request (provider-order.ts).
 * - Each provider gets one attempt with its own timeout, all inside one deadline (ANALYSIS_DEADLINE_MS,
 *   default 55 s; Netlify stops functions at 60 s). While a later provider is usable, one attempt may
 *   use at most MAX_ATTEMPT_SHARE of the deadline and must leave the next provider its minimum time.
 *   No provider is retried here; the next provider is the retry.
 * - A request whose estimated size exceeds a provider's limit (request-size.ts) skips that provider
 *   without a call; after an HTTP 413 the provider is not sent a request of that size again.
 * - A provider without credentials, or with an invalid/deprecated configuration, is skipped without a
 *   network call. A provider whose daily quota is known to be exhausted is skipped until its stated reset.
 * - Every result is schema-validated by its provider module; empty, malformed or incomplete output is a failure.
 * - Only when every provider failed or was skipped is one error returned, listing each provider's
 *   public reason (no keys, provider bodies or reasoning).
 */

const DEFAULT_DEADLINE_MS = 55_000;
/** Total budget for one analysis request: ANALYSIS_DEADLINE_MS (15-58 s), default 55 s. */
export function analysisDeadlineMs(env: Record<string, string | undefined> = process.env) {
  const configured = Number.parseInt(env.ANALYSIS_DEADLINE_MS ?? "", 10);
  return Number.isFinite(configured) ? Math.min(58_000, Math.max(15_000, configured)) : DEFAULT_DEADLINE_MS;
}
/**
 * While a later provider can run, one attempt uses at most this share of the whole deadline. The
 * reservation itself is "leave the next provider its minimum" (below); this share is the backstop.
 * 0.6 was measured too low on 2026-12-03: Ariaseta needs 31-40 s for a full one-page analysis
 * (output-bound, ~55-60 tokens/s), and a 33 s limit made it time out on a 1,422-character notice.
 */
const MAX_ATTEMPT_SHARE = 0.8;
/**
 * Least time worth giving each provider for one analysis attempt (measured 2026-12-02/03); a provider
 * is not started with less, and an earlier provider leaves the next usable one at least this much.
 */
const MIN_ATTEMPT_MS: Record<AIProviderId, number> = { ariaseta: 15_000, gemini: 10_000, groq: 5_000, cloudflare: 20_000, openrouter: 15_000 };
/** Kept on top of the next provider's minimum for request setup and response handling. */
const HANDOFF_MARGIN_MS = 1_000;
/** Prompt overhead counted into every request estimate: system instructions and the JSON schema. */
const PROMPT_OVERHEAD_TOKENS = estimateTokens(ANALYSIS_INSTRUCTIONS + JSON.stringify(geminiAnalysisJsonSchema));
/**
 * Gemini's cap when another provider can still run. Measured 2026-11-27: Gemini either answered or
 * failed (503/504) within ~33 s, while fallbacks need up to ~35 s, so Gemini gets the first 19 s.
 */
const GEMINI_WITH_FALLBACK_MS = 19_000;
/** Measured 2026-12-02 with the full analysis schema: Groq answers or fails in 1-3 s; Cloudflare Mistral ~22 s. */
const GROQ_TIMEOUT_MS = 20_000;
const CLOUDFLARE_TIMEOUT_MS = 30_000;
/**
 * Ariaseta qwen3.7-plus with thinking disabled (enable_thinking: false). Measured 2026-12-03: a full
 * analysis of a one-page notice is ~1,700-2,100 output tokens in 31-35 s, so the cap keeps headroom
 * while LATER_PROVIDER_RESERVE_MS still leaves time for one fallback inside the 55 s deadline.
 */
const ARIASETA_TIMEOUT_MS = 42_000;

type AnalyzeResult = { analysis: GeminiAnalysis; modelId: string };
type CompatibleRunner = (config: CompatibleProviderConfig, source: string, requestId: string, timeoutMs: number) => Promise<AnalyzeResult>;
export type ProviderDeps = {
  gemini: typeof analyzeWithGemini;
  openrouter: typeof analyzeWithOpenRouter;
  ariaseta?: CompatibleRunner;
  groq?: CompatibleRunner;
  cloudflare?: CompatibleRunner;
};
const defaultDeps: ProviderDeps = { gemini: analyzeWithGemini, openrouter: analyzeWithOpenRouter, ariaseta: analyzeWithCompatibleProvider, groq: analyzeWithCompatibleProvider, cloudflare: analyzeWithCompatibleProvider };

export const PROVIDER_NAME: Record<AIProviderId, string> = { ariaseta: "Ariaseta", gemini: "Gemini", openrouter: "OpenRouter", groq: "Groq", cloudflare: "Cloudflare Workers AI" };

/** Skip reason when a provider recently failed in a way that will not fix itself (bad key, no balance). */
function persistentSkip(id: AIProviderId): ProviderAttempt | undefined {
  const block = persistentFailure(id);
  return block ? { provider: id, outcome: "skipped", category: block.category, message: `${block.message} (skipped until ${block.retryAt})`, status: block.category === "payment_required" ? 402 : 401, retryAt: block.retryAt } : undefined;
}

/** Categories after which the next provider is tried. Only missing consent stops the chain. */
export function shouldTryNextProvider(category: AIErrorCategory) {
  return category !== "consent_required";
}

function toAttempt(provider: AIProviderId, error: unknown): ProviderAttempt {
  if (error instanceof AIProviderError || error instanceof GeminiServiceError) {
    return {
      provider,
      outcome: "failed",
      category: error.category as AIErrorCategory,
      message: error.message,
      status: error.status,
      providerStatus: error.providerStatus,
      providerCode: error.providerCode,
      retryAt: error.retryAt,
    };
  }
  return { provider, outcome: "failed", category: "provider_service_failure", message: `${PROVIDER_NAME[provider]} failed unexpectedly.`, status: 502 };
}

/** Builds one honest error from every provider attempt; nothing is presented as a result. */
function combinedFailure(attempts: ProviderAttempt[]): AIProviderError {
  const real = attempts.filter((attempt) => !(attempt.outcome === "skipped" && attempt.category === "configuration"));
  if (!real.length) {
    const error = new AIProviderError("No AI provider is configured on the server. Set ARIASETA_API_KEY, GEMINI_API_KEY (or Vertex AI: GOOGLE_GENAI_USE_VERTEXAI and GOOGLE_CLOUD_PROJECT), GROQ_API_KEY, CLOUDFLARE_API_TOKEN/CLOUDFLARE_ACCOUNT_ID and/or OPENROUTER_API_KEY.", attempts[0]?.provider ?? "gemini", "configuration", 503, undefined, undefined, "configuration");
    error.attempts = attempts;
    return error;
  }
  const last = real[real.length - 1];
  if (real.length === 1) {
    const only = real[0];
    const error = new AIProviderError(only.message, only.provider, only.category, only.status, only.providerStatus, only.providerCode);
    error.retryAt = only.retryAt;
    error.attempts = attempts;
    return error;
  }
  const allQuota = real.every((attempt) => attempt.category === "quota_exhausted");
  const allTimeout = real.every((attempt) => attempt.category === "timeout");
  const allTooLarge = real.every((attempt) => attempt.category === "request_too_large");
  const retryTimes = real.map((attempt) => attempt.retryAt).filter((value): value is string => Boolean(value)).sort();
  const summary = real.map((attempt) => `${PROVIDER_NAME[attempt.provider]}: ${attempt.message}`).join(" ");
  const lead = allQuota
    ? "Every configured AI provider has used up its free quota for now, so no analysis was produced."
    : "No AI provider could complete the analysis, so no result was produced.";
  const error = new AIProviderError(
    `${lead} ${summary}`,
    last.provider,
    allQuota ? "quota_exhausted" : allTimeout ? "timeout" : allTooLarge ? "request_too_large" : "provider_service_failure",
    allQuota ? 429 : allTimeout ? 504 : allTooLarge ? 413 : 503,
    last.providerStatus,
    allQuota ? "ALL_PROVIDERS_QUOTA_EXHAUSTED" : "ALL_PROVIDERS_FAILED",
  );
  // A retry can only succeed once at least one provider's limit has reset.
  if (allQuota && retryTimes.length) error.retryAt = retryTimes[0];
  error.attempts = attempts;
  return error;
}

type Candidate = {
  id: AIProviderId;
  /** Undefined when usable; otherwise the reason it is skipped without a call. */
  skip?: ProviderAttempt;
  modelId: string;
  capMs?: number;
  run: (timeoutMs: number | undefined) => Promise<AnalyzeResult>;
};

function compatibleCandidate(id: CompatibleProviderId, read: () => CompatibleProviderConfig, capMs: number, runner: CompatibleRunner | undefined, source: string, requestId: string): Candidate {
  let config: CompatibleProviderConfig | undefined;
  let skip: ProviderAttempt | undefined;
  try { config = read(); }
  catch (error) {
    skip = { provider: id, outcome: "skipped", category: "configuration", message: error instanceof ProviderNotConfiguredError ? error.message : `${PROVIDER_NAME[id]} is not configured.`, status: 503 };
  }
  if (!skip && !runner) skip = { provider: id, outcome: "skipped", category: "configuration", message: `${PROVIDER_NAME[id]} is not available.`, status: 503 };
  const quota = !skip ? quotaBlock(id) : undefined;
  if (quota) skip = { provider: id, outcome: "skipped", category: "quota_exhausted", message: quota.message, status: 429, providerStatus: 429, retryAt: quota.retryAt };
  if (!skip) skip = persistentSkip(id);
  if (skip?.category === "configuration" && config === undefined && !/not configured \(/.test(skip.message)) {
    // A present-but-invalid configuration (bad URL, deprecated model) is worth surfacing in logs.
    console.warn(`[AI Orchestrator] ${PROVIDER_NAME[id]} skipped: ${skip.message}`);
  }
  return { id, skip, modelId: config?.model ?? "", capMs, run: (timeoutMs) => runner!(config!, source, requestId, timeoutMs ?? capMs) };
}

/**
 * Multi-provider announcement analysis. See the module comment for order and rules.
 *
 * `options.order` limits which providers may run, in order. The document routes pass
 * getDocumentProviderOrder() (provider-order.ts) so document text never falls back to another
 * provider silently; without it, the whole AI_PROVIDER_ORDER chain is used.
 */
export async function analyzeWithSelectedProvider(
  source: string,
  requestId: string,
  deps: ProviderDeps = defaultDeps,
  options: { deadlineMs?: number; order?: AIProviderId[] } = {},
): Promise<AIAnalysisResult> {
  const deadlineMs = options.deadlineMs ?? analysisDeadlineMs();
  const estimatedTokens = PROMPT_OVERHEAD_TOKENS + estimateTokens(source) + ANALYSIS_OUTPUT_TOKENS;
  const startTime = performance.now();
  const elapsed = () => Math.round(performance.now() - startTime);
  const attempts: ProviderAttempt[] = [];

  // GEMINI_API_KEY or Vertex AI with ADC (lib/ai/gemini-client.ts).
  const geminiKey = isGeminiConfigured();
  const geminiQuota = geminiKey ? quotaBlock("gemini") : undefined;
  const openRouterKey = Boolean(process.env.OPENROUTER_API_KEY?.trim());
  const openRouterQuota = openRouterKey ? quotaBlock("openrouter") : undefined;

  const build: Record<AIProviderId, () => Candidate> = {
    ariaseta: () => compatibleCandidate("ariaseta", () => COMPATIBLE_CONFIG.ariaseta(), ARIASETA_TIMEOUT_MS, deps.ariaseta, source, requestId),
    gemini: () => ({
      id: "gemini",
      modelId: getGeminiModelId(),
      skip: !geminiKey
        ? { provider: "gemini", outcome: "skipped", category: "configuration", message: "Gemini is not configured on the server.", status: 503 }
        : geminiQuota ? { provider: "gemini", outcome: "skipped", category: "quota_exhausted", message: geminiQuota.message, status: 429, providerStatus: 429, retryAt: geminiQuota.retryAt } : persistentSkip("gemini"),
      capMs: GEMINI_WITH_FALLBACK_MS,
      run: async (timeoutMs) => ({ analysis: await deps.gemini(source, requestId, timeoutMs), modelId: getGeminiModelId() }),
    }),
    groq: () => compatibleCandidate("groq", () => COMPATIBLE_CONFIG.groq(), GROQ_TIMEOUT_MS, deps.groq, source, requestId),
    cloudflare: () => compatibleCandidate("cloudflare", () => COMPATIBLE_CONFIG.cloudflare(), CLOUDFLARE_TIMEOUT_MS, deps.cloudflare, source, requestId),
    openrouter: () => ({
      id: "openrouter",
      modelId: "",
      skip: !openRouterKey
        ? { provider: "openrouter", outcome: "skipped", category: "configuration", message: "OpenRouter is not configured on the server.", status: 503 }
        : openRouterQuota ? { provider: "openrouter", outcome: "skipped", category: "quota_exhausted", message: openRouterQuota.message, status: 429, providerStatus: 429, providerCode: "FREE_TIER_DAILY_LIMIT", retryAt: openRouterQuota.retryAt } : persistentSkip("openrouter"),
      capMs: OPENROUTER_REQUEST_TIMEOUT_MS,
      run: (timeoutMs) => deps.openrouter(source, requestId, timeoutMs),
    }),
  };
  const candidates: Candidate[] = (options.order?.length ? options.order : getProviderOrder()).map((id) => {
    const candidate = build[id]();
    const limit = providerRequestLimit(id);
    if (!candidate.skip && estimatedTokens > limit) {
      candidate.skip = { provider: id, outcome: "skipped", category: "request_too_large", message: `${PROVIDER_NAME[id]} was not sent this request: about ${estimatedTokens} tokens exceeds its ${limit}-token limit.`, status: 413 };
    }
    return candidate;
  });
  console.info("[AI Orchestrator]", JSON.stringify({ requestId, event: "start", sourceChars: source.length, estimatedTokens, deadlineMs, usable: candidates.filter((c) => !c.skip).map((c) => c.id) }));

  for (const [index, candidate] of candidates.entries()) {
    if (candidate.skip) {
      attempts.push(candidate.skip);
      continue;
    }
    const nextUsable = candidates.slice(index + 1).find((later) => !later.skip);
    const remainingMs = deadlineMs - elapsed();
    if (remainingMs < MIN_ATTEMPT_MS[candidate.id]) {
      attempts.push({ provider: candidate.id, outcome: "skipped", category: "timeout", message: `Too little time remained (${Math.max(0, Math.round(remainingMs / 1000))}s) to try ${PROVIDER_NAME[candidate.id]}.`, status: 504 });
      continue;
    }
    // With a usable fallback, an attempt is limited by its own cap, a share of the whole budget and the
    // next provider's minimum time. Gemini keeps its full SDK timeout when it is the last option.
    let timeoutMs: number | undefined;
    if (nextUsable) {
      // Never more than what remains, even when the minimum is larger than the share left for this provider.
      timeoutMs = Math.min(remainingMs, Math.max(MIN_ATTEMPT_MS[candidate.id], Math.min(candidate.capMs ?? remainingMs, deadlineMs * MAX_ATTEMPT_SHARE, remainingMs - MIN_ATTEMPT_MS[nextUsable.id] - HANDOFF_MARGIN_MS)));
    } else {
      timeoutMs = candidate.id === "gemini" ? undefined : Math.min(candidate.capMs ?? remainingMs, remainingMs);
    }

    const attemptStartedAt = performance.now();
    try {
      const result = await candidate.run(timeoutMs);
      const previous = attempts.find((attempt) => attempt.outcome === "failed" || attempt.category === "quota_exhausted");
      Sentry.getIsolationScope().setTag("ai_provider", previous ? `${candidate.id}_fallback` : candidate.id);
      Sentry.getIsolationScope().setTag("ai_model", result.modelId);
      console.info("[AI Orchestrator]", JSON.stringify({ requestId, provider: candidate.id, outcome: "success", timeoutMs, durationMs: Math.round(performance.now() - attemptStartedAt) }));
      return {
        analysis: result.analysis,
        provider: candidate.id,
        modelId: result.modelId,
        ...(previous ? { fallbackFrom: previous.provider, fallbackReason: `${PROVIDER_NAME[previous.provider]} ${previous.category} (${previous.status}): ${previous.message}` } : {}),
        durationMs: elapsed(),
      };
    } catch (error) {
      const attempt = toAttempt(candidate.id, error);
      if (attempt.category === "quota_exhausted") recordQuotaExhausted(candidate.id, attempt.retryAt, attempt.message);
      if (attempt.category === "request_too_large") recordRequestTooLarge(candidate.id, estimatedTokens);
      recordPersistentFailure(candidate.id, attempt.category, attempt.message);
      attempts.push(attempt);
      console.warn("[AI Orchestrator]", JSON.stringify({ requestId, provider: candidate.id, outcome: "failed", category: attempt.category, status: attempt.status, timeoutMs, durationMs: Math.round(performance.now() - attemptStartedAt) }));
      Sentry.getIsolationScope().setTag(`${candidate.id}_failed`, "true");
      if (!shouldTryNextProvider(attempt.category)) break;
    }
  }

  throw combinedFailure(attempts);
}
