import { createHash } from "node:crypto";
import type { DocumentChunk } from "@/lib/documents/types";
import { buildChatInput, type ChatTurn, type LangflowConfig, type LangflowChatResult } from "@/lib/ai/langflow-client";
import type { AssistantChatResult, AssistantTurn } from "@/lib/ai/assistant-orchestrator";
import type { RerankResult } from "@/lib/documents/types";
import { AIProviderError } from "@/lib/ai/types";
import { DeadlineExceededError, type Deadline } from "@/lib/ai/request-deadline";
import type { RetrievalDiagnostic } from "@/lib/ai/retrieval-diagnostics";

/**
 * Routing for /api/chat. One request takes exactly one of these paths:
 *
 *  1. Relevant evidence found and the model answers from it          -> mode "documents"
 *  2. Evidence found but insufficient, or none found:
 *       - question requires documents                                -> mode "no_evidence" (no AI call;
 *         reason "no_documents" | "no_relevant_evidence"), or 503 when every retrieval source is down
 *       - otherwise                                                  -> mode "general" (AI answer)
 *  3. Retrieval unavailable and the question does not require documents -> mode "general"
 *  4. Every AI provider fails                                        -> error with a sanitized category
 *
 * Nothing here returns text that pretends to be an AI answer: "no_evidence" responses are labelled
 * provider "none", and a provider failure is always an error.
 */

export type SourceStatus = "available" | "unavailable";
export type SourceResult = { chunks: DocumentChunk[]; status: SourceStatus; diagnostic?: RetrievalDiagnostic };

export type DocumentAnswer = {
  answer: string;
  citations: Array<{ chunkId: string; quote: string }>;
  insufficientEvidence: boolean;
  provider: string;
  modelId: string;
};

export type ChatPipelineDeps = {
  retrieveAstra: (question: string) => Promise<SourceResult>;
  retrieveNeon: (question: string) => Promise<SourceResult>;
  /** Number of documents this session has uploaded (only asked when a document question found nothing). */
  countSessionDocuments: () => Promise<number>;
  rerank: (question: string, chunks: DocumentChunk[]) => Promise<RerankResult>;
  answerFromDocuments: (question: string, chunks: DocumentChunk[], timeoutMs: number) => Promise<DocumentAnswer>;
  /** Gemini primary with OpenRouter fallback (assistant-orchestrator). */
  generalChat: (input: { systemInstruction: string; history: AssistantTurn[]; userMessage: string; deadline: Deadline }) => Promise<AssistantChatResult>;
  /** Present only when Langflow is fully configured for this deployment. */
  langflow?: { config: LangflowConfig; run: (input: { inputValue: string; sessionId: string }, config: LangflowConfig) => Promise<LangflowChatResult> };
};

export type ChatPipelineInput = {
  message: string;
  history: ChatTurn[];
  requireDocuments: boolean;
  sessionId: string;
  conversationId: string;
  deadline: Deadline;
};

export type ChatCitation = { chunkId: string; quote: string; source: "Astra DB" | "Uploaded document"; documentId?: string; documentName?: string; pageNumber?: number | null };

export type ChatPipelineSuccess = {
  ok: true;
  mode: "documents" | "general" | "no_evidence";
  answer: string;
  citations: ChatCitation[];
  insufficientEvidence: boolean;
  noEvidenceReason?: "no_documents" | "no_relevant_evidence";
  provider: string;
  modelId?: string;
  fallbackUsed?: boolean;
  sources: { astra: SourceStatus; uploadedDocuments: SourceStatus };
  retrieval: { candidateCount: number; reranking?: RerankResult["status"] };
  diagnostics: RetrievalDiagnostic[];
};

export type ChatPipelineFailure = {
  ok: false;
  status: number;
  category: string;
  error: string;
  sources: { astra: SourceStatus; uploadedDocuments: SourceStatus };
  diagnostics: RetrievalDiagnostic[];
};

/** Retrieval (Astra + Neon together) may use at most this; generation keeps the rest of the deadline. */
export const RETRIEVAL_CAP_MS = 12_000;
export const RERANK_CAP_MS = 6_000;
/** Langflow (when configured) never takes so long that the Gemini/OpenRouter fallback cannot run. */
export const LANGFLOW_CAP_MS = 20_000;
const GENERAL_RESERVE_MS = 20_000;
/** A grounded answer is only attempted with at least this much time left. */
const DOCUMENT_ANSWER_CAP_MS = 40_000;

/**
 * Explicit references to the user's documents or to a specific notice. A match routes to the
 * document path and disables the general-knowledge fallback for that question.
 */
const DOCUMENT_REFERENCE = /\b(dokumen|document|berkas|file|pdf|lampiran|attachment|unggah\w*|upload\w*|pengumuman (ini|tersebut|itu)|this (announcement|notice|document)|halaman \d+|page \d+|(menurut|berdasarkan) (sumber|dokumen|pengumuman)|yang tertulis|disebutkan dalam)\b/i;

export function requiresDocuments(message: string, explicit: boolean) {
  return explicit || DOCUMENT_REFERENCE.test(message);
}

export const GENERAL_SYSTEM_INSTRUCTION = [
  "You are ClearNotice Navigator, the AI assistant of ClearNotice AI.",
  "Answer the user's question helpfully and accurately from general knowledge, and use the conversation history for follow-up questions.",
  "No document evidence was used for this answer: never claim to have read the user's documents, never invent quotes, sources, page numbers, links or document contents, and never claim an announcement is official, valid or fake.",
  "If the user asks about a specific document or announcement, say that no matching document evidence was found and suggest uploading it.",
  "Reply in the user's language (Indonesian by default), clearly and concisely.",
].join(" ");

const PUBLIC_PROVIDER_MESSAGES: Record<string, string> = {
  timeout: "The AI Assistant could not finish in time. The AI providers may be busy; please try again in a moment.",
  quota_exhausted: "The free AI provider quota is used up for now. Please try again later.",
  usage_limit: "The AI providers are rate-limiting requests right now. Please wait a moment and retry.",
  configuration: "No AI provider is configured on the server.",
  authentication_or_permission: "The server's AI provider credentials were rejected. The administrator must check them.",
  invalid_json: "The AI provider returned an invalid response. Please retry.",
  json_validation: "The AI provider returned an invalid response. Please retry.",
  invalid_response: "The AI provider returned an invalid response. Please retry.",
  empty_output: "The AI provider returned an empty response. Please retry.",
};
const DEFAULT_PROVIDER_MESSAGE = "No AI provider could answer right now. Please retry in a moment.";

function timeboxed<T>(promise: Promise<T>, ms: number, onTimeout: () => T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((resolve) => { timer = setTimeout(() => resolve(onTimeout()), Math.max(0, ms)); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

const unavailable = (source: "astra" | "neon"): SourceResult => ({
  chunks: [],
  status: "unavailable",
  diagnostic: { source, stage: source === "astra" ? "astra_connection" : "neon_connection", category: "timeout" },
});

/** Langflow keeps memory per session_id; derive one per (browser session, conversation) without exposing either. */
export function langflowSessionId(sessionId: string, conversationId: string) {
  return "cn-" + createHash("sha256").update(`${sessionId}:${conversationId}`).digest("hex").slice(0, 32);
}

export function providerFailure(error: unknown): { status: number; category: string; error: string } {
  if (error instanceof DeadlineExceededError) return { status: 504, category: "timeout", error: PUBLIC_PROVIDER_MESSAGES.timeout };
  if (error instanceof AIProviderError) {
    const category = error.category === "timeout" ? "timeout" : error.category;
    const status = category === "timeout" ? 504 : error.status >= 400 && error.status < 600 ? error.status : 503;
    return { status, category, error: PUBLIC_PROVIDER_MESSAGES[category] ?? DEFAULT_PROVIDER_MESSAGE };
  }
  return { status: 503, category: "provider_unavailable", error: DEFAULT_PROVIDER_MESSAGE };
}

function citationsFor(answer: DocumentAnswer, ranked: DocumentChunk[]): ChatCitation[] {
  return answer.citations.map((citation) => {
    const chunk = ranked.find((item) => item.chunkId === citation.chunkId);
    return { ...citation, source: chunk?.chunkId.startsWith("astra:") ? "Astra DB" : "Uploaded document", documentId: chunk?.documentId, documentName: chunk?.documentName, pageNumber: chunk?.pageNumber };
  });
}

async function general(input: ChatPipelineInput, deps: ChatPipelineDeps) {
  const history: AssistantTurn[] = input.history.map((turn) => ({ role: turn.role, content: turn.text }));
  if (deps.langflow) {
    try {
      const timeoutMs = input.deadline.stepTimeoutMs("Langflow", LANGFLOW_CAP_MS, GENERAL_RESERVE_MS);
      const result = await deps.langflow.run(
        { inputValue: buildChatInput(input.message, input.history), sessionId: langflowSessionId(input.sessionId, input.conversationId) },
        { ...deps.langflow.config, timeoutMs },
      );
      return { answer: result.answer, provider: "langflow", modelId: "langflow-flow", fallbackUsed: false };
    } catch (error) {
      console.warn("[Assistant] Langflow failed; using Gemini/OpenRouter.", { errorType: error instanceof Error ? error.name : "UnknownError" });
    }
  }
  const result = await deps.generalChat({ systemInstruction: GENERAL_SYSTEM_INSTRUCTION, history, userMessage: input.message, deadline: input.deadline });
  return { answer: result.answer, provider: result.provider, modelId: result.modelId, fallbackUsed: result.fallbackUsed || Boolean(deps.langflow) };
}

export async function runChatPipeline(input: ChatPipelineInput, deps: ChatPipelineDeps): Promise<ChatPipelineSuccess | ChatPipelineFailure> {
  const documentsRequired = requiresDocuments(input.message, input.requireDocuments);
  const retrievalMs = Math.min(RETRIEVAL_CAP_MS, Math.max(0, input.deadline.remainingMs() - 25_000));
  const [astra, neon] = await Promise.all([
    timeboxed(deps.retrieveAstra(input.message), retrievalMs, () => unavailable("astra")),
    timeboxed(deps.retrieveNeon(input.message), retrievalMs, () => unavailable("neon")),
  ]);
  const sources = { astra: astra.status, uploadedDocuments: neon.status };
  const diagnostics = [astra.diagnostic, neon.diagnostic].filter((item): item is RetrievalDiagnostic => Boolean(item));
  const chunks = [...astra.chunks, ...neon.chunks];
  const allUnavailable = astra.status === "unavailable" && neon.status === "unavailable";
  const base = { sources, diagnostics };

  const answerGenerally = async (candidateCount: number, reranking?: RerankResult["status"]): Promise<ChatPipelineSuccess | ChatPipelineFailure> => {
    try {
      const result = await general(input, deps);
      return { ok: true, mode: "general", answer: result.answer, citations: [], insufficientEvidence: false, provider: result.provider, modelId: result.modelId, fallbackUsed: result.fallbackUsed, retrieval: { candidateCount, reranking }, ...base };
    } catch (error) {
      return { ok: false, ...providerFailure(error), ...base };
    }
  };

  const noEvidence = async (candidateCount: number, reranking?: RerankResult["status"]): Promise<ChatPipelineSuccess> => {
    let documentCount = 0;
    if (neon.status === "available") {
      try { documentCount = await timeboxed(deps.countSessionDocuments(), 4_000, () => 0); } catch { documentCount = 0; }
    }
    const reason = documentCount > 0 || candidateCount > 0 ? "no_relevant_evidence" : "no_documents";
    const answer = reason === "no_documents"
      ? "Belum ada dokumen yang dapat dicari untuk pertanyaan ini. Unggah dokumen di halaman Documents, lalu tanyakan kembali."
      : "Dokumen yang tersedia tidak memuat bukti yang cukup untuk menjawab pertanyaan ini. Coba kata kunci yang lebih spesifik atau unggah dokumen yang memuat informasinya.";
    return { ok: true, mode: "no_evidence", noEvidenceReason: reason, answer, citations: [], insufficientEvidence: true, provider: "none", retrieval: { candidateCount, reranking }, ...base };
  };

  if (!chunks.length) {
    if (!documentsRequired) return answerGenerally(0);
    if (allUnavailable) {
      return { ok: false, status: 503, category: "retrieval_unavailable", error: "The knowledge sources are currently unavailable, so this document question cannot be answered from evidence. Please retry later.", ...base };
    }
    return noEvidence(0);
  }

  const ranked = await timeboxed(deps.rerank(input.message, chunks), RERANK_CAP_MS, () => ({ items: chunks.map((chunk) => ({ ...chunk, relevanceScore: null })), status: "fallback" as const, reason: "request_failed" as const }));
  const evidence = ranked.items.slice(0, 24);
  if (!evidence.length) return documentsRequired ? noEvidence(chunks.length, ranked.status) : answerGenerally(chunks.length, ranked.status);

  let grounded: DocumentAnswer;
  try {
    const timeoutMs = input.deadline.stepTimeoutMs("document answer", DOCUMENT_ANSWER_CAP_MS, 1_000);
    grounded = await deps.answerFromDocuments(buildChatInput(input.message, input.history), evidence, timeoutMs);
  } catch (error) {
    // A general question must not fail only because the grounded path failed; fall back while time remains.
    if (!documentsRequired && !(error instanceof DeadlineExceededError) && input.deadline.remainingMs() > 10_000) return answerGenerally(chunks.length, ranked.status);
    return { ok: false, ...providerFailure(error), ...base };
  }

  if (grounded.insufficientEvidence && !documentsRequired && input.deadline.remainingMs() > 10_000) {
    const fallback = await answerGenerally(chunks.length, ranked.status);
    if (fallback.ok) return fallback;
  }

  const citations = citationsFor(grounded, evidence);
  const citationText = citations.length ? "\n\nBukti:\n" + citations.map((item) => "- " + (item.documentName ?? "Dokumen") + (item.pageNumber ? ", halaman " + item.pageNumber : "") + ": “" + item.quote + "”").join("\n") : "";
  const partialWarning = astra.status === "unavailable" || neon.status === "unavailable" ? "\n\nCatatan: Salah satu sumber pengetahuan sedang tidak tersedia; jawaban hanya menggunakan sumber yang berhasil diakses." : "";
  return {
    ok: true,
    mode: "documents",
    answer: grounded.answer + citationText + partialWarning,
    citations,
    insufficientEvidence: grounded.insufficientEvidence,
    provider: grounded.provider,
    modelId: grounded.modelId,
    retrieval: { candidateCount: chunks.length, reranking: ranked.status },
    ...base,
  };
}
