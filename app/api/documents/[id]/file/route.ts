import { NextResponse } from "next/server";
import { withApiRequest } from "@/lib/sentry-api";
import { isMissingTable, loadDocumentFile, sessionIdFromRequest, withSessionCookie } from "@/lib/documents/store";
import { libraryFailure, logLibraryFailure } from "@/lib/documents/library-errors";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The stored original file of a saved document of this session, opened inline in the browser. */
export function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return withApiRequest(request, "/api/documents/[id]/file", async (requestId) => {
    const { id } = await context.params;
    if (!UUID.test(id)) return NextResponse.json({ error: "Unknown document." }, { status: 400 });
    const sessionId = sessionIdFromRequest(request);
    try {
      const file = await loadDocumentFile(sessionId, id);
      if (!file) return withSessionCookie(NextResponse.json({ error: "No original file is stored for this document. Documents saved before original files were kept have their text only." }, { status: 404 }), request, sessionId);
      const ascii = file.name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
      return withSessionCookie(new NextResponse(Buffer.from(file.bytes), { headers: {
        "Content-Type": file.mimeType,
        "Content-Length": String(file.bytes.byteLength),
        "Content-Disposition": `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.name)}`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      } }), request, sessionId);
    } catch (error) {
      if (isMissingTable(error)) return NextResponse.json({ error: "Original files are not stored yet: apply db/migrations/0003_document_files.sql." }, { status: 404 });
      const failure = libraryFailure(error);
      logLibraryFailure(requestId, "open-file", failure);
      return withSessionCookie(NextResponse.json({ error: failure.error, category: failure.category }, { status: 503 }), request, sessionId);
    }
  });
}
