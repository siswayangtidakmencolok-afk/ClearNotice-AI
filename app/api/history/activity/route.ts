import { NextResponse } from "next/server";
import { withApiRequest } from "@/lib/sentry-api";
import { resolveSession, applySessionCookie } from "@/lib/session";
import { listActivityLog } from "@/lib/history/store";
import { HISTORY_PAGE_SIZE, pageParams } from "@/lib/history/types";

export const maxDuration = 30;

async function listHandler(request: Request, requestId: string) {
  let session;
  try { session = resolveSession(request); }
  catch { return NextResponse.json({ error: "Session error." }, { status: 503 }); }

  const url = new URL(request.url);
  const { limit, offset } = pageParams(url, HISTORY_PAGE_SIZE, 100);

  try {
    const items = await listActivityLog(session.id, limit, offset);
    return applySessionCookie(NextResponse.json({ items }), session);
  } catch (error) {
    console.warn("[History] list activity failed", { requestId, error: error instanceof Error ? error.message : "unknown" });
    return applySessionCookie(NextResponse.json({ error: "Could not load activity log." }, { status: 503 }), session);
  }
}

export function GET(request: Request) {
  return withApiRequest(request, "/api/history/activity", (requestId) => listHandler(request, requestId));
}
