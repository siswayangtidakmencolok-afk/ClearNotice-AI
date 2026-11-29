import type { AIProviderId } from "./types";

/**
 * Remembers an exhausted account-wide quota until the reset time the provider reported, so the
 * server does not keep calling a provider that is certain to answer 429.
 *
 * Scope: this is process memory. On serverless hosting each warm function instance keeps its own
 * copy and a cold start begins empty, so at most one wasted call per instance can still occur.
 * Only a provider-stated reset time is used; nothing is guessed.
 */
type QuotaBlock = { until: number; message: string };

const blocks = new Map<AIProviderId, QuotaBlock>();
const MAX_BLOCK_MS = 36 * 60 * 60 * 1000;

export function recordQuotaExhausted(provider: AIProviderId, retryAt: string | undefined, message: string, now = Date.now()) {
  const until = retryAt ? Date.parse(retryAt) : Number.NaN;
  if (!Number.isFinite(until) || until <= now || until - now > MAX_BLOCK_MS) return;
  blocks.set(provider, { until, message });
}

export function quotaBlock(provider: AIProviderId, now = Date.now()) {
  const block = blocks.get(provider);
  if (!block) return undefined;
  if (block.until <= now) {
    blocks.delete(provider);
    return undefined;
  }
  return { retryAt: new Date(block.until).toISOString(), message: block.message };
}

/** Test helper: forget all recorded quota blocks. */
export function resetQuotaBlocks() {
  blocks.clear();
}
