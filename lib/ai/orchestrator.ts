import * as Sentry from "@sentry/nextjs";
import { analyzeWithGemini, getGeminiModelId, GeminiServiceError } from "@/lib/gemini";
import { analyzeWithOpenRouter } from "./analyze-with-openrouter";
import { AIProviderError, type AIAnalysisResult, type AIErrorCategory, type AIProviderId, type ProviderAttempt } from "./types";
import { OPENROUTER_REQUEST_TIMEOUT_MS } from "./openrouter-provider";
import { quotaBlock, recordQuotaExhausted } from "./provider-quota";

// The client aborts at 60s and the route's maxDuration is 60s, while Gemini (35s) plus
// OpenRouter (45s) could take 80s. Both providers share this single deadline instead.
const ANALYSIS_DEADLINE_MS = 55_000;
const MIN_OPENROUTER_BUDGET_MS = 10_000;
// Measured 2026-11-27 with the extended schema: the free OpenRouter models need 7-35s, while
// Gemini returned 503 within 1-5s or 504 DEADLINE_EXCEEDED after ~33s (no success in ~17 calls).
// When a usable fallback exists, Gemini is capped so the fallback keeps this much of the deadline.
const OPENROUTER_RESERVED_MS = 36_000;

export type ProviderDeps = {
  gemini: typeof analyzeWithGemini;
  openrouter: typeof analyzeWithOpenRouter;
};
const defaultDeps: ProviderDeps = { gemini: analyzeWithGemini, openrouter: analyzeWithOpenRouter };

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
  return { provider, outcome: "failed", category: "provider_service_failure", message: `${provider === "gemini" ? "Gemini" : "OpenRouter"} failed unexpectedly.`, status: 502 };
}

const NAME: Record<AIProviderId, string> = { gemini: "Gemini", openrouter: "OpenRouter" };

/** Builds one honest error from every provider attempt; nothing is presented as a result. */
function combinedFailure(attempts: ProviderAttempt[]): AIProviderError {
  const real = attempts.filter((attempt) => !(attempt.outcome === "skipped" && attempt.category === "configuration"));
  if (!real.length) {
    const error = new AIProviderError("No AI provider is configured on the server. Set GEMINI_API_KEY and/or OPENROUTER_API_KEY.", "gemini", "configuration", 503, undefined, undefined, "configuration");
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
  const retryTimes = real.map((attempt) => attempt.retryAt).filter((value): value is string => Boolean(value)).sort();
  const summary = real.map((attempt) => `${NAME[attempt.provider]}: ${attempt.message}`).join(" ");
  const lead = allQuota
    ? "Every configured AI provider has used up its free quota for now, so no analysis was produced."
    : "No AI provider could complete the analysis, so no result was produced.";
  const error = new AIProviderError(
    `${lead} ${summary}`,
    last.provider,
    allQuota ? "quota_exhausted" : allTimeout ? "timeout" : "provider_service_failure",
    allQuota ? 429 : allTimeout ? 504 : 503,
    last.providerStatus,
    allQuota ? "ALL_PROVIDERS_QUOTA_EXHAUSTED" : "ALL_PROVIDERS_FAILED",
  );
  // A retry can only succeed once at least one provider's limit has reset.
  if (allQuota && retryTimes.length) error.retryAt = retryTimes[0];
  error.attempts = attempts;
  return error;
}

/**
 * Multi-Provider AI Orchestrator
 * - Primary: Google Gemini; secondary: OpenRouter free models.
 * - A provider whose daily quota is known to be exhausted is skipped without a network call
 *   until the provider-stated reset time, and Gemini then receives the full time budget.
 * - When every provider fails, one error lists each provider's real reason.
 */
export async function analyzeWithSelectedProvider(
  source: string,
  requestId: string,
  deps: ProviderDeps = defaultDeps,
): Promise<AIAnalysisResult> {
  const geminiModel = getGeminiModelId();
  const startTime = performance.now();
  const attempts: ProviderAttempt[] = [];
  const hasGeminiKey = Boolean(process.env.GEMINI_API_KEY?.trim());
  const hasOpenRouterKey = Boolean(process.env.OPENROUTER_API_KEY?.trim());
  const openRouterQuota = hasOpenRouterKey ? quotaBlock("openrouter") : undefined;
  const openRouterUsable = hasOpenRouterKey && !openRouterQuota;

  // 1. Primary: Gemini
  const geminiQuota = hasGeminiKey ? quotaBlock("gemini") : undefined;
  if (!hasGeminiKey) {
    attempts.push({ provider: "gemini", outcome: "skipped", category: "configuration", message: "Gemini is not configured on the server.", status: 503 });
  } else if (geminiQuota) {
    attempts.push({ provider: "gemini", outcome: "skipped", category: "quota_exhausted", message: geminiQuota.message, status: 429, providerStatus: 429, retryAt: geminiQuota.retryAt });
  } else {
    // Without a usable fallback, Gemini keeps its own full timeout instead of the capped share.
    const geminiTimeoutMs = openRouterUsable ? ANALYSIS_DEADLINE_MS - OPENROUTER_RESERVED_MS : undefined;
    try {
      const analysis = await deps.gemini(source, requestId, geminiTimeoutMs);
      Sentry.getIsolationScope().setTag("ai_provider", "gemini");
      Sentry.getIsolationScope().setTag("ai_model", geminiModel);
      return { analysis, provider: "gemini", modelId: geminiModel, durationMs: Math.round(performance.now() - startTime) };
    } catch (error) {
      const attempt = toAttempt("gemini", error);
      if (attempt.category === "quota_exhausted") recordQuotaExhausted("gemini", attempt.retryAt, attempt.message);
      attempts.push(attempt);
      console.warn(`[AI Orchestrator] Gemini failed for request ${requestId}: ${attempt.category} (${attempt.status}).`);
      Sentry.getIsolationScope().setTag("gemini_failed", "true");
    }
  }

  // 2. Fallback: OpenRouter
  if (!hasOpenRouterKey) {
    attempts.push({ provider: "openrouter", outcome: "skipped", category: "configuration", message: "OpenRouter is not configured on the server.", status: 503 });
  } else if (openRouterQuota) {
    // Known exhausted daily quota: do not call OpenRouter again before its reset time.
    attempts.push({ provider: "openrouter", outcome: "skipped", category: "quota_exhausted", message: openRouterQuota.message, status: 429, providerStatus: 429, providerCode: "FREE_TIER_DAILY_LIMIT", retryAt: openRouterQuota.retryAt });
  } else {
    const remainingMs = ANALYSIS_DEADLINE_MS - Math.round(performance.now() - startTime);
    if (remainingMs < MIN_OPENROUTER_BUDGET_MS) {
      attempts.push({ provider: "openrouter", outcome: "skipped", category: "timeout", message: `Too little time remained (${Math.max(0, Math.round(remainingMs / 1000))}s) to try OpenRouter.`, status: 504 });
    } else {
      try {
        const fallbackResult = await deps.openrouter(source, requestId, Math.min(OPENROUTER_REQUEST_TIMEOUT_MS, remainingMs));
        const geminiAttempt = attempts.find((attempt) => attempt.provider === "gemini");
        Sentry.getIsolationScope().setTag("ai_provider", geminiAttempt ? "openrouter_fallback" : "openrouter");
        Sentry.getIsolationScope().setTag("ai_model", fallbackResult.modelId);
        return {
          analysis: fallbackResult.analysis,
          provider: "openrouter",
          modelId: fallbackResult.modelId,
          ...(geminiAttempt && geminiAttempt.category !== "configuration"
            ? { fallbackFrom: "gemini" as const, fallbackReason: `Gemini ${geminiAttempt.category} (${geminiAttempt.status}): ${geminiAttempt.message}` }
            : {}),
          durationMs: Math.round(performance.now() - startTime),
        };
      } catch (error) {
        const attempt = toAttempt("openrouter", error);
        if (attempt.category === "quota_exhausted") recordQuotaExhausted("openrouter", attempt.retryAt, attempt.message);
        attempts.push(attempt);
        console.warn(`[AI Orchestrator] OpenRouter failed for request ${requestId}: ${attempt.category} (${attempt.status}).`);
      }
    }
  }

  throw combinedFailure(attempts);
}
