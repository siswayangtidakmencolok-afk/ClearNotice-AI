import { randomUUID } from "node:crypto";
import { applySessionCookie, resolveSession, verifiedSessionId } from "@/lib/session";
import { neon } from "@neondatabase/serverless";
import type { NextResponse } from "next/server";
import type { DocumentChunk } from "./types";
import { orTsQuery } from "./search-query";

export type StoredDocument = {
  id: string; name: string; fileType: string; createdAt: string; chunkCount: number;
  /** Profile of the stored original file; null for documents saved before original files were kept. */
  file: { sizeBytes: number; mimeType: string; pageCount: number | null } | null;
  wordCount: number; charCount: number;
};
export type UploadedFile = { bytes: Uint8Array; mimeType: string; pageCount: number | null; wordCount: number };

/** SQLSTATE 42P01: the table of a migration that has not been applied yet. */
export function isMissingTable(error: unknown) {
  return Boolean(error && typeof error === "object" && "code" in error && (error as { code?: unknown }).code === "42P01");
}
const toHex = (bytes: Uint8Array) => `\\x${Buffer.from(bytes).toString("hex")}`;

function database() {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) throw new Error("Document library is not configured. Set DATABASE_URL and apply the migration in db/migrations.");
  return neon(url);
}

/**
 * Saves a document, its passages and (when given) its original file in one transaction: a document is
 * never stored without its passages or its file, so "saved" always means everything was written.
 */
export async function saveDocument(sessionId: string, name: string, fileType: string, sourceText: string, chunks: DocumentChunk[], file?: UploadedFile) {
  const sql = database();
  const id = chunks[0]?.documentId ?? randomUUID();
  // One transaction: a document is never stored without its passages (it would be listed but unsearchable).
  const statements = [sql`INSERT INTO clearnotice_documents (id, session_id, name, file_type, source_text) VALUES (${id}, ${sessionId}, ${name}, ${fileType}, ${sourceText})`];
  for (let start = 0; start < chunks.length; start += 100) {
    const batch = chunks.slice(start, start + 100);
    statements.push(sql`INSERT INTO clearnotice_document_chunks (document_id, session_id, chunk_id, chunk_text, page_number)
      SELECT ${id}::uuid, ${sessionId}::uuid, item.chunk_id, item.chunk_text, item.page_number
      FROM jsonb_to_recordset(${JSON.stringify(batch.map((item) => ({ chunk_id: item.chunkId, chunk_text: item.text, page_number: item.pageNumber })))}::jsonb)
      AS item(chunk_id text, chunk_text text, page_number integer)`);
  }
  if (file) {
    statements.push(sql`INSERT INTO clearnotice_document_files (document_id, session_id, file_name, mime_type, size_bytes, page_count, word_count, char_count, content)
      VALUES (${id}::uuid, ${sessionId}::uuid, ${name}, ${file.mimeType}, ${file.bytes.byteLength}, ${file.pageCount}, ${file.wordCount}, ${sourceText.length}, ${toHex(file.bytes)}::bytea)`);
  }
  await sql.transaction(statements);
  return id;
}

export async function listDocuments(sessionId: string): Promise<StoredDocument[]> {
  const sql = database();
  type Row = Record<string, unknown>;
  let rows: Row[];
  try {
    rows = await sql`SELECT d.id::text, d.name, d.file_type, d.created_at::text, length(d.source_text)::int AS char_count,
      (SELECT count(*)::int FROM clearnotice_document_chunks c WHERE c.document_id = d.id) AS chunk_count,
      f.size_bytes, f.mime_type, f.page_count, f.word_count
      FROM clearnotice_documents d LEFT JOIN clearnotice_document_files f ON f.document_id = d.id
      WHERE d.session_id = ${sessionId}::uuid ORDER BY d.created_at DESC LIMIT 100`;
  } catch (error) {
    // Before migration 0003 is applied the list still works, without file profiles.
    if (!isMissingTable(error)) throw error;
    rows = await sql`SELECT d.id::text, d.name, d.file_type, d.created_at::text, length(d.source_text)::int AS char_count,
      (SELECT count(*)::int FROM clearnotice_document_chunks c WHERE c.document_id = d.id) AS chunk_count
      FROM clearnotice_documents d WHERE d.session_id = ${sessionId}::uuid ORDER BY d.created_at DESC LIMIT 100`;
  }
  return rows.map((row) => ({
    id: String(row.id), name: String(row.name), fileType: String(row.file_type), createdAt: String(row.created_at), chunkCount: Number(row.chunk_count),
    file: row.size_bytes == null ? null : { sizeBytes: Number(row.size_bytes), mimeType: String(row.mime_type), pageCount: row.page_count == null ? null : Number(row.page_count) },
    wordCount: row.word_count == null ? 0 : Number(row.word_count),
    charCount: Number(row.char_count ?? 0),
  }));
}

/** Deletes a document of this session; its passages and file go with it (ON DELETE CASCADE). */
export async function deleteDocument(sessionId: string, documentId: string): Promise<boolean> {
  const sql = database();
  const rows = await sql`DELETE FROM clearnotice_documents WHERE id = ${documentId}::uuid AND session_id = ${sessionId}::uuid RETURNING id`;
  return rows.length > 0;
}

/** The stored original file of a document of this session, or null when there is none. */
export async function loadDocumentFile(sessionId: string, documentId: string): Promise<{ name: string; mimeType: string; bytes: Uint8Array } | null> {
  const sql = database();
  const rows = await sql`SELECT file_name, mime_type, encode(content, 'base64') AS content FROM clearnotice_document_files
    WHERE document_id = ${documentId}::uuid AND session_id = ${sessionId}::uuid`;
  if (!rows.length) return null;
  return { name: String(rows[0].file_name), mimeType: String(rows[0].mime_type), bytes: new Uint8Array(Buffer.from(String(rows[0].content), "base64")) };
}

/** Opening text of each selected document of this session (for its profile), never the full text. */
export async function loadDocumentOpenings(sessionId: string, documentIds: string[], chars = 6_000): Promise<Array<{ id: string; opening: string; words: number }>> {
  if (!documentIds.length) return [];
  const sql = database();
  const rows = await sql`SELECT id::text, left(source_text, ${chars}) AS opening,
    coalesce(array_length(regexp_split_to_array(btrim(source_text), ${"\\s+"}), 1), 0)::int AS words
    FROM clearnotice_documents WHERE session_id = ${sessionId}::uuid AND id = ANY(${documentIds}::uuid[])`;
  return rows.map((row) => ({ id: String(row.id), opening: String(row.opening), words: Number(row.words) }));
}

/**
 * Passages of this session's documents matching any meaningful term of the question, best first.
 * Shared by /api/chat and /api/documents/ask so both use the same retrieval.
 */
export async function retrieveChunks(sessionId: string, question: string, documentIds?: string[], limit = 40): Promise<DocumentChunk[]> {
  const query = orTsQuery(question);
  if (!query) return [];
  const sql = database();
  const ids = documentIds?.length ? documentIds : null;
  const rows = await sql`SELECT c.document_id::text, d.name, c.chunk_id, c.chunk_text, c.page_number,
    -- Passages of a document whose name matches the question (e.g. the scholarship being discussed) rank higher.
    (ts_rank_cd(c.search_vector, to_tsquery('simple', ${query}))
      + CASE WHEN to_tsvector('simple', d.name) @@ to_tsquery('simple', ${query}) THEN 0.5 ELSE 0 END)::float AS retrieval_score,
    d.source_text
    FROM clearnotice_document_chunks c JOIN clearnotice_documents d ON d.id = c.document_id
    WHERE c.session_id = ${sessionId}::uuid AND d.session_id = ${sessionId}::uuid
      AND (${ids}::uuid[] IS NULL OR c.document_id = ANY(${ids}::uuid[]))
      AND c.search_vector @@ to_tsquery('simple', ${query})
    ORDER BY retrieval_score DESC LIMIT ${Math.max(1, Math.min(limit, 100))}`;
  return rows.map((row) => ({ documentId: String(row.document_id), documentName: String(row.name), chunkId: String(row.chunk_id), text: String(row.chunk_text), pageNumber: row.page_number == null ? null : Number(row.page_number), sourceText: String(row.source_text), retrievalScore: Number(row.retrieval_score) }));
}

export async function loadDocumentChunks(sessionId: string, documentIds: string[]): Promise<DocumentChunk[]> {
  const sql = database();
  const rows = await sql`SELECT c.document_id::text, d.name, c.chunk_id, c.chunk_text, c.page_number,
    d.source_text FROM clearnotice_document_chunks c JOIN clearnotice_documents d ON d.id = c.document_id
    WHERE c.session_id = ${sessionId}::uuid AND c.document_id = ANY(${documentIds}::uuid[])
    ORDER BY d.created_at, c.chunk_id LIMIT 200`;
  return rows.map((row) => ({ documentId: String(row.document_id), documentName: String(row.name), chunkId: String(row.chunk_id), text: String(row.chunk_text), pageNumber: row.page_number == null ? null : Number(row.page_number), sourceText: String(row.source_text), retrievalScore: 0 }));
}

/**
 * Every passage of the selected documents of this session, in reading order, for cross-section retrieval
 * (lib/documents/context-selection.ts). The source text is read once per document, not once per passage.
 */
export async function loadSelectedDocumentChunks(sessionId: string, documentIds: string[]): Promise<DocumentChunk[]> {
  if (!documentIds.length) return [];
  const sql = database();
  const [documents, rows] = await Promise.all([
    sql`SELECT id::text, name, source_text FROM clearnotice_documents WHERE session_id = ${sessionId}::uuid AND id = ANY(${documentIds}::uuid[])`,
    sql`SELECT c.document_id::text, c.chunk_id, c.chunk_text, c.page_number
      FROM clearnotice_document_chunks c
      WHERE c.session_id = ${sessionId}::uuid AND c.document_id = ANY(${documentIds}::uuid[])
      LIMIT 6000`,
  ]);
  const byId = new Map(documents.map((row) => [String(row.id), { name: String(row.name), source: String(row.source_text) }]));
  const position = (chunkId: string) => Number(chunkId.split(":").pop()) || 0;
  return rows
    .filter((row) => byId.has(String(row.document_id)))
    .map((row) => {
      const document = byId.get(String(row.document_id))!;
      return { documentId: String(row.document_id), documentName: document.name, chunkId: String(row.chunk_id), text: String(row.chunk_text), pageNumber: row.page_number == null ? null : Number(row.page_number), sourceText: document.source, retrievalScore: 0 };
    })
    .sort((a, b) => documentIds.indexOf(a.documentId) - documentIds.indexOf(b.documentId) || position(a.chunkId) - position(b.chunkId));
}

/** Library state for this session: total documents and how many have searchable passages. */
export async function documentLibraryStatus(sessionId: string): Promise<{ documents: number; indexed: number }> {
  const sql = database();
  const rows = await sql`SELECT count(*)::int AS documents,
    count(*) FILTER (WHERE EXISTS (SELECT 1 FROM clearnotice_document_chunks c WHERE c.document_id = d.id))::int AS indexed
    FROM clearnotice_documents d WHERE d.session_id = ${sessionId}::uuid`;
  return { documents: Number(rows[0]?.documents ?? 0), indexed: Number(rows[0]?.indexed ?? 0) };
}

export function sessionIdFromRequest(request: Request) {
  return resolveSession(request).id;
}

/** Sets the signed session cookie unless the request already carries this verified session. */
export function withSessionCookie(response: NextResponse, request: Request, sessionId: string) {
  return applySessionCookie(response, { id: sessionId, isNew: verifiedSessionId(request) !== sessionId });
}
