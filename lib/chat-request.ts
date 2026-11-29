import type { ChatTurn } from "@/lib/ai/langflow-client";

const MAX_MESSAGE_CHARS = 4_000;
const MAX_HISTORY = 12;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ParsedChatRequest = { message: string; conversationId: string; history: ChatTurn[] };

/** Validates the chat request body; returns an error message for anything malformed. */
export function parseChatRequest(payload: unknown): ParsedChatRequest | { error: string; status: number } {
  if (!payload || typeof payload !== "object") return { error: "Request body must be a JSON object.", status: 400 };
  const { message, conversationId, history, consentToAI } = payload as Record<string, unknown>;
  if (consentToAI !== true) return { error: "Consent is required before sending your question to server-side AI processing.", status: 403 };
  if (typeof message !== "string" || !message.trim()) return { error: "Type a question first.", status: 400 };
  if (message.length > MAX_MESSAGE_CHARS) return { error: `Questions are limited to ${MAX_MESSAGE_CHARS.toLocaleString()} characters.`, status: 413 };
  if (typeof conversationId !== "string" || !UUID.test(conversationId)) return { error: "The conversation identifier is invalid. Start a new conversation.", status: 400 };
  const turns = history === undefined ? [] : history;
  if (!Array.isArray(turns) || turns.length > MAX_HISTORY) return { error: "The conversation history is invalid.", status: 400 };
  const valid = turns.every((turn) => turn && typeof turn === "object"
    && ((turn as ChatTurn).role === "user" || (turn as ChatTurn).role === "assistant")
    && typeof (turn as ChatTurn).text === "string" && (turn as ChatTurn).text.length <= 20_000);
  if (!valid) return { error: "The conversation history is invalid.", status: 400 };
  return { message: message.trim(), conversationId: conversationId.toLowerCase(), history: turns as ChatTurn[] };
}
