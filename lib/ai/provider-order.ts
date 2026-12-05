import type { AIErrorCategory, AIProviderId } from "./types.ts";
import { isGeminiConfigured } from "./gemini-client.ts";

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

/** Known provider names from a comma-separated list, in order, without duplicates. */
function parseOrder(raw: string): AIProviderId[] {
  const order: AIProviderId[] = [];
  const ignored: string[] = [];
  for (const entry of raw.split(",").map((item) => item.trim().toLowerCase()).filter(Boolean)) {
    if (KNOWN.has(entry as AIProviderId)) { if (!order.includes(entry as AIProviderId)) order.push(entry as AIProviderId); }
    else ignored.push(entry);
  }
  if (ignored.length) {
    console.warn("[AI provider order]", JSON.stringify({ ignored, reason: "not an integrated provider (grok has no integration in ClearNotice)" }));
  }
  return order;
}

export function getProviderOrder(env: Record<string, string | undefined> = process.env): AIProviderId[] {
  const raw = env.AI_PROVIDER_ORDER?.trim();
  if (!raw) return [...DEFAULT_PROVIDER_ORDER];
  const order = parseOrder(raw);
  return order.length ? order : [...DEFAULT_PROVIDER_ORDER];
}

/**
 * Whether a provider has the credentials it needs, decided from environment variables only (no
 * network call). Used to pick the document provider when DOCUMENT_PROVIDER_ORDER is not set.
 */
export function isProviderConfigured(id: AIProviderId, env: Record<string, string | undefined> = process.env): boolean {
  const present = (value: string | undefined) => Boolean(value?.trim());
  switch (id) {
    case "ariaseta": return present(env.ARIASETA_API_KEY);
    case "gemini": return isGeminiConfigured(env);
    case "groq": return present(env.GROQ_API_KEY);
    case "cloudflare": return present(env.CLOUDFLARE_API_TOKEN) && present(env.CLOUDFLARE_ACCOUNT_ID);
    case "openrouter": return present(env.OPENROUTER_API_KEY);
    default: return false;
  }
}

/**
 * Providers that may receive document text: analysis parts and the merge summary (which is built
 * from facts extracted from the document). Document text is never handed to a fallback provider
 * automatically. By default the first provider of AI_PROVIDER_ORDER that is actually configured is
 * used — still exactly one provider, so pasted text is never silently re-sent elsewhere, but a
 * deployment that configures only Gemini/Groq/Cloudflare/OpenRouter can still analyse documents
 * instead of failing on an unconfigured primary. A deployment that accepts fallback for documents
 * lists the providers explicitly in DOCUMENT_PROVIDER_ORDER, e.g. "ariaseta,gemini".
 */
export function getDocumentProviderOrder(env: Record<string, string | undefined> = process.env): AIProviderId[] {
  const raw = env.DOCUMENT_PROVIDER_ORDER?.trim();
  const explicit = raw ? parseOrder(raw) : [];
  if (explicit.length) return explicit;
  const order = getProviderOrder(env);
  return [order.find((id) => isProviderConfigured(id, env)) ?? order[0]];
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
