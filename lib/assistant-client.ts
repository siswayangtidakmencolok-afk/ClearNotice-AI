/** Browser-side helpers for the AI Assistant page (no server imports). */

export type AnswerMode = "documents" | "general" | "no_evidence";

export type ChatAnswerPayload = {
  answer?: string;
  durationMs?: number;
  mode?: AnswerMode;
  provider?: string;
  fallbackUsed?: boolean;
};

const PROVIDER_NAMES: Record<string, string> = { gemini: "Gemini", openrouter: "OpenRouter", langflow: "Langflow" };

/** Short label telling the user what an answer is based on. */
export function answerBasisLabel(mode: AnswerMode | undefined, provider: string | undefined) {
  const name = provider ? PROVIDER_NAMES[provider] ?? provider : undefined;
  if (mode === "documents") return `Based on documents${name ? ` · ${name}` : ""}`;
  if (mode === "general") return `General AI knowledge, no document evidence${name ? ` · ${name}` : ""}`;
  if (mode === "no_evidence") return "No matching document evidence · not an AI answer";
  return name ? `AI response · ${name}` : "AI response";
}

/** Validates a successful payload; throws when there is no usable answer. */
export function requireAnswer(payload: ChatAnswerPayload) {
  const answer = payload.answer?.trim();
  if (!answer) throw new Error("The server response did not include an answer. Please retry.");
  return answer;
}

/** User-facing message for a failed request; never shows stack traces or raw internals. */
export function describeChatFailure(error: unknown) {
  if (error instanceof Error) {
    if (error.name === "TimeoutError" || error.name === "AbortError") return "The AI Assistant took too long to answer. Please retry.";
    if (error.name === "TypeError") return "Could not reach the server. Check your connection and retry.";
    return error.message || "The AI Assistant could not answer. Please retry.";
  }
  return "The AI Assistant could not answer. Please retry.";
}
