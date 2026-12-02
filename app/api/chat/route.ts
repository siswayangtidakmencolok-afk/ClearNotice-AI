import { NextResponse } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { withApiRequest } from "@/lib/sentry-api";
import { AstraRagError, retrieveAstraChunks } from "@/lib/ai/astra-rag";
import { answerFromDocuments, groundedAnswerPrompt, parseGroundedAnswer } from "@/lib/ai/document-intelligence";
import { generateGeminiChat } from "@/lib/ai/gemini-chat";
import type { DocumentChunk } from "@/lib/documents/types";
import { rerankChunks } from "@/lib/documents/rerank";
import { documentLibraryStatus, retrieveChunks } from "@/lib/documents/store";
import { getLangflowConfig, runLangflowChat } from "@/lib/ai/langflow-client";
import { generateAssistantResponse } from "@/lib/ai/assistant-orchestrator";
import { runChatPipeline, type ChatPipelineDeps, type SourceResult } from "@/lib/ai/chat-pipeline";
import { createDeadline, type Deadline } from "@/lib/ai/request-deadline";
import { parseChatRequest } from "@/lib/chat-request";
import { applySessionCookie, resolveSession, SessionConfigurationError } from "@/lib/session";
import { logRetrievalDiagnostic, neonDiagnostic, withRetrievalDiagnostics, type RetrievalDiagnostic } from "@/lib/ai/retrieval-diagnostics";

// Netlify synchronous functions stop at 60 s (not configurable); the pipeline's own deadline is 50 s.
export const maxDuration = 60;

async function loadAstra(question: string, requestId: string): Promise<SourceResult> {
  try { return { chunks: await retrieveAstraChunks(question), status: "available" }; }
  catch (error) {
    const diagnostic: RetrievalDiagnostic = error instanceof AstraRagError && error.diagnostic ? error.diagnostic : { source: "astra", stage: "astra_connection", category: "unexpected_failure" };
    logRetrievalDiagnostic(requestId, diagnostic);
    return { chunks: [], status: "unavailable", diagnostic };
  }
}

async function loadNeon(sessionId: string, question: string, requestId: string): Promise<SourceResult> {
  try { return { chunks: await retrieveChunks(sessionId, question, undefined, 30), status: "available" }; }
  catch (error) {
    const diagnostic = neonDiagnostic(error, Boolean(process.env.DATABASE_URL?.trim()));
    logRetrievalDiagnostic(requestId, diagnostic);
    return { chunks: [], status: "unavailable", diagnostic };
  }
}

/** Time kept for the OpenRouter grounded fallback while Gemini runs. */
const GROUNDED_FALLBACK_RESERVE_MS = 15_000;

/**
 * Grounded document answer: Gemini first, OpenRouter free models as fallback. Both use the same
 * JSON contract, and citations are kept only when the quote appears verbatim in its chunk.
 */
async function groundedAnswer(question: string, chunks: DocumentChunk[], requestId: string, timeoutMs: number, deadline: Deadline) {
  if (process.env.GEMINI_API_KEY?.trim()) {
    try {
      const { systemInstruction, userContent } = groundedAnswerPrompt(question, chunks);
      const result = await generateGeminiChat(systemInstruction, [], userContent, requestId, { deadline, reserveMs: GROUNDED_FALLBACK_RESERVE_MS });
      return { ...parseGroundedAnswer(result.text, chunks, "gemini"), provider: "gemini", modelId: result.modelId };
    } catch (error) {
      console.warn("[Assistant] Gemini grounded answer failed; trying OpenRouter.", { requestId, errorType: error instanceof Error ? error.name : "UnknownError" });
    }
  }
  const remaining = deadline.stepTimeoutMs("OpenRouter grounded answer", timeoutMs, 1_000);
  return answerFromDocuments(question, chunks, requestId, true, remaining);
}

/** Langflow is used only when fully configured for this deployment; otherwise Gemini/OpenRouter answer. */
function langflowDependency(requestId: string): ChatPipelineDeps["langflow"] {
  try {
    const config = getLangflowConfig();
    return { config, run: (input, effective) => runLangflowChat({ ...input, requestId }, effective) };
  } catch {
    return undefined;
  }
}

async function chat(request: Request, requestId: string) {
  const startedAt = performance.now();
  const deadline = createDeadline();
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

  const sessionId = session.id;
  const result = await runChatPipeline(
    {
      message: parsed.message, history: parsed.history, requireDocuments: parsed.requireDocuments, sessionId, conversationId: parsed.conversationId, deadline,
      investigation: parsed.investigation,
    },
    {
      retrieveAstra: (question) => loadAstra(question, requestId),
      retrieveNeon: (question) => loadNeon(sessionId, question, requestId),
      libraryStatus: () => documentLibraryStatus(sessionId),
      rerank: (question, chunks) => rerankChunks(question, chunks, requestId),
      answerFromDocuments: (question, chunks, timeoutMs, stepDeadline) => groundedAnswer(question, chunks, requestId, timeoutMs, stepDeadline),
      generalChat: (input) => generateAssistantResponse({ ...input, requestId }),
      langflow: langflowDependency(requestId),
    },
  );

  const durationMs = Math.round(performance.now() - startedAt);
  if (!result.ok) {
    Sentry.getIsolationScope().setTag("failure_kind", result.category === "retrieval_unavailable" ? "assistant_retrieval_unavailable" : "assistant_chat_failure");
    console.warn("[Assistant] chat request failed", JSON.stringify({ requestId, category: result.category, status: result.status }));
    const body = { error: result.error, category: result.category, sources: result.sources };
    return applySessionCookie(NextResponse.json(withRetrievalDiagnostics(body, result.diagnostics), { status: result.status }), session);
  }
  const { ok: _ok, diagnostics, ...body } = result;
  void _ok;
  return applySessionCookie(NextResponse.json(withRetrievalDiagnostics({ ...body, durationMs }, diagnostics)), session);
}

export function POST(request: Request) {
  return withApiRequest(request, "/api/chat", (requestId) => chat(request, requestId));
}
