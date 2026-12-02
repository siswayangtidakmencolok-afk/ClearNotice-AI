import { randomUUID } from "node:crypto";
import { applySessionCookie, resolveSession, verifiedSessionId } from "@/lib/session";
import { neon } from "@neondatabase/serverless";
import type { NextResponse } from "next/server";
import type { DocumentChunk } from "./types";
import { orTsQuery } from "./search-query";

export type StoredDocument = { id: string; name: string; fileType: string; createdAt: string; chunkCount: number };

function database() {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) throw new Error("Document library is not configured. Set DATABASE_URL and apply the migration in db/migrations.");
  return neon(url);
}

export async function saveDocument(sessionId: string, name: string, fileType: string, sourceText: string, chunks: DocumentChunk[]) {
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
  await sql.transaction(statements);
  return id;
}

export async function listDocuments(sessionId: string): Promise<StoredDocument[]> {
  const sql = database();
  const rows = await sql`SELECT d.id::text, d.name, d.file_type, d.created_at::text,
    (SELECT count(*)::int FROM clearnotice_document_chunks c WHERE c.document_id = d.id) AS chunk_count
    FROM clearnotice_documents d WHERE d.session_id = ${sessionId}::uuid ORDER BY d.created_at DESC LIMIT 100`;
  return rows.map((row) => ({ id: String(row.id), name: String(row.name), fileType: String(row.file_type), createdAt: String(row.created_at), chunkCount: Number(row.chunk_count) }));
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
