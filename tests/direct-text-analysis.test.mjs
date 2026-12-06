// Direct (pasted) text analysis: the HTTP 504 fix. A pasted text of any length goes through the same
// pipeline as an uploaded document: /api/analyze/part (a short text is one part) and then
// /api/analyze/merge (evidence mapping and the Step 2A checks). The single /api/analyze request is never
// used. Providers are mocked; no test makes a real AI call or any network request.
import test from "node:test";
import assert from "node:assert/strict";

const PROVIDER_ENV = [
  "AI_PROVIDER_ORDER", "DOCUMENT_PROVIDER_ORDER", "ARIASETA_API_KEY", "ARIASETA_BASE_URL", "ARIASETA_MODEL", "GEMINI_API_KEY", "GEMINI_MODEL",
  "GEMINI_FALLBACK_MODEL", "OPENROUTER_API_KEY", "OPENROUTER_MODEL", "GROQ_API_KEY", "GROQ_BASE_URL", "GROQ_MODEL", "CLOUDFLARE_API_TOKEN",
  "CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_BASE_URL", "CLOUDFLARE_MODEL", "LANGFLOW_API_KEY", "SENTRY_DSN", "NEXT_PUBLIC_SENTRY_DSN",
];
for (const key of PROVIDER_ENV) delete process.env[key];

const { analyzeInParts, AnalysisInputError, halve, sourceProblem } = await import("../lib/analysis/run-parts.ts");
const { documentParagraphs, MAX_SOURCE_CHARS, PART_TARGET_CHARS, planParts } = await import("../lib/analysis/chunk-plan.ts");
const { getDocumentProviderOrder } = await import("../lib/ai/provider-order.ts");
const { singleDocumentResult } = await import("../lib/analysis/single-result.ts");
const { analysisRunId, newAnalysisRunId } = await import("../lib/analysis/run-id.ts");
const { geminiAnalysisSchema } = await import("../lib/analysis-schema.ts");
const { POST: mergeRoute } = await import("../app/api/analyze/merge/route.ts");
const { POST: partRoute } = await import("../app/api/analyze/part/route.ts");
const { POST: analyzeRoute } = await import("../app/api/analyze/route.ts");

// ---------------------------------------------------------------------------------------------
// A short announcement, as a user would paste it (well under one part).
const PASTED = [
  "Pengumuman Lomba Esai Lingkungan Mahasiswa 2027",
  "Panitia Forum Hijau Kampus membuka lomba esai untuk mahasiswa aktif program sarjana dan diploma di seluruh Indonesia.",
  "Peserta wajib terdaftar sebagai mahasiswa aktif pada semester genap 2026/2027 dan mengirim satu esai secara perorangan.",
  "Esai ditulis dalam bahasa Indonesia dengan panjang 1.500 sampai 2.500 kata dan dilampiri surat keterangan aktif kuliah.",
  "Batas akhir pengiriman esai adalah 30 Juli 2027 pukul 23.59 WIB melalui formulir daring panitia.",
  "Pemenang pertama menerima hadiah paling banyak Rp 7.500.000 beserta sertifikat penghargaan.",
  "Esai yang terbukti menjiplak karya lain akan didiskualifikasi tanpa pemberitahuan.",
  "Pertanyaan dapat dikirim ke lomba-esai@example.org selama masa pendaftaran.",
].join("\n\n");
// A longer pasted text: several parts, every paragraph distinct.
const LONG_PASTED = Array.from({ length: 10 }, (_, n) => documentParagraphs(PASTED).map((paragraph) => `Bagian ${n + 1}. ${paragraph}`).join("\n\n")).join("\n\n");
const PARAGRAPHS = documentParagraphs(PASTED).length;
// The smaller pieces a failed one-part text is retried as (whole paragraphs, about half the size each).
const PIECES = halve(planParts(PASTED)[0]).length;
const SUMMARY = "Lomba esai lingkungan untuk mahasiswa aktif; esai dikirim paling lambat 30 Juli 2027.";
const norm = (text) => text.replace(/\s+/g, " ").trim();

/** A well-behaved model: findings quoted verbatim from the text it was given. */
function modelAnswer(text, { fabricate = false } = {}) {
  const finding = (label, detail, sourceQuote) => ({ label, detail, sourceQuote });
  const none = finding("Not stated", "", "");
  const has = (phrase) => text.includes(phrase);
  const a = {
    overview: {
      subject: "Lomba Esai Lingkungan Mahasiswa 2027", category: "Competition", summary: SUMMARY, audience: "Mahasiswa aktif",
      organizer: has("Panitia Forum Hijau Kampus membuka lomba esai") ? finding("Penyelenggara", "Panitia Forum Hijau Kampus", "Panitia Forum Hijau Kampus membuka lomba esai") : none,
      location: none,
    },
    announcementType: has("Pengumuman Lomba Esai Lingkungan Mahasiswa 2027") ? finding("Jenis", "Lomba esai", "Pengumuman Lomba Esai Lingkungan Mahasiswa 2027") : none,
    keyFacts: [], importantDates: [], benefits: [], contacts: [], eligibility: [], requirements: [], teamRequirements: [], submissionSteps: [],
    costsAndFees: [], actionItems: [], warnings: [], unknowns: [], nextSteps: [],
    translation: { sourceLanguage: "id", needed: false, summary: "", keyPoints: [] },
  };
  for (const paragraph of documentParagraphs(text)) {
    if (paragraph.split(/\s+/).length < 6) continue;
    const date = paragraph.match(/\b\d{1,2} Juli 2027 pukul 23\.59 WIB/);
    if (date) a.importantDates.push({ label: "Batas akhir pengiriman esai", detail: date[0], originalWording: date[0], sourceQuote: paragraph, status: "stated", precision: "exact" });
    else if (/Rp [\d.]+/.test(paragraph)) a.benefits.push(finding("Hadiah pemenang pertama", paragraph, paragraph));
    else if (/mahasiswa aktif/.test(paragraph)) a.eligibility.push(finding("Syarat peserta", paragraph, paragraph));
    else if (/didiskualifikasi/.test(paragraph)) a.warnings.push(finding("Sanksi", paragraph, paragraph));
    else if (a.keyFacts.length < 8) a.keyFacts.push(finding("Ketentuan", paragraph, paragraph));
    const email = paragraph.match(/[\w.+-]+@example\.org/);
    if (email) a.contacts.push({ type: "email", label: "Email panitia", value: email[0], sourceQuote: email[0] });
  }
  a.unknowns.push({ label: "Jumlah pemenang", detail: "Dokumen tidak menyebutkan jumlah pemenang selain pemenang pertama." });
  if (has("dilampiri surat keterangan aktif kuliah")) a.nextSteps.push({ detail: "Siapkan surat keterangan aktif kuliah sebelum mengirim esai.", sourceQuote: "dilampiri surat keterangan aktif kuliah" });
  if (fabricate) a.keyFacts.push(finding("Invented", "Peserta mendapat laptop gratis", "Setiap peserta mendapat laptop gratis dari panitia pusat"));
  return geminiAnalysisSchema.parse(a);
}

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
/** What the hosting platform sends when it stops a function: an HTML page, not the API's JSON. */
const gatewayPage = (status = 504) => new Response("<html><body><h1>Gateway Timeout</h1></body></html>", { status, headers: { "Content-Type": "text/html" } });
const okPart = (body, options) => json(200, { index: body.index, provider: "ariaseta", modelId: "qwen3.7-plus", durationMs: 1200, analysis: modelAnswer(body.text, options) });
const post = (path, body) => new Request(`http://local${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/**
 * The browser side: part requests are answered by `part`; the merge goes to the real merge route unless
 * `merge` returns a response for that attempt. Any request to /api/analyze is counted (and must not happen).
 */
function browser({ part = (body) => okPart(body), merge } = {}) {
  const calls = { parts: [], merges: 0, single: 0 };
  const fetchImpl = async (url, init) => {
    if (url === "/api/analyze") { calls.single += 1; return json(500, { error: "The single-request route must not be used." }); }
    if (url === "/api/analyze/merge") {
      calls.merges += 1;
      const override = merge?.(calls.merges);
      return override ?? mergeRoute(new Request("http://local/api/analyze/merge", { method: "POST", headers: init.headers, body: init.body }));
    }
    if (url === "/api/analyze/part") {
      const body = JSON.parse(init.body);
      calls.parts.push(body);
      return part(body, calls.parts.length);
    }
    throw new Error(`Unexpected request: ${url}`);
  };
  return { calls, fetchImpl };
}

/** Sets environment variables for one test and restores them afterwards. */
async function withEnv(values, run) {
  const saved = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  for (const [key, value] of Object.entries(values)) process.env[key] = value;
  try { return await run(); } finally {
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
}
/** Replaces the server's outbound fetch: every provider request is recorded and answered by `handler`; nothing leaves the process. */
async function withProviderHttp(handler, run) {
  const original = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    requests.push(url);
    return handler(url, init);
  };
  try { return await run(requests); } finally { globalThis.fetch = original; }
}
const CONFIGURED = {
  ARIASETA_API_KEY: "test-only-placeholder", ARIASETA_BASE_URL: "https://ariaseta.invalid/v1",
  GEMINI_API_KEY: "test-only-placeholder", GROQ_API_KEY: "test-only-placeholder", OPENROUTER_API_KEY: "test-only-placeholder",
};
const providerDown = () => json(503, { error: { message: "upstream unavailable" } });

// ---------------------------------------------------------------------------------------------
test("document provider order: configured providers by default; DOCUMENT_PROVIDER_ORDER is used as written", () => {
  assert.deepEqual(getDocumentProviderOrder({}), ["ariaseta"]);
  assert.deepEqual(getDocumentProviderOrder({ AI_PROVIDER_ORDER: "gemini,groq" }), ["gemini"]);
  assert.deepEqual(getDocumentProviderOrder({ AI_PROVIDER_ORDER: "ariaseta,gemini", DOCUMENT_PROVIDER_ORDER: "ariaseta, groq" }), ["ariaseta", "groq"]);
  assert.deepEqual(getDocumentProviderOrder({ DOCUMENT_PROVIDER_ORDER: "grok" }), ["ariaseta"], "unknown names are ignored, never widened to the full chain");
});

test("run ids: generated ids are valid; anything else is not logged", () => {
  for (let i = 0; i < 5; i += 1) assert.ok(analysisRunId(newAnalysisRunId()), "generated id accepted");
  assert.equal(analysisRunId("3F2504E0-4F89-11D3-9A0C-0305E82C3301"), "3f2504e0-4f89-11d3-9a0c-0305e82c3301");
  for (const value of ["", "short", "<script>alert(1)</script>", "x".repeat(65), 12345678, null]) assert.equal(analysisRunId(value), undefined);
});

test("input checks run before any request: empty, blank and over-limit text send nothing", async () => {
  const { calls, fetchImpl } = browser();
  for (const source of ["", "  \n\n \t ", "x".repeat(MAX_SOURCE_CHARS + 1)]) {
    await assert.rejects(analyzeInParts({ source, paragraphPages: [], fetchImpl }), (error) => error instanceof AnalysisInputError);
  }
  assert.equal(calls.parts.length + calls.merges + calls.single, 0, "no request of any kind");
  assert.match(sourceProblem("x".repeat(MAX_SOURCE_CHARS + 5)), /5 characters over the 120,000-character limit\..*nothing is cut/);
  assert.equal(sourceProblem("x".repeat(MAX_SOURCE_CHARS)), undefined, "exactly at the limit is accepted");
});

test("a short pasted text is one part plus the merge step, never /api/analyze; the result is a whole-document brief", async () => {
  assert.ok(PASTED.length < PART_TARGET_CHARS);
  const { calls, fetchImpl } = browser();
  const progress = [];
  const result = await analyzeInParts({ source: `  ${PASTED}\n\n`, paragraphPages: [], fetchImpl, runId: "run-test-0001", onProgress: (p) => progress.push(p) });
  assert.equal(calls.single, 0, "the single-request route is not used");
  assert.equal(calls.parts.length, 1);
  assert.equal(calls.merges, 1);
  const [part] = calls.parts;
  assert.deepEqual([part.index, part.total, part.firstParagraph, part.lastParagraph], [1, 1, 1, PARAGRAPHS]);
  assert.equal(part.text, PASTED, "the whole text, unchanged and untruncated, in one part");
  assert.equal(part.runId, "run-test-0001");
  assert.deepEqual(progress.map((p) => p.stage), ["analyzing", "analyzing", "merging"]);

  const a = result.analysis;
  assert.equal(a.coverage.mode, "single");
  assert.deepEqual([a.coverage.parts, a.coverage.totalParagraphs, a.coverage.analyzedParagraphs], [1, PARAGRAPHS, PARAGRAPHS]);
  assert.deepEqual(a.coverage.failedParts, []);
  assert.equal(a.quality.status, "complete");
  assert.equal(a.overview.summary, SUMMARY, "the model's own summary: no second AI call");
  assert.ok(a.unknowns.length >= 1, "the model's unknowns are kept for a whole-document part");
  assert.ok((a.nextSteps ?? []).length >= 1, "the model's next steps are kept");
  const deadline = a.importantDates.find((item) => /30 Juli 2027/.test(item.detail));
  assert.ok(deadline?.evidenceId, "the deadline is cited");
  assert.ok(a.evidence.length >= 5);
  const paragraphs = documentParagraphs(PASTED);
  for (const anchor of a.evidence) {
    assert.ok(norm(PASTED).includes(norm(anchor.quote)), `${anchor.id} quotes the text verbatim`);
    assert.ok(norm(paragraphs[anchor.paragraph - 1]).includes(norm(anchor.quote).slice(0, 30)), `${anchor.id} points at its paragraph`);
  }
});

test("the merge step builds exactly the whole-document result for a part covering every paragraph", async () => {
  const answer = modelAnswer(PASTED);
  const response = await mergeRoute(post("/api/analyze/merge", { consentToAI: true, source: PASTED, paragraphPages: [], parts: [{ index: 1, firstParagraph: 1, lastParagraph: PARAGRAPHS, ok: true, provider: "ariaseta", modelId: "qwen3.7-plus", durationMs: 1234, analysis: answer }] }));
  assert.equal(response.status, 200);
  const body = await response.json();
  const expected = singleDocumentResult({ source: PASTED, paragraphPages: [], analysis: answer, provider: "ariaseta", modelId: "qwen3.7-plus", durationMs: 1234 });
  assert.deepEqual(body.analysis, JSON.parse(JSON.stringify(expected)));
  assert.equal(body.analysis.durationMs, 1234);
});

test("Step 2A checks still apply: a fabricated quote in a pasted-text answer is dropped and the result is partial", async () => {
  const { fetchImpl } = browser({ part: (body) => okPart(body, { fabricate: true }) });
  const { analysis } = await analyzeInParts({ source: PASTED, paragraphPages: [], fetchImpl });
  assert.equal(JSON.stringify(analysis).includes("laptop gratis"), false);
  assert.equal(analysis.quality.status, "partial");
  assert.ok(analysis.quality.omittedFindings >= 1);
});

test("a gateway 504 page on the part: retried once in smaller pieces (parts 1..n of n); every paragraph is still covered", async () => {
  assert.ok(PIECES >= 2);
  const { calls, fetchImpl } = browser({ part: (body) => (body.total === 1 ? gatewayPage() : okPart(body)) });
  const stages = [];
  const { analysis } = await analyzeInParts({ source: PASTED, paragraphPages: [], fetchImpl, onProgress: (p) => stages.push(p.stage) });
  assert.equal(calls.parts.length, 1 + PIECES, "the part, then its smaller pieces");
  assert.deepEqual(calls.parts.slice(1).map((p) => [p.index, p.total]), Array.from({ length: PIECES }, (_, i) => [i + 1, PIECES]));
  assert.ok(calls.parts.slice(1).every((p) => p.text.length < PASTED.length), "each retry is smaller, never the same request");
  assert.equal(norm(calls.parts.slice(1).map((p) => p.text).join(" ")), norm(PASTED), "the pieces are the whole text");
  assert.ok(stages.includes("retrying"));
  assert.equal(calls.single, 0);
  assert.equal(analysis.coverage.mode, "parts");
  assert.equal(analysis.coverage.analyzedParagraphs, analysis.coverage.totalParagraphs);
  assert.deepEqual(analysis.coverage.failedParts, []);
});

test("a timeout reported as JSON by the route, or by the browser, is retried the same way", async () => {
  const fromServer = browser({ part: (body) => (body.total === 1 ? json(504, { error: "Ariaseta did not respond before its request timeout.", category: "timeout" }) : okPart(body)) });
  await analyzeInParts({ source: PASTED, paragraphPages: [], fetchImpl: fromServer.fetchImpl });
  assert.equal(fromServer.calls.parts.length, 1 + PIECES);
  const inBrowser = browser({ part: (body) => { if (body.total === 1) throw new DOMException("The operation timed out.", "TimeoutError"); return okPart(body); } });
  const { analysis } = await analyzeInParts({ source: PASTED, paragraphPages: [], fetchImpl: inBrowser.fetchImpl });
  assert.equal(inBrowser.calls.parts.length, 1 + PIECES);
  assert.equal(analysis.coverage.analyzedParagraphs, PARAGRAPHS);
});

test("a 504 that persists ends with a clear error: no merge, no result, and a bounded number of requests", async () => {
  const { calls, fetchImpl } = browser({ part: () => gatewayPage() });
  await assert.rejects(analyzeInParts({ source: PASTED, paragraphPages: [], fetchImpl }), (error) => {
    assert.match(error.message, /No part of the document could be analysed, so no result was produced\./);
    assert.match(error.message, /did not finish the request in time or was unavailable \(HTTP 504\)/);
    return true;
  });
  assert.equal(calls.parts.length, 1 + PIECES, "the part and its smaller pieces, nothing more");
  assert.equal(calls.merges, 0);
  // A text that cannot be halved is resent once, never more.
  const short = "Batas akhir pendaftaran lomba adalah 30 Juli 2027 pukul 23.59 WIB melalui formulir daring panitia.";
  const once = browser({ part: () => gatewayPage(502) });
  await assert.rejects(analyzeInParts({ source: short, paragraphPages: [], fetchImpl: once.fetchImpl }), /was unavailable \(HTTP 502\)|non-JSON response \(HTTP 502\)/);
  assert.equal(once.calls.parts.length, 2);
});

test("balance, authentication and configuration failures are not retried", async () => {
  for (const [status, category] of [[402, "payment_required"], [401, "authentication_or_permission"], [503, "configuration"]]) {
    const { calls, fetchImpl } = browser({ part: () => json(status, { error: `Provider failure (${category}).`, category }) });
    await assert.rejects(analyzeInParts({ source: PASTED, paragraphPages: [], fetchImpl }), new RegExp(`Provider failure \\(${category}\\)`));
    assert.equal(calls.parts.length, 1, `${category}: one request only`);
    assert.equal(calls.merges, 0);
  }
});

test("no false completion: a merge answered with a gateway page or with non-JSON is an error, never a result", async () => {
  const gateway = browser({ merge: () => gatewayPage() });
  await assert.rejects(analyzeInParts({ source: PASTED, paragraphPages: [], fetchImpl: gateway.fetchImpl }), /did not finish the request in time or was unavailable \(HTTP 504\)\. No analysis was produced\./);
  const html = browser({ merge: () => new Response("<html>ok</html>", { status: 200, headers: { "Content-Type": "text/html" } }) });
  await assert.rejects(analyzeInParts({ source: PASTED, paragraphPages: [], fetchImpl: html.fetchImpl }), /non-JSON response \(HTTP 200\)/);
  const noAnalysis = browser({ merge: () => json(200, { provider: "ariaseta" }) });
  await assert.rejects(analyzeInParts({ source: PASTED, paragraphPages: [], fetchImpl: noAnalysis.fetchImpl }), /Combining the document parts failed/);
});

test("running again after a failed merge reuses the analysed part: only the merge is repeated", async () => {
  const cache = new Map();
  const { calls, fetchImpl } = browser({ merge: (attempt) => (attempt === 1 ? gatewayPage() : undefined) });
  await assert.rejects(analyzeInParts({ source: PASTED, paragraphPages: [], fetchImpl, cache, runId: "run-test-0003" }), /parts already analysed are kept: running the analysis again does not send them again/);
  assert.equal(calls.parts.length, 1);
  const { analysis } = await analyzeInParts({ source: PASTED, paragraphPages: [], fetchImpl, cache, runId: "run-test-0003" });
  assert.equal(calls.parts.length, 1, "the analysed part is not sent again");
  assert.equal(calls.merges, 2);
  assert.equal(analysis.coverage.mode, "single");
  assert.equal(analysis.quality.status, "complete");
});

test("running again reuses pieces that succeeded, and for a long text sends only the part that failed", async () => {
  // Short text: the whole part timed out, every smaller piece succeeded, then the merge failed.
  const cache = new Map();
  const short = browser({ part: (body) => (body.total === 1 ? gatewayPage() : okPart(body)), merge: (attempt) => (attempt === 1 ? gatewayPage() : undefined) });
  await assert.rejects(analyzeInParts({ source: PASTED, paragraphPages: [], fetchImpl: short.fetchImpl, cache }));
  assert.equal(short.calls.parts.length, 1 + PIECES);
  const retried = await analyzeInParts({ source: PASTED, paragraphPages: [], fetchImpl: short.fetchImpl, cache });
  assert.equal(short.calls.parts.length, 1 + PIECES, "nothing is sent again: the pieces are reused");
  assert.equal(retried.analysis.coverage.analyzedParagraphs, PARAGRAPHS);

  // Long text: part 2 fails (also as smaller pieces), and the merge fails too.
  const planned = planParts(LONG_PASTED);
  assert.ok(planned.length >= 3, `${planned.length} parts`);
  const inPart2 = (body) => body.firstParagraph >= planned[1].firstParagraph && body.lastParagraph <= planned[1].lastParagraph;
  let down = true;
  const longCache = new Map();
  const long = browser({
    part: (body) => (down && inPart2(body) ? json(503, { error: "The AI provider is temporarily unavailable.", category: "provider_service_failure" }) : okPart(body)),
    merge: (attempt) => (attempt === 1 ? gatewayPage() : undefined),
  });
  await assert.rejects(analyzeInParts({ source: LONG_PASTED, paragraphPages: [], fetchImpl: long.fetchImpl, cache: longCache }));
  const firstRun = long.calls.parts.length;
  assert.equal(firstRun, planned.length + halve(planned[1]).length, "every part once, plus the smaller pieces of part 2");
  down = false;
  const { analysis } = await analyzeInParts({ source: LONG_PASTED, paragraphPages: [], fetchImpl: long.fetchImpl, cache: longCache });
  const resent = long.calls.parts.slice(firstRun);
  assert.equal(resent.length, 1, "only part 2 is sent again");
  assert.deepEqual([resent[0].index, resent[0].firstParagraph, resent[0].lastParagraph], [2, planned[1].firstParagraph, planned[1].lastParagraph]);
  assert.equal(analysis.coverage.mode, "parts");
  assert.equal(analysis.coverage.analyzedParagraphs, analysis.coverage.totalParagraphs);
  assert.deepEqual(analysis.coverage.failedParts, []);
});

test("a long pasted text still uses the planner: one request per part, each well under the part size", async () => {
  const { calls, fetchImpl } = browser();
  const { analysis } = await analyzeInParts({ source: LONG_PASTED, paragraphPages: [], fetchImpl });
  const planned = planParts(LONG_PASTED);
  assert.equal(calls.parts.length, planned.length);
  assert.ok(calls.parts.every((p) => p.total === planned.length && p.text.length <= PART_TARGET_CHARS));
  assert.equal(calls.single, 0);
  assert.equal(analysis.coverage.mode, "parts");
  assert.equal(analysis.coverage.parts, planned.length);
});

test("part route: with one listed provider and DOCUMENT_PROVIDER_FALLBACK=off, a failure is not sent elsewhere", async () => {
  await withEnv({ ...CONFIGURED, DOCUMENT_PROVIDER_ORDER: "ariaseta", DOCUMENT_PROVIDER_FALLBACK: "off" }, () => withProviderHttp(providerDown, async (requests) => {
    const response = await partRoute(post("/api/analyze/part", { text: PASTED, index: 1, total: 1, firstParagraph: 1, lastParagraph: PARAGRAPHS, consentToAI: true, runId: "run-test-0004" }));
    assert.ok(response.status >= 500, `HTTP ${response.status}`);
    assert.match(response.headers.get("content-type") ?? "", /application\/json/);
    const body = await response.json();
    assert.equal(typeof body.error, "string");
    assert.equal(requests.length, 1, `one provider request: ${requests.join(", ")}`);
    assert.ok(requests[0].startsWith("https://ariaseta.invalid/"), "Ariaseta only; Gemini, Groq and OpenRouter are configured but not called");
  }));
});

test("part route: the provider receives the pasted text exactly, with no part header for a one-part text", async () => {
  const answer = modelAnswer(PASTED);
  let sent;
  await withEnv(CONFIGURED, () => withProviderHttp((url, init) => {
    sent = JSON.parse(init.body);
    return json(200, { model: "qwen3.7-plus", choices: [{ message: { content: JSON.stringify(answer) }, finish_reason: "stop" }] });
  }, async (requests) => {
    const response = await partRoute(post("/api/analyze/part", { text: PASTED, index: 1, total: 1, firstParagraph: 1, lastParagraph: PARAGRAPHS, consentToAI: true }));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.provider, "ariaseta");
    assert.deepEqual(body.analysis, JSON.parse(JSON.stringify(answer)));
    assert.equal(requests.length, 1);
  }));
  assert.equal(sent.messages.at(-1).content, PASTED, "the same input the single request used to send");
});

test("with DOCUMENT_PROVIDER_FALLBACK=off, document text reaches only the providers DOCUMENT_PROVIDER_ORDER lists, in order", async () => {
  await withEnv({ ...CONFIGURED, DOCUMENT_PROVIDER_ORDER: "ariaseta,groq", DOCUMENT_PROVIDER_FALLBACK: "off" }, () => withProviderHttp(providerDown, async (requests) => {
    await partRoute(post("/api/analyze/part", { text: PASTED, index: 1, total: 1, firstParagraph: 1, lastParagraph: PARAGRAPHS, consentToAI: true }));
    assert.equal(requests.length, 2, requests.join(", "));
    assert.ok(requests[0].startsWith("https://ariaseta.invalid/"));
    assert.ok(requests[1].startsWith("https://api.groq.com/"));
  }));
});

test("without DOCUMENT_PROVIDER_FALLBACK=off, a failing listed provider falls back to the other configured providers", async () => {
  await withEnv({ ...CONFIGURED, DOCUMENT_PROVIDER_ORDER: "ariaseta" }, () => withProviderHttp(providerDown, async (requests) => {
    await partRoute(post("/api/analyze/part", { text: PASTED, index: 1, total: 1, firstParagraph: 1, lastParagraph: PARAGRAPHS, consentToAI: true }));
    assert.ok(requests[0].startsWith("https://ariaseta.invalid/"), "the listed provider is tried first");
    assert.ok(requests.length > 1 && requests.slice(1).every((url) => !url.startsWith("https://ariaseta.invalid/")), requests.join(", "));
  }));
});

test("/api/analyze (kept for API clients) also respects DOCUMENT_PROVIDER_FALLBACK=off", async () => {
  await withEnv({ ...CONFIGURED, DOCUMENT_PROVIDER_ORDER: "ariaseta", DOCUMENT_PROVIDER_FALLBACK: "off" }, () => withProviderHttp(providerDown, async (requests) => {
    const response = await analyzeRoute(post("/api/analyze", { source: PASTED, paragraphPages: [], consentToAI: true, consentToOpenRouter: true }));
    assert.ok(response.status >= 500);
    assert.equal(requests.length, 1, requests.join(", "));
    assert.ok(requests[0].startsWith("https://ariaseta.invalid/"));
  }));
});

test("merge: a one-part text makes no AI call; with fallback off, a multi-part summary uses only the listed document provider", async () => {
  await withEnv({ ...CONFIGURED, DOCUMENT_PROVIDER_ORDER: "ariaseta", DOCUMENT_PROVIDER_FALLBACK: "off" }, () => withProviderHttp(providerDown, async (requests) => {
    const single = await mergeRoute(post("/api/analyze/merge", { consentToAI: true, source: PASTED, paragraphPages: [], parts: [{ index: 1, firstParagraph: 1, lastParagraph: PARAGRAPHS, ok: true, provider: "ariaseta", modelId: "qwen3.7-plus", analysis: modelAnswer(PASTED) }] }));
    assert.equal(single.status, 200);
    assert.equal(requests.length, 0, "no summary call for a whole-document part");

    const halves = planParts(PASTED, 400);
    assert.ok(halves.length >= 2);
    const multi = await mergeRoute(post("/api/analyze/merge", { consentToAI: true, source: PASTED, paragraphPages: [], parts: halves.map((half) => ({ index: half.index, firstParagraph: half.firstParagraph, lastParagraph: half.lastParagraph, ok: true, provider: "ariaseta", modelId: "qwen3.7-plus", analysis: modelAnswer(half.text) })) }));
    assert.equal(multi.status, 200);
    const { analysis } = await multi.json();
    assert.equal(analysis.coverage.mode, "parts");
    assert.equal(requests.length, 1, `one summary attempt: ${requests.join(", ")}`);
    assert.ok(requests[0].startsWith("https://ariaseta.invalid/"), "the summary of document facts is not sent to a fallback provider");
    assert.equal(analysis.overview.summary, SUMMARY, "the first part's summary is kept when the summary call fails");
  }));
});
