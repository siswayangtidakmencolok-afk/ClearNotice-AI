import { NextResponse } from "next/server";
import { withApiRequest, withSafeSpan } from "@/lib/sentry-api";
import { analyzeWithSelectedProvider } from "@/lib/ai/orchestrator";
import { getDocumentProviderOrder } from "@/lib/ai/provider-order";
import { analysisErrorResponse, consentResponse } from "@/lib/ai/provider-error-response";
import { PART_MAX_CHARS, partPrompt } from "@/lib/analysis/chunk-plan";
import { analysisRunId } from "@/lib/analysis/run-id";

export const maxDuration = 60;

/**
 * Analyses one part of a document (lib/analysis/chunk-plan.ts; a short document is a single part) and
 * returns the schema-validated extraction for that part. Only the document providers receive the text
 * (getDocumentProviderOrder: no silent fallback). Evidence is not mapped here: the merge step maps
 * every part's quotes against the whole document, so a part can never cite text outside it.
 */
async function analyzePart(request: Request, requestId: string) {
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

  const { text, index, total, firstParagraph, lastParagraph } = payload;
  const isCount = (value: unknown, min = 1): value is number => Number.isInteger(value) && (value as number) >= min && (value as number) <= 10_000;
  if (typeof text !== "string" || !text.trim()) return NextResponse.json({ error: "The document part is empty." }, { status: 400 });
  if (text.length > PART_MAX_CHARS) {
    return NextResponse.json({ error: `A document part may contain at most ${PART_MAX_CHARS.toLocaleString("en-US")} characters.`, category: "request_too_large" }, { status: 413 });
  }
  if (!isCount(index) || !isCount(total) || index > total || !isCount(firstParagraph) || !isCount(lastParagraph) || lastParagraph < firstParagraph) {
    return NextResponse.json({ error: "Document part numbering is invalid." }, { status: 400 });
  }

  const prompt = partPrompt({ index, firstParagraph, lastParagraph, text: text.trim() }, total);
  // Counts and identifiers only; the document text is never logged.
  console.info("[Analysis part]", JSON.stringify({ requestId, runId: analysisRunId(payload.runId), index, total, firstParagraph, lastParagraph, chars: text.length }));
  try {
    const result = await withSafeSpan("AI provider request", () => analyzeWithSelectedProvider(prompt, requestId, undefined, { order: getDocumentProviderOrder() }));
    return NextResponse.json({
      index,
      provider: result.provider,
      modelId: result.modelId,
      fallbackFrom: result.fallbackFrom,
      durationMs: result.durationMs,
      analysis: result.analysis,
    });
  } catch (error) {
    return analysisErrorResponse(error, requestId);
  }
}

export function POST(request: Request) {
  return withApiRequest(request, "/api/analyze/part", (requestId) => analyzePart(request, requestId));
}
