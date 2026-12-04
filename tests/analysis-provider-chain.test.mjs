// Announcement-analysis provider chain (default order Ariaseta → Gemini → Groq → Cloudflare Workers AI → OpenRouter).
// All provider HTTP is mocked; no network calls, no real keys.
import test from "node:test";
import assert from "node:assert/strict";
import { analyzeWithSelectedProvider } from "../lib/ai/orchestrator.ts";
import { analyzeWithCompatibleProvider, getCloudflareConfig, getGroqConfig, CLOUDFLARE_DEFAULT_MODEL } from "../lib/ai/compatible-analysis-providers.ts";
import { AIProviderError } from "../lib/ai/types.ts";
import { GeminiServiceError } from "../lib/gemini.ts";
import { resetQuotaBlocks } from "../lib/ai/provider-quota.ts";
import { resetPersistentFailures } from "../lib/ai/provider-order.ts";

const ACCOUNT = "0123456789abcdef0123456789abcdef";
const SECRET = { GEMINI_API_KEY: "gem-secret-placeholder", GROQ_API_KEY: "groq-secret-placeholder", CLOUDFLARE_API_TOKEN: "cf-secret-placeholder", OPENROUTER_API_KEY: "or-secret-placeholder" };
const finding = { label: "L", detail: "D", sourceQuote: "" };
const validAnalysis = {
  overview: { subject: "Beasiswa Garuda 2026", category: "Scholarship", summary: "S", audience: "A", organizer: finding, location: finding },
  announcementType: finding, keyFacts: [], importantDates: [], benefits: [], contacts: [], eligibility: [], requirements: [],
  costsAndFees: [], actionItems: [], warnings: [], unknowns: [], nextSteps: [],
  translation: { sourceLanguage: "id", needed: false, summary: "", keyPoints: [] },
};
const chatResponse = (content, extra = {}) => new Response(JSON.stringify({ model: extra.model, choices: [{ message: { content, ...(extra.message ?? {}) }, finish_reason: extra.finish ?? "stop" }] }), { status: extra.status ?? 200, headers: { "Content-Type": "application/json" } });

const ENV_KEYS = ["GEMINI_API_KEY", "OPENROUTER_API_KEY", "GROQ_API_KEY", "GROQ_BASE_URL", "GROQ_MODEL", "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_BASE_URL", "CLOUDFLARE_MODEL", "ARIASETA_API_KEY", "ARIASETA_BASE_URL", "ARIASETA_MODEL", "AI_PROVIDER_ORDER"];
async function withEnv(env, run) {
  const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  for (const key of ENV_KEYS) { if (env[key] === undefined) delete process.env[key]; else process.env[key] = env[key]; }
  resetQuotaBlocks();
  resetPersistentFailures();
  try { return await run(); }
  finally { for (const key of ENV_KEYS) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; } }
}
const allConfigured = { GEMINI_API_KEY: SECRET.GEMINI_API_KEY, GROQ_API_KEY: SECRET.GROQ_API_KEY, CLOUDFLARE_API_TOKEN: SECRET.CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID: ACCOUNT, OPENROUTER_API_KEY: SECRET.OPENROUTER_API_KEY };

/** Chain with mocked provider functions that record calls and timeouts. */
function chain(behaviour) {
  const calls = [];
  const deps = {
    gemini: async (_s, _r, timeoutMs) => { calls.push(["gemini", timeoutMs]); return behaviour.gemini(); },
    groq: async (config, _s, _r, timeoutMs) => { calls.push(["groq", timeoutMs, config.model]); return behaviour.groq(); },
    cloudflare: async (config, _s, _r, timeoutMs) => { calls.push(["cloudflare", timeoutMs, config.model]); return behaviour.cloudflare(); },
    openrouter: async (_s, _r, timeoutMs) => { calls.push(["openrouter", timeoutMs]); return behaviour.openrouter(); },
  };
  return { calls, run: () => analyzeWithSelectedProvider("notice", "req-1", deps).catch((error) => ({ error })) };
}
const ok = (modelId) => () => ({ analysis: validAnalysis, modelId });
const geminiDailyQuota = () => { const e = new GeminiServiceError("The Gemini free-tier daily request quota for this server has been used up (HTTP 429).", 429, "quota_exhausted", 429, "RESOURCE_EXHAUSTED"); e.retryAt = new Date(Date.now() + 3600_000).toISOString(); throw e; };
const fail = (provider, category, status = 502) => () => { throw new AIProviderError(`${provider} ${category}`, provider, category, status); };

test("1. Gemini daily quota exhaustion falls back to Groq, labelled with the Gemini reason", async () => {
  await withEnv(allConfigured, async () => {
    const { calls, run } = chain({ gemini: geminiDailyQuota, groq: ok("openai/gpt-oss-20b"), cloudflare: ok("x"), openrouter: ok("y") });
    const result = await run();
    assert.equal(result.provider, "groq");
    assert.equal(result.modelId, "openai/gpt-oss-20b");
    assert.equal(result.fallbackFrom, "gemini");
    assert.match(result.fallbackReason, /quota_exhausted \(429\)/);
    assert.deepEqual(calls.map(([p]) => p), ["gemini", "groq"]);
    // The exhausted quota is remembered: the next request skips Gemini without a call.
    const second = chain({ gemini: () => { throw new Error("must not be called"); }, groq: ok("g"), cloudflare: ok("x"), openrouter: ok("y") });
    const again = await second.run();
    assert.equal(again.provider, "groq");
    assert.deepEqual(second.calls.map(([p]) => p), ["groq"]);
  });
});

test("2. OpenRouter output-budget failure (empty content, finish_reason=length) moves on, and is classified as invalid output", async () => {
  await withEnv({ OPENROUTER_API_KEY: SECRET.OPENROUTER_API_KEY }, async () => {
    const { generateOpenRouterJson } = await import("../lib/ai/openrouter-provider.ts");
    await assert.rejects(
      generateOpenRouterJson("rules", "notice", { type: "object" }, "req", async () => chatResponse("", { model: "baidu/ernie-5.5-flash-preview:free", finish: "length" })),
      (error) => error.category === "invalid_response" && /whole output budget/.test(error.message),
    );
  });
  await withEnv(allConfigured, async () => {
    const { calls, run } = chain({ gemini: fail("gemini", "timeout", 504), groq: fail("groq", "usage_limit", 429), cloudflare: ok("@cf/meta/llama-3.3-70b-instruct-fp8-fast"), openrouter: fail("openrouter", "invalid_response") });
    const result = await run();
    assert.equal(result.provider, "cloudflare");
    assert.deepEqual(calls.map(([p]) => p), ["gemini", "groq", "cloudflare"]);
  });
});

test("3. Groq request: strict JSON schema, low reasoning, reasoning excluded, valid analysis accepted", async () => {
  await withEnv({ GROQ_API_KEY: SECRET.GROQ_API_KEY }, async () => {
    let sent;
    const config = getGroqConfig();
    assert.equal(config.url, "https://api.groq.com/openai/v1/chat/completions");
    assert.equal(config.model, "openai/gpt-oss-20b");
    const result = await analyzeWithCompatibleProvider(config, "notice", "req", 10_000, async (url, init) => {
      sent = { url, body: JSON.parse(init.body), auth: init.headers.Authorization };
      return chatResponse(JSON.stringify(validAnalysis), { model: "openai/gpt-oss-20b" });
    });
    assert.equal(result.analysis.overview.subject, "Beasiswa Garuda 2026");
    assert.equal(sent.body.reasoning_effort, "low");
    assert.equal(sent.body.include_reasoning, false);
    assert.equal(sent.body.response_format.type, "json_schema");
    // Groq rejects its own strict-mode generation for this schema (verified live), so strict is off and ClearNotice validates.
    assert.equal(sent.body.response_format.json_schema.strict, false);
    assert.equal(sent.body.response_format.json_schema.schema.additionalProperties, false);
    assert.ok(sent.body.max_completion_tokens > 0);
    assert.equal(sent.auth, `Bearer ${SECRET.GROQ_API_KEY}`);
  });
});

test("4. Cloudflare: account-specific /ai/v1 URL, verified default model, deprecated/unsuitable models refused", async () => {
  await withEnv({ CLOUDFLARE_API_TOKEN: SECRET.CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID: ACCOUNT, CLOUDFLARE_BASE_URL: "https://api.cloudflare.com/client/v4/accounts" }, async () => {
    const config = getCloudflareConfig();
    assert.equal(config.url, `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/ai/v1/chat/completions`, "incomplete base URL is not used");
    assert.equal(config.model, CLOUDFLARE_DEFAULT_MODEL);
    let sent;
    const result = await analyzeWithCompatibleProvider(config, "notice", "req", 10_000, async (url, init) => { sent = { url, body: JSON.parse(init.body) }; return chatResponse(JSON.stringify(validAnalysis)); });
    assert.equal(result.modelId, CLOUDFLARE_DEFAULT_MODEL);
    assert.equal(sent.body.model, CLOUDFLARE_DEFAULT_MODEL);
    assert.equal(sent.body.response_format.json_schema.strict, true);
  });
  for (const model of ["@cf/meta/llama-3.2-3b-instruct", "@cf/openai/gpt-oss-20b"]) {
    await withEnv({ CLOUDFLARE_API_TOKEN: "t", CLOUDFLARE_ACCOUNT_ID: ACCOUNT, CLOUDFLARE_MODEL: model }, async () => {
      assert.throws(() => getCloudflareConfig(), /deprecated or does not return JSON/);
    });
  }
  await withEnv({ CLOUDFLARE_API_TOKEN: "t", CLOUDFLARE_ACCOUNT_ID: "not-an-id" }, async () => assert.throws(() => getCloudflareConfig(), /32-character/));
});

test("5. Missing or invalid credentials skip a provider without any call", async () => {
  await withEnv({ GROQ_API_KEY: SECRET.GROQ_API_KEY, CLOUDFLARE_API_TOKEN: "t", CLOUDFLARE_ACCOUNT_ID: ACCOUNT, CLOUDFLARE_MODEL: "@cf/meta/llama-3.2-3b-instruct" }, async () => {
    const { calls, run } = chain({ gemini: ok("g"), groq: ok("openai/gpt-oss-20b"), cloudflare: ok("c"), openrouter: ok("o") });
    const result = await run();
    assert.equal(result.provider, "groq");
    assert.deepEqual(calls.map(([p]) => p), ["groq"], "Gemini (no key) and deprecated Cloudflare are skipped");
  });
  await withEnv({}, async () => {
    const { calls, run } = chain({ gemini: ok("g"), groq: ok("q"), cloudflare: ok("c"), openrouter: ok("o") });
    const result = await run();
    assert.equal(result.error.category, "configuration");
    assert.equal(calls.length, 0);
    assert.deepEqual(result.error.attempts.map((a) => [a.provider, a.outcome]), [["ariaseta", "skipped"], ["gemini", "skipped"], ["groq", "skipped"], ["cloudflare", "skipped"], ["openrouter", "skipped"]]);
  });
});

test("6. Empty, malformed, truncated or schema-invalid output is a provider failure and triggers fallback", async () => {
  await withEnv({ GROQ_API_KEY: SECRET.GROQ_API_KEY }, async () => {
    const config = getGroqConfig();
    const cases = [
      [chatResponse(""), "invalid_response"],
      [chatResponse("", { finish: "length" }), "invalid_response"],
      [chatResponse("{\"overview\": {", { finish: "length" }), "invalid_json"],
      [chatResponse("not json"), "invalid_json"],
      [chatResponse(JSON.stringify({ overview: { subject: "x" } })), "json_validation"],
    ];
    for (const [response, category] of cases) {
      await assert.rejects(analyzeWithCompatibleProvider(config, "notice", "req", 10_000, async () => response.clone()), (error) => error.category === category && error.provider === "groq", category);
    }
  });
  await withEnv(allConfigured, async () => {
    const { run } = chain({ gemini: fail("gemini", "json_validation"), groq: fail("groq", "invalid_json"), cloudflare: fail("cloudflare", "json_validation"), openrouter: ok("baidu/ernie-5.5-flash-preview:free") });
    const result = await run();
    assert.equal(result.provider, "openrouter");
    assert.equal(result.fallbackFrom, "gemini");
  });
});

test("7. All providers failing gives one clear error listing each provider, and no result", async () => {
  await withEnv(allConfigured, async () => {
    const { run } = chain({ gemini: geminiDailyQuota, groq: fail("groq", "usage_limit", 429), cloudflare: fail("cloudflare", "provider_service_failure", 503), openrouter: fail("openrouter", "invalid_response") });
    const result = await run();
    assert.ok(result.error instanceof AIProviderError);
    assert.equal(result.error.status, 503);
    assert.equal(result.error.providerCode, "ALL_PROVIDERS_FAILED");
    assert.match(result.error.message, /No AI provider could complete the analysis/);
    for (const name of ["Gemini:", "Groq:", "Cloudflare Workers AI:", "OpenRouter:"]) assert.ok(result.error.message.includes(name), name);
    assert.deepEqual(result.error.attempts.map((a) => [a.provider, a.category]), [["ariaseta", "configuration"], ["gemini", "quota_exhausted"], ["groq", "usage_limit"], ["cloudflare", "provider_service_failure"], ["openrouter", "invalid_response"]]);
  });
});

test("8. No API key or token appears in errors, attempts or logs", async () => {
  const logged = [];
  const original = { info: console.info, warn: console.warn };
  console.info = (...args) => logged.push(args.join(" "));
  console.warn = (...args) => logged.push(args.join(" "));
  try {
    await withEnv({ ...allConfigured, GEMINI_API_KEY: undefined, OPENROUTER_API_KEY: undefined }, async () => {
      const groq = getGroqConfig();
      const cf = getCloudflareConfig();
      const unauthorized = async () => new Response(JSON.stringify({ error: { message: `Invalid API key ${SECRET.GROQ_API_KEY}` } }), { status: 401 });
      const errors = [];
      for (const config of [groq, cf]) await analyzeWithCompatibleProvider(config, "notice", "req", 10_000, unauthorized).catch((error) => errors.push(error));
      const deps = { gemini: ok("g"), openrouter: ok("o"), groq: (c, s, r, t) => analyzeWithCompatibleProvider(c, s, r, t, unauthorized), cloudflare: (c, s, r, t) => analyzeWithCompatibleProvider(c, s, r, t, unauthorized) };
      const result = await analyzeWithSelectedProvider("notice", "req", deps).catch((error) => error);
      const text = JSON.stringify({ errors: errors.map((e) => [e.message, e.category]), message: result.message, attempts: result.attempts, logged });
      for (const secret of Object.values(SECRET)) assert.equal(text.includes(secret), false, "secret leaked");
      assert.equal(errors[0].category, "authentication_or_permission");
    });
  } finally {
    console.info = original.info;
    console.warn = original.warn;
  }
});

test("9. A provider timeout ends that attempt and the chain continues within the deadline", async () => {
  await withEnv({ GROQ_API_KEY: SECRET.GROQ_API_KEY }, async () => {
    const config = getGroqConfig();
    const hanging = (_url, init) => new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "TimeoutError" }))));
    const started = performance.now();
    await assert.rejects(analyzeWithCompatibleProvider(config, "notice", "req", 50, hanging), (error) => error.category === "timeout" && error.status === 504);
    assert.ok(performance.now() - started < 2_000);
  });
  await withEnv(allConfigured, async () => {
    const { calls, run } = chain({ gemini: fail("gemini", "timeout", 504), groq: fail("groq", "timeout", 504), cloudflare: ok("c"), openrouter: ok("o") });
    const result = await run();
    assert.equal(result.provider, "cloudflare");
    // Every attempt had a finite timeout; Gemini is capped while fallbacks exist.
    assert.ok(calls.every(([, timeoutMs]) => Number.isFinite(timeoutMs) && timeoutMs > 0 && timeoutMs <= 45_000));
    assert.equal(calls[0][1], 19_000);
  });
});
