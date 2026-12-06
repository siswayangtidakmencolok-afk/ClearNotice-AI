// Document-part fallback: when Vertex AI (the "gemini" provider) answers HTTP 403 (billing disabled), each
// part is analysed by the next configured provider. All HTTP is stubbed (ADC token exchange included);
// nothing leaves the process and no real credential is used.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerHooks } from "node:module";

// google-auth-library loads node-fetch for the token exchange; route it to the stubbed global fetch.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "node-fetch") return { shortCircuit: true, url: "data:text/javascript,export default (...args) => globalThis.fetch(...args); export const Headers = globalThis.Headers; export const Request = globalThis.Request; export const Response = globalThis.Response;" };
    return nextResolve(specifier, context);
  },
});

const ENV = ["AI_PROVIDER_ORDER", "DOCUMENT_PROVIDER_ORDER", "ARIASETA_API_KEY", "GEMINI_API_KEY", "GEMINI_MODEL", "GROQ_API_KEY", "GROQ_BASE_URL", "OPENROUTER_API_KEY", "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "GOOGLE_GENAI_USE_VERTEXAI", "GOOGLE_CLOUD_PROJECT", "GOOGLE_CLOUD_LOCATION", "GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_API_KEY", "SENTRY_DSN", "NEXT_PUBLIC_SENTRY_DSN"];
for (const key of ENV) delete process.env[key];
const adc = join(mkdtempSync(join(tmpdir(), "cn-adc-")), "adc.json");
writeFileSync(adc, JSON.stringify({ type: "authorized_user", client_id: "test.apps.googleusercontent.com", client_secret: "test-secret", refresh_token: "test-refresh" }));
Object.assign(process.env, {
  GOOGLE_GENAI_USE_VERTEXAI: "true", GOOGLE_CLOUD_PROJECT: "test-project", GOOGLE_CLOUD_LOCATION: "global", GOOGLE_APPLICATION_CREDENTIALS: adc,
  GEMINI_MODEL: "gemini-3.5-flash-lite", GROQ_API_KEY: "test-only-groq", AI_PROVIDER_ORDER: "gemini,groq",
});

const { getDocumentProviderOrder } = await import("../lib/ai/provider-order.ts");
const { analyzeInParts } = await import("../lib/analysis/run-parts.ts");
const { documentParagraphs, planParts } = await import("../lib/analysis/chunk-plan.ts");
const { POST: partRoute } = await import("../app/api/analyze/part/route.ts");
const { POST: mergeRoute } = await import("../app/api/analyze/merge/route.ts");

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const BILLING_403 = () => json(403, { error: { code: 403, message: "This API method requires billing to be enabled. Please enable billing on project #123.", status: "PERMISSION_DENIED" } });
/** A model answer that quotes only the text it was given. */
function answerFor(text) {
  const f = (label, detail, sourceQuote) => ({ label, detail, sourceQuote });
  const none = f("Not stated", "Not stated in the source.", "");
  const keyFacts = documentParagraphs(text.replace(/^\[[^\]]*\]\s*/, "")).filter((p) => p.split(/\s+/).length >= 6).slice(0, 8).map((p) => f("Ketentuan", p, p));
  return { overview: { subject: "Program Uji", category: "Grant", summary: "Ringkasan program.", audience: "Mahasiswa", organizer: none, location: none }, announcementType: none,
    keyFacts, importantDates: [], benefits: [], contacts: [], eligibility: [], requirements: [], teamRequirements: [], submissionSteps: [], costsAndFees: [],
    actionItems: [], warnings: [], unknowns: [], nextSteps: [], translation: { sourceLanguage: "id", needed: false, summary: "", keyPoints: [] } };
}
const groqAnswer = (content) => json(200, { model: "openai/gpt-oss-20b", choices: [{ message: { content }, finish_reason: "stop" }] });

/** Stubbed outbound HTTP for the server: Vertex always 403; Groq per `groq(body)`. */
async function withProviders(groq, run) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const body = typeof init.body === "string" ? init.body : init.body instanceof URLSearchParams ? init.body.toString() : "";
    if (url.startsWith("https://oauth2.googleapis.com/token")) return json(200, { access_token: "ya29.test-only", expires_in: 3600, token_type: "Bearer" });
    if (url.includes("aiplatform.googleapis.com")) { calls.push("vertex"); return BILLING_403(); }
    if (url.startsWith("https://api.groq.com/")) { calls.push("groq"); return groq(JSON.parse(body)); }
    calls.push(`unexpected:${url}`);
    return json(500, {});
  };
  try { return await run(calls); } finally { globalThis.fetch = original; }
}
/** Browser side: parts and merge go to the real routes. */
const browserFetch = async (url, init) => (url === "/api/analyze/merge" ? mergeRoute : partRoute)(new Request(`http://local${url}`, { method: "POST", headers: init.headers, body: init.body }));
const groqAnalyses = (body) => {
  const user = body.messages.at(-1).content;
  if (body.response_format?.type !== "json_schema") return groqAnswer("Ringkasan program uji dari fakta yang diekstrak.");
  return groqAnswer(JSON.stringify(answerFor(user)));
};

const TEXT = Array.from({ length: 30 }, (_, i) => `Ketentuan nomor ${i + 1} mengatur bahwa peserta wajib melengkapi berkas pendaftaran dan mengikuti seluruh tahapan seleksi program dengan tertib.`).join("\n\n");

test("default document order: every configured provider, so Vertex AI has a fallback", () => {
  assert.deepEqual(getDocumentProviderOrder(), ["gemini", "groq"]);
});

test("Vertex AI 403 (billing disabled) → the part is analysed by the next configured provider", async () => {
  await withProviders(groqAnalyses, async (calls) => {
    const part = planParts(TEXT)[0];
    const response = await partRoute(new Request("http://local/api/analyze/part", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: part.text, index: 1, total: 1, firstParagraph: part.firstParagraph, lastParagraph: part.lastParagraph, consentToAI: true }) }));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.provider, "groq");
    assert.equal(body.fallbackFrom, "gemini");
    assert.ok(body.analysis.keyFacts.length > 0);
    assert.deepEqual(calls.slice(0, 2), ["vertex", "groq"], "Vertex first, then the fallback");
    assert.equal(calls.some((call) => call.startsWith("unexpected")), false);
  });
});

test("whole document: every part falls back after Vertex AI 403; the result is complete and grounded", async () => {
  await withProviders(groqAnalyses, async (calls) => {
    const parts = planParts(TEXT);
    assert.ok(parts.length >= 2, `${parts.length} parts`);
    const { analysis } = await analyzeInParts({ source: TEXT, paragraphPages: [], fetchImpl: browserFetch });
    assert.equal(analysis.coverage.mode, "parts");
    assert.deepEqual(analysis.coverage.failedParts, []);
    assert.equal(analysis.coverage.analyzedParagraphs, analysis.coverage.totalParagraphs);
    assert.ok(analysis.coverage.providers.includes("groq"));
    const norm = (t) => t.replace(/\s+/g, " ").trim();
    assert.ok(analysis.evidence.length > 0 && analysis.evidence.every((anchor) => norm(TEXT).includes(norm(anchor.quote))), "every citation is verbatim");
    assert.ok(calls.filter((call) => call === "groq").length >= parts.length);
  });
});

test("one part fails on every provider: the others are kept and the result is partial, naming the missing paragraphs", async () => {
  const parts = planParts(TEXT);
  const failing = parts[1].text.split("\n\n")[0];
  await withProviders((body) => (body.messages.at(-1).content.includes(failing) && body.response_format?.type === "json_schema" ? json(503, { error: { message: "unavailable" } }) : groqAnalyses(body)), async () => {
    const { analysis } = await analyzeInParts({ source: TEXT, paragraphPages: [], fetchImpl: browserFetch });
    assert.equal(analysis.quality.status, "partial");
    assert.ok(analysis.coverage.failedParts.length >= 1);
    assert.ok(analysis.coverage.failedParts.every((part) => part.firstParagraph >= parts[1].firstParagraph && part.lastParagraph <= parts[1].lastParagraph));
    assert.ok(analysis.coverage.analyzedParagraphs > 0 && analysis.coverage.analyzedParagraphs < analysis.coverage.totalParagraphs);
    assert.equal(JSON.stringify(analysis).includes(failing), false, "nothing is shown for the paragraphs that were not analysed");
  });
});

test("all providers fail: a clear error, no result and no invented facts", async () => {
  await withProviders(() => json(503, { error: { message: "unavailable" } }), async () => {
    await assert.rejects(analyzeInParts({ source: TEXT, paragraphPages: [], fetchImpl: browserFetch }), /No part of the document could be analysed, so no result was produced\./);
  });
});
