/** Browser-side helpers for the AI Assistant page (no server imports). */
import type { Finding, PrototypeAnalysis } from "@/components/workspace/types";

export type AnswerMode = "documents" | "general" | "no_evidence" | "clarification";
export type AnswerBasis = "uploaded_documents" | "knowledge_base" | "active_analysis" | "application_knowledge" | "general_knowledge";
export type NoEvidenceReason = "no_documents" | "documents_not_indexed" | "no_relevant_evidence";

export type ChatAnswerPayload = {
  answer?: string;
  durationMs?: number;
  mode?: AnswerMode;
  basis?: AnswerBasis[];
  noEvidenceReason?: NoEvidenceReason;
  provider?: string;
  fallbackUsed?: boolean;
};

/** Compact summary of the active announcement analysis; validated and capped again by the server. */
export type InvestigationPayload = {
  subject: string;
  category?: string;
  organizer?: string;
  summary?: string;
  isDemo: boolean;
  dates: string[];
  eligibility: string[];
  requirements: string[];
  costs: string[];
  unknowns: string[];
};

const LIST_ITEMS = 8;
const ITEM_CHARS = 240;
/** Client-side bound on the serialized investigation (the server enforces ~4 KB on its rendering). */
export const MAX_INVESTIGATION_BYTES = 4_096;

const findingText = (finding: Finding) => `${finding.label}: ${finding.detail}`.replace(/\s+/g, " ").trim().slice(0, ITEM_CHARS);
const findings = (items: Finding[] | undefined) => (items ?? []).filter((item) => item.detail?.trim()).slice(0, LIST_ITEMS).map(findingText);
/** Stated findings only: "not found in the source" placeholders are not facts. */
const stated = (...groups: Array<Finding[] | undefined>) => findings(groups.flatMap((items) => (items ?? []).filter((item) => item.status !== "unknown")));

/**
 * The active analysis as assistant context: subject, category, organizer, summary, dates,
 * eligibility (+ team rules), requirements (+ submission steps), funding/costs and unknowns only. Never the document text itself. Lists are
 * shortened until the payload fits MAX_INVESTIGATION_BYTES. Undefined when there is no analysis.
 */
export function buildInvestigation(analysis: PrototypeAnalysis | null | undefined, isDemo: boolean): InvestigationPayload | undefined {
  const subject = analysis?.overview?.subject?.trim();
  if (!analysis || !subject) return undefined;
  const investigation: InvestigationPayload = {
    subject: subject.slice(0, 200),
    category: analysis.overview?.category?.slice(0, 100) || undefined,
    organizer: analysis.overview?.organizer?.detail?.slice(0, 200) || undefined,
    summary: analysis.overview?.summary?.slice(0, 600) || undefined,
    isDemo,
    dates: stated(analysis.importantDates),
    // Team rules, the submission procedure and funding travel in the existing lists, so the
    // server-side context format is unchanged.
    eligibility: stated(analysis.eligibility, analysis.teamRequirements),
    requirements: stated(analysis.requirements, analysis.submissionSteps),
    costs: stated(analysis.benefits, analysis.costsAndFees),
    unknowns: findings(analysis.unknowns),
  };
  const keys = ["unknowns", "costs", "eligibility", "requirements", "dates"] as const;
  while (new TextEncoder().encode(JSON.stringify(investigation)).length > MAX_INVESTIGATION_BYTES && keys.some((key) => investigation[key].length)) {
    const longest = keys.reduce((a, b) => (investigation[a].length >= investigation[b].length ? a : b));
    investigation[longest] = investigation[longest].slice(0, -1);
  }
  return investigation;
}

/** Body of POST /api/chat. */
export function buildChatRequestBody(input: {
  message: string;
  conversationId: string;
  history: Array<{ role: "user" | "assistant"; text: string }>;
  requireDocuments: boolean;
  investigation?: InvestigationPayload;
}) {
  return {
    message: input.message,
    conversationId: input.conversationId,
    history: input.history.slice(-12).map(({ role, text }) => ({ role, text })),
    consentToAI: true,
    requireDocuments: input.requireDocuments,
    ...(input.investigation ? { investigation: input.investigation } : {}),
  };
}

const PROVIDER_NAMES: Record<string, string> = { ariaseta: "Ariaseta", gemini: "Gemini", groq: "Groq", cloudflare: "Cloudflare Workers AI", openrouter: "OpenRouter", langflow: "Langflow" };
const BASIS_NAMES: Record<AnswerBasis, string> = {
  uploaded_documents: "your documents",
  knowledge_base: "ClearNotice knowledge base",
  active_analysis: "active analysis",
  application_knowledge: "ClearNotice documentation",
  general_knowledge: "general AI knowledge",
};

/** Short label telling the user what an answer is based on. */
export function answerBasisLabel(mode: AnswerMode | undefined, provider: string | undefined, basis?: AnswerBasis[], noEvidenceReason?: NoEvidenceReason) {
  const name = provider && provider !== "none" ? PROVIDER_NAMES[provider] ?? provider : undefined;
  const via = name ? ` · ${name}` : "";
  if (mode === "clarification") return "Clarifying question · not an AI answer";
  if (mode === "no_evidence") {
    if (noEvidenceReason === "documents_not_indexed") return "Documents not searchable yet · not an AI answer";
    if (noEvidenceReason === "no_documents") return "No saved documents · not an AI answer";
    return "No matching document evidence · not an AI answer";
  }
  const named = (basis ?? []).filter((item) => item !== "general_knowledge").map((item) => BASIS_NAMES[item]);
  if (named.length) return `Based on ${named.join(" + ")}${via}`;
  if (mode === "documents") return `Based on documents${via}`;
  if (mode === "general") return `General AI knowledge, no document evidence${via}`;
  return name ? `AI response${via}` : "AI response";
}

/** Validates a successful payload; throws when there is no usable answer. */
export function requireAnswer(payload: ChatAnswerPayload) {
  const answer = payload.answer?.trim();
  if (!answer) throw new Error("The server response did not include an answer. Please retry.");
  return answer;
}

/** User-facing message for a failed request; never shows stack traces or raw internals. */
export function describeChatFailure(error: unknown) {
  if (error instanceof Error) {
    if (error.name === "TimeoutError" || error.name === "AbortError") return "The AI Assistant took too long to answer. Please retry.";
    if (error.name === "TypeError") return "Could not reach the server. Check your connection and retry.";
    return error.message || "The AI Assistant could not answer. Please retry.";
  }
  return "The AI Assistant could not answer. Please retry.";
}
