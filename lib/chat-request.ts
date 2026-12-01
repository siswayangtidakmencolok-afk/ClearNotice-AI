import type { ChatTurn } from "@/lib/ai/langflow-client";

const MAX_MESSAGE_CHARS = 4_000;
export const MAX_HISTORY = 12;
/** One earlier turn; long assistant answers (with evidence lists) still fit. */
const MAX_TURN_CHARS = 8_000;
/** All earlier turns together, so a request stays well within provider context limits. */
const MAX_HISTORY_CHARS = 32_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ParsedChatRequest = { message: string; conversationId: string; history: ChatTurn[]; requireDocuments: boolean };

/** Validates the chat request body; returns an error message for anything malformed. */
export function parseChatRequest(payload: unknown): ParsedChatRequest | { error: string; status: number } {
  if (!payload || typeof payload !== "object") return { error: "Request body must be a JSON object.", status: 400 };
  const { message, conversationId, history, consentToAI, requireDocuments } = payload as Record<string, unknown>;
  if (consentToAI !== true) return { error: "Consent is required before sending your question to server-side AI processing.", status: 403 };
  if (typeof message !== "string" || !message.trim()) return { error: "Type a question first.", status: 400 };
  if (message.length > MAX_MESSAGE_CHARS) return { error: `Questions are limited to ${MAX_MESSAGE_CHARS.toLocaleString()} characters.`, status: 413 };
  if (typeof conversationId !== "string" || !UUID.test(conversationId)) return { error: "The conversation identifier is invalid. Start a new conversation.", status: 400 };
  if (requireDocuments !== undefined && typeof requireDocuments !== "boolean") return { error: "requireDocuments must be true or false.", status: 400 };
  const turns = history === undefined ? [] : history;
  if (!Array.isArray(turns) || turns.length > MAX_HISTORY) return { error: "The conversation history is invalid.", status: 400 };
  // Only the two conversational roles with non-empty text; anything else (system, tool, extra keys
  // used as roles) is rejected rather than forwarded to a provider.
  const valid = turns.every((turn) => turn && typeof turn === "object"
    && ((turn as ChatTurn).role === "user" || (turn as ChatTurn).role === "assistant")
    && typeof (turn as ChatTurn).text === "string" && (turn as ChatTurn).text.trim().length > 0
    && (turn as ChatTurn).text.length <= MAX_TURN_CHARS);
  if (!valid) return { error: "The conversation history is invalid.", status: 400 };
  const total = (turns as ChatTurn[]).reduce((sum, turn) => sum + turn.text.length, 0);
  if (total > MAX_HISTORY_CHARS) return { error: "The conversation is too long. Start a new conversation.", status: 413 };
  // Order is preserved exactly as sent; only role and text are kept.
  const cleaned = (turns as ChatTurn[]).map(({ role, text }) => ({ role, text }));
  return { message: message.trim(), conversationId: conversationId.toLowerCase(), history: cleaned, requireDocuments: requireDocuments === true };
}
