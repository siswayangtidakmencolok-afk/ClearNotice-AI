import { NextResponse } from "next/server";
import { withApiRequest } from "@/lib/sentry-api";
import { resolveSession, applySessionCookie } from "@/lib/session";
import { getAnalysisHistory, deleteAnalysisHistory } from "@/lib/history/store";

export const maxDuration = 30;

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return withApiRequest(request, "/api/history/analyses/[id]", async (requestId) => {
    let session;
    try { session = resolveSession(request); }
    catch { return NextResponse.json({ error: "Session error." }, { status: 503 }); }

    const { id } = await params;
    if (!id || !/^[0-9a-f-]{36}$/i.test(id)) {
      return applySessionCookie(NextResponse.json({ error: "Invalid analysis ID." }, { status: 400 }), session);
    }

    try {
      const item = await getAnalysisHistory(session.id, id);
      if (!item) return applySessionCookie(NextResponse.json({ error: "Analysis not found." }, { status: 404 }), session);
      return applySessionCookie(NextResponse.json(item), session);
    } catch (error) {
      console.warn("[History] get analysis failed", { requestId, error: error instanceof Error ? error.message : "unknown" });
      return applySessionCookie(NextResponse.json({ error: "Could not load analysis detail." }, { status: 503 }), session);
    }
  });
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return withApiRequest(request, "/api/history/analyses/[id]", async (requestId) => {
    let session;
    try { session = resolveSession(request); }
    catch { return NextResponse.json({ error: "Session error." }, { status: 503 }); }

    const { id } = await params;
    if (!id || !/^[0-9a-f-]{36}$/i.test(id)) {
      return applySessionCookie(NextResponse.json({ error: "Invalid analysis ID." }, { status: 400 }), session);
    }

    try {
      const deleted = await deleteAnalysisHistory(session.id, id);
      if (!deleted) return applySessionCookie(NextResponse.json({ error: "Analysis not found." }, { status: 404 }), session);
      return applySessionCookie(NextResponse.json({ ok: true }), session);
    } catch (error) {
      console.warn("[History] delete analysis failed", { requestId, error: error instanceof Error ? error.message : "unknown" });
      return applySessionCookie(NextResponse.json({ error: "Could not delete analysis." }, { status: 503 }), session);
    }
  });
}
