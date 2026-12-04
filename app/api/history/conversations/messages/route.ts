import { NextResponse } from "next/server";
import { withApiRequest } from "@/lib/sentry-api";
import { resolveSession, applySessionCookie } from "@/lib/session";
import { saveMessage } from "@/lib/history/store";

export const maxDuration = 30;

async function saveHandler(request: Request, requestId: string) {
  let session;
  try { session = resolveSession(request); }
  catch { return NextResponse.json({ error: "Session error." }, { status: 503 }); }

  try {
    const body = await request.json();
    const { conversationId, role, content, sequence, provider, modelId, mode, basis, durationMs } = body;
    
    if (!conversationId || !role || !content) {
      return applySessionCookie(NextResponse.json({ error: "Missing required fields." }, { status: 400 }), session);
    }
    // Checked here so a malformed id is a 400 rather than a database error.
    if (!/^[0-9a-f-]{36}$/i.test(String(conversationId))) {
      return applySessionCookie(NextResponse.json({ error: "Invalid conversation ID." }, { status: 400 }), session);
    }

    const id = await saveMessage({
      conversationId: String(conversationId),
      sessionId: session.id,
      role: role === "assistant" ? "assistant" : "user",
      content: String(content).slice(0, 32_000),
      sequence: Number(sequence) || 0,
      provider: provider ? String(provider).slice(0, 100) : undefined,
      modelId: modelId ? String(modelId).slice(0, 200) : undefined,
      mode: mode ? String(mode).slice(0, 50) : undefined,
      basis: Array.isArray(basis) ? basis.map(String) : undefined,
      durationMs: typeof durationMs === "number" ? durationMs : undefined,
    });

    // null means the conversation does not belong to this session.
    if (!id) {
      return applySessionCookie(NextResponse.json({ error: "Conversation not found." }, { status: 404 }), session);
    }

    return applySessionCookie(NextResponse.json({ id }), session);
  } catch (error) {
    console.warn("[History] save message failed", { requestId, error: error instanceof Error ? error.message : "unknown" });
    return applySessionCookie(NextResponse.json({ error: "Could not save message." }, { status: 500 }), session);
  }
}

export function POST(request: Request) {
  return withApiRequest(request, "/api/history/conversations/messages", (requestId) => saveHandler(request, requestId));
}
