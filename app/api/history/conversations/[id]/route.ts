import { NextResponse } from "next/server";
import { withApiRequest } from "@/lib/sentry-api";
import { resolveSession, applySessionCookie } from "@/lib/session";
import { getConversation, deleteConversation } from "@/lib/history/store";

export const maxDuration = 30;

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return withApiRequest(request, "/api/history/conversations/[id]", async (requestId) => {
    let session;
    try { session = resolveSession(request); }
    catch { return NextResponse.json({ error: "Session error." }, { status: 503 }); }

    const { id } = await params;
    if (!id || !/^[0-9a-f-]{36}$/i.test(id)) {
      return applySessionCookie(NextResponse.json({ error: "Invalid conversation ID." }, { status: 400 }), session);
    }

    try {
      const item = await getConversation(session.id, id);
      if (!item) return applySessionCookie(NextResponse.json({ error: "Conversation not found." }, { status: 404 }), session);
      return applySessionCookie(NextResponse.json(item), session);
    } catch (error) {
      console.warn("[History] get conversation failed", { requestId, error: error instanceof Error ? error.message : "unknown" });
      return applySessionCookie(NextResponse.json({ error: "Could not load conversation." }, { status: 503 }), session);
    }
  });
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return withApiRequest(request, "/api/history/conversations/[id]", async (requestId) => {
    let session;
    try { session = resolveSession(request); }
    catch { return NextResponse.json({ error: "Session error." }, { status: 503 }); }

    const { id } = await params;
    if (!id || !/^[0-9a-f-]{36}$/i.test(id)) {
      return applySessionCookie(NextResponse.json({ error: "Invalid conversation ID." }, { status: 400 }), session);
    }

    try {
      const deleted = await deleteConversation(session.id, id);
      if (!deleted) return applySessionCookie(NextResponse.json({ error: "Conversation not found." }, { status: 404 }), session);
      return applySessionCookie(NextResponse.json({ ok: true }), session);
    } catch (error) {
      console.warn("[History] delete conversation failed", { requestId, error: error instanceof Error ? error.message : "unknown" });
      return applySessionCookie(NextResponse.json({ error: "Could not delete conversation." }, { status: 503 }), session);
    }
  });
}
