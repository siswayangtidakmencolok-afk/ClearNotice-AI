import { MAX_SOURCE_CHARS, planParts, type DocumentPart } from "./chunk-plan";
import { describeNonJson } from "../read-json-response";

/**
 * Browser side of document analysis, for every document: pasted or uploaded, short or long. A text of
 * up to ~3,000 characters is one part; a longer one is split on paragraph boundaries (chunk-plan.ts).
 * Each part is its own request (its own server budget, inside the platform's function time limit), a
 * few at a time; then one merge request maps the evidence against the whole text and builds the brief.
 *
 * Nothing is sent when the text is empty or longer than MAX_SOURCE_CHARS (AnalysisInputError).
 *
 * Retries are reduced, never identical:
 * - A part that failed because it was too large (HTTP 413 / request_too_large) or for a transient
 *   reason (timeout, gateway error page, provider outage, rate limit, network, invalid output) gets one
 *   second round as two halves, which need less output and so finish faster. A part that cannot be
 *   halved is resent once only for transient failures.
 * - Authentication, balance, configuration and consent failures are not retried.
 * - Parts that still fail are passed to the merge step as failed, so the result is reported as partial
 *   with their paragraph ranges instead of silently leaving text out.
 * - With a `cache` (one per text), a part that already succeeded is not sent again: running the analysis
 *   again after a failure only sends the parts that failed (and the merge). A failed part whose two
 *   halves both succeeded earlier is not sent again either.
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
  durationMs?: number;
  analysis?: unknown;
  reason?: string;
  category?: string;
};

/** Successful part results by request (numbering and text), kept for one text so a retry reuses them. */
export type PartResultCache = Map<string, PartOutcome>;

/** The text cannot be analysed as given; raised before any request is made. */
export class AnalysisInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AnalysisInputError";
  }
}

/** Why a text cannot be analysed (empty, or over the limit), or undefined when it can. Nothing is ever cut. */
export function sourceProblem(source: string): string | undefined {
  if (!source.trim()) return "Paste an announcement or upload a document before analyzing.";
  if (source.length > MAX_SOURCE_CHARS) {
    return `The text is ${(source.length - MAX_SOURCE_CHARS).toLocaleString("en-US")} characters over the ${MAX_SOURCE_CHARS.toLocaleString("en-US")}-character limit. Remove some text before running the analysis; nothing is cut automatically.`;
  }
  return undefined;
}

type Body = Record<string, unknown>;
type FetchLike = (url: string, init: RequestInit) => Promise<Response>;
/** One part request: the part and the part count its prompt states. */
type PartRequest = { part: DocumentPart; total: number };

async function readBody(response: Response): Promise<Body> {
  try { return await response.json() as Body; } catch { return {}; }
}

const isJson = (response: Response) => (response.headers.get("content-type") ?? "").toLowerCase().includes("application/json");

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

/**
 * Requests for the smaller pieces of a failed part (halve: whole paragraphs, about half the size each,
 * so usually two or three pieces). When the whole text was a single part, its pieces are numbered as
 * parts 1..n of n, so each is analysed as one part of a larger document.
 */
function halfRequests(part: DocumentPart, total: number): PartRequest[] {
  const halves = halve(part);
  if (total === 1) return halves.map((half, position) => ({ part: { ...half, index: position + 1 }, total: halves.length }));
  return halves.map((half) => ({ part: half, total }));
}

const cacheKey = ({ part, total }: PartRequest) => `${total}|${part.index}|${part.firstParagraph}-${part.lastParagraph}|${part.text}`;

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
  /** Successful results of earlier runs over this same text; reused, and extended with this run's. */
  cache?: PartResultCache;
  /** Identifier sent with every request of this run, so server logs can be correlated (no content). */
  runId?: string;
}) {
  const problem = sourceProblem(options.source);
  if (problem) throw new AnalysisInputError(problem);
  const fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
  const concurrency = options.concurrency ?? PART_CONCURRENCY;
  const cache = options.cache;
  const source = options.source.trim();
  const planned = planParts(source);
  const total = planned.length;
  let completed = 0;
  let failed = 0;
  const report = (stage: PartsProgress["stage"]) => options.onProgress?.({ stage, completed, total, failed });

  const send = async (request: PartRequest): Promise<PartOutcome> => {
    const { part } = request;
    const key = cacheKey(request);
    const known = cache?.get(key);
    if (known) return known;
    const base = { index: part.index, firstParagraph: part.firstParagraph, lastParagraph: part.lastParagraph };
    try {
      const response = await fetchImpl("/api/analyze/part", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: part.text, index: part.index, total: request.total, firstParagraph: part.firstParagraph, lastParagraph: part.lastParagraph, consentToAI: true, runId: options.runId }),
        signal: AbortSignal.timeout(PART_REQUEST_TIMEOUT_MS),
      });
      if (!isJson(response) && response.status >= 500) {
        // A platform error page instead of an API answer: the function was stopped (gateway timeout) or unavailable.
        return { ...base, ok: false, category: response.status === 504 ? "timeout" : "provider_service_failure", reason: response.status === 504 ? "The server did not finish this part in time (HTTP 504)." : `The server was unavailable for this part (HTTP ${response.status}).` };
      }
      const body = await readBody(response);
      if (response.ok && body.analysis) {
        const outcome: PartOutcome = {
          ...base, ok: true, provider: String(body.provider ?? ""), modelId: String(body.modelId ?? ""),
          fallbackFrom: body.fallbackFrom ? String(body.fallbackFrom) : undefined,
          durationMs: typeof body.durationMs === "number" ? body.durationMs : undefined,
          analysis: body.analysis,
        };
        cache?.set(key, outcome);
        return outcome;
      }
      const category = typeof body.category === "string" ? body.category : response.status === 413 ? "request_too_large" : undefined;
      return { ...base, ok: false, category, reason: typeof body.error === "string" ? body.error : `The part request failed (HTTP ${response.status}).` };
    } catch (error) {
      const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
      return { ...base, ok: false, category: timedOut ? "timeout" : "network", reason: timedOut ? "The part took too long to analyse." : "The part request could not reach the server." };
    }
  };

  /** Results already known for a planned part: the part itself, or both of its halves. */
  const knownResults = (part: DocumentPart): PartOutcome[] | undefined => {
    if (!cache) return undefined;
    const whole = cache.get(cacheKey({ part, total }));
    if (whole) return [whole];
    const halves = halfRequests(part, total).map((request) => cache.get(cacheKey(request)));
    return halves.length && halves.every(Boolean) ? halves as PartOutcome[] : undefined;
  };

  // results[position]: the outcomes covering planned part `position` (the part itself, or its halves).
  const results: PartOutcome[][] = planned.map(() => []);

  // First pass.
  report("analyzing");
  await pool(planned.map((part, position) => ({ part, position })), concurrency, async ({ part, position }) => {
    results[position] = knownResults(part) ?? [await send({ part, total })];
    completed += 1;
    if (results[position].some((outcome) => !outcome.ok)) failed += 1;
    report("analyzing");
  }, options.isCancelled);
  if (options.isCancelled?.()) return undefined;

  // Second round for retryable failures: halves where possible, otherwise one resend (transient only).
  const retries: Array<{ position: number; request: PartRequest }> = [];
  planned.forEach((part, position) => {
    const [outcome] = results[position];
    if (results[position].length !== 1 || outcome.ok || NO_RETRY.has(outcome.category ?? "")) return;
    const halves = halfRequests(part, total);
    if (halves.length) halves.forEach((request) => retries.push({ position, request }));
    else if (outcome.category !== "request_too_large") retries.push({ position, request: { part, total } });
  });
  if (retries.length) {
    report("retrying");
    const retried = await pool(retries, concurrency, (item) => send(item.request), options.isCancelled);
    if (options.isCancelled?.()) return undefined;
    const replaced = new Map<number, PartOutcome[]>();
    retries.forEach((item, position) => replaced.set(item.position, [...(replaced.get(item.position) ?? []), retried[position]]));
    replaced.forEach((outcomes, position) => { results[position] = outcomes; });
    failed = results.filter((outcomes) => outcomes.some((outcome) => !outcome.ok)).length;
  }

  // Unique, ordered indexes for the merge step (halves of a part share its index).
  const ordered = results.flat()
    .sort((a, b) => a.index - b.index || a.firstParagraph - b.firstParagraph)
    .map((outcome, position) => ({ ...outcome, index: position + 1 }));
  if (!ordered.some((outcome) => outcome.ok)) {
    const reasons = [...new Set(ordered.map((outcome) => outcome.reason).filter(Boolean))].slice(0, 2).join(" ");
    throw new Error(`No part of the document could be analysed, so no result was produced. ${reasons}`.trim());
  }

  report("merging");
  // With a cache the analysed parts survive a failed merge, and a new run does not send them again.
  const kept = cache ? " The parts already analysed are kept: running the analysis again does not send them again." : "";
  let response: Response;
  try {
    response = await fetchImpl("/api/analyze/merge", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        source,
        paragraphPages: options.paragraphPages,
        consentToAI: true,
        runId: options.runId,
        parts: ordered.map(({ index, firstParagraph, lastParagraph, ok, provider, modelId, fallbackFrom, durationMs, analysis, reason }) => ({ index, firstParagraph, lastParagraph, ok, provider, modelId, fallbackFrom, durationMs, analysis, reason })),
      }),
      signal: AbortSignal.timeout(MERGE_REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) throw error;
    throw new Error(`Combining the analysed parts failed: the server could not be reached.${kept}`);
  }
  if (!isJson(response) && response.status >= 500) throw new Error(`${describeNonJson(response.status)}${kept}`);
  const body = await readBody(response);
  if (!response.ok || !body.analysis) throw new Error(`${typeof body.error === "string" ? body.error : `Combining the document parts failed (HTTP ${response.status}).`}${kept}`);
  return body as { analysis: unknown; provider?: string; modelId?: string; fallbackFrom?: string };
}
