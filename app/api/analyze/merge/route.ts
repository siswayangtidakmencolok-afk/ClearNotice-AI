import { NextResponse } from "next/server";
import { withApiRequest, withSafeSpan } from "@/lib/sentry-api";
import { geminiAnalysisSchema } from "@/lib/analysis-schema";
import { mapGeminiAnalysis } from "@/lib/map-gemini-analysis";
import { analysisErrorResponse, consentResponse } from "@/lib/ai/provider-error-response";
import { createDeadline } from "@/lib/ai/request-deadline";
import type { AIProviderId } from "@/lib/ai/types";
import { documentParagraphs } from "@/lib/analysis/chunk-plan";
import { detectConflicts, mergePartAnalyses, missingTopics, type PartResult } from "@/lib/analysis/merge-parts";
import { analysisRunId } from "@/lib/analysis/run-id";
import { singleDocumentResult } from "@/lib/analysis/single-result";
import { synthesizeSummary } from "@/lib/analysis/synthesize";
import type { PrototypeAnalysis } from "@/components/workspace/types";

export const maxDuration = 60;
const MAX_TEXT_CHARS = 120_000;
const PROVIDERS = new Set<AIProviderId>(["ariaseta", "gemini", "groq", "cloudflare", "openrouter"]);
/** Time for the summary step; the merge and evidence mapping themselves take milliseconds. */
const SUMMARY_DEADLINE_MS = 30_000;

type IncomingPart = {
  index: number; firstParagraph: number; lastParagraph: number;
  ok: boolean; provider?: string; modelId?: string; fallbackFrom?: string; analysis?: unknown; reason?: string; durationMs?: unknown;
};

/**
 * Combines the part results of a document into one Analysis Brief:
 * merge + deduplicate (merge-parts.ts) → short summary from the merged facts → evidence mapping
 * against the whole document (quotes not found verbatim are dropped) → conflict detection →
 * coverage. Parts that failed are reported with their paragraph ranges; the result is then partial.
 *
 * A short document is one part that covers every paragraph. Its result is built exactly like a
 * whole-document analysis (lib/analysis/single-result.ts): same evidence mapping, the model's own
 * summary, unknowns and next steps, and no second AI call for a summary.
 */
async function mergeRequest(request: Request, requestId: string) {
  let payload: Record<string, unknown>;
  try {
    const body = await request.json();
    if (!body || typeof body !== "object") throw new Error("not an object");
    payload = body as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  const stop = consentResponse(payload.consentToAI);
  if (stop) return stop;
  const { source, paragraphPages, parts } = payload;
  if (typeof source !== "string" || !source.trim()) return NextResponse.json({ error: "The document text is missing." }, { status: 400 });
  if (source.length > MAX_TEXT_CHARS) return NextResponse.json({ error: `This announcement exceeds the ${MAX_TEXT_CHARS.toLocaleString("en-US")} character limit.` }, { status: 413 });
  if (paragraphPages !== undefined && (!Array.isArray(paragraphPages) || paragraphPages.length > 5000 || paragraphPages.some((page) => page !== null && (!Number.isInteger(page) || page < 1)))) {
    return NextResponse.json({ error: "Document page references are invalid. Upload the document again." }, { status: 400 });
  }
  if (!Array.isArray(parts) || !parts.length || parts.length > 200) return NextResponse.json({ error: "Part results are missing." }, { status: 400 });

  const text = source.trim();
  const totalParagraphs = documentParagraphs(text).length;
  const inRange = (value: unknown) => Number.isInteger(value) && (value as number) >= 1 && (value as number) <= totalParagraphs;
  const okParts: Array<PartResult & { provider: AIProviderId; modelId: string; fallbackFrom?: AIProviderId; durationMs?: number }> = [];
  const failedParts: NonNullable<PrototypeAnalysis["coverage"]>["failedParts"] = [];
  for (const raw of parts as IncomingPart[]) {
    if (!raw || typeof raw !== "object" || !Number.isInteger(raw.index) || !inRange(raw.firstParagraph) || !inRange(raw.lastParagraph) || raw.lastParagraph < raw.firstParagraph) {
      return NextResponse.json({ error: "Part numbering is invalid." }, { status: 400 });
    }
    // Part output is re-validated here; the browser only relays it.
    const parsed = raw.ok ? geminiAnalysisSchema.safeParse(raw.analysis) : undefined;
    const provider = PROVIDERS.has(raw.provider as AIProviderId) ? raw.provider as AIProviderId : undefined;
    if (parsed?.success && provider) {
      const durationMs = typeof raw.durationMs === "number" && Number.isFinite(raw.durationMs) && raw.durationMs >= 0 && raw.durationMs <= 600_000 ? Math.round(raw.durationMs) : undefined;
      okParts.push({ index: raw.index, firstParagraph: raw.firstParagraph, lastParagraph: raw.lastParagraph, analysis: parsed.data, provider, modelId: String(raw.modelId ?? "").slice(0, 120), fallbackFrom: PROVIDERS.has(raw.fallbackFrom as AIProviderId) ? raw.fallbackFrom as AIProviderId : undefined, durationMs });
    } else {
      failedParts.push({ index: raw.index, firstParagraph: raw.firstParagraph, lastParagraph: raw.lastParagraph, reason: (raw.ok ? "The part result was invalid." : String(raw.reason ?? "The part could not be analysed.")).slice(0, 300) });
    }
  }
  if (!okParts.length) {
    return NextResponse.json({ error: "No part of the document could be analysed, so no result was produced.", category: "provider_service_failure", failedParts }, { status: 503 });
  }
  const runId = analysisRunId(payload.runId);

  // One part covering the whole document: the same result as a whole-document analysis.
  const only = okParts[0];
  if (parts.length === 1 && okParts.length === 1 && only.firstParagraph === 1 && only.lastParagraph === totalParagraphs) {
    try {
      const analysis = withSafeSpan("Evidence mapping", () => singleDocumentResult({
        source: text,
        paragraphPages: (paragraphPages as Array<number | null> | undefined) ?? [],
        analysis: only.analysis,
        provider: only.provider,
        modelId: only.modelId,
        fallbackFrom: only.fallbackFrom,
        durationMs: only.durationMs,
      }));
      console.info("[Analysis merge]", JSON.stringify({ requestId, runId, parts: 1, failedParts: 0, providers: [only.provider], summary: "single-part", conflicts: analysis.conflicts?.length ?? 0, verified: analysis.quality?.verifiedFindings, omitted: analysis.quality?.omittedFindings }));
      return NextResponse.json({ provider: only.provider, modelId: only.modelId, fallbackFrom: only.fallbackFrom, analysis });
    } catch (error) {
      return analysisErrorResponse(error, requestId);
    }
  }

  try {
    const { merged, overCap } = mergePartAnalyses(okParts);
    const summary = await withSafeSpan("Summary synthesis", () => synthesizeSummary(merged, requestId, createDeadline(SUMMARY_DEADLINE_MS)));
    if (summary) merged.overview.summary = summary.text;

    const counts = new Map<AIProviderId, number>();
    okParts.forEach((part) => counts.set(part.provider, (counts.get(part.provider) ?? 0) + 1));
    const provider = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const modelId = okParts.find((part) => part.provider === provider)?.modelId;
    // Which providers analysed which parts is reported in coverage.providers; a per-part fallback is
    // not labelled as a fallback of the whole document.
    const fallbackParts = okParts.filter((part) => part.fallbackFrom).length;
    const fallbackFrom = undefined;

    const analysis = withSafeSpan("Evidence mapping", () => mapGeminiAnalysis(text, (paragraphPages as Array<number | null> | undefined) ?? [], merged, provider, modelId, fallbackFrom, fallbackParts ? `${fallbackParts} document part(s) used a fallback provider.` : undefined));
    const known = new Set(analysis.unknowns.map((item) => item.label.toLowerCase()));
    for (const topic of missingTopics(merged)) {
      if (known.has(topic.label.toLowerCase())) continue;
      analysis.unknowns.push({ id: `U-${topic.label.toLowerCase().replace(/\W+/g, "-")}`, label: topic.label, detail: topic.detail, status: "unknown", kind: "missing" });
    }
    analysis.conflicts = detectConflicts(analysis);

    const analyzed = new Set<number>();
    okParts.forEach((part) => { for (let p = part.firstParagraph; p <= part.lastParagraph; p += 1) analyzed.add(p); });
    // A paragraph split across parts counts as analysed only if none of its pieces failed.
    failedParts.forEach((part) => { for (let p = part.firstParagraph; p <= part.lastParagraph; p += 1) analyzed.delete(p); });
    analysis.coverage = {
      mode: "parts",
      totalParagraphs,
      analyzedParagraphs: analyzed.size,
      parts: okParts.length + failedParts.length,
      failedParts: failedParts.sort((a, b) => a.index - b.index),
      providers: [...counts.keys()],
      overLimitItems: overCap || undefined,
    };
    if (analysis.quality && (failedParts.length || overCap)) analysis.quality.status = "partial";
    console.info("[Analysis merge]", JSON.stringify({ requestId, runId, parts: analysis.coverage.parts, failedParts: failedParts.length, providers: analysis.coverage.providers, summary: summary ? summary.provider : "first-part", conflicts: analysis.conflicts.length, verified: analysis.quality?.verifiedFindings, omitted: analysis.quality?.omittedFindings }));
    return NextResponse.json({ provider, modelId, fallbackFrom, analysis });
  } catch (error) {
    return analysisErrorResponse(error, requestId);
  }
}

export function POST(request: Request) {
  return withApiRequest(request, "/api/analyze/merge", (requestId) => mergeRequest(request, requestId));
}
