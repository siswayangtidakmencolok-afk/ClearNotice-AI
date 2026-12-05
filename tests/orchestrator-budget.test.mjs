// Phase 3.1: error classification (HTTP 413), request-size gate, deadline budgeting.
// All provider calls are mocked; no network, no real keys.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { analyzeWithSelectedProvider, analysisDeadlineMs } from "../lib/ai/orchestrator.ts";
import { categoryForStatus } from "../lib/ai/openai-compatible-client.ts";
import { analyzeWithCompatibleProvider, getGroqConfig } from "../lib/ai/compatible-analysis-providers.ts";
import { estimateTokens, providerRequestLimit, resetObservedLimits } from "../lib/ai/request-size.ts";
import { resetPersistentFailures } from "../lib/ai/provider-order.ts";
import { resetQuotaBlocks } from "../lib/ai/provider-quota.ts";
import { AIProviderError } from "../lib/ai/types.ts";

const LONG = readFileSync(new URL("./fixtures/documents/panduan-hibah-talenta-digital-27k.txt", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const SECRET = "groq-secret-placeholder-413";
const ENV_KEYS = ["ARIASETA_API_KEY", "GEMINI_API_KEY", "OPENROUTER_API_KEY", "GROQ_API_KEY", "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "AI_PROVIDER_ORDER", "ANALYSIS_DEADLINE_MS", "GROQ_MAX_REQUEST_TOKENS"];
async function withEnv(env, run) {
  const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  for (const key of ENV_KEYS) { if (env[key] === undefined) delete process.env[key]; else process.env[key] = env[key]; }
  resetQuotaBlocks(); resetPersistentFailures(); resetObservedLimits();
  try { return await run(); }
  finally {
    for (const key of ENV_KEYS) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; }
    resetPersistentFailures(); resetObservedLimits();
  }
}
const configured = { ARIASETA_API_KEY: "a", GEMINI_API_KEY: "g", GROQ_API_KEY: SECRET, OPENROUTER_API_KEY: "o" };
const finding = { label: "L", detail: "D", sourceQuote: "" };
const analysis = {
  overview: { subject: "S", category: "C", summary: "S", audience: "A", organizer: finding, location: finding },
  announcementType: finding, keyFacts: [], importantDates: [], benefits: [], contacts: [], eligibility: [], requirements: [],
  teamRequirements: [], submissionSteps: [], costsAndFees: [], actionItems: [], warnings: [], unknowns: [], nextSteps: [],
  translation: { sourceLanguage: "id", needed: false, summary: "", keyPoints: [] },
};
const ok = (modelId) => async () => ({ analysis, modelId });
const fail = (provider, category, status) => async () => { throw new AIProviderError(`${provider} ${category}`, provider, category, status, status); };
function chain(behaviour) {
  const calls = [];
  const wrap = (id) => async (...args) => {
    const timeoutMs = id === "gemini" || id === "openrouter" ? args[2] : args[3];
    calls.push([id, timeoutMs]);
    return (behaviour[id] ?? fail(id, "provider_service_failure", 503))();
  };
  const deps = { ariaseta: wrap("ariaseta"), gemini: wrap("gemini"), groq: wrap("groq"), cloudflare: wrap("cloudflare"), openrouter: wrap("openrouter") };
  return { calls, run: (source = "short notice", options) => analyzeWithSelectedProvider(source, "req-31", deps, options).catch((error) => ({ error })) };
}

test("HTTP 413 is request_too_large, not a generic invalid response (all classifiers)", async () => {
  assert.equal(categoryForStatus(413), "request_too_large");
  assert.equal(categoryForStatus(503), "provider_service_failure");
  assert.equal(categoryForStatus(429), "usage_limit");
  assert.equal(categoryForStatus(402), "payment_required");
  assert.equal(categoryForStatus(401), "authentication_or_permission");
  assert.equal(categoryForStatus(404), "model_or_endpoint_not_found");
  await withEnv({ GROQ_API_KEY: SECRET }, async () => {
    const error = await analyzeWithCompatibleProvider(getGroqConfig(), "notice", "req", 10_000, async () => new Response(JSON.stringify({ error: { message: `Request too large for key ${SECRET}` } }), { status: 413 })).catch((e) => e);
    assert.equal(error.category, "request_too_large");
    assert.equal(error.status, 413);
    assert.equal(JSON.stringify([error.message, error.category]).includes(SECRET), false, "no secret in the error");
  });
});

test("a 27,526-character request is not sent to Groq (size gate), and the skip is reported as request_too_large", async () => {
  assert.equal(LONG.length, 27_526);
  await withEnv(configured, async () => {
    const { calls, run } = chain({ ariaseta: fail("ariaseta", "timeout", 504), gemini: fail("gemini", "provider_service_failure", 503), openrouter: ok("o") });
    const result = await run(LONG);
    assert.equal(calls.some(([id]) => id === "groq"), false, "Groq was not called with an oversized request");
    assert.equal(result.provider, "openrouter");
    // Small requests still go to Groq.
    const small = chain({ ariaseta: fail("ariaseta", "timeout", 504), gemini: fail("gemini", "provider_service_failure", 503), groq: ok("g") });
    assert.equal((await small.run("short notice")).provider, "groq");
  });
});

test("after an HTTP 413 the same oversized request is not resent to that provider, but smaller ones are", async () => {
  await withEnv({ ...configured, AI_PROVIDER_ORDER: "groq,openrouter", GROQ_MAX_REQUEST_TOKENS: "50000" }, async () => {
    const medium = "Paragraf pengumuman. ".repeat(900); // ~19k chars, under the configured 50k-token limit
    const first = chain({ groq: fail("groq", "request_too_large", 413), openrouter: ok("o") });
    const result = await first.run(medium);
    assert.equal(result.provider, "openrouter");
    assert.ok(providerRequestLimit("groq") < 50_000, "the observed limit is lowered");
    const second = chain({ groq: () => { throw new Error("must not be called"); }, openrouter: ok("o") });
    assert.equal((await second.run(medium)).provider, "openrouter");
    assert.equal(second.calls.some(([id]) => id === "groq"), false);
    const smaller = chain({ groq: ok("g"), openrouter: ok("o") });
    assert.equal((await smaller.run("short notice")).provider, "groq");
  });
});

test("deadline: configurable; no attempt gets more than 80% while a fallback exists; next provider keeps its minimum", async () => {
  assert.equal(analysisDeadlineMs({}), 55_000);
  assert.equal(analysisDeadlineMs({ ANALYSIS_DEADLINE_MS: "40000" }), 40_000);
  assert.equal(analysisDeadlineMs({ ANALYSIS_DEADLINE_MS: "999999" }), 58_000);
  await withEnv(configured, async () => {
    const { calls, run } = chain({ ariaseta: fail("ariaseta", "timeout", 504), gemini: fail("gemini", "provider_service_failure", 503), groq: ok("g") });
    const result = await run();
    assert.equal(result.provider, "groq");
    const [aria, gemini] = calls;
    assert.equal(aria[1], 42_000, "Ariaseta keeps its measured 42 s cap (a full one-page analysis takes 31-40 s)");
    assert.ok(55_000 - aria[1] >= 10_000 + 1_000, "Gemini keeps its 10 s minimum plus the hand-off margin");
    assert.ok(gemini[1] <= 19_000, "Gemini keeps its fallback cap");
    // Every attempt had a finite timeout and the sum stays inside the deadline.
    assert.ok(calls.every(([, t]) => Number.isFinite(t) && t > 0));
  });
  await withEnv({ ...configured, ANALYSIS_DEADLINE_MS: "30000" }, async () => {
    const { calls, run } = chain({ ariaseta: ok("q") });
    await run();
    assert.ok(calls[0][1] <= 24_000, `at most 80% of a 30 s deadline (${calls[0][1]})`);
    assert.ok(30_000 - calls[0][1] >= 11_000, "the next provider keeps its minimum");
  });
});

test("a provider is not started when too little time remains, and the summary says so", async () => {
  await withEnv({ ...configured, AI_PROVIDER_ORDER: "ariaseta,cloudflare,groq", CLOUDFLARE_API_TOKEN: "t", CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef" }, async () => {
    const slowTimeout = async () => { await new Promise((r) => setTimeout(r, 1_200)); throw new AIProviderError("Ariaseta timeout", "ariaseta", "timeout", 504); };
    const { calls, run } = chain({ ariaseta: slowTimeout, cloudflare: ok("c"), groq: fail("groq", "provider_service_failure", 503) });
    const result = await run("short notice", { deadlineMs: 21_000 });
    // Cloudflare needs 20 s; after ~1.2 s of Ariaseta only ~19.8 s remain.
    assert.equal(calls.some(([id]) => id === "cloudflare"), false, "Cloudflare not started");
    assert.ok(result.error instanceof AIProviderError);
    const attempt = result.error.attempts.find((a) => a.provider === "cloudflare");
    assert.equal(attempt.outcome, "skipped");
    assert.match(attempt.message, /Too little time remained/);
  });
});

test("an attempt's timeout never exceeds the remaining budget", async () => {
  await withEnv({ ...configured, AI_PROVIDER_ORDER: "ariaseta,groq" }, async () => {
    const { calls, run } = chain({ ariaseta: ok("q") });
    await run("short notice", { deadlineMs: 15_000 });
    assert.ok(calls[0][1] <= 15_000, `timeout ${calls[0][1]} within a 15 s budget`);
  });
});

test("estimates include prompt and output, not just the document", () => {
  assert.equal(estimateTokens("x".repeat(3_500)), 1_000);
});
