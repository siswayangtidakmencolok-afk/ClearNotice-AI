/**
 * One wall-clock budget shared by every step of a request (retrieval, primary provider,
 * fallback). Netlify synchronous functions stop at 60 s and that limit is not configurable
 * (docs.netlify.com/build/functions/configuration, checked 2026-12-01); Next.js `maxDuration`
 * does not raise it. Each step asks the deadline for a timeout instead of using a fixed one.
 */
export const CHAT_DEADLINE_MS = 50_000;
/** A step is not started with less time than this; it could not finish usefully. */
export const MIN_STEP_MS = 3_000;

export class DeadlineExceededError extends Error {
  constructor(public readonly stage: string) {
    super(`The request time budget was used up during ${stage}.`);
    this.name = "DeadlineExceededError";
  }
}

export type Deadline = {
  remainingMs(): number;
  /**
   * Timeout for the next step: at most `capMs`, and never past the deadline minus `reserveMs`
   * (time kept for a later step). Throws DeadlineExceededError when less than MIN_STEP_MS is left.
   */
  stepTimeoutMs(stage: string, capMs: number, reserveMs?: number): number;
};

export function createDeadline(totalMs = CHAT_DEADLINE_MS, now: () => number = () => performance.now()): Deadline {
  const endsAt = now() + totalMs;
  const remainingMs = () => Math.max(0, Math.round(endsAt - now()));
  return {
    remainingMs,
    stepTimeoutMs(stage, capMs, reserveMs = 0) {
      const available = Math.min(capMs, remainingMs() - reserveMs);
      if (available < MIN_STEP_MS) throw new DeadlineExceededError(stage);
      return available;
    },
  };
}
