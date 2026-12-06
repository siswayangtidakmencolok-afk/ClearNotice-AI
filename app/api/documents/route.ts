import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { withApiRequest } from "@/lib/sentry-api";
import { chunkDocument } from "@/lib/documents/chunk";
import { isMissingTable, listDocuments, saveDocument, sessionIdFromRequest, withSessionCookie, type UploadedFile } from "@/lib/documents/store";
import { extractFile, MIME_TYPES, wordCount } from "@/lib/documents/extract-file";

/** Longest text a saved document may have: well beyond one analysis run, so long documents are kept whole. */
const MAX_LIBRARY_CHARS = 1_500_000;
export const maxDuration = 60;
import { libraryFailure, logLibraryFailure } from "@/lib/documents/library-errors";

export function GET(request: Request) {
  return withApiRequest(request, "/api/documents", async (requestId) => {
    const sessionId = sessionIdFromRequest(request);
    try { return withSessionCookie(NextResponse.json({ documents: await listDocuments(sessionId) }), request, sessionId); }
    catch (error) {
      const failure = libraryFailure(error);
      logLibraryFailure(requestId, "list", failure);
      Sentry.getIsolationScope().setTag("failure_kind", "document_library_failure");
      Sentry.getIsolationScope().setTag("library_failure_category", failure.category);
      Sentry.captureException(new Error(`Document library request failed: ${failure.category}`));
      return withSessionCookie(NextResponse.json({ error: failure.error, category: failure.category }, { status: 503 }), request, sessionId);
    }
  });
}

type Upload = { name: string; fileType: string; source: string; pages: Array<number | null>; file?: UploadedFile };

/** A multipart upload (the original file) or the older JSON form (extracted text only). */
async function readUpload(request: Request): Promise<Upload | NextResponse> {
  if ((request.headers.get("content-type") ?? "").includes("multipart/form-data")) {
    let form: FormData;
    try { form = await request.formData(); } catch { return NextResponse.json({ error: "Upload could not be read. Choose a PDF, DOCX, or TXT file.", stage: "upload" }, { status: 400 }); }
    const file = form.get("file");
    if (!(file instanceof File)) return NextResponse.json({ error: "Choose a document to upload.", stage: "upload" }, { status: 400 });
    if (file.name.length > 240) return NextResponse.json({ error: "The file name is too long (240 characters at most).", stage: "upload" }, { status: 400 });
    const extracted = await extractFile(file, MAX_LIBRARY_CHARS);
    if (!extracted.ok) {
      if (extracted.unexpected) Sentry.captureException(new Error("Unexpected document extraction failure"));
      return NextResponse.json({ error: extracted.error, stage: "extraction" }, { status: extracted.status });
    }
    return { name: file.name, fileType: extracted.extension.toUpperCase(), source: extracted.source, pages: extracted.paragraphPages,
      file: { bytes: extracted.bytes, mimeType: MIME_TYPES[extracted.extension], pageCount: extracted.pageCount, wordCount: wordCount(extracted.source) } };
  }
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 }); }
  if (!body || typeof body !== "object") return NextResponse.json({ error: "Document details are required." }, { status: 400 });
  const input = body as { name?: unknown; fileType?: unknown; source?: unknown; paragraphPages?: unknown };
  if (typeof input.name !== "string" || input.name.length > 240 || typeof input.fileType !== "string" || !["PDF", "DOCX", "TXT", "TEXT"].includes(input.fileType.toUpperCase()) || typeof input.source !== "string" || !input.source.trim() || input.source.length > MAX_LIBRARY_CHARS) {
    return NextResponse.json({ error: "Document details are invalid." }, { status: 400 });
  }
  const pages = Array.isArray(input.paragraphPages) && input.paragraphPages.every((item) => item === null || Number.isInteger(item) && item >= 1) ? input.paragraphPages as Array<number | null> : [];
  return { name: input.name, fileType: input.fileType.toUpperCase(), source: input.source, pages };
}

export function POST(request: Request) {
  return withApiRequest(request, "/api/documents", async (requestId) => {
    const started = Date.now();
    const upload = await readUpload(request);
    if (upload instanceof NextResponse) return upload;
    const sessionId = sessionIdFromRequest(request);
    const documentId = randomUUID();
    const chunks = chunkDocument({ documentId, documentName: upload.name, sourceText: upload.source, paragraphPages: upload.pages });
    if (!chunks.length) return NextResponse.json({ error: "No searchable passages could be built from this document.", stage: "indexing" }, { status: 422 });
    try {
      const id = await saveDocument(sessionId, upload.name, upload.fileType, upload.source, chunks, upload.file);
      console.info("[Document library diagnostic]", JSON.stringify({ requestId, durationMs: Date.now() - started, outcome: "saved", chunkCount: chunks.length, chars: upload.source.length, fileStored: Boolean(upload.file) }));
      return withSessionCookie(NextResponse.json({ documentId: id, chunkCount: chunks.length, fileStored: Boolean(upload.file) }, { status: 201 }), request, sessionId);
    } catch (error) {
      if (isMissingTable(error) && upload.file) {
        logLibraryFailure(requestId, "save", { ...libraryFailure(error), category: "schema_missing" });
        return withSessionCookie(NextResponse.json({ error: "The document could not be saved: the table for original files is missing. Apply db/migrations/0003_document_files.sql to the database, then retry.", category: "schema_missing", stage: "saving" }, { status: 503 }), request, sessionId);
      }
      const failure = libraryFailure(error);
      logLibraryFailure(requestId, "save", failure);
      Sentry.getIsolationScope().setTag("failure_kind", "document_save_failure");
      Sentry.getIsolationScope().setTag("library_failure_category", failure.category);
      Sentry.captureException(new Error(`Document save failed: ${failure.category}`));
      return withSessionCookie(NextResponse.json({ error: failure.error.replace(/^Document library is unavailable:/, "The document could not be saved:"), category: failure.category, stage: "saving" }, { status: 503 }), request, sessionId);
    }
  });
}
