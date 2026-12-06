import { NextResponse } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { withApiRequest } from "@/lib/sentry-api";
import { deleteDocument, sessionIdFromRequest, withSessionCookie } from "@/lib/documents/store";
import { libraryFailure, logLibraryFailure } from "@/lib/documents/library-errors";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Deletes a saved document of this session from the database: its passages and original file go with it. */
export function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  return withApiRequest(request, "/api/documents/[id]", async (requestId) => {
    const { id } = await context.params;
    if (!UUID.test(id)) return NextResponse.json({ error: "Unknown document." }, { status: 400 });
    const sessionId = sessionIdFromRequest(request);
    try {
      const deleted = await deleteDocument(sessionId, id);
      if (!deleted) return withSessionCookie(NextResponse.json({ error: "This document is not in your library (it may already be deleted)." }, { status: 404 }), request, sessionId);
      console.info("[Document library diagnostic]", JSON.stringify({ requestId, outcome: "deleted" }));
      return withSessionCookie(NextResponse.json({ deleted: true, documentId: id }), request, sessionId);
    } catch (error) {
      const failure = libraryFailure(error);
      logLibraryFailure(requestId, "delete", failure);
      Sentry.captureException(new Error(`Document delete failed: ${failure.category}`));
      return withSessionCookie(NextResponse.json({ error: failure.error.replace(/^Document library is unavailable:/, "The document could not be deleted:"), category: failure.category }, { status: 503 }), request, sessionId);
    }
  });
}
