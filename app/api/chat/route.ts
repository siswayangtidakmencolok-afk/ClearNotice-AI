import { NextResponse } from "next/server";
import { withApiRequest } from "@/lib/sentry-api";
import { buildChatInput, getLangflowConfig, LangflowError, runLangflowChat } from "@/lib/ai/langflow-client";
import { parseChatRequest } from "@/lib/chat-request";
import { applySessionCookie, resolveSession, SessionConfigurationError } from "@/lib/session";

// Local Langflow runs can take minutes when the flow falls back through several providers.
export const maxDuration = 300;
async function chat(request: Request, requestId: string) {
  let session;
  try { session = resolveSession(request); }
  catch (error) {
    if (error instanceof SessionConfigurationError) return NextResponse.json({ error: error.message, category: "configuration" }, { status: 503 });
    throw error;
  }
  let payload: unknown;
  try { payload = await request.json(); } catch {
    return applySessionCookie(NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 }), session);
  }
  const parsed = parseChatRequest(payload);
  if ("error" in parsed) return applySessionCookie(NextResponse.json({ error: parsed.error }, { status: parsed.status }), session);

  try {
    const config = getLangflowConfig();
    // The Langflow session is scoped to the server-issued browser session, so a client-chosen
    // conversation ID cannot reach another browser's conversation.
    const result = await runLangflowChat({
      inputValue: buildChatInput(parsed.message, parsed.history),
      sessionId: `cn-${session.id}-${parsed.conversationId}`,
      requestId,
    }, config);
    return applySessionCookie(NextResponse.json({ answer: result.answer, conversationId: parsed.conversationId, durationMs: result.durationMs, provider: "langflow" }), session);
  } catch (error) {
    if (error instanceof LangflowError) {
      return applySessionCookie(NextResponse.json({ error: error.message, category: error.category, providerStatus: error.providerStatus, provider: "langflow" }, { status: error.status }), session);
    }
    throw error;
  }
}

export function POST(request: Request) {
  return withApiRequest(request, "/api/chat", (requestId) => chat(request, requestId));
}
