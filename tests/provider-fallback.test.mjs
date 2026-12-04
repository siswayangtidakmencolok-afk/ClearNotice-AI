import test from "node:test";
import assert from "node:assert/strict";
import { analyzeWithSelectedProvider } from "../lib/ai/orchestrator.ts";
import { AIProviderError } from "../lib/ai/types.ts";
import { GeminiServiceError, geminiQuotaDetails } from "../lib/gemini.ts";
import { recordQuotaExhausted, quotaBlock, resetQuotaBlocks } from "../lib/ai/provider-quota.ts";
import { withRetryHint } from "../lib/read-json-response.ts";
import { resetPersistentFailures } from "../lib/ai/provider-order.ts";

const RESET = new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString();
const analysisStub = { overview: { subject: "ok" } };
const dailyOpenRouterError = () => {
  const error = new AIProviderError("The OpenRouter free-tier daily request limit for this server (50 requests per day) has been reached.", "openrouter", "quota_exhausted", 429, 429, "FREE_TIER_DAILY_LIMIT", "http");
  error.retryAt = RESET;
  return error;
};

/** Runs the orchestrator with fake providers that count calls and record the Gemini timeout. */
async function run({ gemini, openrouter, geminiKey = true, openRouterKey = true }) {
  const calls = { gemini: 0, openrouter: 0, geminiTimeoutMs: "unset" };
  const saved = { g: process.env.GEMINI_API_KEY, o: process.env.OPENROUTER_API_KEY };
  // Only Gemini and OpenRouter take part; a developer shell with other provider keys must not reach the network.
  for (const key of ["ARIASETA_API_KEY", "GROQ_API_KEY", "CLOUDFLARE_API_TOKEN", "AI_PROVIDER_ORDER"]) delete process.env[key];
  if (geminiKey) process.env.GEMINI_API_KEY = "test-placeholder"; else delete process.env.GEMINI_API_KEY;
  if (openRouterKey) process.env.OPENROUTER_API_KEY = "test-placeholder"; else delete process.env.OPENROUTER_API_KEY;
  const deps = {
    gemini: async (_source, _id, timeoutMs) => { calls.gemini += 1; calls.geminiTimeoutMs = timeoutMs; return gemini(); },
    openrouter: async () => { calls.openrouter += 1; return openrouter(); },
  };
  try {
    const result = await analyzeWithSelectedProvider("notice", "request-test", deps).catch((error) => ({ error }));
    return { result, calls };
  } finally {
    if (saved.g === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = saved.g;
    if (saved.o === undefined) delete process.env.OPENROUTER_API_KEY; else process.env.OPENROUTER_API_KEY = saved.o;
  }
}

test.beforeEach(() => { resetQuotaBlocks(); resetPersistentFailures(); });

// Ariaseta, Groq and Cloudflare are not configured in these tests; they appear in attempts as skipped (configuration).
const geminiAndOpenRouter = (attempts) => attempts.filter((a) => a.provider === "gemini" || a.provider === "openrouter");

test("Gemini healthy + OpenRouter daily quota exhausted: Gemini result is returned, OpenRouter is not called", async () => {
  recordQuotaExhausted("openrouter", RESET, "OpenRouter daily limit reached.");
  const { result, calls } = await run({ gemini: () => analysisStub, openrouter: () => { throw new Error("must not be called"); } });
  assert.equal(result.provider, "gemini");
  assert.equal(calls.openrouter, 0);
  // With no usable fallback, Gemini keeps its own full timeout instead of the capped share.
  assert.equal(calls.geminiTimeoutMs, undefined);
});

test("Gemini healthy with a usable fallback: Gemini runs with the capped share of the deadline", async () => {
  const { result, calls } = await run({ gemini: () => analysisStub, openrouter: () => ({ analysis: analysisStub, modelId: "x:free" }) });
  assert.equal(result.provider, "gemini");
  assert.equal(calls.geminiTimeoutMs, 19_000);
  assert.equal(calls.openrouter, 0);
});

test("Gemini fails + OpenRouter daily quota: one clear error naming both, and the quota is not retried", async () => {
  const geminiOutage = () => { throw new GeminiServiceError("Gemini service returned an error (HTTP 503). Please try again later.", 503, "provider_service_failure", 503, "UNAVAILABLE"); };
  const first = await run({ gemini: geminiOutage, openrouter: () => { throw dailyOpenRouterError(); } });
  assert.ok(first.result.error instanceof AIProviderError);
  assert.equal(first.result.error.status, 503);
  assert.equal(first.result.error.providerCode, "ALL_PROVIDERS_FAILED");
  assert.match(first.result.error.message, /Gemini: Gemini service returned an error \(HTTP 503\)/);
  assert.match(first.result.error.message, /OpenRouter: The OpenRouter free-tier daily request limit/);
  assert.deepEqual(geminiAndOpenRouter(first.result.error.attempts).map((a) => [a.provider, a.outcome, a.category]), [["gemini", "failed", "provider_service_failure"], ["openrouter", "failed", "quota_exhausted"]]);
  assert.equal(quotaBlock("openrouter").retryAt, RESET);

  const second = await run({ gemini: geminiOutage, openrouter: () => { throw new Error("must not be called"); } });
  assert.equal(second.calls.openrouter, 0);
  assert.deepEqual(geminiAndOpenRouter(second.result.error.attempts).map((a) => [a.provider, a.outcome]), [["gemini", "failed"], ["openrouter", "skipped"]]);
});

test("Both providers out of daily quota: 429 with the earliest reset time", async () => {
  const geminiQuota = () => {
    const error = new GeminiServiceError("The Gemini free-tier daily request quota for this server has been used up (HTTP 429).", 429, "quota_exhausted", 429, "RESOURCE_EXHAUSTED");
    error.retryAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
    throw error;
  };
  const { result } = await run({ gemini: geminiQuota, openrouter: () => { throw dailyOpenRouterError(); } });
  assert.equal(result.error.category, "quota_exhausted");
  assert.equal(result.error.status, 429);
  assert.equal(result.error.providerCode, "ALL_PROVIDERS_QUOTA_EXHAUSTED");
  assert.ok(Date.parse(result.error.retryAt) < Date.parse(RESET));
});

test("A per-model 429 is not treated as the daily quota and is not remembered", async () => {
  const perModel = () => { throw new AIProviderError("The OpenRouter free model is temporarily rate-limited (HTTP 429).", "openrouter", "usage_limit", 429, 429); };
  const { result } = await run({ gemini: () => { throw new GeminiServiceError("down", 503, "provider_service_failure", 503); }, openrouter: perModel });
  assert.equal(geminiAndOpenRouter(result.error.attempts)[1].category, "usage_limit");
  assert.equal(quotaBlock("openrouter"), undefined);
  const again = await run({ gemini: () => { throw new GeminiServiceError("down", 503, "provider_service_failure", 503); }, openrouter: perModel });
  assert.equal(again.calls.openrouter, 1);
});

test("Gemini timeout + malformed OpenRouter JSON: 503 that reports both failures; nothing is returned as a result", async () => {
  const { result } = await run({
    gemini: () => { throw new GeminiServiceError("Gemini did not respond within 19 seconds (the service may be overloaded). Please try again later.", 504, "timeout", 504, "DEADLINE_EXCEEDED"); },
    openrouter: () => { throw new AIProviderError("The free model returned malformed or incomplete JSON, so the result was rejected. Please retry.", "openrouter", "invalid_json", 502, 200, undefined, "validation"); },
  });
  assert.ok(!("provider" in result && result.analysis));
  assert.equal(result.error.status, 503);
  assert.match(result.error.message, /no result was produced/);
  assert.deepEqual(geminiAndOpenRouter(result.error.attempts).map((a) => a.category), ["timeout", "invalid_json"]);
});

test("Both providers timing out returns 504", async () => {
  const { result } = await run({
    gemini: () => { throw new GeminiServiceError("Gemini timeout", 504, "timeout", 504); },
    openrouter: () => { throw new AIProviderError("OpenRouter timeout", "openrouter", "timeout", 504, 200, undefined, "timeout"); },
  });
  assert.equal(result.error.status, 504);
  assert.equal(result.error.category, "timeout");
});

test("Gemini fails + OpenRouter succeeds: fallback is labelled with the Gemini reason", async () => {
  const { result } = await run({
    gemini: () => { throw new GeminiServiceError("Gemini service returned an error (HTTP 503).", 503, "provider_service_failure", 503); },
    openrouter: () => ({ analysis: analysisStub, modelId: "baidu/ernie-5.5-flash-preview:free" }),
  });
  assert.equal(result.provider, "openrouter");
  assert.equal(result.fallbackFrom, "gemini");
  assert.match(result.fallbackReason, /provider_service_failure \(503\)/);
});

test("Only OpenRouter configured and its quota is exhausted: the original 429 error is preserved", async () => {
  const { result, calls } = await run({ geminiKey: false, gemini: () => analysisStub, openrouter: () => { throw dailyOpenRouterError(); } });
  assert.equal(calls.gemini, 0);
  assert.equal(result.error.status, 429);
  assert.equal(result.error.category, "quota_exhausted");
  assert.equal(result.error.retryAt, RESET);
});

test("No provider configured: configuration error, no provider called", async () => {
  const { result, calls } = await run({ geminiKey: false, openRouterKey: false, gemini: () => analysisStub, openrouter: () => analysisStub });
  assert.equal(result.error.category, "configuration");
  assert.equal(calls.gemini + calls.openrouter, 0);
});

test("Quota blocks expire at the provider-stated time and ignore missing or implausible times", () => {
  const now = Date.now();
  recordQuotaExhausted("openrouter", new Date(now + 1000).toISOString(), "m", now);
  assert.ok(quotaBlock("openrouter", now));
  assert.equal(quotaBlock("openrouter", now + 1001), undefined);
  recordQuotaExhausted("openrouter", undefined, "m", now);
  recordQuotaExhausted("openrouter", new Date(now + 40 * 60 * 60 * 1000).toISOString(), "m", now);
  assert.equal(quotaBlock("openrouter", now), undefined);
});

test("Gemini quota parser recognises the free-tier per-day quota and its retry delay", () => {
  const body = { error: { code: 429, status: "RESOURCE_EXHAUSTED", details: [
    { "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{ quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier", quotaValue: "20" }] },
    { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "339s" },
  ] } };
  const now = Date.parse("2026-11-27T10:00:00Z");
  assert.deepEqual(geminiQuotaDetails(new Error(JSON.stringify(body)), now), { daily: true, retryAt: "2026-11-27T10:05:39.000Z" });
  const perMinute = { error: { details: [{ violations: [{ quotaId: "GenerateRequestsPerMinutePerProjectPerModel-FreeTier" }] }] } };
  assert.equal(geminiQuotaDetails(new Error(JSON.stringify(perMinute))).daily, false);
  assert.equal(geminiQuotaDetails(new Error("not json")).daily, false);
});

test("Retry hint is appended only for a valid reset time", () => {
  assert.equal(withRetryHint("Quota reached.", "2026-11-28T00:00:00Z", (d) => d.toISOString()), "Quota reached. You can try again after 2026-11-28T00:00:00.000Z.");
  assert.equal(withRetryHint("Quota reached.", undefined), "Quota reached.");
  assert.equal(withRetryHint("Quota reached.", "garbage"), "Quota reached.");
});
