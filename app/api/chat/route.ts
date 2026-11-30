import { NextResponse } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { withApiRequest } from "@/lib/sentry-api";
import { AstraRagError, retrieveAstraChunks } from "@/lib/ai/astra-rag";
import { answerFromDocuments } from "@/lib/ai/document-intelligence";
import { rerankChunks } from "@/lib/documents/rerank";
import { retrieveChunks } from "@/lib/documents/store";
import type { DocumentChunk } from "@/lib/documents/types";
import { buildChatInput } from "@/lib/ai/langflow-client";
import { parseChatRequest } from "@/lib/chat-request";
import { applySessionCookie, resolveSession, SessionConfigurationError } from "@/lib/session";
import { AIProviderError } from "@/lib/ai/types";

export const maxDuration = 60;
type SourceResult = { chunks: DocumentChunk[]; status: "available" | "unavailable"; error?: string };

async function loadAstra(question: string): Promise<SourceResult> {
  try { return { chunks: await retrieveAstraChunks(question), status: "available" }; }
  catch (error) { return { chunks: [], status: "unavailable", error: error instanceof AstraRagError ? error.message : "Astra DB retrieval failed." }; }
}

async function loadNeon(sessionId: string, question: string): Promise<SourceResult> {
  try { return { chunks: await retrieveChunks(sessionId, question, undefined, 30), status: "available" }; }
  catch (error) { return { chunks: [], status: "unavailable", error: error instanceof Error && error.message.startsWith("Document library is not configured") ? error.message : "The uploaded-document library could not be searched." }; }
}

async function chat(request: Request, requestId: string) {
  let session;
  try { session = resolveSession(request); }
  catch (error) {
    if (error instanceof SessionConfigurationError) return NextResponse.json({ error: error.message, category: "configuration" }, { status: 503 });
    throw error;
  }
  let payload: unknown;
  try { payload = await request.json(); }
  catch { return applySessionCookie(NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 }), session); }
  const parsed = parseChatRequest(payload);
  if ("error" in parsed) return applySessionCookie(NextResponse.json({ error: parsed.error }, { status: parsed.status }), session);

  const retrievalQuestion = parsed.message;
  const generationQuestion = buildChatInput(parsed.message, parsed.history);
  const [astra, neon] = await Promise.all([loadAstra(retrievalQuestion), loadNeon(session.id, retrievalQuestion)]);
  const sources = { astra: astra.status, uploadedDocuments: neon.status };
  const chunks = [...astra.chunks, ...neon.chunks];

  if (!chunks.length && astra.status === "unavailable" && neon.status === "unavailable") {
    return applySessionCookie(NextResponse.json({ error: "The knowledge sources are currently unavailable. Check the server-side Astra DB and Neon configuration.", category: "retrieval_unavailable", sources }, { status: 503 }), session);
  }
  if (!chunks.length) {
    return applySessionCookie(NextResponse.json({ answer: "Saya belum menemukan bagian dokumen yang relevan untuk menjawab pertanyaan tersebut. Coba gunakan kata kunci yang lebih spesifik atau unggah dokumen yang memuat informasinya.", citations: [], insufficientEvidence: true, sources, provider: "none" }), session);
  }

  try {
    const ranked = await rerankChunks(retrievalQuestion, chunks, requestId);
    const result = await answerFromDocuments(generationQuestion, ranked.items.slice(0, 24), requestId, true);
    const citations = result.citations.map((citation) => {
      const chunk = ranked.items.find((item) => item.chunkId === citation.chunkId);
      return { ...citation, source: chunk?.chunkId.startsWith("astra:") ? "Astra DB" : "Uploaded document", documentId: chunk?.documentId, documentName: chunk?.documentName, pageNumber: chunk?.pageNumber };
    });
    const citationText = citations.length ? "\n\nBukti:\n" + citations.map((item) => "- " + (item.documentName ?? "Dokumen") + (item.pageNumber ? ", halaman " + item.pageNumber : "") + ": “" + item.quote + "”").join("\n") : "";
    const partialWarning = astra.status === "unavailable" || neon.status === "unavailable" ? "\n\nCatatan: Salah satu sumber pengetahuan sedang tidak tersedia; jawaban hanya menggunakan sumber yang berhasil diakses." : "";
    return applySessionCookie(NextResponse.json({ answer: result.answer + citationText + partialWarning, citations, insufficientEvidence: result.insufficientEvidence, provider: result.provider, modelId: result.modelId, retrieval: { sources, reranking: ranked.status, candidateCount: chunks.length } }), session);
  } catch (error) {
    Sentry.getIsolationScope().setTag("failure_kind", "assistant_chat_failure");
    if (error instanceof AIProviderError) return applySessionCookie(NextResponse.json({ error: error.message, category: error.category, provider: error.provider, providerStatus: error.providerStatus, sources }, { status: error.status }), session);
    Sentry.captureException(new Error("AI Assistant request failed"));
    return applySessionCookie(NextResponse.json({ error: "The AI Assistant could not complete the answer. Please retry.", category: "assistant_failure", sources }, { status: 503 }), session);
  }
}

export function POST(request: Request) {
  return withApiRequest(request, "/api/chat", (requestId) => chat(request, requestId));
}