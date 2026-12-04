import { NextResponse } from "next/server";
import { withApiRequest } from "@/lib/sentry-api";
import { resolveSession, applySessionCookie } from "@/lib/session";
import { listConversations, createConversation, logActivity } from "@/lib/history/store";
import { HISTORY_PAGE_SIZE, pageParams } from "@/lib/history/types";

export const maxDuration = 30;

async function listHandler(request: Request, requestId: string) {
  let session;
  try { session = resolveSession(request); }
  catch { return NextResponse.json({ error: "Session error." }, { status: 503 }); }

  const url = new URL(request.url);
  const { limit, offset } = pageParams(url, HISTORY_PAGE_SIZE, 50);

  try {
    const items = await listConversations(session.id, limit, offset);
    return applySessionCookie(NextResponse.json({ items }), session);
  } catch (error) {
    console.warn("[History] list conversations failed", { requestId, error: error instanceof Error ? error.message : "unknown" });
    return applySessionCookie(NextResponse.json({ error: "Could not load conversations." }, { status: 503 }), session);
  }
}

async function createHandler(request: Request, requestId: string) {
  let session;
  try { session = resolveSession(request); }
  catch { return NextResponse.json({ error: "Session error." }, { status: 503 }); }

  try {
    const body = await request.json();
    const { title } = body;
    
    if (!title) {
      return applySessionCookie(NextResponse.json({ error: "Missing title." }, { status: 400 }), session);
    }

    const id = await createConversation({
      sessionId: session.id,
      title: String(title).slice(0, 300),
    });

    // Log the activity
    await logActivity({
      sessionId: session.id,
      activityType: "conversation_started",
      title: String(title).slice(0, 500),
      referenceId: id,
    });

    return applySessionCookie(NextResponse.json({ id }), session);
  } catch (error) {
    console.warn("[History] create conversation failed", { requestId, error: error instanceof Error ? error.message : "unknown" });
    return applySessionCookie(NextResponse.json({ error: "Could not create conversation." }, { status: 500 }), session);
  }
}

export function GET(request: Request) {
  return withApiRequest(request, "/api/history/conversations", (requestId) => listHandler(request, requestId));
}

export function POST(request: Request) {
  return withApiRequest(request, "/api/history/conversations", (requestId) => createHandler(request, requestId));
}
