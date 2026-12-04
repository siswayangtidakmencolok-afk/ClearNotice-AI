/** Types for the activity history feature (analysis, conversations, activity log). */

export type AnalysisHistoryEntry = {
  id: string;
  sessionId: string;
  title: string;
  summary: string;
  category: string;
  provider: string;
  modelId: string;
  sourceCharCount: number;
  qualityStatus: string;
  coverageParts: number;
  coverageFailedParts: number;
  createdAt: string;
};

export type AnalysisHistoryDetail = AnalysisHistoryEntry & {
  sourceText: string;
  analysisJson: unknown;
  paragraphPages: Array<number | null>;
};

export type ConversationEntry = {
  id: string;
  sessionId: string;
  title: string;
  messageCount: number;
  lastMessageAt: string;
  createdAt: string;
};

export type MessageEntry = {
  id: string;
  conversationId: string;
  role: "user" | "assistant";
  content: string;
  sequence: number;
  provider: string;
  modelId: string;
  mode: string;
  basis: string[];
  durationMs: number | null;
  createdAt: string;
};

export type ConversationDetail = ConversationEntry & {
  messages: MessageEntry[];
};

export type ActivityLogEntry = {
  id: string;
  sessionId: string;
  activityType: string;
  title: string;
  detail: string;
  referenceId: string | null;
  createdAt: string;
};

export type ActivityType =
  | "analysis_completed"
  | "conversation_started"
  | "document_compared"
  | "document_uploaded";

/** Maximum items returned per page. */
export const HISTORY_PAGE_SIZE = 20;
/** Maximum messages returned per conversation. */
export const MAX_MESSAGES_PER_CONVERSATION = 200;

/**
 * Reads `limit` and `offset` from a query string as safe integers. A missing, empty, negative or
 * non-numeric value falls back to the default, so a hand-written URL can never reach SQL as NaN.
 */
export function pageParams(url: URL, defaultLimit: number, maxLimit: number): { limit: number; offset: number } {
  const read = (name: string, fallback: number) => {
    const raw = Number(url.searchParams.get(name));
    return Number.isInteger(raw) && raw >= 0 ? raw : fallback;
  };
  const limit = Math.min(read("limit", defaultLimit), maxLimit);
  return { limit: limit > 0 ? limit : defaultLimit, offset: read("offset", 0) };
}
