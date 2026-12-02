import * as Sentry from "@sentry/nextjs";
import { analyzeWithGemini, getGeminiModelId, GeminiServiceError } from "@/lib/gemini";
import type { GeminiAnalysis } from "@/lib/analysis-schema";
import { analyzeWithOpenRouter } from "./analyze-with-openrouter";
import { AIProviderError, type AIAnalysisResult, type AIErrorCategory, type AIProviderId, type ProviderAttempt } from "./types";
import { OPENROUTER_REQUEST_TIMEOUT_MS } from "./openrouter-provider";
import { quotaBlock, recordQuotaExhausted } from "./provider-quota";
import {
  analyzeWithCompatibleProvider, getCloudflareConfig, getGroqConfig, ProviderNotConfiguredError, type CompatibleProviderConfig,
} from "./compatible-analysis-providers";

/**
 * Announcement analysis provider chain (separate from the AI Assistant chat chain):
 *
 *   Gemini (GEMINI_MODEL) → Groq (GROQ_MODEL) → Cloudflare Workers AI (CLOUDFLARE_MODEL) → OpenRouter (free models)
 *
 * - Each provider gets one attempt with its own timeout, all inside one 55 s deadline (Netlify stops
 *   functions at 60 s). No provider is retried here; a failure moves on to the next provider.
 * - A provider without credentials, or with an invalid/deprecated configuration, is skipped without a
 *   network call. A provider whose daily quota is known to be exhausted is skipped until its stated reset.
 * - Every result is schema-validated by its provider module; empty, malformed or incomplete output is a failure.
 * - Only when every provider failed or was skipped is one error returned, listing each provider's
 *   public reason (no keys, provider bodies or reasoning).
 */

const ANALYSIS_DEADLINE_MS = 55_000;
/** A provider is not started with less time than this; it could not finish an analysis. */
const MIN_ATTEMPT_MS = 8_000;
/**
 * Gemini's cap when another provider can still run. Measured 2026-11-27: Gemini either answered or
 * failed (503/504) within ~33 s, while fallbacks need up to ~35 s, so Gemini gets the first 19 s.
 */
const GEMINI_WITH_FALLBACK_MS = 19_000;
/** Measured 2026-12-02 with the full analysis schema: Groq answers or fails in 1-3 s; Cloudflare Mistral ~22 s. */
const GROQ_TIMEOUT_MS = 20_000;
const CLOUDFLARE_TIMEOUT_MS = 30_000;
/** Time kept for later providers while an earlier one runs. */
const LATER_PROVIDER_RESERVE_MS = 12_000;

type AnalyzeResult = { analysis: GeminiAnalysis; modelId: string };
export type ProviderDeps = {
  gemini: typeof analyzeWithGemini;
  openrouter: typeof analyzeWithOpenRouter;
  groq?: (config: CompatibleProviderConfig, source: string, requestId: string, timeoutMs: number) => Promise<AnalyzeResult>;
  cloudflare?: (config: CompatibleProviderConfig, source: string, requestId: string, timeoutMs: number) => Promise<AnalyzeResult>;
};
const defaultDeps: ProviderDeps = { gemini: analyzeWithGemini, openrouter: analyzeWithOpenRouter, groq: analyzeWithCompatibleProvider, cloudflare: analyzeWithCompatibleProvider };

export const PROVIDER_NAME: Record<AIProviderId, string> = { gemini: "Gemini", openrouter: "OpenRouter", groq: "Groq", cloudflare: "Cloudflare Workers AI" };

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
    const error = new AIProviderError("No AI provider is configured on the server. Set GEMINI_API_KEY, GROQ_API_KEY, CLOUDFLARE_API_TOKEN/CLOUDFLARE_ACCOUNT_ID and/or OPENROUTER_API_KEY.", "gemini", "configuration", 503, undefined, undefined, "configuration");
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
  const summary = real.map((attempt) => `${PROVIDER_NAME[attempt.provider]}: ${attempt.message}`).join(" ");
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

type Candidate = {
  id: AIProviderId;
  /** Undefined when usable; otherwise the reason it is skipped without a call. */
  skip?: ProviderAttempt;
  modelId: string;
  capMs?: number;
  run: (timeoutMs: number | undefined) => Promise<AnalyzeResult>;
};

function compatibleCandidate(id: "groq" | "cloudflare", read: () => CompatibleProviderConfig, capMs: number, runner: ProviderDeps["groq"], source: string, requestId: string): Candidate {
  let config: CompatibleProviderConfig | undefined;
  let skip: ProviderAttempt | undefined;
  try { config = read(); }
  catch (error) {
    skip = { provider: id, outcome: "skipped", category: "configuration", message: error instanceof ProviderNotConfiguredError ? error.message : `${PROVIDER_NAME[id]} is not configured.`, status: 503 };
  }
  if (!skip && !runner) skip = { provider: id, outcome: "skipped", category: "configuration", message: `${PROVIDER_NAME[id]} is not available.`, status: 503 };
  const quota = !skip ? quotaBlock(id) : undefined;
  if (quota) skip = { provider: id, outcome: "skipped", category: "quota_exhausted", message: quota.message, status: 429, providerStatus: 429, retryAt: quota.retryAt };
  if (skip?.category === "configuration" && config === undefined && !/not configured \(/.test(skip.message)) {
    // A present-but-invalid configuration (bad URL, deprecated model) is worth surfacing in logs.
    console.warn(`[AI Orchestrator] ${PROVIDER_NAME[id]} skipped: ${skip.message}`);
  }
  return { id, skip, modelId: config?.model ?? "", capMs, run: (timeoutMs) => runner!(config!, source, requestId, timeoutMs ?? capMs) };
}

/**
 * Multi-provider announcement analysis. See the module comment for order and rules.
 */
export async function analyzeWithSelectedProvider(
  source: string,
  requestId: string,
  deps: ProviderDeps = defaultDeps,
): Promise<AIAnalysisResult> {
  const startTime = performance.now();
  const elapsed = () => Math.round(performance.now() - startTime);
  const attempts: ProviderAttempt[] = [];

  const geminiKey = Boolean(process.env.GEMINI_API_KEY?.trim());
  const geminiQuota = geminiKey ? quotaBlock("gemini") : undefined;
  const openRouterKey = Boolean(process.env.OPENROUTER_API_KEY?.trim());
  const openRouterQuota = openRouterKey ? quotaBlock("openrouter") : undefined;

  const candidates: Candidate[] = [
    {
      id: "gemini",
      modelId: getGeminiModelId(),
      skip: !geminiKey
        ? { provider: "gemini", outcome: "skipped", category: "configuration", message: "Gemini is not configured on the server.", status: 503 }
        : geminiQuota ? { provider: "gemini", outcome: "skipped", category: "quota_exhausted", message: geminiQuota.message, status: 429, providerStatus: 429, retryAt: geminiQuota.retryAt } : undefined,
      capMs: GEMINI_WITH_FALLBACK_MS,
      run: async (timeoutMs) => ({ analysis: await deps.gemini(source, requestId, timeoutMs), modelId: getGeminiModelId() }),
    },
    compatibleCandidate("groq", () => getGroqConfig(), GROQ_TIMEOUT_MS, deps.groq, source, requestId),
    compatibleCandidate("cloudflare", () => getCloudflareConfig(), CLOUDFLARE_TIMEOUT_MS, deps.cloudflare, source, requestId),
    {
      id: "openrouter",
      modelId: "",
      skip: !openRouterKey
        ? { provider: "openrouter", outcome: "skipped", category: "configuration", message: "OpenRouter is not configured on the server.", status: 503 }
        : openRouterQuota ? { provider: "openrouter", outcome: "skipped", category: "quota_exhausted", message: openRouterQuota.message, status: 429, providerStatus: 429, providerCode: "FREE_TIER_DAILY_LIMIT", retryAt: openRouterQuota.retryAt } : undefined,
      capMs: OPENROUTER_REQUEST_TIMEOUT_MS,
      run: (timeoutMs) => deps.openrouter(source, requestId, timeoutMs),
    },
  ];

  for (const [index, candidate] of candidates.entries()) {
    if (candidate.skip) {
      attempts.push(candidate.skip);
      continue;
    }
    const laterUsable = candidates.slice(index + 1).some((later) => !later.skip);
    const remainingMs = ANALYSIS_DEADLINE_MS - elapsed();
    if (remainingMs < MIN_ATTEMPT_MS) {
      attempts.push({ provider: candidate.id, outcome: "skipped", category: "timeout", message: `Too little time remained (${Math.max(0, Math.round(remainingMs / 1000))}s) to try ${PROVIDER_NAME[candidate.id]}.`, status: 504 });
      continue;
    }
    // Gemini keeps its own full timeout when nothing else could run (preserves the earlier behaviour).
    let timeoutMs: number | undefined;
    if (candidate.id === "gemini") timeoutMs = laterUsable ? Math.min(GEMINI_WITH_FALLBACK_MS, remainingMs) : undefined;
    else timeoutMs = Math.max(MIN_ATTEMPT_MS, Math.min(candidate.capMs ?? remainingMs, remainingMs - (laterUsable ? LATER_PROVIDER_RESERVE_MS : 0)));

    const attemptStartedAt = performance.now();
    try {
      const result = await candidate.run(timeoutMs);
      const previous = attempts.find((attempt) => attempt.outcome === "failed" || attempt.category === "quota_exhausted");
      Sentry.getIsolationScope().setTag("ai_provider", previous ? `${candidate.id}_fallback` : candidate.id);
      Sentry.getIsolationScope().setTag("ai_model", result.modelId);
      console.info("[AI Orchestrator]", JSON.stringify({ requestId, provider: candidate.id, outcome: "success", durationMs: Math.round(performance.now() - attemptStartedAt) }));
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
      attempts.push(attempt);
      console.warn("[AI Orchestrator]", JSON.stringify({ requestId, provider: candidate.id, outcome: "failed", category: attempt.category, status: attempt.status, durationMs: Math.round(performance.now() - attemptStartedAt) }));
      Sentry.getIsolationScope().setTag(`${candidate.id}_failed`, "true");
      if (!shouldTryNextProvider(attempt.category)) break;
    }
  }

  throw combinedFailure(attempts);
}
