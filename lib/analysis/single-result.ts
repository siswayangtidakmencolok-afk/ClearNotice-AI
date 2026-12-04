import type { GeminiAnalysis } from "../analysis-schema";
import type { AIProviderId } from "../ai/types";
import { mapGeminiAnalysis } from "../map-gemini-analysis";
import { documentParagraphs } from "./chunk-plan";
import { detectConflicts } from "./merge-parts";
import type { PrototypeAnalysis } from "@/components/workspace/types";

/**
 * Analysis Brief for a document analysed in one piece (one part covering every paragraph): the model
 * output is mapped to evidence against the document exactly as written (Step 2A evidence checks),
 * conflicts are detected, and coverage is "single". Shared by /api/analyze/merge (a short document is
 * one part) and /api/analyze, so both give the same result for the same model output.
 *
 * Unlike a multi-part merge, the model's own unknowns, next steps and summary are kept: a part that is
 * the whole document can judge what the document does not state.
 */
export function singleDocumentResult(input: {
  source: string;
  paragraphPages: Array<number | null>;
  analysis: GeminiAnalysis;
  provider: AIProviderId;
  modelId?: string;
  fallbackFrom?: AIProviderId;
  fallbackReason?: string;
  durationMs?: number;
}): PrototypeAnalysis {
  const source = input.source.trim();
  const analysis = mapGeminiAnalysis(source, input.paragraphPages, input.analysis, input.provider, input.modelId, input.fallbackFrom, input.fallbackReason, input.durationMs);
  const totalParagraphs = documentParagraphs(source).length;
  analysis.conflicts = detectConflicts(analysis);
  analysis.coverage = { mode: "single", totalParagraphs, analyzedParagraphs: totalParagraphs, parts: 1, failedParts: [], providers: [input.provider] };
  return analysis;
}
