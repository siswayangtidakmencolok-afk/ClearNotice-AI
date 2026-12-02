import type { ChatTurn } from "@/lib/ai/langflow-client";
import { MAX_INVESTIGATION_CHARS, renderInvestigation, type InvestigationContext } from "@/lib/ai/context-resolver";

const MAX_MESSAGE_CHARS = 4_000;
export const MAX_HISTORY = 12;
/** One earlier turn; long assistant answers (with evidence lists) still fit. */
const MAX_TURN_CHARS = 8_000;
/** All earlier turns together, so a request stays well within provider context limits. */
const MAX_HISTORY_CHARS = 32_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ParsedChatRequest = { message: string; conversationId: string; history: ChatTurn[]; requireDocuments: boolean; investigation?: InvestigationContext };

const LIST_ITEMS = 10;
const ITEM_CHARS = 300;

const text = (value: unknown, max: number) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");
const list = (value: unknown) => (Array.isArray(value) ? value.map((item) => text(item, ITEM_CHARS)).filter(Boolean).slice(0, LIST_ITEMS) : []);

/**
 * Validates the active announcement analysis sent by the browser. Only known fields are kept, each
 * string is trimmed and capped, and the rendered context must fit MAX_INVESTIGATION_CHARS (about 4 KB).
 * Returns undefined for anything unusable; an invalid investigation never fails the chat request.
 */
export function parseInvestigation(value: unknown): InvestigationContext | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const subject = text(raw.subject, 200);
  if (!subject) return undefined;
  const investigation: InvestigationContext = {
    subject,
    category: text(raw.category, 100) || undefined,
    organizer: text(raw.organizer, 200) || undefined,
    summary: text(raw.summary, 800) || undefined,
    isDemo: raw.isDemo === true,
    dates: list(raw.dates),
    eligibility: list(raw.eligibility),
    requirements: list(raw.requirements),
    costs: list(raw.costs),
    unknowns: list(raw.unknowns),
  };
  // Trim the longest lists until the rendered context fits.
  const keys = ["unknowns", "costs", "eligibility", "requirements", "dates"] as const;
  while (renderInvestigation(investigation).length >= MAX_INVESTIGATION_CHARS && keys.some((key) => investigation[key].length)) {
    const longest = keys.reduce((a, b) => (investigation[a].length >= investigation[b].length ? a : b));
    investigation[longest] = investigation[longest].slice(0, -1);
  }
  return investigation;
}

/** Validates the chat request body; returns an error message for anything malformed. */
export function parseChatRequest(payload: unknown): ParsedChatRequest | { error: string; status: number } {
  if (!payload || typeof payload !== "object") return { error: "Request body must be a JSON object.", status: 400 };
  const { message, conversationId, history, consentToAI, requireDocuments, investigation } = payload as Record<string, unknown>;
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
  return {
    message: message.trim(),
    conversationId: conversationId.toLowerCase(),
    history: cleaned,
    requireDocuments: requireDocuments === true,
    investigation: parseInvestigation(investigation),
  };
}
