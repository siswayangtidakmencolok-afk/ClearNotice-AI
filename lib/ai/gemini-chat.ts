import { createGeminiClient } from "@/lib/ai/gemini-client";
import * as Sentry from "@sentry/nextjs";
import { getGeminiModelId } from "@/lib/gemini";
import type { Deadline } from "@/lib/ai/request-deadline";

const REQUEST_TIMEOUT_MS = 35_000;
const PRIMARY_WITH_FALLBACK_TIMEOUT_MS = 15_000;

const RETRY_PAUSE_MS = 1_200;

/**
 * Runs the request, retrying once on a transient overload (HTTP 503). Each attempt gets its
 * timeout from `attemptTimeoutMs`; a retry is skipped when no attempt budget remains for it.
 */
async function retryTransientGemini<T>(
  operation: (timeoutMs: number, attempt: number) => Promise<T>,
  attemptTimeoutMs: () => number | undefined,
  maxAttempts = 2,
  retryOnTimeout = false,
): Promise<T> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const timeoutMs = attemptTimeoutMs();
    if (timeoutMs === undefined) throw new Error("Gemini retry skipped: no time budget left.");
    try {
      return await operation(timeoutMs, attempt);
    } catch (error) {
      const status =
        typeof error === "object" && error !== null && "status" in error
          ? Number((error as { status?: unknown }).status)
          : undefined;

      const message =
        error instanceof Error ? error.message : "";

      // The SDK reports its own httpOptions timeout as ApiError 504 (DEADLINE_EXCEEDED); the abort signal as AbortError.
      const timedOut = status === 504 || (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError"));
      const isTransient =
        status === 503 ||
        /UNAVAILABLE|high demand|overloaded/i.test(message) ||
        // With a separate fallback model, a timeout or a per-model rate limit (429) is worth one retry there.
        (retryOnTimeout && (timedOut || status === 429));

      if (!isTransient || attempt === maxAttempts) {
        throw error;
      }

      console.warn("[Gemini chat] Temporary provider overload. Retrying.", {
        attempt,
        status,
      });

      await new Promise((resolve) => setTimeout(resolve, RETRY_PAUSE_MS));
    }
  }

  throw new Error("Gemini retry attempts exhausted.");
}

export type GeminiChatTurn = {
  role: "user" | "assistant";
  content: string;
};

export type GeminiChatResult = {
  text: string;
  modelId: string;
  durationMs: number;
};

export async function generateGeminiChat(
  systemInstruction: string,
  history: GeminiChatTurn[],
  userMessage: string,
  requestId: string,
  options: { deadline?: Deadline; reserveMs?: number } = {},
): Promise<GeminiChatResult> {
  // Gemini Developer API (GEMINI_API_KEY) or Vertex AI (ADC); see lib/ai/gemini-client.ts.
  const client = createGeminiClient();
  if (!client) {
    throw new Error("Gemini is not configured on the server.");
  }

  const primaryModelId = getGeminiModelId();
  // Optional: a second Gemini model used for the retry after the primary returns a transient
  // overload (503). Measured 2026-12-02: gemini-3.8-flash returned 503 UNAVAILABLE after ~29 s while
  // gemini-3.5-flash-lite answered in ~2 s.
  const fallbackModelId = process.env.GEMINI_FALLBACK_MODEL?.trim() || undefined;
  let modelId = primaryModelId;
  const startedAt = performance.now();

  const contents = [
    ...history.slice(-12).map((turn) => ({
      role: turn.role === "assistant" ? "model" as const : "user" as const,
      parts: [{ text: turn.content }],
    })),
    {
      role: "user" as const,
      parts: [{ text: userMessage }],
    },
  ];

  try {
    const { deadline, reserveMs = 0 } = options;
    // With a deadline, every attempt (including the retry) must end before the time kept for the fallback.
    // With a fallback model, the primary attempt is capped so the retry on the fallback model keeps time.
    let attemptsStarted = 0;
    const attemptTimeoutMs = () => {
      attemptsStarted += 1;
      const cap = fallbackModelId && attemptsStarted === 1 ? PRIMARY_WITH_FALLBACK_TIMEOUT_MS : REQUEST_TIMEOUT_MS;
      if (!deadline) return cap;
      try { return deadline.stepTimeoutMs("Gemini generation", cap, reserveMs); } catch { return undefined; }
    };
    const response = await retryTransientGemini((timeoutMs, attempt) =>
  Sentry.startSpan(
    { name: "Gemini assistant chat", op: "gen_ai.request" },
    () => client.models.generateContent({
      model: (modelId = attempt > 1 && fallbackModelId ? fallbackModelId : primaryModelId),
      contents,
      config: {
        systemInstruction,
        temperature: 0.3,
        maxOutputTokens: 4096,
        abortSignal: AbortSignal.timeout(timeoutMs),
        httpOptions: {
          timeout: timeoutMs,
          retryOptions: { attempts: 1 },
        },
      },
    }),
  ),
  attemptTimeoutMs,
  2,
  Boolean(fallbackModelId),
);

    const text = response.text?.trim();

    if (!text) {
      throw new Error("Gemini returned an empty chat response.");
    }

    const durationMs = Math.round(performance.now() - startedAt);

    console.info("[Gemini chat diagnostic]", JSON.stringify({
      requestId,
      modelId,
      durationMs,
      category: "provider_success",
    }));

    return { text, modelId, durationMs };
  } catch (error) {
    const apiError = error as {
  status?: number;
  code?: number | string;
  message?: string;
};

const safeMessage = (
  apiError?.message ?? "Unknown Gemini API error"
)
  .replace(/(key|token|password|secret)\s*[:=]\s*\S+/gi, "$1=[REDACTED]")
  .slice(0, 300);

console.error("[Gemini chat diagnostic]", JSON.stringify({
  requestId,
  modelId,
  durationMs: Math.round(performance.now() - startedAt),
  category: "provider_failure",
  errorType: error instanceof Error ? error.name : "UnknownError",
  status: apiError?.status,
  code: apiError?.code,
  message: safeMessage,
}));

    throw error;
  }
}
