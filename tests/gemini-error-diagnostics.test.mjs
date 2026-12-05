// Gemini HTTP 400 diagnostics: the server log carries Google's own (sanitised) error text, status, field
// violations, model id and request sizes, and never the API key, headers, prompt or document text. The
// behaviour (error category, HTTP status, message shown to the user) is unchanged. Stubbed fetch only.
import test from "node:test";
import assert from "node:assert/strict";

for (const key of ["SENTRY_DSN", "NEXT_PUBLIC_SENTRY_DSN"]) delete process.env[key];
const { geminiErrorDiagnostics, sanitizeProviderText } = await import("../lib/ai/gemini-error-diagnostics.ts");
const { analyzeWithGemini, GeminiServiceError } = await import("../lib/gemini.ts");

const FAKE_KEY = "AIzaSyTEST0000000000000000000000000000";
const DOCUMENT = "Batas akhir pendaftaran Beasiswa Rahasia Nusantara adalah 15 Agustus 2027 pukul 23.59 WIB melalui portal resmi panitia.";
const googleError = (status, message, details = []) => new Error(JSON.stringify({ error: { code: status, message, status: "INVALID_ARGUMENT", details } }));

test("sanitising: credentials, tokens, markup and long quoted values are removed; text is shortened", () => {
  const text = sanitizeProviderText(`<html><b>Bad</b></html> key=${FAKE_KEY} api_key: "secret-123" Authorization: Bearer abc.def-ghi ya29.a0AfH6SMB access_token=xyz "${"x".repeat(120)}" ${"y ".repeat(400)}`);
  for (const secret of [FAKE_KEY, "secret-123", "abc.def-ghi", "ya29.a0AfH6SMB", "xyz", "<b>", "x".repeat(80)]) assert.equal(text.includes(secret), false, secret);
  assert.match(text, /\[redacted\]/);
  assert.ok(text.length <= 300);
});

test("diagnostics: Google's message, status and field violations are read from the SDK error", () => {
  const error = googleError(400, "Invalid JSON payload received. Unknown name \"thinkingLevel\" at 'generation_config.thinking_config': Cannot find field.", [
    { "@type": "type.googleapis.com/google.rpc.BadRequest", fieldViolations: [{ field: "generation_config.thinking_config", description: "Invalid JSON payload received. Unknown name \"thinkingLevel\"" }] },
  ]);
  const result = geminiErrorDiagnostics(error);
  assert.match(result.providerMessage, /Unknown name "thinkingLevel"/);
  assert.equal(result.providerStatusText, "INVALID_ARGUMENT");
  assert.deepEqual(result.fieldViolations, [{ field: "generation_config.thinking_config", description: "Invalid JSON payload received. Unknown name \"thinkingLevel\"" }]);
  // A message that echoes request content or a key is redacted.
  const echo = geminiErrorDiagnostics(googleError(400, `Request contains an invalid argument: "${DOCUMENT}" (key=${FAKE_KEY})`));
  assert.equal(echo.providerMessage.includes(DOCUMENT), false);
  assert.equal(echo.providerMessage.includes(FAKE_KEY), false);
  // Non-JSON bodies and unknown errors.
  assert.deepEqual(geminiErrorDiagnostics(new Error("<html><body>Bad Request</body></html>")), { nonJsonBodyChars: "<html><body>Bad Request</body></html>".length }, "a non-JSON body is never logged, only its length");
  assert.deepEqual(geminiErrorDiagnostics("not an error"), {});
  assert.ok(geminiErrorDiagnostics(googleError(400, "x", [{ fieldViolations: Array.from({ length: 9 }, (_, i) => ({ field: `f${i}`, description: "d" })) }])).fieldViolations.length <= 5);
});

test("analyzeWithGemini on HTTP 400: diagnostic log is complete and safe; the error shown to users is unchanged", async () => {
  const saved = { key: process.env.GEMINI_API_KEY, model: process.env.GEMINI_MODEL, fetch: globalThis.fetch, info: console.info };
  process.env.GEMINI_API_KEY = FAKE_KEY;
  process.env.GEMINI_MODEL = "gemini-test-model";
  const logs = [];
  const requests = [];
  console.info = (...args) => { logs.push(args.map(String).join(" ")); };
  globalThis.fetch = async (input) => {
    requests.push(typeof input === "string" ? input : input.url ?? String(input));
    return new Response(JSON.stringify({ error: {
      code: 400,
      message: `* GenerateContentRequest.generation_config.response_json_schema: schema too complex. Echo: "${DOCUMENT}" key=${FAKE_KEY}`,
      status: "INVALID_ARGUMENT",
      details: [{ "@type": "type.googleapis.com/google.rpc.BadRequest", fieldViolations: [{ field: "generation_config.response_json_schema", description: "schema too complex" }] }],
    } }), { status: 400, headers: { "Content-Type": "application/json" } });
  };
  let thrown;
  try {
    await analyzeWithGemini(DOCUMENT, "req-test-400", 5_000);
  } catch (error) {
    thrown = error;
  } finally {
    globalThis.fetch = saved.fetch;
    console.info = saved.info;
    if (saved.key === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = saved.key;
    if (saved.model === undefined) delete process.env.GEMINI_MODEL; else process.env.GEMINI_MODEL = saved.model;
  }
  assert.equal(requests.length, 1, "one request, no retry");
  // Behaviour unchanged.
  assert.ok(thrown instanceof GeminiServiceError);
  assert.equal(thrown.status, 400);
  assert.equal(thrown.category, "invalid_request_or_config");
  assert.equal(thrown.message, "Gemini rejected the request configuration (HTTP 400).");
  assert.equal(thrown.message.includes("schema too complex"), false, "the provider's text is not sent to the browser");

  const line = logs.find((entry) => entry.startsWith("[Gemini diagnostic]") && entry.includes("req-test-400"));
  assert.ok(line, "a diagnostic line is logged");
  const log = JSON.parse(line.slice(line.indexOf("{")));
  assert.equal(log.modelId, "gemini-test-model");
  assert.equal(log.httpStatus, 400);
  assert.equal(log.providerCode, "INVALID_ARGUMENT");
  assert.equal(log.providerStatusText, "INVALID_ARGUMENT");
  assert.match(log.providerMessage, /response_json_schema: schema too complex/);
  assert.deepEqual(log.fieldViolations, [{ field: "generation_config.response_json_schema", description: "schema too complex" }]);
  assert.equal(log.inputChars, DOCUMENT.length);
  assert.ok(log.schemaChars > 1000 && log.systemInstructionChars > 1000);
  // Nothing sensitive in any log line.
  const all = logs.join("\n");
  for (const secret of [FAKE_KEY, DOCUMENT, "Beasiswa Rahasia", "x-goog-api-key", "Authorization", "Analyze the supplied public notice"]) assert.equal(all.includes(secret), false, `log must not contain ${secret}`);
});

test("other failures keep their previous log fields; Google's text is only read for HTTP 400", async () => {
  const saved = { key: process.env.GEMINI_API_KEY, fetch: globalThis.fetch, info: console.info };
  process.env.GEMINI_API_KEY = FAKE_KEY;
  const logs = [];
  console.info = (...args) => { logs.push(args.map(String).join(" ")); };
  globalThis.fetch = async () => new Response(JSON.stringify({ error: { code: 503, message: `overloaded "${DOCUMENT}"`, status: "UNAVAILABLE" } }), { status: 503, headers: { "Content-Type": "application/json" } });
  try {
    await assert.rejects(analyzeWithGemini(DOCUMENT, "req-test-503", 5_000), (error) => error.category === "provider_service_failure" && error.status === 503);
  } finally {
    globalThis.fetch = saved.fetch;
    console.info = saved.info;
    if (saved.key === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = saved.key;
  }
  const log = JSON.parse(logs.find((entry) => entry.includes("req-test-503")).replace(/^[^{]*/, ""));
  assert.equal(log.providerMessage, undefined);
  assert.equal(log.inputChars, DOCUMENT.length);
  assert.equal(logs.join("\n").includes(DOCUMENT), false);
});

test("review regressions: no echo of the document or prompt, and no JWT or opaque token, reaches the log", () => {
  const PROMPT = "Analyze the supplied public notice for a reader who needs to act on it.";
  const SHORT_DOC = "Batas akhir pendaftaran Beasiswa Rahasia Nusantara adalah 15 Agustus 2027";
  const avoid = [`${DOCUMENT}

${SHORT_DOC}`, PROMPT];
  const err = (message, extra = {}) => new Error(JSON.stringify({ error: { code: 400, message, status: "INVALID_ARGUMENT", ...extra } }));
  const cases = {
    "document quoted, short": err(`Invalid value: "${SHORT_DOC}"`),
    "document unquoted": err(`Invalid value at contents[0].parts[0].text ${SHORT_DOC}`),
    "document fragment, other case": err(`unexpected text BEASISWA RAHASIA NUSANTARA ADALAH in request`),
    "prompt unquoted": err(`system_instruction ${PROMPT}`),
    "document in a field violation": err("bad", { details: [{ fieldViolations: [{ field: "contents", description: SHORT_DOC }] }] }),
    "unsafe field path": err("bad", { details: [{ fieldViolations: [{ field: `contents ${SHORT_DOC}`, description: "x" }] }] }),
    "JWT": err("token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcDEF123 is invalid"),
    "opaque secret": err("credential 9f8e7d6c5b4a39281706f5e4d3c2b1a0ZZYYXXWW invalid"),
    "private key": err("-----BEGIN PRIVATE KEY-----MIIEvQIBADANBg-----END PRIVATE KEY-----"),
    "client secret": err('{"client_secret": "GOCSPX-abc123"}'),
  };
  const secrets = ["Beasiswa Rahasia", "BEASISWA RAHASIA", "supplied public notice", "eyJhbGciOiJIUzI1NiJ9", "9f8e7d6c5b4a39281706f5e4d3c2b1a0", "MIIEvQIBADANBg", "GOCSPX-abc123"];
  for (const [name, error] of Object.entries(cases)) {
    const out = JSON.stringify(geminiErrorDiagnostics(error, avoid));
    for (const secret of secrets) assert.equal(out.includes(secret), false, `${name}: ${out}`);
  }
  // Google's own diagnostic wording survives: it does not repeat the request.
  const kept = geminiErrorDiagnostics(err("Thinking level is not supported for this model.", { details: [{ fieldViolations: [{ field: "generation_config.thinking_config.thinking_level", description: "Unsupported value." }] }] }), avoid);
  assert.equal(kept.providerMessage, "Thinking level is not supported for this model.");
  assert.deepEqual(kept.fieldViolations, [{ field: "generation_config.thinking_config.thinking_level", description: "Unsupported value." }]);
});
