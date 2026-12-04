import { NextResponse } from "next/server";
import { withApiRequest } from "@/lib/sentry-api";
import { resolveSession, applySessionCookie } from "@/lib/session";
import { listAnalysisHistories, saveAnalysisHistory, logActivity } from "@/lib/history/store";
import { HISTORY_PAGE_SIZE, pageParams } from "@/lib/history/types";

export const maxDuration = 30;

async function listHandler(request: Request, requestId: string) {
  let session;
  try { session = resolveSession(request); }
  catch { return NextResponse.json({ error: "Session error." }, { status: 503 }); }

  const url = new URL(request.url);
  const { limit, offset } = pageParams(url, HISTORY_PAGE_SIZE, 50);

  try {
    const items = await listAnalysisHistories(session.id, limit, offset);
    return applySessionCookie(NextResponse.json({ items }), session);
  } catch (error) {
    console.warn("[History] list analyses failed", { requestId, error: error instanceof Error ? error.message : "unknown" });
    return applySessionCookie(NextResponse.json({ error: "Could not load analysis history." }, { status: 503 }), session);
  }
}

async function saveHandler(request: Request, requestId: string) {
  let session;
  try { session = resolveSession(request); }
  catch { return NextResponse.json({ error: "Session error." }, { status: 503 }); }

  try {
    const body = await request.json();
    const { title, summary, category, provider, modelId, sourceText, paragraphPages, analysisJson, qualityStatus, coverageParts, coverageFailedParts } = body;
    
    if (!title || !sourceText) {
      return applySessionCookie(NextResponse.json({ error: "Missing required fields." }, { status: 400 }), session);
    }

    const id = await saveAnalysisHistory({
      sessionId: session.id,
      title: String(title).slice(0, 500),
      summary: String(summary || "").slice(0, 2000),
      category: String(category || "").slice(0, 200),
      provider: String(provider || "").slice(0, 100),
      modelId: String(modelId || "").slice(0, 200),
      sourceText: String(sourceText).slice(0, 120_000),
      paragraphPages: Array.isArray(paragraphPages) ? paragraphPages : [],
      analysisJson: analysisJson || {},
      qualityStatus: String(qualityStatus || "complete").slice(0, 50),
      coverageParts: Number(coverageParts) || 0,
      coverageFailedParts: Number(coverageFailedParts) || 0,
    });

    // Log the activity
    await logActivity({
      sessionId: session.id,
      activityType: "analysis_completed",
      title: String(title).slice(0, 500),
      detail: `Category: ${category || "unknown"}, Provider: ${provider || "unknown"}`,
      referenceId: id,
    });

    return applySessionCookie(NextResponse.json({ id }), session);
  } catch (error) {
    console.warn("[History] save analysis failed", { requestId, error: error instanceof Error ? error.message : "unknown" });
    return applySessionCookie(NextResponse.json({ error: "Could not save analysis history." }, { status: 500 }), session);
  }
}

export function GET(request: Request) {
  return withApiRequest(request, "/api/history/analyses", (requestId) => listHandler(request, requestId));
}

export function POST(request: Request) {
  return withApiRequest(request, "/api/history/analyses", (requestId) => saveHandler(request, requestId));
}
