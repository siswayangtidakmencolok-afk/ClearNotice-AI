import { NextResponse } from "next/server";
import { withApiRequest } from "@/lib/sentry-api";
import { listDocuments, loadDocumentOpenings, sessionIdFromRequest, withSessionCookie } from "@/lib/documents/store";
import { libraryFailure, logLibraryFailure } from "@/lib/documents/library-errors";
import { buildProfile, profileDifferences } from "@/lib/documents/profile";

/**
 * Compare Documents: profiles (metadata and a short description from each document's opening) of two to
 * ten saved documents of this session, and how they differ. No AI call and no full-text comparison.
 */
export function POST(request: Request) {
  return withApiRequest(request, "/api/documents/profiles", async (requestId) => {
    let body: unknown;
    try { body = await request.json(); } catch { return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 }); }
    const ids = (body as { documentIds?: unknown } | null)?.documentIds;
    if (!Array.isArray(ids) || ids.length < 2 || ids.length > 10 || ids.some((id) => typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id))) return NextResponse.json({ error: "Select two to ten saved documents to compare." }, { status: 400 });
    const sessionId = sessionIdFromRequest(request);
    try {
      const [documents, openings] = await Promise.all([listDocuments(sessionId), loadDocumentOpenings(sessionId, ids as string[])]);
      const profiles = (ids as string[]).flatMap((id) => {
        const document = documents.find((item) => item.id === id);
        const opening = openings.find((item) => item.id === id);
        return document && opening ? [buildProfile({ ...document, wordCount: document.wordCount || opening.words, opening: opening.opening })] : [];
      });
      if (profiles.length < 2) return withSessionCookie(NextResponse.json({ error: "Two or more of the selected documents were not found in your library." }, { status: 404 }), request, sessionId);
      return withSessionCookie(NextResponse.json({ profiles, differences: profileDifferences(profiles), basis: "metadata-and-opening" }), request, sessionId);
    } catch (error) {
      const failure = libraryFailure(error);
      logLibraryFailure(requestId, "profiles", failure);
      return withSessionCookie(NextResponse.json({ error: failure.error, category: failure.category }, { status: 503 }), request, sessionId);
    }
  });
}
