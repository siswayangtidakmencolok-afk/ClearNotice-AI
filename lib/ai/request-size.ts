import type { AIProviderId } from "./types";

/**
 * Request-size estimates for provider calls. The UI's character limit (what a user may paste) and a
 * provider's request limit (what one call may carry) are separate: large documents are split into
 * parts that fit, and a provider whose limit a request would exceed is skipped without a call.
 *
 * Estimates are deliberately rough (characters / 3.5, which over-counts Indonesian and English text
 * slightly) and include the system prompt, the JSON schema, the document text and the output budget.
 */
export const CHARS_PER_TOKEN = 3.5;
/** Output budget counted into every analysis request estimate. */
export const ANALYSIS_OUTPUT_TOKENS = 3_000;

export function estimateTokens(text: string) {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

/**
 * Default per-request limits (input + reserved output), overridable with <PROVIDER>_MAX_REQUEST_TOKENS.
 * Groq's free tier rejects requests above its per-minute token budget with HTTP 413 (observed
 * 2026-12-03 with a 27.5k-character notice); the others accept far larger requests, but output time,
 * not context size, limits them, so large documents are split anyway (lib/analysis/chunk-plan.ts).
 */
const DEFAULT_LIMITS: Record<AIProviderId, number> = {
  ariaseta: 32_000,
  gemini: 120_000,
  groq: 8_000,
  cloudflare: 24_000,
  openrouter: 32_000,
};
const ENV_NAME: Record<AIProviderId, string> = {
  ariaseta: "ARIASETA_MAX_REQUEST_TOKENS",
  gemini: "GEMINI_MAX_REQUEST_TOKENS",
  groq: "GROQ_MAX_REQUEST_TOKENS",
  cloudflare: "CLOUDFLARE_MAX_REQUEST_TOKENS",
  openrouter: "OPENROUTER_MAX_REQUEST_TOKENS",
};

/** Limits learned from HTTP 413 responses; a request at least this large is not sent again for a while. */
const OBSERVED_LIMIT_MS = 30 * 60 * 1000;
const observed = new Map<AIProviderId, { tokens: number; until: number }>();

export function providerRequestLimit(provider: AIProviderId, env: Record<string, string | undefined> = process.env, now = Date.now()) {
  const configured = Number.parseInt(env[ENV_NAME[provider]] ?? "", 10);
  const base = Number.isFinite(configured) && configured >= 1_000 ? configured : DEFAULT_LIMITS[provider];
  const learned = observed.get(provider);
  if (learned && learned.until <= now) observed.delete(provider);
  return learned && learned.until > now ? Math.min(base, learned.tokens) : base;
}

/** After a 413, requests of this size (or larger) skip the provider; smaller ones may still use it. */
export function recordRequestTooLarge(provider: AIProviderId, estimatedTokens: number, now = Date.now()) {
  const tokens = Math.max(1_000, Math.floor(estimatedTokens * 0.8));
  const current = observed.get(provider);
  if (!current || current.until <= now || tokens < current.tokens) observed.set(provider, { tokens, until: now + OBSERVED_LIMIT_MS });
}

/** Test helper. */
export function resetObservedLimits() {
  observed.clear();
}
