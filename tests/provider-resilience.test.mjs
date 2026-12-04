// Phase 3 provider resilience: configurable order, Ariaseta as primary, controlled fallback for
// analysis and the AI Assistant, no retries of auth/balance failures, no secret leakage.
// All provider HTTP is mocked; no network calls, no real keys.
import test from "node:test";
import assert from "node:assert/strict";
import { analyzeWithSelectedProvider } from "../lib/ai/orchestrator.ts";
import {
  analyzeWithCompatibleProvider, chatWithCompatibleProvider, getAriasetaConfig, ARIASETA_DEFAULT_MODEL,
} from "../lib/ai/compatible-analysis-providers.ts";
import { generateAssistantResponse, generateGroundedAnswer } from "../lib/ai/assistant-orchestrator.ts";
import { DEFAULT_PROVIDER_ORDER, getProviderOrder, persistentFailure, resetPersistentFailures } from "../lib/ai/provider-order.ts";
import { resetQuotaBlocks } from "../lib/ai/provider-quota.ts";
import { AIProviderError } from "../lib/ai/types.ts";

const ARIA_KEY = "aria-secret-placeholder-123";
const ENV_KEYS = ["ARIASETA_API_KEY", "ARIASETA_BASE_URL", "ARIASETA_MODEL", "AI_PROVIDER_ORDER", "GEMINI_API_KEY", "OPENROUTER_API_KEY", "GROQ_API_KEY", "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"];

async function withEnv(env, run) {
  const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  for (const key of ENV_KEYS) { if (env[key] === undefined) delete process.env[key]; else process.env[key] = env[key]; }
  resetQuotaBlocks();
  resetPersistentFailures();
  try { return await run(); }
  finally {
    for (const key of ENV_KEYS) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; }
    resetPersistentFailures();
  }
}
const ariaAndGemini = { ARIASETA_API_KEY: ARIA_KEY, GEMINI_API_KEY: "gem-placeholder", OPENROUTER_API_KEY: "or-placeholder" };

const finding = { label: "L", detail: "D", sourceQuote: "" };
const validAnalysis = {
  overview: { subject: "Hibah Riset", category: "Grant", summary: "S", audience: "A", organizer: finding, location: finding },
  announcementType: finding, keyFacts: [], importantDates: [], benefits: [], contacts: [], eligibility: [], requirements: [],
  teamRequirements: [], submissionSteps: [],
  costsAndFees: [], actionItems: [], warnings: [], unknowns: [], nextSteps: [],
  translation: { sourceLanguage: "id", needed: false, summary: "", keyPoints: [] },
};
const chatResponse = (content, status = 200) => new Response(
  status === 200 ? JSON.stringify({ model: ARIASETA_DEFAULT_MODEL, choices: [{ message: { content }, finish_reason: "stop" }] }) : JSON.stringify({ error: { message: content } }),
  { status, headers: { "Content-Type": "application/json" } },
);

/** Analysis chain with mocked providers that record calls. */
function analysisChain(behaviour) {
  const calls = [];
  const deps = {
    ariaseta: async (config, _s, _r, timeoutMs) => { calls.push(["ariaseta", timeoutMs, config.model]); return behaviour.ariaseta(); },
    gemini: async () => { calls.push(["gemini"]); return behaviour.gemini(); },
    groq: async () => { calls.push(["groq"]); return behaviour.groq?.(); },
    cloudflare: async () => { calls.push(["cloudflare"]); return behaviour.cloudflare?.(); },
    openrouter: async () => { calls.push(["openrouter"]); return behaviour.openrouter(); },
  };
  return { calls, run: () => analyzeWithSelectedProvider("notice", "req-p3", deps).catch((error) => ({ error })) };
}
const ok = (modelId) => () => ({ analysis: validAnalysis, modelId });
const fail = (provider, category, status) => () => { throw new AIProviderError(`${provider} ${category}`, provider, category, status); };

// ---------------------------------------------------------------- provider order

test("provider order: default, configured, duplicates removed, Grok and unknown names ignored", () => {
  assert.deepEqual(getProviderOrder({}), DEFAULT_PROVIDER_ORDER);
  assert.equal(DEFAULT_PROVIDER_ORDER[0], "ariaseta");
  assert.deepEqual(getProviderOrder({ AI_PROVIDER_ORDER: " OpenRouter, ariaseta ,openrouter" }), ["openrouter", "ariaseta"]);
  const warn = console.warn;
  const warned = [];
  console.warn = (...args) => warned.push(args.join(" "));
  try {
    assert.deepEqual(getProviderOrder({ AI_PROVIDER_ORDER: "grok,gemini" }), ["gemini"]);
    assert.deepEqual(getProviderOrder({ AI_PROVIDER_ORDER: "grok" }), DEFAULT_PROVIDER_ORDER, "an order with no known provider keeps the default");
  } finally { console.warn = warn; }
  assert.ok(warned.some((line) => line.includes("grok")));
});

test("Ariaseta config: HTTPS router endpoint, qwen3.7-plus, thinking disabled, strict schema; missing key is not configured", () => {
  const config = getAriasetaConfig({ ARIASETA_API_KEY: ARIA_KEY });
  assert.equal(config.url, "https://router.ariaseta.com/v1/chat/completions");
  assert.equal(config.model, "qwen3.7-plus");
  assert.equal(config.extraBody.enable_thinking, false);
  assert.equal(config.strictSchema, true);
  assert.throws(() => getAriasetaConfig({}), /ARIASETA_API_KEY/);
  assert.throws(() => getAriasetaConfig({ ARIASETA_API_KEY: ARIA_KEY, ARIASETA_BASE_URL: "http://router.ariaseta.com/v1" }));
});

// ---------------------------------------------------------------- analysis chain

test("analysis: Ariaseta success is used first, no fallback label", async () => {
  await withEnv(ariaAndGemini, async () => {
    const { calls, run } = analysisChain({ ariaseta: ok("qwen3.7-plus"), gemini: ok("g"), openrouter: ok("o") });
    const result = await run();
    assert.equal(result.provider, "ariaseta");
    assert.equal(result.modelId, "qwen3.7-plus");
    assert.equal(result.fallbackFrom, undefined);
    assert.deepEqual(calls.map(([p]) => p), ["ariaseta"]);
    assert.ok(calls[0][1] > 0 && calls[0][1] <= 42_000, "Ariaseta attempt has a finite timeout");
  });
});

for (const [name, category, status] of [
  ["timeout", "timeout", 504],
  ["5xx", "provider_service_failure", 503],
  ["429 rate limit", "usage_limit", 429],
  ["insufficient balance (402)", "payment_required", 402],
  ["model unavailable (404)", "model_or_endpoint_not_found", 404],
  ["invalid output", "json_validation", 502],
]) {
  test(`analysis: Ariaseta ${name} falls back to the next configured provider, one call each`, async () => {
    await withEnv(ariaAndGemini, async () => {
      const { calls, run } = analysisChain({ ariaseta: fail("ariaseta", category, status), gemini: ok("gemini-model"), openrouter: ok("o") });
      const result = await run();
      assert.equal(result.provider, "gemini");
      assert.equal(result.fallbackFrom, "ariaseta");
      assert.deepEqual(calls.map(([p]) => p), ["ariaseta", "gemini"], "providers are called one after another, never twice");
    });
  });
}

test("analysis: authentication and balance failures are not retried on the next request", async () => {
  for (const [category, status] of [["authentication_or_permission", 401], ["payment_required", 402]]) {
    await withEnv(ariaAndGemini, async () => {
      const first = analysisChain({ ariaseta: fail("ariaseta", category, status), gemini: ok("g"), openrouter: ok("o") });
      assert.equal((await first.run()).provider, "gemini");
      assert.equal(persistentFailure("ariaseta")?.category, category);
      const second = analysisChain({ ariaseta: () => { throw new Error("must not be called"); }, gemini: ok("g"), openrouter: ok("o") });
      const result = await second.run();
      assert.equal(result.provider, "gemini");
      assert.deepEqual(second.calls.map(([p]) => p), ["gemini"], `${category}: Ariaseta skipped without a call`);
    });
  }
  // A timeout is transient: the next request tries Ariaseta again.
  await withEnv(ariaAndGemini, async () => {
    await analysisChain({ ariaseta: fail("ariaseta", "timeout", 504), gemini: ok("g"), openrouter: ok("o") }).run();
    assert.equal(persistentFailure("ariaseta"), undefined);
  });
});

test("analysis: AI_PROVIDER_ORDER changes the order; every provider failing gives a clear error, no demo data", async () => {
  await withEnv({ ...ariaAndGemini, AI_PROVIDER_ORDER: "gemini,ariaseta" }, async () => {
    const { calls, run } = analysisChain({ ariaseta: ok("qwen3.7-plus"), gemini: fail("gemini", "provider_service_failure", 503), openrouter: ok("o") });
    const result = await run();
    assert.equal(result.provider, "ariaseta");
    assert.equal(result.fallbackFrom, "gemini");
    assert.deepEqual(calls.map(([p]) => p), ["gemini", "ariaseta"], "OpenRouter is not in the configured order");
  });
  await withEnv(ariaAndGemini, async () => {
    const { run } = analysisChain({ ariaseta: fail("ariaseta", "timeout", 504), gemini: fail("gemini", "usage_limit", 429), openrouter: fail("openrouter", "invalid_response", 502) });
    const result = await run();
    assert.ok(result.error instanceof AIProviderError);
    assert.equal(result.error.providerCode, "ALL_PROVIDERS_FAILED");
    assert.match(result.error.message, /Ariaseta:/);
    assert.equal(result.analysis, undefined);
  });
});

test("analysis HTTP: Ariaseta request body and error classification (401, 402, 429, 5xx), key never in errors or logs", async () => {
  const config = getAriasetaConfig({ ARIASETA_API_KEY: ARIA_KEY });
  let sent;
  const result = await analyzeWithCompatibleProvider(config, "notice", "req", 10_000, async (url, init) => {
    sent = { url, body: JSON.parse(init.body), auth: init.headers.Authorization };
    return chatResponse(JSON.stringify(validAnalysis));
  });
  assert.equal(result.analysis.overview.subject, "Hibah Riset");
  assert.equal(sent.url, "https://router.ariaseta.com/v1/chat/completions");
  assert.equal(sent.body.model, "qwen3.7-plus");
  assert.equal(sent.body.enable_thinking, false);
  assert.equal(sent.body.response_format.type, "json_schema");
  assert.equal(sent.auth, `Bearer ${ARIA_KEY}`);

  const logged = [];
  const original = { info: console.info, warn: console.warn, error: console.error };
  console.info = console.warn = console.error = (...args) => logged.push(args.map(String).join(" "));
  const errors = [];
  try {
    for (const status of [401, 402, 429, 503]) {
      await analyzeWithCompatibleProvider(config, "notice", "req", 10_000, async () => chatResponse(`rejected key ${ARIA_KEY}`, status))
        .catch((error) => errors.push(error));
    }
  } finally { Object.assign(console, original); }
  assert.deepEqual(errors.map((e) => e.category), ["authentication_or_permission", "payment_required", "usage_limit", "provider_service_failure"]);
  const text = JSON.stringify({ errors: errors.map((e) => [e.message, e.publicMessage, e.category]), logged });
  assert.equal(text.includes(ARIA_KEY), false, "API key leaked");
  assert.equal(/Bearer /.test(text), false, "authorization header leaked");
});

// ---------------------------------------------------------------- AI Assistant chain

function assistantProviders(behaviour) {
  const calls = [];
  return {
    calls,
    providers: {
      gemini: async () => { calls.push("gemini"); return behaviour.gemini(); },
      openrouter: async () => { calls.push("openrouter"); return behaviour.openrouter(); },
      compatible: async (config, input) => { calls.push(config.provider); return behaviour[config.provider](input); },
    },
  };
}

test("assistant: Ariaseta answers first; Ariaseta failure falls back to Gemini within the same request", async () => {
  await withEnv(ariaAndGemini, async () => {
    const first = assistantProviders({ ariaseta: () => ({ text: "Halo dari Ariaseta", modelId: "qwen3.7-plus" }), gemini: () => ({ text: "x", modelId: "g" }), openrouter: () => ({ text: "y", modelId: "o" }) });
    const answer = await generateAssistantResponse({ systemInstruction: "s", history: [], userMessage: "hai", requestId: "r" }, first.providers);
    assert.equal(answer.provider, "ariaseta");
    assert.equal(answer.fallbackUsed, false);
    assert.deepEqual(first.calls, ["ariaseta"]);

    const second = assistantProviders({ ariaseta: fail("ariaseta", "usage_limit", 429), gemini: () => ({ text: "Halo dari Gemini", modelId: "gemini-x" }), openrouter: () => ({ text: "y", modelId: "o" }) });
    const fallback = await generateAssistantResponse({ systemInstruction: "s", history: [], userMessage: "hai", requestId: "r" }, second.providers);
    assert.equal(fallback.provider, "gemini");
    assert.equal(fallback.fallbackUsed, true);
    assert.deepEqual(second.calls, ["ariaseta", "gemini"]);
  });
});

test("assistant: Ariaseta auth failure is skipped on the next message without a call", async () => {
  await withEnv(ariaAndGemini, async () => {
    const first = assistantProviders({ ariaseta: fail("ariaseta", "authentication_or_permission", 401), gemini: () => ({ text: "ok", modelId: "g" }), openrouter: () => ({ text: "y", modelId: "o" }) });
    await generateAssistantResponse({ systemInstruction: "s", history: [], userMessage: "q", requestId: "r" }, first.providers);
    const second = assistantProviders({ ariaseta: () => { throw new Error("must not be called"); }, gemini: () => ({ text: "ok", modelId: "g" }), openrouter: () => ({ text: "y", modelId: "o" }) });
    await generateAssistantResponse({ systemInstruction: "s", history: [], userMessage: "q", requestId: "r" }, second.providers);
    assert.deepEqual(second.calls, ["gemini"]);
  });
});

const chunks = [
  { documentId: "d1", documentName: "Hibah Riset Nusantara.pdf", chunkId: "d1#0", text: "Batas akhir pengajuan proposal adalah 30 Juni 2027 pukul 23.59 WIB.", sourceText: "Batas akhir pengajuan proposal adalah 30 Juni 2027 pukul 23.59 WIB.", pageNumber: 2, retrievalScore: 0.9 },
  { documentId: "d1", documentName: "Hibah Riset Nusantara.pdf", chunkId: "d1#1", text: "Setiap tim terdiri atas 3 sampai 5 mahasiswa aktif.", sourceText: "Setiap tim terdiri atas 3 sampai 5 mahasiswa aktif.", pageNumber: 1, retrievalScore: 0.8 },
];
const grounded = (answer, citations, insufficientEvidence = false) => ({ text: JSON.stringify({ answer, citations, insufficientEvidence }), modelId: "m" });
const deadline = () => {
  const end = Date.now() + 50_000;
  return { remainingMs: () => end - Date.now(), stepTimeoutMs: (_stage, cap, reserve) => Math.max(1, Math.min(cap, end - Date.now() - reserve)) };
};

test("assistant grounded answer: cited from the document, JSON requested, verbatim citations kept", async () => {
  await withEnv(ariaAndGemini, async () => {
    let sentJson;
    const { providers } = assistantProviders({
      ariaseta: (input) => { sentJson = input.json; return grounded("Batas akhir 30 Juni 2027.", [{ chunkId: "d1#0", quote: "30 Juni 2027 pukul 23.59 WIB" }]); },
      gemini: () => { throw new Error("must not be called"); }, openrouter: () => { throw new Error("must not be called"); },
    });
    const result = await generateGroundedAnswer("Kapan batas akhirnya?", chunks, "r", deadline(), providers);
    assert.equal(sentJson, true);
    assert.equal(result.provider, "ariaseta");
    assert.deepEqual(result.citations, [{ chunkId: "d1#0", quote: "30 Juni 2027 pukul 23.59 WIB" }]);
    assert.equal(result.insufficientEvidence, false);
  });
});

test("assistant grounded answer: invented quotes are dropped; missing information is reported as such", async () => {
  await withEnv(ariaAndGemini, async () => {
    const { providers } = assistantProviders({
      ariaseta: () => grounded("Biaya pendaftaran Rp 500.000.", [{ chunkId: "d1#0", quote: "Biaya pendaftaran Rp 500.000" }]),
      gemini: () => { throw new Error("must not be called"); }, openrouter: () => { throw new Error("must not be called"); },
    });
    const result = await generateGroundedAnswer("Berapa biaya pendaftaran?", chunks, "r", deadline(), providers);
    assert.deepEqual(result.citations, [], "a quote not in the chunk is not shown as evidence");

    const missing = assistantProviders({
      ariaseta: () => grounded("Informasi biaya tidak ditemukan dalam dokumen yang diberikan.", [], true),
      gemini: () => { throw new Error("must not be called"); }, openrouter: () => { throw new Error("must not be called"); },
    });
    const absent = await generateGroundedAnswer("Berapa biaya pendaftaran?", chunks, "r", deadline(), missing.providers);
    assert.equal(absent.insufficientEvidence, true);
  });
});

test("assistant grounded answer: malformed JSON from Ariaseta falls back to the next provider", async () => {
  await withEnv(ariaAndGemini, async () => {
    const { calls, providers } = assistantProviders({
      ariaseta: () => ({ text: "Batas akhirnya 30 Juni (not JSON)", modelId: "qwen3.7-plus" }),
      gemini: () => grounded("Tim terdiri atas 3 sampai 5 mahasiswa.", [{ chunkId: "d1#1", quote: "3 sampai 5 mahasiswa aktif" }]),
      openrouter: () => { throw new Error("must not be called"); },
    });
    const result = await generateGroundedAnswer("Berapa anggota tim?", chunks, "r", deadline(), providers);
    assert.equal(result.provider, "gemini");
    assert.deepEqual(calls, ["ariaseta", "gemini"]);
    assert.equal(result.citations.length, 1);
  });
});

test("assistant chat request to Ariaseta: reasoning disabled, short output limit, key only in the Authorization header", async () => {
  const config = getAriasetaConfig({ ARIASETA_API_KEY: ARIA_KEY });
  let sent;
  const result = await chatWithCompatibleProvider(config, { systemInstruction: "s", history: [{ role: "user", content: "a" }, { role: "assistant", content: "b" }], userMessage: "c", json: true }, "r", 10_000, async (url, init) => {
    sent = { url, body: JSON.parse(init.body) };
    return chatResponse("{\"answer\":\"ok\",\"citations\":[],\"insufficientEvidence\":true}");
  });
  assert.equal(result.modelId, "qwen3.7-plus");
  assert.equal(sent.body.enable_thinking, false);
  assert.equal(sent.body.max_tokens, 3_000);
  assert.equal(sent.body.response_format.type, "json_object");
  assert.deepEqual(sent.body.messages.map((m) => m.role), ["system", "user", "assistant", "user"]);
  assert.equal(JSON.stringify(sent.body).includes(ARIA_KEY), false);
  await assert.rejects(
    chatWithCompatibleProvider(config, { systemInstruction: "s", history: [], userMessage: "c" }, "r", 10_000, async () => chatResponse("")),
    (error) => error.category === "invalid_response",
  );
});

test("assistant context: questions about the active announcement's deadline, team, applicants or stipend use the analysis", async () => {
  const { investigationRelevant } = await import("../lib/ai/context-resolver.ts");
  const investigation = { subject: "PENGUMUMAN HIBAH INOVASI MAHASISWA 2027", dates: [], eligibility: [], requirements: [], costs: [], unknowns: [] };
  for (const question of [
    "Berapa jumlah anggota tim yang diperbolehkan dan kapan batas akhir pengajuan?",
    "Is there an age limit for applicants?",
    "How much is the stipend?",
    "Apakah ada kuota penerima?",
  ]) assert.equal(investigationRelevant(question, [], investigation), true, question);
  assert.equal(investigationRelevant("Bagaimana cara mengunggah dokumen di aplikasi ini?", [], investigation), false, "app how-to stays separate");
});
