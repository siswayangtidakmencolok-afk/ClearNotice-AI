// Vertex AI as a backend of the "gemini" provider (lib/ai/gemini-client.ts): same SDK, model, prompt,
// response schema and result handling as the Gemini Developer API; authentication through Application
// Default Credentials. Every HTTP request (token exchange included) is answered by a stub; nothing leaves
// the process, and the credentials file is a throwaway fake in the temp folder.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerHooks } from "node:module";

// google-auth-library (via gaxios) loads node-fetch for its token exchange instead of the global fetch.
// Point node-fetch at the global fetch, so the stub below answers the token request too and no request
// leaves the process.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "node-fetch") {
      return { shortCircuit: true, url: "data:text/javascript,export default (...args) => globalThis.fetch(...args); export const Headers = globalThis.Headers; export const Request = globalThis.Request; export const Response = globalThis.Response;" };
    }
    return nextResolve(specifier, context);
  },
});

for (const key of ["SENTRY_DSN", "NEXT_PUBLIC_SENTRY_DSN"]) delete process.env[key];
const { geminiBackend, isGeminiConfigured } = await import("../lib/ai/gemini-client.ts");
const { getDocumentProviderOrder, isProviderConfigured } = await import("../lib/ai/provider-order.ts");
const { analyzeWithGemini, GeminiServiceError } = await import("../lib/gemini.ts");
const { geminiAnalysisSchema } = await import("../lib/analysis-schema.ts");

const ENV_KEYS = ["GEMINI_API_KEY", "GEMINI_MODEL", "GOOGLE_GENAI_USE_VERTEXAI", "GOOGLE_CLOUD_PROJECT", "GOOGLE_CLOUD_LOCATION", "GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_API_KEY", "GEMINI_API_KEY_FALLBACK"];
const FAKE_TOKEN = "ya29.test-only-access-token";
const DOCUMENT = "Batas akhir pendaftaran Beasiswa Talenta Muda Nusantara 2027 adalah 15 Agustus 2027 pukul 23.59 WIB.";
const ANSWER = geminiAnalysisSchema.parse({
  overview: { subject: "Beasiswa Talenta Muda Nusantara 2027", category: "Scholarship", summary: "Beasiswa.", audience: "Mahasiswa", organizer: { label: "", detail: "Not stated in the source.", sourceQuote: "" }, location: { label: "", detail: "Not stated in the source.", sourceQuote: "" } },
  announcementType: { label: "", detail: "", sourceQuote: "" }, keyFacts: [], benefits: [], contacts: [], eligibility: [], requirements: [], teamRequirements: [], submissionSteps: [],
  importantDates: [{ label: "Batas akhir pendaftaran", detail: "15 Agustus 2027 pukul 23.59 WIB", originalWording: "15 Agustus 2027 pukul 23.59 WIB", sourceQuote: DOCUMENT, status: "stated", precision: "exact" }],
  costsAndFees: [], actionItems: [], warnings: [], unknowns: [], nextSteps: [], translation: { sourceLanguage: "id", needed: false, summary: "", keyPoints: [] },
});
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const generateResponse = (text) => json(200, { candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason: "STOP" }] });

/** Fake ADC: an authorized_user credentials file whose token exchange is answered by the stub. */
function fakeAdcFile() {
  const file = join(mkdtempSync(join(tmpdir(), "cn-adc-")), "adc.json");
  writeFileSync(file, JSON.stringify({ type: "authorized_user", client_id: "test-client.apps.googleusercontent.com", client_secret: "test-secret", refresh_token: "test-refresh-token" }));
  return file;
}

/** Runs `run` with the given environment and a stubbed fetch; returns the recorded requests and log lines. */
async function withStubs(env, handler, run) {
  const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  const original = { fetch: globalThis.fetch, info: console.info };
  for (const key of ENV_KEYS) delete process.env[key];
  Object.assign(process.env, env);
  const requests = [];
  const logs = [];
  console.info = (...args) => logs.push(args.map(String).join(" "));
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const headers = new Headers(init.headers ?? (typeof input === "object" && "headers" in input ? input.headers : undefined));
    const body = typeof init.body === "string" ? init.body : init.body instanceof URLSearchParams ? init.body.toString() : "";
    requests.push({ url, headers, body });
    if (url.startsWith("https://oauth2.googleapis.com/token")) return json(200, { access_token: FAKE_TOKEN, expires_in: 3600, token_type: "Bearer" });
    return handler(url, body);
  };
  try {
    return await run({ requests, logs });
  } finally {
    globalThis.fetch = original.fetch;
    console.info = original.info;
    for (const key of ENV_KEYS) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; }
  }
}
const VERTEX_ENV = () => ({ GOOGLE_GENAI_USE_VERTEXAI: "true", GOOGLE_CLOUD_PROJECT: "test-project", GOOGLE_CLOUD_LOCATION: "global", GOOGLE_APPLICATION_CREDENTIALS: fakeAdcFile(), GEMINI_MODEL: "gemini-3.5-flash-lite" });

test("backend selection: Vertex AI with a project (location defaults to global); otherwise the API key", () => {
  assert.deepEqual(geminiBackend({ GOOGLE_GENAI_USE_VERTEXAI: "true", GOOGLE_CLOUD_PROJECT: "p1" }), { kind: "vertex", project: "p1", location: "global" });
  assert.deepEqual(geminiBackend({ GOOGLE_GENAI_USE_VERTEXAI: "1", GOOGLE_CLOUD_PROJECT: "p1", GOOGLE_CLOUD_LOCATION: "us-central1", GEMINI_API_KEY: "k" }), { kind: "vertex", project: "p1", location: "us-central1" });
  assert.equal(geminiBackend({ GOOGLE_GENAI_USE_VERTEXAI: "true", GEMINI_API_KEY: "k" }), undefined, "Vertex requested without a project: not configured, never a silent switch to the API key");
  assert.deepEqual(geminiBackend({ GEMINI_API_KEY: " k " }), { kind: "api-key", apiKey: "k" });
  assert.deepEqual(geminiBackend({ GOOGLE_GENAI_USE_VERTEXAI: "false", GOOGLE_CLOUD_PROJECT: "p1", GEMINI_API_KEY: "k" }), { kind: "api-key", apiKey: "k" });
  assert.equal(geminiBackend({}), undefined);
});

test("provider configuration: Vertex AI counts as Gemini configured, so it can be the document provider", () => {
  const env = { GOOGLE_GENAI_USE_VERTEXAI: "true", GOOGLE_CLOUD_PROJECT: "p1" };
  assert.equal(isGeminiConfigured(env), true);
  assert.equal(isProviderConfigured("gemini", env), true);
  assert.deepEqual(getDocumentProviderOrder(env), ["gemini"], "Ariaseta has no key, so the first configured provider is Gemini via Vertex AI");
  assert.deepEqual(getDocumentProviderOrder({ ...env, DOCUMENT_PROVIDER_ORDER: "gemini" }), ["gemini"]);
});

test("analysis through Vertex AI: ADC bearer token, project/location/model endpoint, same request settings, validated result", async () => {
  await withStubs(VERTEX_ENV(), (url) => (url.includes(":generateContent") ? generateResponse(JSON.stringify(ANSWER)) : json(500, { error: { message: `unexpected ${url}` } })), async ({ requests, logs }) => {
    const analysis = await analyzeWithGemini(DOCUMENT, "req-vertex-ok", 10_000);
    assert.deepEqual(analysis, ANSWER);
    const call = requests.find((request) => request.url.includes(":generateContent"));
    assert.ok(call, `a generateContent request: ${requests.map((request) => request.url).join(", ")}`);
    assert.match(call.url, /^https:\/\/aiplatform\.googleapis\.com\/.*projects\/test-project\/locations\/global\/publishers\/google\/models\/gemini-3\.5-flash-lite:generateContent$/);
    assert.ok(requests.some((request) => request.url.startsWith("https://oauth2.googleapis.com/token")), "the ADC token exchange was answered by the stub, not sent out");
    assert.equal(call.headers.get("authorization"), `Bearer ${FAKE_TOKEN}`, "authenticated with the ADC token");
    assert.equal(/[?&]key=/.test(call.url) || call.headers.has("x-goog-api-key"), false, "no API key on Vertex AI");
    const body = JSON.parse(call.body);
    assert.equal(body.contents[0].parts[0].text, DOCUMENT, "the document text is the user content");
    assert.match(body.systemInstruction.parts[0].text, /Analyze the supplied public notice/);
    assert.equal(body.generationConfig.responseMimeType, "application/json");
    assert.ok(body.generationConfig.responseJsonSchema, "the same response schema");
    assert.equal(body.generationConfig.temperature, 0.1);
    assert.ok(body.generationConfig.thinkingConfig, "the same thinking settings");
    assert.ok(logs.some((line) => line.includes('"backend":"vertex"') && line.includes("provider_success")));
    assert.equal(logs.join("\n").includes(FAKE_TOKEN), false, "the token is never logged");
  });
});

test("Vertex AI and the API key send the same analysis request; only the endpoint and authentication differ", async () => {
  const bodies = {};
  for (const [name, env] of [["vertex", VERTEX_ENV()], ["api-key", { GEMINI_API_KEY: "test-only-key", GEMINI_MODEL: "gemini-3.5-flash-lite" }]]) {
    await withStubs(env, () => generateResponse(JSON.stringify(ANSWER)), async ({ requests }) => {
      await analyzeWithGemini(DOCUMENT, `req-${name}`, 10_000);
      const call = requests.find((request) => request.url.includes(":generateContent"));
      bodies[name] = JSON.parse(call.body);
      if (name === "api-key") assert.match(call.url, /^https:\/\/generativelanguage\.googleapis\.com\//);
    });
  }
  assert.deepEqual(bodies.vertex.contents, bodies["api-key"].contents);
  assert.deepEqual(bodies.vertex.systemInstruction, bodies["api-key"].systemInstruction);
  assert.deepEqual(bodies.vertex.generationConfig, bodies["api-key"].generationConfig);
});

test("Vertex AI errors: HTTP 400 and invalid JSON keep the existing categories and messages", async () => {
  await withStubs(VERTEX_ENV(), () => json(400, { error: { code: 400, message: "Request contains an invalid argument.", status: "INVALID_ARGUMENT" } }), async ({ logs }) => {
    await assert.rejects(analyzeWithGemini(DOCUMENT, "req-vertex-400", 10_000), (error) => error instanceof GeminiServiceError && error.status === 400 && error.category === "invalid_request_or_config" && error.message === "Gemini rejected the request configuration (HTTP 400).");
    const line = logs.find((entry) => entry.includes("req-vertex-400"));
    assert.match(line, /"backend":"vertex"/);
    assert.match(line, /"providerMessage":"Request contains an invalid argument\."/);
    assert.equal(logs.join("\n").includes(DOCUMENT), false);
  });
  await withStubs(VERTEX_ENV(), () => generateResponse("{ not json"), async () => {
    await assert.rejects(analyzeWithGemini(DOCUMENT, "req-vertex-json", 10_000), (error) => error.category === "invalid_json");
  });
  await withStubs(VERTEX_ENV(), () => generateResponse(JSON.stringify({ program_name: { value: "x", evidence: "" } })), async () => {
    await assert.rejects(analyzeWithGemini(DOCUMENT, "req-vertex-schema", 10_000), (error) => error.category === "json_validation");
  });
});

test("not configured: Vertex AI requested without a project fails before any request", async () => {
  await withStubs({ GOOGLE_GENAI_USE_VERTEXAI: "true" }, () => json(500, {}), async ({ requests }) => {
    await assert.rejects(analyzeWithGemini(DOCUMENT, "req-vertex-none", 10_000), (error) => error.category === "configuration");
    assert.equal(requests.length, 0);
  });
});

test("the schema sent to Gemini has no maxItems (HTTP 400 'too many states'); everything else is unchanged and the limits still apply", async () => {
  const { GEMINI_RESPONSE_SCHEMA } = await import("../lib/gemini.ts");
  const { geminiAnalysisJsonSchema } = await import("../lib/analysis-schema.ts");
  assert.equal(JSON.stringify(GEMINI_RESPONSE_SCHEMA).includes("maxItems"), false);
  assert.ok(JSON.stringify(geminiAnalysisJsonSchema).includes("maxItems"), "the shared schema (other providers) keeps its limits");
  assert.equal(JSON.stringify(GEMINI_RESPONSE_SCHEMA), JSON.stringify(geminiAnalysisJsonSchema).replace(/"maxItems":\d+,?/g, "").replace(/,}/g, "}"));
  await withStubs(VERTEX_ENV(), (url, body) => {
    assert.equal(body.includes("maxItems"), false, "the request carries no maxItems");
    return generateResponse(JSON.stringify(ANSWER));
  }, async () => { await analyzeWithGemini(DOCUMENT, "req-schema", 10_000); });
  // A response over an item limit is still rejected by validation, never shown.
  const tooMany = { ...ANSWER, keyFacts: Array.from({ length: 41 }, (_, i) => ({ label: `Fakta ${i}`, detail: "x", sourceQuote: "" })) };
  await withStubs(VERTEX_ENV(), () => generateResponse(JSON.stringify(tooMany)), async () => {
    await assert.rejects(analyzeWithGemini(DOCUMENT, "req-too-many", 10_000), (error) => error.category === "json_validation");
  });
});
