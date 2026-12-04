import { neon } from "@neondatabase/serverless";
import type {
  AnalysisHistoryDetail,
  AnalysisHistoryEntry,
  ActivityLogEntry,
  ActivityType,
  ConversationDetail,
  ConversationEntry,
  MessageEntry,
} from "./types";
import { HISTORY_PAGE_SIZE, MAX_MESSAGES_PER_CONVERSATION } from "./types";

function database() {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) throw new Error("Activity history is not configured. Set DATABASE_URL.");
  return neon(url);
}

// ── Analysis History ────────────────────────────────────────────────────────

export async function saveAnalysisHistory(input: {
  sessionId: string;
  title: string;
  summary: string;
  category: string;
  provider: string;
  modelId: string;
  sourceText: string;
  paragraphPages: Array<number | null>;
  analysisJson: unknown;
  qualityStatus: string;
  coverageParts: number;
  coverageFailedParts: number;
}): Promise<string> {
  const sql = database();
  const rows = await sql`
    INSERT INTO clearnotice_analysis_history (
      session_id, title, summary, category, provider, model_id,
      source_text, source_char_count, paragraph_pages, analysis_json,
      quality_status, coverage_parts, coverage_failed_parts
    ) VALUES (
      ${input.sessionId}::uuid,
      ${input.title.slice(0, 500)},
      ${input.summary.slice(0, 2000)},
      ${input.category.slice(0, 200)},
      ${input.provider.slice(0, 100)},
      ${input.modelId.slice(0, 200)},
      ${input.sourceText.slice(0, 120_000)},
      ${input.sourceText.length},
      ${JSON.stringify(input.paragraphPages)}::jsonb,
      ${JSON.stringify(input.analysisJson)}::jsonb,
      ${input.qualityStatus.slice(0, 50)},
      ${input.coverageParts},
      ${input.coverageFailedParts}
    )
    RETURNING id::text
  `;
  return String(rows[0].id);
}

export async function listAnalysisHistories(
  sessionId: string,
  limit = HISTORY_PAGE_SIZE,
  offset = 0,
): Promise<AnalysisHistoryEntry[]> {
  const sql = database();
  const rows = await sql`
    SELECT id::text, session_id::text, title, summary, category, provider, model_id,
      source_char_count, quality_status, coverage_parts, coverage_failed_parts,
      created_at::text
    FROM clearnotice_analysis_history
    WHERE session_id = ${sessionId}::uuid
    ORDER BY created_at DESC
    LIMIT ${Math.min(limit, 50)} OFFSET ${offset}
  `;
  return rows.map(rowToAnalysisEntry);
}

function rowToAnalysisEntry(row: Record<string, unknown>): AnalysisHistoryEntry {
  return {
    id: String(row.id),
    sessionId: String(row.session_id),
    title: String(row.title),
    summary: String(row.summary),
    category: String(row.category),
    provider: String(row.provider),
    modelId: String(row.model_id),
    sourceCharCount: Number(row.source_char_count),
    qualityStatus: String(row.quality_status),
    coverageParts: Number(row.coverage_parts),
    coverageFailedParts: Number(row.coverage_failed_parts),
    createdAt: String(row.created_at),
  };
}

export async function getAnalysisHistory(
  sessionId: string,
  id: string,
): Promise<AnalysisHistoryDetail | null> {
  const sql = database();
  const rows = await sql`
    SELECT id::text, session_id::text, title, summary, category, provider, model_id,
      source_text, source_char_count, paragraph_pages, analysis_json,
      quality_status, coverage_parts, coverage_failed_parts, created_at::text
    FROM clearnotice_analysis_history
    WHERE id = ${id}::uuid AND session_id = ${sessionId}::uuid
    LIMIT 1
  `;
  if (!rows.length) return null;
  const row = rows[0];
  return {
    ...rowToAnalysisEntry(row),
    sourceText: String(row.source_text),
    paragraphPages: (row.paragraph_pages as Array<number | null>) ?? [],
    analysisJson: row.analysis_json,
  };
}

export async function deleteAnalysisHistory(sessionId: string, id: string): Promise<boolean> {
  const sql = database();
  const rows = await sql`
    DELETE FROM clearnotice_analysis_history
    WHERE id = ${id}::uuid AND session_id = ${sessionId}::uuid
    RETURNING id
  `;
  return rows.length > 0;
}

// ── Conversations ───────────────────────────────────────────────────────────

export async function createConversation(input: {
  sessionId: string;
  title: string;
}): Promise<string> {
  const sql = database();
  const rows = await sql`
    INSERT INTO clearnotice_conversations (session_id, title)
    VALUES (${input.sessionId}::uuid, ${input.title.slice(0, 300)})
    RETURNING id::text
  `;
  return String(rows[0].id);
}

export async function listConversations(
  sessionId: string,
  limit = HISTORY_PAGE_SIZE,
  offset = 0,
): Promise<ConversationEntry[]> {
  const sql = database();
  const rows = await sql`
    SELECT id::text, session_id::text, title, message_count, last_message_at::text,
      created_at::text
    FROM clearnotice_conversations
    WHERE session_id = ${sessionId}::uuid
    ORDER BY updated_at DESC
    LIMIT ${Math.min(limit, 50)} OFFSET ${offset}
  `;
  return rows.map((row) => ({
    id: String(row.id),
    sessionId: String(row.session_id),
    title: String(row.title),
    messageCount: Number(row.message_count),
    lastMessageAt: String(row.last_message_at),
    createdAt: String(row.created_at),
  }));
}

export async function getConversation(
  sessionId: string,
  id: string,
): Promise<ConversationDetail | null> {
  const sql = database();
  const convRows = await sql`
    SELECT id::text, session_id::text, title, message_count, last_message_at::text,
      created_at::text
    FROM clearnotice_conversations
    WHERE id = ${id}::uuid AND session_id = ${sessionId}::uuid
    LIMIT 1
  `;
  if (!convRows.length) return null;
  const conv = convRows[0];
  const msgRows = await sql`
    SELECT id::text, conversation_id::text, role, content, sequence,
      provider, model_id, mode, basis, duration_ms, created_at::text
    FROM clearnotice_messages
    WHERE conversation_id = ${id}::uuid
    ORDER BY sequence ASC
    LIMIT ${MAX_MESSAGES_PER_CONVERSATION}
  `;
  return {
    id: String(conv.id),
    sessionId: String(conv.session_id),
    title: String(conv.title),
    messageCount: Number(conv.message_count),
    lastMessageAt: String(conv.last_message_at),
    createdAt: String(conv.created_at),
    messages: msgRows.map((row) => ({
      id: String(row.id),
      conversationId: String(row.conversation_id),
      role: String(row.role) as "user" | "assistant",
      content: String(row.content),
      sequence: Number(row.sequence),
      provider: String(row.provider),
      modelId: String(row.model_id),
      mode: String(row.mode),
      basis: Array.isArray(row.basis) ? row.basis.map(String) : [],
      durationMs: row.duration_ms != null ? Number(row.duration_ms) : null,
      createdAt: String(row.created_at),
    })),
  };
}

export async function saveMessage(input: {
  conversationId: string;
  sessionId: string;
  role: "user" | "assistant";
  content: string;
  sequence: number;
  provider?: string;
  modelId?: string;
  mode?: string;
  basis?: string[];
  durationMs?: number;
}): Promise<string | null> {
  const sql = database();
  // The conversation must belong to this session: a client cannot write into, or bump the message
  // count of, another session's thread. Returns null so the route answers 404.
  const owner = await sql`
    SELECT id::text FROM clearnotice_conversations
    WHERE id = ${input.conversationId}::uuid AND session_id = ${input.sessionId}::uuid
    LIMIT 1
  `;
  if (!owner.length) return null;
  const rows = await sql`
    INSERT INTO clearnotice_messages (
      conversation_id, session_id, role, content, sequence,
      provider, model_id, mode, basis, duration_ms
    ) VALUES (
      ${input.conversationId}::uuid,
      ${input.sessionId}::uuid,
      ${input.role},
      ${input.content.slice(0, 32_000)},
      ${input.sequence},
      ${(input.provider ?? "").slice(0, 100)},
      ${(input.modelId ?? "").slice(0, 200)},
      ${(input.mode ?? "").slice(0, 50)},
      ${JSON.stringify(input.basis ?? [])}::jsonb,
      ${input.durationMs ?? null}
    )
    RETURNING id::text
  `;
  await sql`
    UPDATE clearnotice_conversations
    SET message_count = message_count + 1,
        last_message_at = now(),
        updated_at = now(),
        title = CASE WHEN message_count = 0 AND ${input.role} = 'user'
          THEN ${input.content.slice(0, 300)}
          ELSE title END
    WHERE id = ${input.conversationId}::uuid AND session_id = ${input.sessionId}::uuid
  `;
  return String(rows[0].id);
}

export async function deleteConversation(sessionId: string, id: string): Promise<boolean> {
  const sql = database();
  const rows = await sql`
    DELETE FROM clearnotice_conversations
    WHERE id = ${id}::uuid AND session_id = ${sessionId}::uuid
    RETURNING id
  `;
  return rows.length > 0;
}

// ── Activity Log ────────────────────────────────────────────────────────────

export async function logActivity(input: {
  sessionId: string;
  activityType: ActivityType;
  title: string;
  detail?: string;
  referenceId?: string;
}): Promise<string> {
  const sql = database();
  const rows = await sql`
    INSERT INTO clearnotice_activity_log (session_id, activity_type, title, detail, reference_id)
    VALUES (
      ${input.sessionId}::uuid,
      ${input.activityType},
      ${input.title.slice(0, 500)},
      ${(input.detail ?? "").slice(0, 1000)},
      ${input.referenceId ?? null}
    )
    RETURNING id::text
  `;
  return String(rows[0].id);
}

export async function listActivityLog(
  sessionId: string,
  limit = HISTORY_PAGE_SIZE,
  offset = 0,
): Promise<ActivityLogEntry[]> {
  const sql = database();
  const rows = await sql`
    SELECT id::text, session_id::text, activity_type, title, detail,
      reference_id::text, created_at::text
    FROM clearnotice_activity_log
    WHERE session_id = ${sessionId}::uuid
    ORDER BY created_at DESC
    LIMIT ${Math.min(limit, 100)} OFFSET ${offset}
  `;
  return rows.map((row) => ({
    id: String(row.id),
    sessionId: String(row.session_id),
    activityType: String(row.activity_type),
    title: String(row.title),
    detail: String(row.detail),
    referenceId: row.reference_id ? String(row.reference_id) : null,
    createdAt: String(row.created_at),
  }));
}

