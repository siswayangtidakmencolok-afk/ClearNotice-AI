import { NextResponse } from "next/server";
import { withApiRequest, withSafeSpan } from "@/lib/sentry-api";
import { analyzeWithSelectedProvider } from "@/lib/ai/orchestrator";
import { getDocumentProviderOrder } from "@/lib/ai/provider-order";
import { analysisErrorResponse, consentResponse } from "@/lib/ai/provider-error-response";
import { singleDocumentResult } from "@/lib/analysis/single-result";

export const maxDuration = 60;
const MAX_TEXT_CHARS = 120_000;

/*
 * Whole-document analysis in one request. The workspace no longer uses this route: every document,
 * pasted or uploaded, short or long, goes through /api/analyze/part + /api/analyze/merge
 * (lib/analysis/run-parts.ts), which retries a part that timed out and reports partial results. This
 * route is kept for API clients; it produces the same result shape (lib/analysis/single-result.ts) and
 * sends the document only to the document providers (no silent fallback).
 */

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
    const providerResult = await withSafeSpan("AI provider request", () => analyzeWithSelectedProvider(source.trim(), requestId, undefined, { order: getDocumentProviderOrder() }));
    return NextResponse.json({
      provider: providerResult.provider,
      modelId: providerResult.modelId,
      fallbackFrom: providerResult.fallbackFrom,
      fallbackReason: providerResult.fallbackReason,
      analysis: withSafeSpan("Evidence mapping", () => singleDocumentResult({
        source,
        paragraphPages: (paragraphPages as Array<number | null> | undefined) ?? [],
        analysis: providerResult.analysis,
        provider: providerResult.provider,
        modelId: providerResult.modelId,
        fallbackFrom: providerResult.fallbackFrom,
        fallbackReason: providerResult.fallbackReason,
        durationMs: providerResult.durationMs,
      })),
    });
  } catch (error) {
    return analysisErrorResponse(error, requestId);
  }
}

export function POST(request: Request) {
  return withApiRequest(request, "/api/analyze", (requestId) => analyzeRequest(request, requestId));
}
