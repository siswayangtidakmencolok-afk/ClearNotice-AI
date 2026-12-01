import { GoogleGenAI } from "@google/genai";
import * as Sentry from "@sentry/nextjs";
import { getGeminiModelId } from "@/lib/gemini";
import type { Deadline } from "@/lib/ai/request-deadline";

const REQUEST_TIMEOUT_MS = 35_000;

const RETRY_PAUSE_MS = 1_200;

/**
 * Runs the request, retrying once on a transient overload (HTTP 503). Each attempt gets its
 * timeout from `attemptTimeoutMs`; a retry is skipped when no attempt budget remains for it.
 */
async function retryTransientGemini<T>(
  operation: (timeoutMs: number) => Promise<T>,
  attemptTimeoutMs: () => number | undefined,
  maxAttempts = 2,
): Promise<T> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const timeoutMs = attemptTimeoutMs();
    if (timeoutMs === undefined) throw new Error("Gemini retry skipped: no time budget left.");
    try {
      return await operation(timeoutMs);
    } catch (error) {
      const status =
        typeof error === "object" && error !== null && "status" in error
          ? Number((error as { status?: unknown }).status)
          : undefined;

      const message =
        error instanceof Error ? error.message : "";

      const isTransient =
        status === 503 ||
        /UNAVAILABLE|high demand|overloaded/i.test(message);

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
  const apiKey = process.env.GEMINI_API_KEY?.trim();

  if (!apiKey) {
    throw new Error("Gemini is not configured on the server.");
  }

  const modelId = getGeminiModelId();
  const client = new GoogleGenAI({ apiKey });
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
    const attemptTimeoutMs = () => {
      if (!deadline) return REQUEST_TIMEOUT_MS;
      try { return deadline.stepTimeoutMs("Gemini generation", REQUEST_TIMEOUT_MS, reserveMs); } catch { return undefined; }
    };
    const response = await retryTransientGemini((timeoutMs) =>
  Sentry.startSpan(
    { name: "Gemini assistant chat", op: "gen_ai.request" },
    () => client.models.generateContent({
      model: modelId,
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
