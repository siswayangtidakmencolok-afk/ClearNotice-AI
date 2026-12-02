import test from "node:test";
import assert from "node:assert/strict";
import { runLangflowChat, getLangflowConfig, buildChatInput, extractAnswer, LangflowError } from "../lib/ai/langflow-client.ts";
import { parseChatRequest } from "../lib/chat-request.ts";
import { resolveSession, signSessionId, verifySessionValue, applySessionCookie, SESSION_COOKIE } from "../lib/session.ts";
import { sessionIdFromRequest, withSessionCookie } from "../lib/documents/store.ts";

const FLOW = "11111111-2222-4333-8444-555555555555";
const config = { baseUrl: "http://langflow.test", apiKey: "test-only-placeholder", flowId: FLOW, timeoutMs: 5_000 };
const runPayload = (text) => ({ session_id: "s", outputs: [{ inputs: {}, outputs: [{ results: { message: { text, sender: "Machine" } } }] }] });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const conversationId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

// ---- Langflow client (mocked HTTP; no real flow is executed) ----

test("Langflow success: sends the Run API contract and returns the Chat Output text", async () => {
  let call;
  const result = await runLangflowChat({ inputValue: "Apa syaratnya?", sessionId: "cn-x", requestId: "r" }, config, async (url, init) => {
    call = { url, init, body: JSON.parse(init.body) };
    return json(runPayload("  Syaratnya adalah mahasiswa aktif.  "));
  });
  assert.equal(result.answer, "Syaratnya adalah mahasiswa aktif.");
  assert.equal(call.url, `http://langflow.test/api/v1/run/${FLOW}?stream=false`);
  assert.equal(call.init.headers["x-api-key"], "test-only-placeholder");
  assert.deepEqual(call.body, { input_value: "Apa syaratnya?", input_type: "chat", output_type: "chat", session_id: "cn-x" });
});

test("Langflow 401/403 is an authentication error without exposing the key", async () => {
  for (const status of [401, 403]) {
    await assert.rejects(runLangflowChat({ inputValue: "q", sessionId: "s", requestId: "r" }, config, async () => json({ detail: "Invalid API key" }, status)), (error) => {
      assert.ok(error instanceof LangflowError);
      assert.equal(error.category, "authentication_or_permission");
      assert.equal(error.providerStatus, status);
      assert.doesNotMatch(error.message, /test-only-placeholder/);
      return true;
    });
  }
});

test("Langflow 404 names the flow configuration", async () => {
  await assert.rejects(runLangflowChat({ inputValue: "q", sessionId: "s", requestId: "r" }, config, async () => json({ detail: "Flow not found" }, 404)),
    (error) => error.category === "model_or_endpoint_not_found" && /LANGFLOW_FLOW_ID/.test(error.message));
});

test("All providers failing inside the flow is reported as a failure, not an answer", async () => {
  const detail = "All configured providers failed. Gemini: HTTP 503 | Groq: HTTP 429";
  await assert.rejects(runLangflowChat({ inputValue: "q", sessionId: "s", requestId: "r" }, config, async () => json({ detail }, 500)), (error) => {
    assert.equal(error.category, "provider_service_failure");
    assert.equal(error.status, 502);
    assert.match(error.message, /Every AI provider in the Langflow flow failed/);
    return true;
  });
});

test("HTTP 200 without Chat Output text is rejected as an invalid response", async () => {
  for (const body of [{ outputs: [] }, runPayload("   "), { detail: "ok" }]) {
    await assert.rejects(runLangflowChat({ inputValue: "q", sessionId: "s", requestId: "r" }, config, async () => json(body)), (error) => error.category === "invalid_response");
  }
  await assert.rejects(runLangflowChat({ inputValue: "q", sessionId: "s", requestId: "r" }, config, async () => new Response("<html>gateway</html>", { status: 200 })),
    (error) => error.category === "invalid_response");
});

test("Timeout and connection failures are reported distinctly", async () => {
  const timeout = Object.assign(new Error("timed out"), { name: "TimeoutError" });
  await assert.rejects(runLangflowChat({ inputValue: "q", sessionId: "s", requestId: "r" }, config, async () => { throw timeout; }),
    (error) => error.category === "timeout" && error.status === 504);
  const refused = Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
  await assert.rejects(runLangflowChat({ inputValue: "q", sessionId: "s", requestId: "r" }, config, async () => { throw refused; }),
    (error) => error.category === "network_refused" && /Could not connect to Langflow/.test(error.message));
});

test("Configuration: missing values, bad flow ID, and localhost in production are rejected", () => {
  assert.throws(() => getLangflowConfig({}), /not configured/);
  assert.throws(() => getLangflowConfig({ LANGFLOW_BASE_URL: "http://x", LANGFLOW_API_KEY: "k", LANGFLOW_FLOW_ID: "not-a-uuid" }), /UUID/);
  const local = { LANGFLOW_BASE_URL: "http://localhost:7860/", LANGFLOW_API_KEY: "k", LANGFLOW_FLOW_ID: FLOW };
  assert.equal(getLangflowConfig({ ...local, NODE_ENV: "development" }).baseUrl, "http://localhost:7860");
  assert.throws(() => getLangflowConfig({ ...local, NODE_ENV: "production" }), /production deployment cannot reach/);
  assert.equal(getLangflowConfig({ ...local, NODE_ENV: "production", LANGFLOW_ALLOW_LOCAL_URL: "1" }).flowId, FLOW);
});

test("Follow-up input carries recent turns as context and keeps the question intact", () => {
  assert.equal(buildChatInput("Apa syaratnya?"), "Apa syaratnya?");
  const longQuestion = "x".repeat(3000);
  const input = buildChatInput(longQuestion, [{ role: "user", text: "Halo" }, { role: "assistant", text: "y".repeat(2000) }]);
  assert.match(input, /Pengguna: Halo/);
  assert.match(input, /Asisten: y{600}…/);
  assert.ok(input.endsWith(`Pertanyaan lanjutan: ${longQuestion}`));
});

test("extractAnswer finds the Chat Output message text", () => {
  assert.equal(extractAnswer(runPayload("Jawaban")), "Jawaban");
  assert.equal(extractAnswer(null), undefined);
});

// ---- Request validation ----

test("Chat request validation requires consent, a question, and a UUID conversation", () => {
  assert.equal(parseChatRequest({ message: "q", conversationId }).status, 403);
  assert.equal(parseChatRequest({ message: " ", conversationId, consentToAI: true }).status, 400);
  assert.equal(parseChatRequest({ message: "x".repeat(4001), conversationId, consentToAI: true }).status, 413);
  assert.equal(parseChatRequest({ message: "q", conversationId: "../other", consentToAI: true }).status, 400);
  assert.equal(parseChatRequest({ message: "q", conversationId, consentToAI: true, history: [{ role: "system", text: "x" }] }).status, 400);
  assert.deepEqual(parseChatRequest({ message: " q ", conversationId, consentToAI: true }), { message: "q", conversationId, history: [], requireDocuments: false, investigation: undefined });
});

// ---- Session isolation ----

const withCookie = (value) => new Request("http://app.test/api/chat", { headers: value === undefined ? {} : { cookie: `${SESSION_COOKIE}=${value}` } });

test("A correctly signed session cookie is accepted and keeps its identity", () => {
  const id = "0f0e0d0c-0b0a-4998-8776-655443322110";
  assert.deepEqual(resolveSession(withCookie(signSessionId(id))), { id, isNew: false });
});

test("Client-chosen, forged, or malformed session IDs are not trusted", () => {
  const victim = "0f0e0d0c-0b0a-4998-8776-655443322110";
  for (const value of [victim, `${victim}.forged-signature`, "garbage", "", `${victim}.`]) {
    const session = resolveSession(withCookie(value));
    assert.equal(session.isNew, true, `cookie ${JSON.stringify(value)} must not be trusted`);
    assert.notEqual(session.id, victim);
  }
  const other = "11111111-0b0a-4998-8776-655443322110";
  assert.equal(verifySessionValue(`${victim}.${signSessionId(other).split(".")[1]}`), undefined);
});

test("A new or replaced session sets a signed HttpOnly cookie; a valid one sets none", () => {
  const issued = resolveSession(withCookie("garbage"));
  const response = applySessionCookie(new Response(null), issued);
  const cookie = response.headers.get("set-cookie");
  assert.match(cookie, /^clearnotice_session=[0-9a-f-]{36}\.[A-Za-z0-9_-]+; Path=\/; HttpOnly; SameSite=Strict/);
  assert.equal(verifySessionValue(cookie.split(";")[0].split("=")[1]), issued.id);
  const kept = applySessionCookie(new Response(null), { id: issued.id, isNew: false });
  assert.equal(kept.headers.get("set-cookie"), null);
});

test("Document store uses the same verified session and replaces a malformed cookie", () => {
  const request = withCookie("not-a-valid-cookie");
  const id = sessionIdFromRequest(request);
  const response = withSessionCookie(new Response(null), request, id);
  assert.equal(verifySessionValue(response.headers.get("set-cookie").split(";")[0].split("=")[1]), id);
  const valid = withCookie(signSessionId(id));
  assert.equal(sessionIdFromRequest(valid), id);
  assert.equal(withSessionCookie(new Response(null), valid, id).headers.get("set-cookie"), null);
});

test("Production without SESSION_SECRET fails when resolving the session, before any work", async () => {
  const saved = { env: process.env.NODE_ENV, secret: process.env.SESSION_SECRET };
  process.env.NODE_ENV = "production";
  delete process.env.SESSION_SECRET;
  try {
    const { SessionConfigurationError } = await import("../lib/session.ts");
    assert.throws(() => resolveSession(withCookie(undefined)), SessionConfigurationError);
  } finally {
    process.env.NODE_ENV = saved.env;
    if (saved.secret === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = saved.secret;
  }
});
