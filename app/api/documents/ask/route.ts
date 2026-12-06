import { NextResponse } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { withApiRequest } from "@/lib/sentry-api";
import { libraryFailure, logLibraryFailure } from "@/lib/documents/library-errors";
import { rerankChunks } from "@/lib/documents/rerank";
import { loadSelectedDocumentChunks, retrieveChunks, sessionIdFromRequest, withSessionCookie } from "@/lib/documents/store";
import { expandQuery, selectContext, type ChatTurn } from "@/lib/documents/context-selection";
import { answerFromDocuments } from "@/lib/ai/document-intelligence";

export const maxDuration = 60;
export function POST(request: Request) {
  return withApiRequest(request, "/api/documents/ask", async (requestId) => {
    let body: unknown;
    try { body = await request.json(); } catch { return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 }); }
    if (!body || typeof body !== "object" || typeof (body as { question?: unknown }).question !== "string") return NextResponse.json({ error: "A question is required." }, { status: 400 });
    const { question, documentIds, consentToOpenRouter, history: rawHistory, feedback: rawFeedback, citedChunkIds: rawCited } = body as { question: string; documentIds?: unknown; consentToOpenRouter?: unknown; history?: unknown; feedback?: unknown; citedChunkIds?: unknown };
    // Feedback on the previous answer, and the passages that answer cited (kept as evidence for the revision).
    if (rawFeedback !== undefined && typeof rawFeedback !== "boolean") return NextResponse.json({ error: "feedback must be a boolean value." }, { status: 400 });
    if (rawCited !== undefined && (!Array.isArray(rawCited) || rawCited.length > 40 || rawCited.some((id) => typeof id !== "string" || id.length > 80))) return NextResponse.json({ error: "Cited passages are invalid." }, { status: 400 });
    const feedback = rawFeedback === true;
    const citedChunkIds = new Set((rawCited as string[] | undefined) ?? []);
    // Earlier turns of this document conversation (follow-ups); context only, never evidence.
    if (rawHistory !== undefined && (!Array.isArray(rawHistory) || rawHistory.length > 20 || rawHistory.some((turn) => !turn || typeof turn !== "object" || !["user", "assistant"].includes((turn as ChatTurn).role) || typeof (turn as ChatTurn).content !== "string" || (turn as ChatTurn).content.length > 8_000))) {
      return NextResponse.json({ error: "Conversation history is invalid." }, { status: 400 });
    }
    const history = (rawHistory as ChatTurn[] | undefined) ?? [];
    if (!question.trim() || question.length > 1_000 || documentIds !== undefined && (!Array.isArray(documentIds) || documentIds.length > 20 || documentIds.some((id) => typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)))) return NextResponse.json({ error: "Question or document selection is invalid." }, { status: 400 });
    if (consentToOpenRouter !== undefined && typeof consentToOpenRouter !== "boolean") return NextResponse.json({ error: "OpenRouter consent must be a boolean value." }, { status: 400 });
    if (consentToOpenRouter !== true) return NextResponse.json({ error: "Consent is required before sending document passages to OpenRouter.", provider: "openrouter", category: "consent_required" }, { status: 403 });
    const sessionId = sessionIdFromRequest(request);
    try {
      const ids = (documentIds as string[] | undefined) ?? [];
      const { complete } = expandQuery(question.trim(), history, feedback);
      let retrieved;
      let ranking: { status: string; modelId?: string };
      let retrieval: ReturnType<typeof selectContext>["stats"] | undefined;
      if (ids.length) {
        // Selected documents: every passage is searched, so distant sections are reachable.
        const all = await loadSelectedDocumentChunks(sessionId, ids);
        if (!all.length) return withSessionCookie(NextResponse.json({ error: "The selected documents have no searchable passages in this session." }, { status: 404 }), request, sessionId);
        const selection = selectContext(question.trim(), all, history, { feedback });
        // The passages the previous answer cited stay in the evidence of a follow-up, so its sources are not lost.
        const kept = all.filter((chunk) => citedChunkIds.has(chunk.chunkId) && !selection.chunks.includes(chunk));
        retrieved = [...kept, ...selection.chunks];
        retrieval = selection.stats;
        ranking = { status: "cross-section" };
      } else {
        const found = await retrieveChunks(sessionId, question.trim(), undefined);
        if (!found.length) return withSessionCookie(NextResponse.json({ error: "No matching passages were found in this session's saved documents." }, { status: 404 }), request, sessionId);
        const ranked = await rerankChunks(question.trim(), found, requestId);
        retrieved = ranked.items.slice(0, 24);
        ranking = { status: ranked.status, modelId: ranked.modelId };
      }
      console.info("[Document question]", JSON.stringify({ requestId, selectedDocuments: ids.length, history: history.length, feedback, keptCitations: citedChunkIds.size, ...(retrieval ?? { selected: retrieved.length }) }));
      const result = await answerFromDocuments(question.trim(), retrieved, requestId, true, undefined, { conversation: history, complete, feedback });
      return withSessionCookie(NextResponse.json({ ...result, evidenceStatus: "retrieved-and-quoted", reranking: ranking.status, rerankModel: ranking.modelId, retrieval, citations: result.citations.map((citation) => {
        const chunk = retrieved.find((item) => item.chunkId === citation.chunkId);
        return { ...citation, documentId: chunk?.documentId, documentName: chunk?.documentName, pageNumber: chunk?.pageNumber };
      }) }), request, sessionId);
    } catch (error) {
      Sentry.getIsolationScope().setTag("failure_kind", "document_question_failure");
      if (error instanceof Error && "category" in error) return withSessionCookie(NextResponse.json({ error: error.message, category: error.category, provider: "provider" in error ? error.provider : undefined, providerStatus: "providerStatus" in error ? error.providerStatus : undefined, providerCode: "providerCode" in error ? error.providerCode : undefined, errorStage: "errorStage" in error ? error.errorStage : undefined }, { status: "status" in error && typeof error.status === "number" ? error.status : 502 }), request, sessionId);
      Sentry.captureException(new Error("Document question failed"));
      const failure = libraryFailure(error);
      logLibraryFailure(requestId, "ask", failure);
      return withSessionCookie(NextResponse.json({ error: failure.error, category: failure.category }, { status: 503 }), request, sessionId);
    }
  });
}
