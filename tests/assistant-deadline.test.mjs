import test from "node:test";
import assert from "node:assert/strict";
import { createDeadline, DeadlineExceededError, MIN_STEP_MS } from "../lib/ai/request-deadline.ts";
import { generateAssistantResponse, FALLBACK_RESERVE_MS } from "../lib/ai/assistant-orchestrator.ts";
import { AIProviderError } from "../lib/ai/types.ts";

/** A deadline driven by a fake clock, so the tests never wait. */
function fakeDeadline(totalMs) {
  const clock = { t: 0 };
  return { clock, deadline: createDeadline(totalMs, () => clock.t) };
}
const input = (deadline) => ({ systemInstruction: "sys", history: [{ role: "user", content: "hai" }], userMessage: "Apa syaratnya?", requestId: "r", deadline });

test("stepTimeoutMs caps each step by its own limit, the remaining time, and the reserve", () => {
  const { clock, deadline } = fakeDeadline(50_000);
  assert.equal(deadline.stepTimeoutMs("a", 8_000, 25_000), 8_000);
  clock.t = 20_000;
  assert.equal(deadline.stepTimeoutMs("b", 35_000, 15_000), 15_000);
  clock.t = 47_500;
  assert.throws(() => deadline.stepTimeoutMs("c", 45_000, 0), DeadlineExceededError);
  assert.equal(deadline.remainingMs(), 2_500);
  assert.ok(MIN_STEP_MS > 0);
});

test("Gemini success: answer returned, Gemini told to keep the fallback reserve", async () => {
  const { deadline } = fakeDeadline(50_000);
  let options;
  const result = await generateAssistantResponse(input(deadline), {
    gemini: async (_s, _h, _m, _r, opts) => { options = opts; return { text: "Jawaban", modelId: "gemini-x", durationMs: 10 }; },
    openrouter: async () => { throw new Error("must not be called"); },
  });
  assert.equal(result.provider, "gemini");
  assert.equal(result.fallbackUsed, false);
  assert.equal(options.deadline, deadline);
  assert.equal(options.reserveMs, FALLBACK_RESERVE_MS);
});

test("Gemini failure: OpenRouter gets only the remaining budget, never its full 45 s", async () => {
  const { clock, deadline } = fakeDeadline(50_000);
  let openRouterTimeout;
  let fallbackContent;
  const result = await generateAssistantResponse(input(deadline), {
    gemini: async () => { clock.t = 36_000; throw new Error("503 UNAVAILABLE"); },
    openrouter: async (_s, content, _r, timeoutMs) => { openRouterTimeout = timeoutMs; fallbackContent = content; return { text: "Fallback", modelId: "x:free", durationMs: 5 }; },
  });
  assert.equal(result.provider, "openrouter");
  assert.equal(result.fallbackUsed, true);
  assert.equal(openRouterTimeout, 50_000 - 36_000 - 1_000);
  assert.match(fallbackContent, /User: hai/);
  assert.match(fallbackContent, /Apa syaratnya\?/);
});

test("Gemini failure with too little time left: no fallback call, deadline error instead", async () => {
  const { clock, deadline } = fakeDeadline(50_000);
  let called = false;
  await assert.rejects(generateAssistantResponse(input(deadline), {
    gemini: async () => { clock.t = 48_000; throw new Error("timeout"); },
    openrouter: async () => { called = true; return { text: "x", modelId: "x:free", durationMs: 1 }; },
  }), (error) => error instanceof DeadlineExceededError && error.stage === "OpenRouter fallback");
  assert.equal(called, false);
});

test("OpenRouter timing out inside the budget is reported as a deadline timeout", async () => {
  const { deadline } = fakeDeadline(50_000);
  await assert.rejects(generateAssistantResponse(input(deadline), {
    gemini: async () => { throw new Error("503"); },
    openrouter: async () => { throw new AIProviderError("OpenRouter did not respond before its request timeout.", "openrouter", "timeout", 504); },
  }), DeadlineExceededError);
});

test("Other OpenRouter failures keep their original error", async () => {
  const { deadline } = fakeDeadline(50_000);
  const quota = new AIProviderError("daily limit", "openrouter", "quota_exhausted", 429, 429, "FREE_TIER_DAILY_LIMIT");
  await assert.rejects(generateAssistantResponse(input(deadline), {
    gemini: async () => { throw new Error("503"); },
    openrouter: async () => { throw quota; },
  }), (error) => error === quota);
});

test("Without a deadline the previous behaviour is unchanged (no timeout override)", async () => {
  let openRouterTimeout = "unset";
  await generateAssistantResponse(input(undefined), {
    gemini: async () => { throw new Error("503"); },
    openrouter: async (_s, _c, _r, timeoutMs) => { openRouterTimeout = timeoutMs; return { text: "ok", modelId: "x:free", durationMs: 1 }; },
  });
  assert.equal(openRouterTimeout, 45_000);
});
