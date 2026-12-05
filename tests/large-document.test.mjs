// Phase 3.1: large documents. Chunking on paragraph boundaries, the parts runner (mocked fetch,
// mocked part analyses), merge + dedupe, conflicts, partial results, evidence integrity.
// The merge step runs the real /api/analyze/merge route; no provider is configured, so the
// summary step falls back to the first part's summary without any network call.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { documentParagraphs, planParts, partPrompt, PART_MAX_CHARS, PART_TARGET_CHARS, MAX_SOURCE_CHARS } from "../lib/analysis/chunk-plan.ts";
import { analyzeInParts, halve } from "../lib/analysis/run-parts.ts";
import { amounts, dayKey, mergePartAnalyses, missingTopics } from "../lib/analysis/merge-parts.ts";
import { geminiAnalysisSchema } from "../lib/analysis-schema.ts";

for (const key of ["ARIASETA_API_KEY", "GEMINI_API_KEY", "OPENROUTER_API_KEY", "GROQ_API_KEY", "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "LANGFLOW_API_KEY", "SENTRY_DSN", "NEXT_PUBLIC_SENTRY_DSN"]) delete process.env[key];
const { POST: mergeRoute } = await import("../app/api/analyze/merge/route.ts");

const LONG = readFileSync(new URL("./fixtures/documents/panduan-hibah-talenta-digital-27k.txt", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const norm = (text) => text.replace(/\s+/g, " ").trim();

// ---------------------------------------------------------------------------------------------
// A deterministic stand-in for a provider: extracts findings from the text it is given, quoting
// verbatim excerpts, like a well-behaved model would.
const sentencesOf = (text) => text.split(/(?<=[.!?])\s+(?=[A-Z0-9])/).map((s) => s.trim()).filter(Boolean);
const quoteOf = (sentence) => {
  const words = sentence.split(/\s+/);
  const quote = words.slice(0, Math.min(words.length, 14)).join(" ");
  return words.length >= 6 && quote.length >= 25 ? quote : ""; // the mapper needs at least ~20 characters to anchor a partial quote
};
const finding = (label, detail, sourceQuote) => ({ label, detail, sourceQuote });
function fakeAnalysis(text, { fabricate = false } = {}) {
  const empty = finding("Not stated", "", "");
  const a = {
    overview: { subject: "Program Hibah Talenta Digital Nusantara 2027", category: "Grant", summary: "Panduan hibah untuk tim mahasiswa.", audience: "Mahasiswa", organizer: empty, location: empty },
    announcementType: empty, keyFacts: [], importantDates: [], benefits: [], contacts: [], eligibility: [], requirements: [],
    teamRequirements: [], submissionSteps: [], costsAndFees: [], actionItems: [], warnings: [], unknowns: [], nextSteps: [],
    translation: { sourceLanguage: "id", needed: false, summary: "", keyPoints: [] },
  };
  for (const paragraph of documentParagraphs(text)) {
    for (const sentence of sentencesOf(paragraph)) {
      const quote = quoteOf(sentence);
      if (!quote) continue;
      const date = sentence.match(/\b\d{1,2} (Januari|Februari|Maret|April|Mei|Juni|Juli|Agustus|September|Oktober|November|Desember) 20\d\d\b/);
      if (date && /batas akhir|paling lambat/i.test(sentence) && /proposal/i.test(sentence)) {
        a.importantDates.push({ label: "Batas akhir proposal", detail: date[0], originalWording: date[0], sourceQuote: sentence.split(/\s+/).slice(0, 20).join(" "), status: "stated", precision: "exact" });
      } else if (/Rp \d/.test(sentence) && /paling banyak|maksimal|hingga/i.test(sentence)) {
        const amount = sentence.match(/Rp [\d.]+\d/)[0];
        const additional = /tambahan/i.test(sentence);
        (additional ? a.benefits : a.costsAndFees).push(finding(additional ? "Tambahan dana hibah" : "Dana hibah paling banyak", `${additional ? "Tambahan dana hingga" : "Dana hibah paling banyak"} ${amount}`, sentence.split(/\s+/).slice(0, 20).join(" ")));
      } else if (/mahasiswa aktif|terdaftar/i.test(sentence)) a.eligibility.push(finding("Syarat peserta", sentence, quote));
      else if (/(unggah|lampirkan|dokumen)/i.test(sentence)) a.requirements.push(finding("Dokumen", sentence, quote));
      else if (/(melalui portal|dikirim|kirim)/i.test(sentence)) a.submissionSteps.push(finding("Pengiriman", sentence, quote));
      else if (/(didiskualifikasi|sanksi|dikembalikan)/i.test(sentence)) a.warnings.push(finding("Sanksi", sentence, quote));
      else if (a.keyFacts.length < 8) a.keyFacts.push(finding("Fakta", sentence, quote));
    }
    const email = paragraph.match(/[\w.+-]+@example\.org/);
    if (email) a.contacts.push({ type: "email", label: "Email", value: email[0], sourceQuote: email[0] });
  }
  // A fabricated quote must never reach the brief.
  if (fabricate) a.keyFacts.push(finding("Invented", "Peserta mendapat laptop gratis", "Setiap peserta mendapat laptop gratis dari panitia pusat"));
  return geminiAnalysisSchema.parse(a);
}

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
/** Mock browser fetch: parts are analysed by `partHandler`, the merge goes to the real route. */
function mockFetch(partHandler) {
  const calls = { parts: [], merge: 0 };
  const fetchImpl = async (url, init) => {
    if (url === "/api/analyze/merge") {
      calls.merge += 1;
      return mergeRoute(new Request("http://local/api/analyze/merge", { method: "POST", headers: init.headers, body: init.body }));
    }
    const body = JSON.parse(init.body);
    calls.parts.push(body);
    return partHandler(body, calls.parts.filter((p) => p.index === body.index && p.firstParagraph === body.firstParagraph).length);
  };
  return { calls, fetchImpl };
}
const okPart = (body, fabricate = false) => json(200, { index: body.index, provider: "ariaseta", modelId: "qwen3.7-plus", analysis: fakeAnalysis(body.text, { fabricate }) });

// ---------------------------------------------------------------------------------------------
test("chunking the 27,526-character document: whole paragraphs, nothing dropped, nothing truncated", () => {
  assert.equal(LONG.length, 27_526);
  const paragraphs = documentParagraphs(LONG);
  assert.equal(paragraphs.length, 161);
  const parts = planParts(LONG);
  assert.ok(parts.length >= 8 && parts.length <= 14, `${parts.length} parts`);
  let expected = 1;
  for (const part of parts) {
    assert.equal(part.firstParagraph, expected, "parts are contiguous");
    assert.ok(part.lastParagraph >= part.firstParagraph);
    assert.ok(part.text.length <= PART_MAX_CHARS);
    // Each part is exactly its paragraphs, unchanged.
    assert.deepEqual(documentParagraphs(part.text), paragraphs.slice(part.firstParagraph - 1, part.lastParagraph));
    expected = part.lastParagraph + 1;
  }
  assert.equal(expected, 162, "every paragraph is in a part");
  assert.equal(norm(parts.map((p) => p.text).join(" ")), norm(LONG), "no text lost");
  assert.ok(LONG.endsWith("Kode arsip dokumen: LPTDN-PDM-2027-1027384950") || LONG.trimEnd().endsWith("LPTDN-PDM-2027-1027384950"));
  assert.match(parts.at(-1).text, /LPTDN-PDM-2027-1027384950/, "the last sentence reaches the last part");
});

test("a document near the 120,000-character UI limit is fully covered, with every part under the provider-safe size", () => {
  const paragraphs = documentParagraphs(LONG);
  const out = [];
  let i = 0;
  while (out.join("\n\n").length < MAX_SOURCE_CHARS - 400) out.push(`${paragraphs[i % paragraphs.length]} [${i++}]`);
  const doc = out.join("\n\n");
  assert.ok(doc.length > 119_000 && doc.length <= MAX_SOURCE_CHARS, `${doc.length}`);
  const parts = planParts(doc);
  assert.equal(parts.at(-1).lastParagraph, out.length);
  assert.ok(parts.every((p) => p.text.length <= PART_MAX_CHARS));
  assert.equal(norm(parts.map((p) => p.text).join(" ")), norm(doc));
});

test("an over-long paragraph is split at sentence boundaries and keeps its paragraph number", () => {
  const long = Array.from({ length: 120 }, (_, n) => `Kalimat nomor ${n} menjelaskan ketentuan hibah secara rinci.`).join(" ");
  const doc = `Judul\n\n${long}\n\nPenutup`;
  const parts = planParts(doc);
  const middle = parts.filter((p) => p.firstParagraph === 2);
  assert.ok(middle.length >= 2, "split into pieces");
  assert.ok(middle.every((p) => p.lastParagraph === 2 && p.text.length <= PART_TARGET_CHARS));
  assert.ok(middle.every((p) => /\.$/.test(p.text)), "pieces end at a sentence boundary");
  assert.equal(norm(middle.map((p) => p.text).join(" ")), norm(long));
  // A part that is halved after a failure keeps the original paragraph numbers.
  const pieces = halve({ index: 3, firstParagraph: 40, lastParagraph: 49, text: documentParagraphs(LONG).slice(39, 49).join("\n\n") });
  assert.ok(pieces.length >= 2);
  assert.deepEqual([pieces[0].firstParagraph, pieces.at(-1).lastParagraph], [40, 49]);
  assert.ok(pieces.every((piece, n) => piece.index === 3 && (n === 0 || piece.firstParagraph === pieces[n - 1].lastParagraph + 1)), "contiguous, same part index");
});

test("the part prompt carries scope instructions but the provider never gets the whole document", () => {
  const parts = planParts(LONG);
  const prompt = partPrompt(parts[1], parts.length);
  assert.match(prompt, /^\[This is part 2 of \d+ of one document \(paragraphs \d+-\d+\)/);
  assert.ok(prompt.length < LONG.length / 4);
  assert.equal(partPrompt({ ...parts[0] }, 1), parts[0].text, "single-part requests carry no header");
});

test("merge: duplicates across parts are removed; conditional add-on is not a conflict", () => {
  const p1 = fakeAnalysis("Dana hibah diberikan paling banyak Rp 50.000.000 per tim untuk masa pelaksanaan enam bulan.", { fabricate: true });
  const p2 = fakeAnalysis("Dana hibah diberikan paling banyak Rp 50.000.000 per tim untuk masa pelaksanaan enam bulan.", { fabricate: true });
  const { merged, overCap } = mergePartAnalyses([{ index: 2, firstParagraph: 2, lastParagraph: 2, analysis: p2 }, { index: 1, firstParagraph: 1, lastParagraph: 1, analysis: p1 }]);
  assert.equal(merged.costsAndFees.length, 1);
  assert.equal(merged.keyFacts.filter((f) => f.label === "Invented").length, 1);
  assert.equal(overCap, 0);
  assert.deepEqual([merged.unknowns, merged.nextSteps], [[], []]);
  assert.deepEqual(amounts("paling banyak Rp 50.000.000 per tim"), ["rp 50000000"]);
  assert.equal(dayKey("14 Agustus 2027"), dayKey("tanggal 14 agustus 2027 pukul 23.59"));
  assert.notEqual(dayKey("13 Agustus 2027"), dayKey("14 Agustus 2027"));
});

test("missing information is reported per topic, not invented", () => {
  const empty = fakeAnalysis("Pengumuman singkat tanpa rincian lain untuk semua warga.");
  const labels = missingTopics(empty).map((t) => t.label);
  for (const label of ["Dates and deadlines", "Eligibility", "Required documents", "Submission procedure", "Funding and fees", "Contacts"]) assert.ok(labels.includes(label), label);
  const full = fakeAnalysis(LONG);
  assert.equal(missingTopics(full).some((t) => t.label === "Contacts"), false);
});

test("end to end (mocked providers): the 27,526-character document completes with full coverage, conflicts and valid citations", async () => {
  const progress = [];
  const { calls, fetchImpl } = mockFetch((body) => okPart(body));
  const result = await analyzeInParts({ source: LONG, paragraphPages: [], fetchImpl, onProgress: (p) => progress.push(p.stage) });
  const analysis = result.analysis;
  assert.equal(calls.merge, 1);
  assert.ok(calls.parts.every((p) => p.text.length <= PART_MAX_CHARS), "no request carries the whole document");
  assert.ok(progress.includes("analyzing") && progress.at(-1) === "merging");

  assert.equal(analysis.coverage.mode, "parts");
  assert.equal(analysis.coverage.totalParagraphs, 161);
  assert.equal(analysis.coverage.analyzedParagraphs, 161);
  assert.deepEqual(analysis.coverage.failedParts, []);
  assert.equal(analysis.quality.status === "partial", false, "complete, not partial");
  assert.equal(result.fallbackFrom, undefined);

  // Sections populated from the document.
  for (const key of ["importantDates", "costsAndFees", "benefits", "eligibility", "requirements", "contacts", "warnings", "keyFacts"]) {
    assert.ok(analysis[key].length > 0, `${key} populated`);
  }
  // Evidence integrity: the fabricated quote is gone; every anchor quotes the document verbatim.
  assert.equal(JSON.stringify(analysis).includes("laptop gratis"), false);
  const paragraphs = documentParagraphs(LONG);
  for (const anchor of analysis.evidence) {
    assert.ok(norm(LONG).includes(norm(anchor.quote)), `anchor ${anchor.id} is verbatim`);
    assert.ok(anchor.paragraph >= 1 && anchor.paragraph <= paragraphs.length);
    assert.ok(norm(paragraphs[anchor.paragraph - 1]).includes(norm(anchor.quote).slice(0, 30)), `anchor ${anchor.id} points at the right paragraph`);
    assert.equal(anchor.page ?? null, null, "no invented page numbers when the source has none");
  }
  const anchorIds = new Set(analysis.evidence.map((a) => a.id));
  for (const key of ["keyFacts", "importantDates", "costsAndFees", "eligibility", "requirements", "warnings"]) {
    for (const item of analysis[key]) if (item.evidenceId) assert.ok(anchorIds.has(item.evidenceId), `${item.id} cites an existing anchor`);
  }

  // Conflicts: both the deadline and the funding maximum, each side with its own citation.
  const topics = Object.fromEntries(analysis.conflicts.map((c) => [c.topic, c]));
  const deadline = topics["Deadline: proposal"];
  assert.ok(deadline, "deadline conflict detected");
  assert.deepEqual(deadline.items.map((i) => i.detail).sort(), ["13 Agustus 2027", "14 Agustus 2027"]);
  assert.equal(new Set(deadline.items.map((i) => i.evidenceId)).size, 2);
  const funding = topics["Maximum funding"];
  assert.ok(funding, "funding conflict detected");
  assert.ok(funding.items.some((i) => /50\.000\.000/.test(i.detail)) && funding.items.some((i) => /55\.000\.000/.test(i.detail)));
  assert.equal(funding.items.some((i) => /10\.000\.000/.test(i.detail)), false, "the conditional add-on is not a conflict");
  // Conflicting findings are kept, but marked for verification.
  const conflictIds = new Set(analysis.conflicts.flatMap((c) => c.items.map((i) => i.findingId)));
  for (const item of [...analysis.importantDates, ...analysis.costsAndFees]) if (conflictIds.has(item.id)) assert.equal(item.status, "needs-verification");
  assert.ok(analysis.benefits.some((b) => /10\.000\.000/.test(b.detail)), "conditional add-on preserved as a benefit");
});

test("HTTP 413 on a part: it is split in half, never resent unchanged", async () => {
  const { calls, fetchImpl } = mockFetch((body, attempt) => (body.index === 2 && body.text.length > 1_600 ? json(413, { error: "Too large", category: "request_too_large" }) : okPart(body)));
  const progress = [];
  const result = await analyzeInParts({ source: LONG, paragraphPages: [], fetchImpl, onProgress: (p) => progress.push(p.stage) });
  const part2 = calls.parts.filter((p) => p.index === 2);
  assert.ok(part2.length >= 3, "original + two halves");
  assert.equal(new Set(part2.map((p) => p.text)).size, part2.length, "no identical resend");
  assert.ok(progress.includes("retrying"));
  assert.equal(result.analysis.coverage.analyzedParagraphs, 161);
});

test("a transient failure that persists after the retry gives a partial result naming the missing paragraphs", async () => {
  const { fetchImpl } = mockFetch((body) => (body.firstParagraph <= 25 && body.lastParagraph >= 20 ? json(503, { error: "The AI provider is temporarily unavailable.", category: "provider_service_failure" }) : okPart(body)));
  const result = await analyzeInParts({ source: LONG, paragraphPages: [], fetchImpl });
  const analysis = result.analysis;
  assert.equal(analysis.quality.status, "partial");
  assert.ok(analysis.coverage.failedParts.length >= 1);
  assert.ok(analysis.coverage.analyzedParagraphs < 161 && analysis.coverage.analyzedParagraphs > 120);
  assert.ok(analysis.coverage.failedParts.every((p) => p.reason && p.firstParagraph >= 1));
  // What was analysed is still shown with valid citations.
  assert.ok(analysis.evidence.length > 20);
});

test("authentication failures are not retried; if every part fails, no result is produced", async () => {
  const { calls, fetchImpl } = mockFetch(() => json(401, { error: "The AI provider rejected the server credentials.", category: "authentication_or_permission" }));
  await assert.rejects(analyzeInParts({ source: LONG, paragraphPages: [], fetchImpl }), /No part of the document could be analysed/);
  assert.equal(calls.parts.length, planParts(LONG).length, "one request per part, no retries");
  assert.equal(calls.merge, 0);
});

test("the merge route rejects tampered part results and fabricated paragraph numbers", async () => {
  const post = (body) => mergeRoute(new Request("http://local/api/analyze/merge", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ consentToAI: true, source: LONG, ...body }) }));
  const bad = await post({ parts: [{ index: 1, firstParagraph: 1, lastParagraph: 999, ok: true, provider: "ariaseta", analysis: fakeAnalysis("x") }] });
  assert.equal(bad.status, 400);
  const invalid = await post({ parts: [{ index: 1, firstParagraph: 1, lastParagraph: 161, ok: true, provider: "ariaseta", analysis: { overview: "nope" } }] });
  assert.equal(invalid.status, 503, "an invalid part result counts as failed, and with no valid part there is no result");
  const noConsent = await mergeRoute(new Request("http://local/api/analyze/merge", { method: "POST", body: JSON.stringify({ source: LONG, parts: [] }) }));
  assert.ok([400, 403].includes(noConsent.status), "no analysis without consent");
});

test("a fabricated quote from a provider is dropped and reported, never shown as evidence", async () => {
  const { fetchImpl } = mockFetch((body) => okPart(body, body.index === 1));
  const { analysis } = await analyzeInParts({ source: LONG, paragraphPages: [], fetchImpl });
  assert.equal(JSON.stringify(analysis).includes("laptop gratis"), false);
  assert.equal(analysis.quality.status, "partial");
  assert.ok(analysis.quality.omittedFindings >= 1);
});

test("conflicts: a schedule listing several dates is not compared as a deadline (live-run regression)", async () => {
  const { detectConflicts, dayKeys } = await import("../lib/analysis/merge-parts.ts");
  assert.deepEqual(dayKeys("Dibuka 1 Juni 2027. Batas akhir proposal 14 Agustus 2027."), ["2027-06-01", "2027-08-14"]);
  const item = (id, label, detail, evidenceId, status = "supported") => ({ id, label, detail, evidenceId, status, kind: "fact" });
  const analysis = {
    importantDates: [
      item("D1", "Proposal submission deadline", "14 Agustus 2027 pukul 23.59 WIB", "E62"),
      item("D2", "Batas akhir proposal", "paling lambat 13 Agustus 2027 pukul 23.59 WIB", "E69"),
    ],
    keyFacts: [item("K1", "Program schedule", "Pendaftaran dibuka pada 1 Juni 2027. Batas akhir pengajuan proposal adalah 14 Agustus 2027 pukul 23.59 WIB.", "E09")],
    costsAndFees: [], benefits: [],
  };
  const conflicts = detectConflicts(analysis);
  assert.equal(conflicts.length, 1);
  assert.deepEqual(conflicts[0].items.map((i) => i.evidenceId).sort(), ["E62", "E69"]);
  assert.equal(analysis.keyFacts[0].status, "supported", "the schedule fact is untouched");
  assert.ok(analysis.importantDates.every((d) => d.status === "needs-verification"));
});
