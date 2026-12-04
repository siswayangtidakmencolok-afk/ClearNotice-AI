import type { AIErrorCategory, AIProviderId } from "./types.ts";

/**
 * One provider order for both announcement analysis and the AI Assistant.
 *
 * AI_PROVIDER_ORDER (server-side, optional) is a comma-separated list such as
 * "ariaseta,gemini,openrouter". Unknown names are ignored with a warning; a provider that is listed
 * but not configured is skipped at request time without a network call. Grok is not integrated in
 * ClearNotice (no xAI client or credentials exist), so "grok" is reported and ignored.
 */
export const DEFAULT_PROVIDER_ORDER: AIProviderId[] = ["ariaseta", "gemini", "groq", "cloudflare", "openrouter"];
const KNOWN = new Set<AIProviderId>(DEFAULT_PROVIDER_ORDER);

export function getProviderOrder(env: Record<string, string | undefined> = process.env): AIProviderId[] {
  const raw = env.AI_PROVIDER_ORDER?.trim();
  if (!raw) return [...DEFAULT_PROVIDER_ORDER];
  const order: AIProviderId[] = [];
  const ignored: string[] = [];
  for (const entry of raw.split(",").map((item) => item.trim().toLowerCase()).filter(Boolean)) {
    if (KNOWN.has(entry as AIProviderId)) { if (!order.includes(entry as AIProviderId)) order.push(entry as AIProviderId); }
    else ignored.push(entry);
  }
  if (ignored.length) {
    console.warn("[AI provider order]", JSON.stringify({ ignored, reason: "not an integrated provider (grok has no integration in ClearNotice)" }));
  }
  return order.length ? order : [...DEFAULT_PROVIDER_ORDER];
}

/**
 * Failures that will not fix themselves within one request (bad key, no permission, no balance).
 * After one, the provider is skipped for a short time instead of being called again on every request.
 */
export const PERSISTENT_FAILURES: ReadonlySet<AIErrorCategory> = new Set(["authentication_or_permission", "payment_required"]);
const PERSISTENT_BLOCK_MS = 10 * 60 * 1000;
const persistent = new Map<AIProviderId, { until: number; category: AIErrorCategory; message: string }>();

export function recordPersistentFailure(provider: AIProviderId, category: AIErrorCategory, message: string, now = Date.now()) {
  if (PERSISTENT_FAILURES.has(category)) persistent.set(provider, { until: now + PERSISTENT_BLOCK_MS, category, message });
}

export function persistentFailure(provider: AIProviderId, now = Date.now()) {
  const block = persistent.get(provider);
  if (!block) return undefined;
  if (block.until <= now) { persistent.delete(provider); return undefined; }
  return { category: block.category, message: block.message, retryAt: new Date(block.until).toISOString() };
}

/** Test helper. */
export function resetPersistentFailures() {
  persistent.clear();
}
