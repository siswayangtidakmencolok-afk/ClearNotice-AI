// Paste-text analysis: the browser side of "paste → Run analysis → result". These tests drive the real
// pipeline (lib/analysis/run-parts.ts + the real part and merge routes) with a mocked provider, and
// assert the things a user can observe: the pasted text is what gets analysed, the result is what the
// UI shows, and a failure (or a non-JSON answer) is an error rather than a silent or fake success.
// No test makes a real AI call or any network request.
import test from "node:test";
import assert from "node:assert/strict";

const PROVIDER_ENV = [
  "AI_PROVIDER_ORDER", "DOCUMENT_PROVIDER_ORDER", "ARIASETA_API_KEY", "ARIASETA_BASE_URL", "ARIASETA_MODEL",
  "GEMINI_API_KEY", "GEMINI_MODEL", "OPENROUTER_API_KEY", "OPENROUTER_MODEL", "GROQ_API_KEY", "GROQ_BASE_URL",
  "GROQ_MODEL", "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_BASE_URL", "CLOUDFLARE_MODEL",
  "LANGFLOW_API_KEY", "SENTRY_DSN", "NEXT_PUBLIC_SENTRY_DSN",
];
for (const key of PROVIDER_ENV) delete process.env[key];

const { analyzeInParts, sourceProblem } = await import("../lib/analysis/run-parts.ts");
const { documentParagraphs } = await import("../lib/analysis/chunk-plan.ts");
const { getDocumentProviderOrder, isProviderConfigured } = await import("../lib/ai/provider-order.ts");
const { geminiAnalysisSchema } = await import("../lib/analysis-schema.ts");
const { POST: mergeRoute } = await import("../app/api/analyze/merge/route.ts");
const { POST: partRoute } = await import("../app/api/analyze/part/route.ts");

/** The text a user pastes into the ingest textarea. */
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
const PARAGRAPHS = documentParagraphs(PASTED).length;
const SUMMARY = "Lomba esai lingkungan untuk mahasiswa aktif; esai dikirim paling lambat 30 Juli 2027.";

/** A well-behaved model: every finding quotes the text it was given. */
function modelAnswer(text) {
  const finding = (label, detail, sourceQuote) => ({ label, detail, sourceQuote });
  const none = finding("Not stated", "", "");
  const a = {
    overview: {
      subject: "Lomba Esai Lingkungan Mahasiswa 2027", category: "Competition", summary: SUMMARY, audience: "Mahasiswa aktif",
      organizer: finding("Penyelenggara", "Panitia Forum Hijau Kampus", "Panitia Forum Hijau Kampus membuka lomba esai"),
      location: none,
    },
    announcementType: finding("Jenis", "Lomba esai", "Pengumuman Lomba Esai Lingkungan Mahasiswa 2027"),
    keyFacts: [], importantDates: [], benefits: [], contacts: [], eligibility: [], requirements: [], teamRequirements: [],
    submissionSteps: [], costsAndFees: [], actionItems: [], warnings: [], nextSteps: [],
    unknowns: [{ label: "Jumlah pemenang", detail: "Dokumen tidak menyebutkan jumlah pemenang selain pemenang pertama." }],
    translation: { sourceLanguage: "id", needed: false, summary: "", keyPoints: [] },
  };
  for (const paragraph of documentParagraphs(text)) {
    if (paragraph.split(/\s+/).length < 6) continue;
    const date = paragraph.match(/\b\d{1,2} Juli 2027 pukul 23\.59 WIB/);
    if (date) a.importantDates.push({ label: "Batas akhir pengiriman esai", detail: date[0], originalWording: date[0], sourceQuote: paragraph, status: "stated", precision: "exact" });
    else if (/Rp [\d.]+/.test(paragraph)) a.benefits.push(finding("Hadiah pemenang pertama", paragraph, paragraph));
    else if (/mahasiswa aktif/.test(paragraph)) a.eligibility.push(finding("Syarat peserta", paragraph, paragraph));
    else if (/didiskualifikasi/.test(paragraph)) a.warnings.push(finding("Sanksi", paragraph, paragraph));
    else a.keyFacts.push(finding("Ketentuan", paragraph, paragraph));
    const email = paragraph.match(/[\w.+-]+@example\.org/);
    if (email) a.contacts.push({ type: "email", label: "Email panitia", value: email[0], sourceQuote: email[0] });
  }
  return geminiAnalysisSchema.parse(a);
}

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
/** What a hosting platform or proxy sends instead of the API's JSON. */
const htmlPage = (status) => new Response("<html><body><h1>Gateway</h1></body></html>", { status, headers: { "Content-Type": "text/html" } });
const okPart = (body) => json(200, { index: body.index, provider: "ariaseta", modelId: "qwen3.7-plus", durationMs: 1200, analysis: modelAnswer(body.text) });

/**
 * The browser side of one "Run analysis" click: part requests are answered by `part`, the merge goes to
 * the real merge route unless `merge` returns a response for that attempt. /api/analyze is counted and
 * must never be used, and nothing may reach the assistant/chat endpoint.
 */
function clickRunAnalysis({ part = (body) => okPart(body), merge } = {}) {
  const calls = { parts: [], merges: 0, single: 0, chat: 0 };
  const fetchImpl = async (url, init) => {
    if (url === "/api/analyze") { calls.single += 1; return json(500, { error: "The single-request route must not be used." }); }
    if (/assistant|chat/i.test(url)) { calls.chat += 1; return json(500, { error: "Document text must not reach the assistant." }); }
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
  return { calls, run: () => analyzeInParts({ source: PASTED, paragraphPages: [], fetchImpl }) };
}



// ---------------------------------------------------------------------------------------------
test("pasting text and clicking Run analysis sends the pasted text to the analysis pipeline", async () => {
  const { calls, run } = clickRunAnalysis();
  const merged = await run();
  assert.equal(calls.single, 0, "/api/analyze (the old single-request path) is not used");
  assert.equal(calls.chat, 0, "the pasted text is never sent to the assistant/chat endpoint");
  assert.equal(calls.parts.length, 1, "a short pasted text is one part");
  assert.equal(calls.merges, 1, "the merge step builds the brief");
  assert.equal(calls.parts[0].text.trim(), PASTED.trim(), "the part carries the pasted text verbatim");
  assert.equal(calls.parts[0].firstParagraph, 1);
  assert.equal(calls.parts[0].lastParagraph, PARAGRAPHS);
  assert.equal(calls.parts[0].consentToAI, true);
  assert.ok(merged?.analysis, "the result reaches the UI layer");
});

test("the pasted text produces a rendered brief: overview, evidence and coverage", async () => {
  const { run } = clickRunAnalysis();
  const merged = await run();
  const analysis = merged.analysis;
  assert.equal(analysis.overview.subject, "Lomba Esai Lingkungan Mahasiswa 2027");
  assert.equal(analysis.overview.summary, SUMMARY);
  assert.ok(analysis.evidence.length > 0, "the Evidence Ledger has quotes to show");
  assert.equal(analysis.coverage.mode, "single");
  assert.equal(analysis.coverage.totalParagraphs, PARAGRAPHS);
  assert.equal(analysis.coverage.analyzedParagraphs, PARAGRAPHS);
  assert.ok(analysis.importantDates.some((item) => /30 Juli 2027/.test(item.detail)), "the deadline is in the brief");
  assert.ok(analysis.evidence.every((anchor) => PASTED.includes(anchor.quote)), "every quote is in the pasted text");
});

test("the brief is built from the pasted text, not from a cached or demo result", async () => {
  const other = "Pengumuman Beasiswa Prestasi Akademik 2028\n\nBatas akhir pendaftaran adalah 15 Maret 2028 pukul 16.00 WIB melalui portal resmi universitas.\n\nPendaftar wajib melampirkan transkrip nilai terakhir dan surat rekomendasi pembimbing akademik.";
  const calls = [];
  const fetchImpl = async (url, init) => {
    if (url === "/api/analyze/part") { const body = JSON.parse(init.body); calls.push(body); return okPart(body); }
    if (url === "/api/analyze/merge") return mergeRoute(new Request("http://local/api/analyze/merge", { method: "POST", headers: init.headers, body: init.body }));
    throw new Error(`Unexpected request: ${url}`);
  };
  const merged = await analyzeInParts({ source: other, paragraphPages: [], fetchImpl });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].text, other.trim(), "exactly the text that was pasted is sent");
  assert.equal(merged.analysis.coverage.totalParagraphs, documentParagraphs(other).length);
  assert.ok(merged.analysis.evidence.length > 0, "quotes were mapped against the pasted text");
  assert.ok(merged.analysis.evidence.every((anchor) => other.includes(anchor.quote)), "every quote comes from the pasted text");
});

test("nothing is sent when the textarea is empty or over the limit", async () => {

// ---------------------------------------------------------------------------------------------
// Errors: a failure is shown as an error, never as a result.
test("a provider failure on every part is an error, not an empty result", async () => {
  const { calls, run } = clickRunAnalysis({
    part: (body) => json(503, { error: "Ariaseta is unavailable.", category: "provider_service_failure" }),
  });
  await assert.rejects(run(), /No part of the document could be analysed/);
  assert.equal(calls.merges, 0, "the merge is not attempted, so no partial brief is invented");
});

test("a non-JSON answer to a part is reported clearly and never treated as a result", async () => {
  const { run } = clickRunAnalysis({ part: () => htmlPage(200), merge: () => htmlPage(200) });
  await assert.rejects(run(), (error) => {
    assert.match(error.message, /non-JSON/);
    assert.doesNotMatch(error.message, /could not be analysed, so no result/, "the reason is the response, not a silent failure");
    return true;
  });
});

test("a non-JSON merge answer is an error even though every part succeeded", async () => {
  const { calls, run } = clickRunAnalysis({ merge: () => htmlPage(502) });
  await assert.rejects(run(), /HTTP 502|unavailable/);
  assert.equal(calls.parts.length, 1, "the part was analysed; only the merge failed");
});

test("a merge answer without an analysis is an error, never a blank success", async () => {
  const { run } = clickRunAnalysis({ merge: () => json(200, { provider: "ariaseta", modelId: "qwen3.7-plus" }) });
  await assert.rejects(run(), /Combining the document parts failed|did not include/);
});

test("the part route rejects an empty part and an over-long part instead of answering", async () => {
  const empty = await partRoute(new Request("http://local/api/analyze/part", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "   ", index: 1, total: 1, firstParagraph: 1, lastParagraph: 1, consentToAI: true }) }));
  assert.equal(empty.status, 400);
  const oversized = await partRoute(new Request("http://local/api/analyze/part", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "a".repeat(6_001), index: 1, total: 1, firstParagraph: 1, lastParagraph: 1, consentToAI: true }) }));
  assert.equal(oversized.status, 413);
  assert.equal((await oversized.json()).category, "request_too_large");
});

test("the part route does not analyse a pasted text without consent", async () => {
  const response = await partRoute(new Request("http://local/api/analyze/part", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: PASTED, index: 1, total: 1, firstParagraph: 1, lastParagraph: PARAGRAPHS, consentToAI: false }) }));
  assert.equal(response.status, 403);
  assert.equal((await response.json()).category, "consent_required");
});

// ---------------------------------------------------------------------------------------------
// The document provider is the one that can actually run, and never a chain.
test("document provider order: every configured provider of the order, unless DOCUMENT_PROVIDER_ORDER says otherwise", () => {
  assert.deepEqual(getDocumentProviderOrder({}), ["ariaseta"], "nothing configured: the documented default");
  assert.deepEqual(getDocumentProviderOrder({ AI_PROVIDER_ORDER: "gemini,groq" }), ["gemini"]);
  assert.deepEqual(getDocumentProviderOrder({ GEMINI_API_KEY: "k" }), ["gemini"], "Ariaseta not configured: pasted text goes to the configured provider");
  assert.deepEqual(getDocumentProviderOrder({ AI_PROVIDER_ORDER: "ariaseta,groq", GROQ_API_KEY: "k" }), ["groq"]);
  assert.deepEqual(getDocumentProviderOrder({ AI_PROVIDER_ORDER: "ariaseta,groq", ARIASETA_API_KEY: "k", GROQ_API_KEY: "k" }), ["ariaseta", "groq"], "both configured: the second is the fallback");
  assert.deepEqual(getDocumentProviderOrder({ GEMINI_API_KEY: "k", DOCUMENT_PROVIDER_ORDER: "groq, gemini", GROQ_API_KEY: "k" }), ["groq", "gemini"], "an explicit list is honoured as given");
  assert.deepEqual(getDocumentProviderOrder({ GEMINI_API_KEY: "k", GROQ_API_KEY: "k", DOCUMENT_PROVIDER_ORDER: "gemini" }), ["gemini", "groq"], "a listed provider is preferred; the other configured providers are its fallbacks");
  assert.deepEqual(getDocumentProviderOrder({ GEMINI_API_KEY: "k", GROQ_API_KEY: "k", DOCUMENT_PROVIDER_ORDER: "gemini", DOCUMENT_PROVIDER_FALLBACK: "off" }), ["gemini"], "DOCUMENT_PROVIDER_FALLBACK=off means no fallback");
});

test("a provider counts as configured only with the credentials its client needs", () => {
  assert.equal(isProviderConfigured("gemini", {}), false);
  assert.equal(isProviderConfigured("gemini", { GEMINI_API_KEY: "k" }), true);
  assert.equal(isProviderConfigured("cloudflare", { CLOUDFLARE_API_TOKEN: "k" }), false);
  assert.equal(isProviderConfigured("cloudflare", { CLOUDFLARE_API_TOKEN: "k", CLOUDFLARE_ACCOUNT_ID: "a" }), true);
  assert.equal(isProviderConfigured("ariaseta", { ARIASETA_API_KEY: "  " }), false);
});

  assert.match(sourceProblem("   ") ?? "", /Paste an announcement/);
  const tooLong = `x ${"a".repeat(120_000)}`;
  assert.match(sourceProblem(tooLong) ?? "", /character limit/);
  let requests = 0;
  const fetchImpl = async () => { requests += 1; return json(500, { error: "must not be called" }); };
  await assert.rejects(analyzeInParts({ source: "", paragraphPages: [], fetchImpl }), /Paste an announcement/);
  await assert.rejects(analyzeInParts({ source: tooLong, paragraphPages: [], fetchImpl }), /character limit/);
  assert.equal(requests, 0, "no request leaves the browser for invalid input");
});
