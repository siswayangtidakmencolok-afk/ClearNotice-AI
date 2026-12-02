import { createHash } from "node:crypto";
import type { DocumentChunk, RerankResult } from "@/lib/documents/types";
import { buildChatInput, type ChatTurn, type LangflowConfig, type LangflowChatResult } from "@/lib/ai/langflow-client";
import type { AssistantChatResult, AssistantTurn } from "@/lib/ai/assistant-orchestrator";
import { AIProviderError } from "@/lib/ai/types";
import { DeadlineExceededError, type Deadline } from "@/lib/ai/request-deadline";
import type { RetrievalDiagnostic } from "@/lib/ai/retrieval-diagnostics";
import { buildNavigatorPrompt, PROMPT_VERSION, resolveCitations, type PromptReference, type ReferenceTier } from "@/lib/ai/prompts";
import {
  clarificationFor, classifyIntent, compactHistory, investigationRelevant, isFeatureQuestion, renderInvestigation, resolveRetrievalQuery,
  type Intent, type InvestigationContext,
} from "@/lib/ai/context-resolver";
import { selectAppKnowledge } from "@/lib/knowledge/app-knowledge";

/**
 * Routing for /api/chat. Before anything is generated, a bounded context package is built: recent
 * turns (older ones summarised), the active announcement analysis when relevant, verified
 * application knowledge, and retrieved passages found with a query resolved from the conversation.
 *
 *  - Vague message with no context at all              -> mode "clarification" (one focused question, no AI call)
 *  - Document question (explicit or "dokumen saya"…)   -> strict grounded answer with verbatim-checked quotes,
 *                                                        or mode "no_evidence" with the exact reason, or 503
 *  - Everything else                                   -> one AI call with labelled references; the answer is
 *                                                        document-based only if it cites a supplied passage
 *  - Every AI provider fails                           -> error with a fixed, sanitized message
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

export type LibraryStatus = { documents: number; indexed: number };

export type ChatPipelineDeps = {
  retrieveAstra: (query: string) => Promise<SourceResult>;
  retrieveNeon: (query: string) => Promise<SourceResult>;
  /** This session's saved documents: total and with searchable passages (asked only when a document question found nothing). */
  libraryStatus: () => Promise<LibraryStatus>;
  rerank: (query: string, chunks: DocumentChunk[]) => Promise<RerankResult>;
  /** `timeoutMs` is the most the whole grounded step may take; `deadline` lets a provider chain split it. */
  answerFromDocuments: (question: string, chunks: DocumentChunk[], timeoutMs: number, deadline: Deadline) => Promise<DocumentAnswer>;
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
  investigation?: InvestigationContext;
};

export type ChatCitation = {
  chunkId?: string;
  /** Verified verbatim quote (document questions). */
  quote?: string;
  /** Reference label such as DOC-1, KB-2, APP-1 or INV (other questions). */
  label?: string;
  source: "Astra DB" | "Uploaded document" | "Application knowledge" | "Active analysis";
  documentId?: string;
  documentName?: string;
  pageNumber?: number | null;
};

export type AnswerBasis = "uploaded_documents" | "knowledge_base" | "active_analysis" | "application_knowledge" | "general_knowledge";
export type NoEvidenceReason = "no_documents" | "documents_not_indexed" | "no_relevant_evidence";

type Common = {
  sources: { astra: SourceStatus; uploadedDocuments: SourceStatus };
  diagnostics: RetrievalDiagnostic[];
  intent: Intent;
  promptVersion: string;
  context: { followUp: boolean; usedHistory: boolean; usedInvestigation: boolean; summarized: boolean };
};

export type ChatPipelineSuccess = Common & {
  ok: true;
  mode: "documents" | "general" | "no_evidence" | "clarification";
  basis: AnswerBasis[];
  answer: string;
  citations: ChatCitation[];
  insufficientEvidence: boolean;
  noEvidenceReason?: NoEvidenceReason;
  provider: string;
  modelId?: string;
  fallbackUsed?: boolean;
  retrieval: { candidateCount: number; reranking?: RerankResult["status"]; query?: string; preferredDocument?: string };
};

export type ChatPipelineFailure = Common & { ok: false; status: number; category: string; error: string };

/** Retrieval (Astra + Neon together) may use at most this; generation keeps the rest of the deadline. */
export const RETRIEVAL_CAP_MS = 12_000;
export const RERANK_CAP_MS = 6_000;
/** Langflow (when configured) never takes so long that the Gemini/OpenRouter fallback cannot run. */
export const LANGFLOW_CAP_MS = 20_000;
const GENERAL_RESERVE_MS = 20_000;
const DOCUMENT_ANSWER_CAP_MS = 40_000;
const PASSAGE_REFERENCES = 6;
const PASSAGE_CHARS = 1_200;

/** Explicit references to a document; routes to the strict grounded path. */
const DOCUMENT_REFERENCE = /\b(dokumen|document|berkas|file|pdf|lampiran|attachment|unggah\w*|upload\w*|pengumuman (ini|tersebut|itu)|this (announcement|notice|document)|halaman \d+|page \d+|(menurut|berdasarkan) (sumber|dokumen|pengumuman)|yang tertulis|disebutkan dalam)\b/i;
/** The user's own uploads specifically ("dokumen saya", "yang saya unggah", "my uploaded file"). */
const OWN_UPLOAD_REFERENCE = /\b((dokumen|berkas|file|pdf|unggahan)\s+(saya|aku|ku)|(saya|aku)\s+unggah|yang\s+(saya|aku)\s+(unggah|upload)|di\s?unggah|uploaded|my\s+(uploaded\s+)?(document|file|pdf|upload)s?)\b/i;
/** Knowledge-base files that hold internal instructions, never shown as evidence (defence in depth; the owner removes them from Astra). */
const INTERNAL_KB_FILE = /prompt[\s_-]*pack/i;

export function refersToOwnUploads(message: string) {
  return OWN_UPLOAD_REFERENCE.test(message);
}

export function requiresDocuments(message: string, explicit: boolean) {
  return explicit || DOCUMENT_REFERENCE.test(message);
}

/** System instruction when there is no reference material at all. */
export const GENERAL_SYSTEM_INSTRUCTION = buildNavigatorPrompt({ references: [] });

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
    const category = error.category;
    const status = category === "timeout" ? 504 : error.status >= 400 && error.status < 600 ? error.status : 503;
    return { status, category, error: PUBLIC_PROVIDER_MESSAGES[category] ?? DEFAULT_PROVIDER_MESSAGE };
  }
  return { status: 503, category: "provider_unavailable", error: DEFAULT_PROVIDER_MESSAGE };
}

const isAstra = (chunk: DocumentChunk) => chunk.chunkId.startsWith("astra:");

const TIER_SOURCE: Record<ReferenceTier, ChatCitation["source"]> = { DOC: "Uploaded document", KB: "Astra DB", APP: "Application knowledge", INV: "Active analysis" };
const TIER_BASIS: Record<ReferenceTier, AnswerBasis> = { DOC: "uploaded_documents", KB: "knowledge_base", APP: "application_knowledge", INV: "active_analysis" };

/** Builds labelled references in priority order: DOC, INV, KB, APP. */
export function buildReferences(passages: DocumentChunk[], investigation: InvestigationContext | undefined, appQuestion: string): PromptReference[] {
  const refs: PromptReference[] = [];
  let doc = 0;
  let kb = 0;
  for (const chunk of passages.filter((item) => !isAstra(item))) {
    refs.push({ label: `DOC-${++doc}`, tier: "DOC", title: `${chunk.documentName}${chunk.pageNumber ? `, page ${chunk.pageNumber}` : ""}`, text: chunk.text.slice(0, PASSAGE_CHARS), chunkId: chunk.chunkId, documentId: chunk.documentId, pageNumber: chunk.pageNumber });
  }
  if (investigation) refs.push({ label: "INV", tier: "INV", title: investigation.subject, text: renderInvestigation(investigation) });
  for (const chunk of passages.filter(isAstra)) {
    refs.push({ label: `KB-${++kb}`, tier: "KB", title: chunk.documentName, text: chunk.text.slice(0, PASSAGE_CHARS), chunkId: chunk.chunkId, documentId: chunk.documentId, pageNumber: chunk.pageNumber });
  }
  selectAppKnowledge(appQuestion).forEach((section, index) => refs.push({ label: `APP-${index + 1}`, tier: "APP", title: section.title, text: section.text }));
  return refs;
}

/** Words too common in document names to identify one document ("beasiswa", "pengumuman", "final", ...). */
const GENERIC_NAME_WORDS = new Set([
  "pdf", "docx", "txt", "doc", "file", "dokumen", "document", "pengumuman", "announcement", "beasiswa", "scholarship", "program", "lomba",
  "kompetisi", "competition", "lowongan", "grant", "hibah", "final", "draft", "revisi", "scan", "copy", "salinan", "baru", "new", "notice",
]);
const nameTokens = (name: string) => name.toLowerCase().replace(/\.[a-z0-9]{2,5}$/, "").split(/[^\p{L}\p{N}]+/u).filter((token) => token.length >= 3 && !GENERIC_NAME_WORDS.has(token));

/** Earlier user turns and the active analysis subject: where the "discussed" document is named. */
export function discussedContext(input: Pick<ChatPipelineInput, "message" | "history" | "investigation">) {
  return [input.message, ...input.history.filter((turn) => turn.role === "user").slice(-4).map((turn) => turn.text), input.investigation?.subject ?? ""].join(" ").toLowerCase();
}

/**
 * Moves passages of the document named in the conversation to the front (stable order otherwise).
 * A document qualifies when a distinctive word of its name appears in the context; the best-scoring
 * one wins, and a tie means no document is preferred. Nothing is removed, so other documents still
 * answer when the discussed one has no relevant passage.
 */
export function preferDiscussedDocument<T extends DocumentChunk>(chunks: T[], context: string): { chunks: T[]; document?: string } {
  const contextWords = new Set(context.split(/[^\p{L}\p{N}]+/u));
  const scores = new Map<string, number>();
  for (const chunk of chunks) {
    if (scores.has(chunk.documentId)) continue;
    scores.set(chunk.documentId, nameTokens(chunk.documentName).filter((token) => contextWords.has(token)).length);
  }
  const best = Math.max(0, ...scores.values());
  const winners = [...scores.entries()].filter(([, score]) => score === best);
  if (best === 0 || winners.length !== 1) return { chunks };
  const [documentId] = winners[0];
  const preferred = chunks.filter((chunk) => chunk.documentId === documentId);
  return { chunks: [...preferred, ...chunks.filter((chunk) => chunk.documentId !== documentId)], document: preferred[0]?.documentName };
}

export async function runChatPipeline(input: ChatPipelineInput, deps: ChatPipelineDeps): Promise<ChatPipelineSuccess | ChatPipelineFailure> {
  const ownUploadsOnly = refersToOwnUploads(input.message);
  const invRelevant = investigationRelevant(input.message, input.history, input.investigation);
  // "Pengumuman ini" with an active analysis refers to that analysis, which is answered from INV.
  // Questions about ClearNotice itself ("Source Document", "Document Library") are not document questions.
  const documentsRequired = input.requireDocuments || ownUploadsOnly || (!invRelevant && !isFeatureQuestion(input.message) && requiresDocuments(input.message, false));
  const intent = classifyIntent(input.message, input.history, documentsRequired);
  const { recent, summary } = compactHistory(input.history);
  const resolved = resolveRetrievalQuery(input.message, input.history, input.investigation);
  const investigation = invRelevant ? input.investigation : undefined;
  const contextInfo = { followUp: resolved.followUp, usedHistory: resolved.usedHistory, usedInvestigation: Boolean(investigation), summarized: Boolean(summary) };
  const noSources = { astra: "available" as SourceStatus, uploadedDocuments: "available" as SourceStatus };

  const clarification = clarificationFor(input.message, input.history, input.investigation);
  if (clarification) {
    return { ok: true, mode: "clarification", basis: [], answer: clarification, citations: [], insufficientEvidence: false, provider: "none", retrieval: { candidateCount: 0 }, sources: noSources, diagnostics: [], intent: "CLARIFICATION", promptVersion: PROMPT_VERSION, context: contextInfo };
  }

  const retrievalMs = Math.min(RETRIEVAL_CAP_MS, Math.max(0, input.deadline.remainingMs() - 25_000));
  const [astraRaw, neon] = await Promise.all([
    ownUploadsOnly
      ? Promise.resolve<SourceResult>({ chunks: [], status: "available" })
      : timeboxed(deps.retrieveAstra(resolved.query), retrievalMs, () => unavailable("astra")),
    timeboxed(deps.retrieveNeon(resolved.query), retrievalMs, () => unavailable("neon")),
  ]);
  const astra = { ...astraRaw, chunks: astraRaw.chunks.filter((chunk) => !INTERNAL_KB_FILE.test(chunk.documentName)) };
  // Passages of the document being discussed (named earlier or in the active analysis) come first;
  // other documents stay available in case the discussed one has no relevant passage.
  const preference = preferDiscussedDocument(neon.chunks, discussedContext(input));
  const chunks = [...preference.chunks, ...astra.chunks];
  // Any source this question depends on failing means "not found" cannot be claimed.
  const retrievalFailed = neon.status === "unavailable" || (!ownUploadsOnly && astra.status === "unavailable");
  const common: Common = {
    sources: { astra: astra.status, uploadedDocuments: neon.status },
    diagnostics: [astra.diagnostic, neon.diagnostic].filter((item): item is RetrievalDiagnostic => Boolean(item)),
    intent,
    promptVersion: PROMPT_VERSION,
    context: contextInfo,
  };
  const partialWarning = chunks.length && (astra.status === "unavailable" || neon.status === "unavailable") ? "\n\nCatatan: Salah satu sumber pengetahuan sedang tidak tersedia; jawaban hanya menggunakan sumber yang berhasil diakses." : "";
  const rerank = async () => {
    const ranked = await timeboxed(deps.rerank(resolved.query, chunks), RERANK_CAP_MS, () => ({ items: chunks.map((chunk) => ({ ...chunk, relevanceScore: null })), status: "fallback" as const, reason: "request_failed" as const }));
    // Reranking must not push the discussed document's passages behind another document's.
    return preference.document ? { ...ranked, items: preferDiscussedDocument(ranked.items, discussedContext(input)).chunks } : ranked;
  };
  const retrievalTrace = { preferredDocument: preference.document };

  if (!documentsRequired) {
    const ranked = chunks.length ? await rerank() : undefined;
    const references = buildReferences((ranked?.items ?? []).slice(0, PASSAGE_REFERENCES), investigation, `${input.message} ${resolved.followUp ? resolved.query : ""}`);
    const systemInstruction = buildNavigatorPrompt({ references, conversationSummary: summary });
    const history: AssistantTurn[] = recent.map((turn) => ({ role: turn.role, content: turn.text }));
    try {
      let result: { answer: string; provider: string; modelId?: string; fallbackUsed: boolean };
      const langflowEligible = deps.langflow && !references.length && !summary;
      let langflowFailed = false;
      if (langflowEligible && deps.langflow) {
        try {
          const timeoutMs = input.deadline.stepTimeoutMs("Langflow", LANGFLOW_CAP_MS, GENERAL_RESERVE_MS);
          const flow = await deps.langflow.run({ inputValue: buildChatInput(input.message, recent), sessionId: langflowSessionId(input.sessionId, input.conversationId) }, { ...deps.langflow.config, timeoutMs });
          result = { answer: flow.answer, provider: "langflow", modelId: "langflow-flow", fallbackUsed: false };
        } catch (error) {
          langflowFailed = true;
          console.warn("[Assistant] Langflow failed; using Gemini/OpenRouter.", { errorType: error instanceof Error ? error.name : "UnknownError" });
          const generated = await deps.generalChat({ systemInstruction, history, userMessage: input.message, deadline: input.deadline });
          result = { answer: generated.answer, provider: generated.provider, modelId: generated.modelId, fallbackUsed: true };
        }
      } else {
        const generated = await deps.generalChat({ systemInstruction, history, userMessage: input.message, deadline: input.deadline });
        result = { answer: generated.answer, provider: generated.provider, modelId: generated.modelId, fallbackUsed: generated.fallbackUsed || langflowFailed };
      }
      const { answer, used } = resolveCitations(result.answer, references);
      const citations: ChatCitation[] = used.map((ref) => ({ label: ref.label, chunkId: ref.chunkId, source: TIER_SOURCE[ref.tier], documentId: ref.documentId, documentName: ref.tier === "APP" ? `ClearNotice: ${ref.title}` : ref.title, pageNumber: ref.pageNumber }));
      const basis = [...new Set(used.map((ref) => TIER_BASIS[ref.tier]))];
      const sourceList = citations.length ? "\n\nSumber:\n" + citations.map((item) => `- [${item.label}] ${item.documentName ?? "Dokumen"}`).join("\n") : "";
      const documentBased = used.some((ref) => ref.tier === "DOC" || ref.tier === "KB");
      return {
        ok: true,
        mode: documentBased ? "documents" : "general",
        basis: basis.length ? basis : ["general_knowledge"],
        answer: answer + sourceList + (documentBased ? partialWarning : ""),
        citations,
        insufficientEvidence: false,
        provider: result.provider,
        modelId: result.modelId,
        fallbackUsed: result.fallbackUsed,
        retrieval: { candidateCount: chunks.length, reranking: ranked?.status, query: resolved.usedHistory || resolved.usedInvestigation ? resolved.query.slice(0, 300) : undefined, ...retrievalTrace },
        ...common,
      };
    } catch (error) {
      return { ok: false, ...providerFailure(error), ...common };
    }
  }

  // Document question: strict grounded path with verbatim-quote validation; never a general answer.
  const retrievalUnavailable = (): ChatPipelineFailure => ({ ok: false, status: 503, category: "retrieval_unavailable", error: "The document search is temporarily unavailable, so this question cannot be answered from evidence. Please retry later.", ...common });
  const noEvidence = async (candidateCount: number, reranking?: RerankResult["status"]): Promise<ChatPipelineSuccess | ChatPipelineFailure> => {
    // "No documents" is only reported after the library was actually checked.
    let library: LibraryStatus | undefined;
    try { library = await timeboxed<LibraryStatus | undefined>(deps.libraryStatus(), 4_000, () => undefined); } catch { library = undefined; }
    if (!library) return retrievalUnavailable();
    const reason: NoEvidenceReason = library.documents === 0 && candidateCount === 0
      ? "no_documents"
      : library.documents > 0 && library.indexed === 0 ? "documents_not_indexed" : "no_relevant_evidence";
    const answer = {
      no_documents: "Belum ada dokumen tersimpan yang dapat dicari untuk pertanyaan ini. Unggah dokumen di Document Library, lalu tanyakan kembali.",
      documents_not_indexed: "Dokumen Anda tersimpan, tetapi belum memiliki bagian teks yang dapat dicari (misalnya PDF hasil pindaian). Unggah versi dengan teks yang dapat dipilih.",
      no_relevant_evidence: "Dokumen yang tersedia tidak memuat bagian yang relevan dengan pertanyaan ini, jadi saya tidak dapat menjawabnya dari dokumen. Coba sebutkan istilah yang tertulis di dokumen.",
    }[reason];
    return { ok: true, mode: "no_evidence", basis: [], noEvidenceReason: reason, answer, citations: [], insufficientEvidence: true, provider: "none", retrieval: { candidateCount, reranking, ...retrievalTrace }, ...common };
  };

  if (!chunks.length) return retrievalFailed ? retrievalUnavailable() : noEvidence(0);

  const ranked = await rerank();
  const evidence = ranked.items.slice(0, 24);
  if (!evidence.length) return retrievalFailed ? retrievalUnavailable() : noEvidence(chunks.length, ranked.status);

  let grounded: DocumentAnswer;
  try {
    const timeoutMs = input.deadline.stepTimeoutMs("document answer", DOCUMENT_ANSWER_CAP_MS, 1_000);
    grounded = await deps.answerFromDocuments(buildChatInput(input.message, recent), evidence, timeoutMs, input.deadline);
  } catch (error) {
    return { ok: false, ...providerFailure(error), ...common };
  }

  const citations: ChatCitation[] = grounded.citations.map((citation) => {
    const chunk = evidence.find((item) => item.chunkId === citation.chunkId);
    return { ...citation, source: chunk && isAstra(chunk) ? "Astra DB" : "Uploaded document", documentId: chunk?.documentId, documentName: chunk?.documentName, pageNumber: chunk?.pageNumber };
  });
  const citationText = citations.length ? "\n\nBukti:\n" + citations.map((item) => "- " + (item.documentName ?? "Dokumen") + (item.pageNumber ? ", halaman " + item.pageNumber : "") + ": “" + item.quote + "”").join("\n") : "";
  const basis = [...new Set(citations.map((item) => (item.source === "Astra DB" ? "knowledge_base" : "uploaded_documents") as AnswerBasis))];
  return {
    ok: true,
    mode: "documents",
    basis,
    answer: grounded.answer + citationText + partialWarning,
    citations,
    // An answer that cites no verified quote is never reported as sufficiently supported.
    insufficientEvidence: grounded.insufficientEvidence || !citations.length,
    provider: grounded.provider,
    modelId: grounded.modelId,
    retrieval: { candidateCount: chunks.length, reranking: ranked.status, query: resolved.usedHistory ? resolved.query.slice(0, 300) : undefined, ...retrievalTrace },
    ...common,
  };
}
