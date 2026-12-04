import type { GeminiAnalysis } from "@/lib/analysis-schema";
import { generateAssistantResponse } from "@/lib/ai/assistant-orchestrator";
import { getDocumentProviderOrder } from "@/lib/ai/provider-order";
import type { Deadline } from "@/lib/ai/request-deadline";

const MAX_FACT_CHARS = 6_000;

/**
 * Compact fact list for the summary step: labels and details already extracted from the document,
 * never the document itself.
 */
export function factDigest(analysis: GeminiAnalysis) {
  const lines: string[] = [`Subject: ${analysis.overview.subject}`];
  if (analysis.overview.organizer.detail) lines.push(`Organizer: ${analysis.overview.organizer.detail}`);
  if (analysis.overview.audience) lines.push(`Audience: ${analysis.overview.audience}`);
  const groups: Array<[string, Array<{ label: string; detail: string }>]> = [
    ["Main claims", analysis.keyFacts],
    ["Dates", analysis.importantDates],
    ["Funding", analysis.benefits],
    ["Costs and restrictions", analysis.costsAndFees],
    ["Eligibility", analysis.eligibility],
    ["Team", analysis.teamRequirements],
    ["Required documents", analysis.requirements],
    ["Submission", analysis.submissionSteps],
  ];
  for (const [title, items] of groups) {
    for (const item of items) lines.push(`${title} - ${item.label}: ${item.detail}`);
  }
  let digest = "";
  for (const line of lines) {
    if (digest.length + line.length + 1 > MAX_FACT_CHARS) break;
    digest += `${line}\n`;
  }
  return digest.trim();
}

const SUMMARY_INSTRUCTION = [
  "You write the executive summary of an announcement for a reader who must decide whether and how to apply.",
  "Use only the facts listed by the user; they were extracted from the document. Do not add, infer or round any fact.",
  "Write two to four sentences in the language of the facts: what is offered, by whom, to whom, the main condition or limit, and the main deadline when listed.",
  "If two listed facts disagree, say that the document states different values. Return plain text only, no lists, no markdown, no citations.",
].join(" ");

/**
 * One short summary call over the merged facts (small input, ~150 output tokens). The facts come from
 * the document, so only the document providers may receive them (getDocumentProviderOrder: no silent
 * fallback). Returns undefined when it cannot run in time; the caller then keeps the first part's own
 * summary.
 */
export async function synthesizeSummary(analysis: GeminiAnalysis, requestId: string, deadline: Deadline) {
  const digest = factDigest(analysis);
  if (!digest) return undefined;
  try {
    const result = await generateAssistantResponse({ systemInstruction: SUMMARY_INSTRUCTION, history: [], userMessage: digest, requestId, deadline, order: getDocumentProviderOrder() });
    const text = result.answer.replace(/\s+/g, " ").trim();
    return text && text.length <= 1_200 ? { text, provider: result.provider } : undefined;
  } catch {
    return undefined;
  }
}
