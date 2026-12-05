import type { OpportunityFields } from "@/lib/analysis/opportunity-fields";
const PROVIDER_LABELS: Record<string, string> = { ariaseta: "Ariaseta", gemini: "Google Gemini", groq: "Groq", cloudflare: "Cloudflare Workers AI", openrouter: "OpenRouter" };

/** Display name for an analysis provider id. */
export function providerLabel(provider: string) {
  return PROVIDER_LABELS[provider] ?? provider;
}

export type EvidenceStatus ="supported" | "needs-verification" | "unknown";

export type EvidenceAnchor = {
  id: string;
  paragraph: number;
  quote: string;
  status: Exclude<EvidenceStatus, "unknown">;
  page?: number;
  /** Table-row evidence: 0-based indexes of the cited cells in the row (cells are separated by " | "). */
  cells?: number[];
  /** Text this passage depends on: the sentence it refers back to, or the question an answer belongs to. */
  context?: { paragraph: number; quote: string };
};

export type Finding = {
  id: string;
  label: string;
  detail: string;
  status: EvidenceStatus;
  evidenceId?: string;
  kind?: "source-stated" | "interpretation" | "missing";
  /** Dates only: whether the source states a specific calendar day or an approximate time. */
  precision?: "exact" | "approximate";
  /**
   * How well the finding's own wording is supported by its cited evidence (lib/evidence/claim-checks.ts):
   * "verified" only when every check passes. Absent on analyses made before these checks existed.
   */
  support?: "verified" | "partial" | "unsupported";
  /** Why a finding is not verified, e.g. "number-not-in-evidence". */
  supportIssues?: string[];
};

export type ContactFinding = {
  id: string;
  type: "registration_url" | "website" | "email" | "phone" | "other";
  label: string;
  /** Copied verbatim from the source; contacts not found in the source text are dropped. */
  value: string;
  evidenceId?: string;
};

export type AnalysisTranslation = {
  sourceLanguage: string;
  needed: boolean;
  summary: string;
  keyPoints: string[];
};

export type PrototypeAnalysis = {
  provider?: "local-demo" | "ariaseta" | "gemini" | "openrouter" | "groq" | "cloudflare";
  modelId?: string;
  fallbackFrom?: "ariaseta" | "gemini" | "openrouter" | "groq" | "cloudflare";
  fallbackReason?: string;
  durationMs?: number;
  overview?: {
    subject: string;
    category: string;
    summary: string;
    audience: string;
    organizer?: Finding;
    location?: Finding;
  };
  keyFacts?: Finding[];
  nextSteps?: Finding[];
  announcementType: Finding;
  importantDates: Finding[];
  eligibility: Finding[];
  requirements: Finding[];
  costsAndFees: Finding[];
  actionItems: Finding[];
  warnings: Finding[];
  unknowns: Finding[];
  evidence: EvidenceAnchor[];
  benefits?: Finding[];
  contacts?: ContactFinding[];
  translation?: AnalysisTranslation;
  /** Team size/composition rules; empty when the source states none. */
  teamRequirements?: Finding[];
  /** Application procedure in source order. */
  submissionSteps?: Finding[];
  /**
   * "partial" when some model findings were omitted because their quotations or contact values
   * were not found in the source; the rest of the result is still verified.
   */
  quality?: {
    verifiedFindings: number;
    omittedFindings: number;
    status: "complete" | "partial";
    /** Cited findings whose wording is only partly supported, or not supported, by their evidence. */
    partiallySupported?: number;
    unsupported?: number;
  };
  /**
   * How much of the document was analysed. Large documents are analysed in parts; a part that could
   * not be analysed is listed with its paragraph range, and the result is then "partial".
   */
  coverage?: {
    mode: "single" | "parts";
    totalParagraphs: number;
    analyzedParagraphs: number;
    parts: number;
    failedParts: Array<{ index: number; firstParagraph: number; lastParagraph: number; reason: string }>;
    providers: string[];
    /** Items beyond the per-section limits after merging parts (counted, not shown). */
    overLimitItems?: number;
  };
  /** The same topic stated with different values in different places; each value keeps its citation. */
  conflicts?: Array<{ topic: string; items: Array<{ findingId: string; label: string; detail: string; evidenceId: string }> }>;
  /**
   * The seven opportunity fields of the extraction prompt ({ value, evidence }), derived from the verified
   * findings above (lib/analysis/opportunity-fields.ts). "Not specified." when the document does not state it.
   */
  opportunity?: OpportunityFields;
};
