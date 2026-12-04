import { NextResponse } from "next/server";
import { mapGeminiAnalysis } from "@/lib/map-gemini-analysis";
import { withApiRequest, withSafeSpan } from "@/lib/sentry-api";
import { analyzeWithSelectedProvider } from "@/lib/ai/orchestrator";
import { analysisErrorResponse, consentResponse } from "@/lib/ai/provider-error-response";
import { documentParagraphs } from "@/lib/analysis/chunk-plan";
import { detectConflicts } from "@/lib/analysis/merge-parts";
import type { PrototypeAnalysis } from "@/components/workspace/types";

export const maxDuration = 60;
const MAX_TEXT_CHARS = 120_000;

/** A single-request analysis covers the whole document; conflicts are detected the same way as for parts. */
function withSingleCoverage(source: string, provider: string, analysis: PrototypeAnalysis) {
  const totalParagraphs = documentParagraphs(source).length;
  analysis.conflicts = detectConflicts(analysis);
  analysis.coverage = { mode: "single", totalParagraphs, analyzedParagraphs: totalParagraphs, parts: 1, failedParts: [], providers: [provider] };
  return analysis;
}

async function analyzeRequest(request: Request, requestId: string) {
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  if (!payload || typeof payload !== "object") {
    return NextResponse.json({ error: "Provide announcement text to analyze." }, { status: 400 });
  }

  const { source, paragraphPages, consentToOpenRouter, consentToAI } = payload as {
    source?: unknown;
    paragraphPages?: unknown;
    consentToOpenRouter?: unknown;
    consentToAI?: unknown;
  };
  if (typeof source !== "string" || !source.trim()) {
    return NextResponse.json({ error: "Paste an announcement or upload a readable document first." }, { status: 400 });
  }
  if (source.length > MAX_TEXT_CHARS) {
    return NextResponse.json({ error: `This announcement exceeds the ${MAX_TEXT_CHARS.toLocaleString()} character limit.` }, { status: 413 });
  }
  
  const stop = consentResponse(consentToAI, consentToOpenRouter);
  if (stop) return stop;

  if (paragraphPages !== undefined && (!Array.isArray(paragraphPages) || paragraphPages.length > 5000 || paragraphPages.some((page) => page !== null && (!Number.isInteger(page) || page < 1)))) {
    return NextResponse.json({ error: "Document page references are invalid. Upload the document again." }, { status: 400 });
  }

  try {
    const providerResult = await withSafeSpan("AI provider request", () => analyzeWithSelectedProvider(source.trim(), requestId));
    return NextResponse.json({
      provider: providerResult.provider,
      modelId: providerResult.modelId,
      fallbackFrom: providerResult.fallbackFrom,
      fallbackReason: providerResult.fallbackReason,
      analysis: withSafeSpan("Evidence mapping", () => withSingleCoverage(source.trim(), providerResult.provider, mapGeminiAnalysis(
        source.trim(),
        (paragraphPages as Array<number | null> | undefined) ?? [],
        providerResult.analysis,
        providerResult.provider,
        providerResult.modelId,
        providerResult.fallbackFrom,
        providerResult.fallbackReason,
        providerResult.durationMs,
      ))),
    });
  } catch (error) {
    return analysisErrorResponse(error, requestId);
  }
}

export function POST(request: Request) {
  return withApiRequest(request, "/api/analyze", (requestId) => analyzeRequest(request, requestId));
}
