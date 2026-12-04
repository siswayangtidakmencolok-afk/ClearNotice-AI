import { planParts, type DocumentPart } from "./chunk-plan";

/**
 * Browser side of large-document analysis. Each part is its own request (its own 55 s server budget,
 * inside Netlify's 60 s function limit), a few at a time; then one merge request builds the brief.
 *
 * Retries are reduced, never identical:
 * - A part that failed because it was too large (HTTP 413 / request_too_large) or for a transient
 *   reason (timeout, provider outage, rate limit, network, invalid output) gets one second round as
 *   two halves, which need less output and so finish faster. A part that cannot be halved is resent
 *   once only for transient failures.
 * - Authentication, balance, configuration and consent failures are not retried.
 * - Parts that still fail are passed to the merge step as failed, so the result is reported as partial
 *   with their paragraph ranges instead of silently leaving text out.
 */
export const PART_CONCURRENCY = 5;
const PART_REQUEST_TIMEOUT_MS = 65_000;
const MERGE_REQUEST_TIMEOUT_MS = 65_000;
const NO_RETRY = new Set(["authentication_or_permission", "payment_required", "configuration", "consent_required", "invalid_request_or_config"]);

export type PartsProgress = { stage: "analyzing" | "retrying" | "merging"; completed: number; total: number; failed: number };

export type PartOutcome = {
  index: number;
  firstParagraph: number;
  lastParagraph: number;
  ok: boolean;
  provider?: string;
  modelId?: string;
  fallbackFrom?: string;
  analysis?: unknown;
  reason?: string;
  category?: string;
};

type Body = Record<string, unknown>;
type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

async function readBody(response: Response): Promise<Body> {
  try { return await response.json() as Body; } catch { return {}; }
}

/** Splits a part into two halves with the same paragraph numbering; [] when it cannot be split. */
export function halve(part: DocumentPart): DocumentPart[] {
  const target = Math.max(400, Math.ceil(part.text.length / 2));
  const pieces = planParts(part.text, target);
  if (pieces.length < 2) return [];
  const single = part.firstParagraph === part.lastParagraph;
  return pieces.map((piece) => ({
    index: part.index,
    firstParagraph: single ? part.firstParagraph : part.firstParagraph - 1 + piece.firstParagraph,
    lastParagraph: single ? part.lastParagraph : part.firstParagraph - 1 + piece.lastParagraph,
    text: piece.text,
  }));
}

/** Runs `run` over `items` with at most `limit` in flight. */
async function pool<T, R>(items: T[], limit: number, run: (item: T) => Promise<R>, stop?: () => boolean) {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length && !stop?.()) {
      const position = next++;
      results[position] = await run(items[position]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

export async function analyzeInParts(options: {
  source: string;
  paragraphPages: Array<number | null>;
  fetchImpl?: FetchLike;
  onProgress?: (progress: PartsProgress) => void;
  concurrency?: number;
  isCancelled?: () => boolean;
}) {
  const fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
  const concurrency = options.concurrency ?? PART_CONCURRENCY;
  const source = options.source.trim();
  const planned = planParts(source);
  const total = planned.length;
  let completed = 0;
  let failed = 0;
  const report = (stage: PartsProgress["stage"]) => options.onProgress?.({ stage, completed, total, failed });

  const send = async (part: DocumentPart): Promise<PartOutcome> => {
    const base = { index: part.index, firstParagraph: part.firstParagraph, lastParagraph: part.lastParagraph };
    try {
      const response = await fetchImpl("/api/analyze/part", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: part.text, index: part.index, total, firstParagraph: part.firstParagraph, lastParagraph: part.lastParagraph, consentToAI: true }),
        signal: AbortSignal.timeout(PART_REQUEST_TIMEOUT_MS),
      });
      const body = await readBody(response);
      if (response.ok && body.analysis) {
        return { ...base, ok: true, provider: String(body.provider ?? ""), modelId: String(body.modelId ?? ""), fallbackFrom: body.fallbackFrom ? String(body.fallbackFrom) : undefined, analysis: body.analysis };
      }
      const category = typeof body.category === "string" ? body.category : response.status === 413 ? "request_too_large" : undefined;
      return { ...base, ok: false, category, reason: typeof body.error === "string" ? body.error : `The part request failed (HTTP ${response.status}).` };
    } catch (error) {
      const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
      return { ...base, ok: false, category: timedOut ? "timeout" : "network", reason: timedOut ? "The part took too long to analyse." : "The part request could not reach the server." };
    }
  };

  // First pass.
  report("analyzing");
  const first = await pool(planned, concurrency, async (part) => {
    const outcome = await send(part);
    completed += 1;
    if (!outcome.ok) failed += 1;
    report("analyzing");
    return outcome;
  }, options.isCancelled);
  if (options.isCancelled?.()) return undefined;

  // Second round for retryable failures: halves where possible, otherwise one resend (transient only).
  const outcomes: PartOutcome[] = [];
  const retries: Array<{ slot: number; part: DocumentPart }> = [];
  first.forEach((outcome, position) => {
    const part = planned[position];
    if (outcome.ok || NO_RETRY.has(outcome.category ?? "")) { outcomes.push(outcome); return; }
    const halves = halve(part);
    if (halves.length) halves.forEach((half) => retries.push({ slot: outcomes.length, part: half }));
    else if (outcome.category !== "request_too_large") retries.push({ slot: outcomes.length, part });
    else { outcomes.push(outcome); return; }
    outcomes.push(outcome); // placeholder, replaced below
  });
  if (retries.length) {
    report("retrying");
    const retried = await pool(retries, concurrency, (item) => send(item.part), options.isCancelled);
    if (options.isCancelled?.()) return undefined;
    const bySlot = new Map<number, PartOutcome[]>();
    retries.forEach((item, position) => bySlot.set(item.slot, [...(bySlot.get(item.slot) ?? []), retried[position]]));
    const replaced: PartOutcome[] = [];
    outcomes.forEach((outcome, slot) => replaced.push(...(bySlot.get(slot) ?? [outcome])));
    outcomes.splice(0, outcomes.length, ...replaced);
    failed = planned.filter((_, position) => (bySlot.get(position) ?? [first[position]]).some((item) => !item.ok)).length;
  }

  // Unique, ordered indexes for the merge step (halves share their part's index).
  const ordered = outcomes
    .sort((a, b) => a.index - b.index || a.firstParagraph - b.firstParagraph)
    .map((outcome, position) => ({ ...outcome, index: position + 1 }));
  if (!ordered.some((outcome) => outcome.ok)) {
    const reasons = [...new Set(ordered.map((outcome) => outcome.reason).filter(Boolean))].slice(0, 2).join(" ");
    throw new Error(`No part of the document could be analysed, so no result was produced. ${reasons}`.trim());
  }

  report("merging");
  const response = await fetchImpl("/api/analyze/merge", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      source,
      paragraphPages: options.paragraphPages,
      consentToAI: true,
      parts: ordered.map(({ index, firstParagraph, lastParagraph, ok, provider, modelId, fallbackFrom, analysis, reason }) => ({ index, firstParagraph, lastParagraph, ok, provider, modelId, fallbackFrom, analysis, reason })),
    }),
    signal: AbortSignal.timeout(MERGE_REQUEST_TIMEOUT_MS),
  });
  const body = await readBody(response);
  if (!response.ok || !body.analysis) throw new Error(typeof body.error === "string" ? body.error : `Combining the document parts failed (HTTP ${response.status}).`);
  return body as { analysis: unknown; provider?: string; modelId?: string; fallbackFrom?: string };
}
