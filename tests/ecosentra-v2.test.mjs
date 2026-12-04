/**
 * Phase 3.2 Step 2A regression tests (API level, deterministic, no provider calls).
 *
 * Fixture: tests/fixtures/ecosentra-v2.docx, a fictional ("SIMULASI") announcement. The recorded model
 * answers in tests/fixtures/ecosentra-v2/recorded/ are the ones that produced the diagnosed errors in
 * docs/diagnostics (Phase 3.2 Step 1); they are replayed through the real merge and evidence code.
 * Fixture names, dates and amounts appear only here, never in production code.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import mammoth from "mammoth";
import documents from "mammoth/lib/documents.js";
import { docxUnits, unitsFromDocument } from "../lib/documents/docx-text.ts";
import { parseRow, isTableRow, rowValues } from "../lib/documents/table-units.ts";
import { planParts, documentParagraphs, isHeadingLike, PART_TARGET_CHARS } from "../lib/analysis/chunk-plan.ts";
import { halve } from "../lib/analysis/run-parts.ts";
import { mergePartAnalyses, detectConflicts } from "../lib/analysis/merge-parts.ts";
import { mapGeminiAnalysis } from "../lib/map-gemini-analysis.ts";
import { buildSourceIndex, locateQuote, matchKey } from "../lib/evidence/quote-locator.ts";
import { evaluateClaim } from "../lib/evidence/claim-checks.ts";
import { splitSentences } from "../lib/sentence-segmenter.ts";
import { geminiAnalysisSchema } from "../lib/analysis-schema.ts";

const FIXTURE = new URL("./fixtures/ecosentra-v2.docx", import.meta.url);
const bytes = readFileSync(FIXTURE);
const { paragraphs, units } = await docxUnits(bytes);
const source = paragraphs.join("\n\n");
const index = buildSourceIndex(source);
const unitWith = (pattern) => paragraphs.find((paragraph) => pattern.test(paragraph));
const recorded = (run) => JSON.parse(readFileSync(new URL(`./fixtures/ecosentra-v2/recorded/${run}.json`, import.meta.url), "utf8"));

/** Replays one recorded run: merge → evidence mapping, exactly as /api/analyze/merge does (minus the summary call). */
function replay(run) {
  const parts = recorded(run).attempts.filter((attempt) => attempt.analysis)
    .map((attempt, position) => ({ index: position + 1, firstParagraph: 1, lastParagraph: 1, analysis: geminiAnalysisSchema.parse(attempt.analysis) }));
  const { merged } = mergePartAnalyses(parts);
  return mapGeminiAnalysis(source, paragraphs.map(() => null), merged, "ariaseta");
}
const run1 = replay("run1");
const run2 = replay("run2");
/** Recorded after the Step 2A changes (live API run, row units in the prompt). */
const run3 = replay("run3-step2a");
const anchor = (brief, item) => brief.evidence.find((entry) => entry.id === item.evidenceId);

const empty = {
  overview: {
    subject: "S", category: "C", summary: "S", audience: "A",
    organizer: { label: "Organizer", detail: "Not stated in the source.", sourceQuote: "" },
    location: { label: "Location", detail: "Not stated in the source.", sourceQuote: "" },
  },
  announcementType: { label: "Type", detail: "Notice", sourceQuote: "" },
  keyFacts: [], importantDates: [], eligibility: [], requirements: [], costsAndFees: [], actionItems: [],
  warnings: [], unknowns: [], nextSteps: [], benefits: [], contacts: [],
  translation: { sourceLanguage: "Indonesian", needed: false, summary: "", keyPoints: [] },
};
const mapOne = (list, item) => {
  const brief = mapGeminiAnalysis(source, paragraphs.map(() => null), geminiAnalysisSchema.parse({ ...empty, [list]: [item] }));
  return { brief, item: brief[list].find((entry) => entry.label === item.label) };
};

// ---------------------------------------------------------------------------------------------
// Fixture identity

test("fixture is the exact document used in the Phase 3.2 diagnosis", () => {
  assert.equal(bytes.length, 28_207);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), "5f76608043bccba63382043700d2bf92b88dab07718258709291ffe344e05a19");
});

// ---------------------------------------------------------------------------------------------
// 1. Table row context

test("extraction: the 20 Juni schedule row is one unit with its activity, date, time, caption and column labels", () => {
  const row = unitWith(/20 Juni 2027/);
  assert.equal(row, "[Tabel 5. Jadwal Kegiatan EAC 2027] No: 4 | Kegiatan: Batas pengumpulan proposal teknis | Tanggal: Minggu, 20 Juni 2027 | Waktu (WITA): 23.59");
  assert.deepEqual(parseRow(row).cells.map((cell) => [cell.label, cell.value]), [
    ["No", "4"], ["Kegiatan", "Batas pengumpulan proposal teknis"], ["Tanggal", "Minggu, 20 Juni 2027"], ["Waktu (WITA)", "23.59"],
  ]);
});

test("extraction: key-value table (no header row), prize row, scoring-weight row and the fee rule keep label and value", () => {
  // Ikhtisar is a two-column key-value table: its first row is data, not a header.
  assert.equal(unitWith(/^\[Tabel 1\. Ikhtisar Kompetisi\] Grand Final \|/),
    "[Tabel 1. Ikhtisar Kompetisi] Grand Final | 15–17 September 2027, Balai Konvensi Samudra Lestari, Jl. Pesisir Lontara Raya No. 120, Kota Makassar, Sulawesi Selatan");
  assert.ok(unitWith(/^\[Tabel 1\. Ikhtisar Kompetisi\] Tema \|/), "the key-value table's first row is kept as data");
  assert.equal(unitWith(/Penghargaan: Juara 2 \|/), "[Tabel 11. Hadiah per Divisi] Penghargaan: Juara 2 | Divisi Mahasiswa: Rp15.000.000 | Divisi Pelajar: Rp8.000.000");
  assert.equal(unitWith(/Kinerja model dan evaluasi \|/), "[Tabel 9. Kriteria Penilaian Tahap 2 per Divisi] Kriteria: Kinerja model dan evaluasi | Mahasiswa: 25% | Pelajar: 20%");
  const fee = unitWith(/Rp100\.000 per tim/);
  assert.ok(fee && !isTableRow(fee), "the registration fee rule is a body paragraph");
  assert.match(fee, /Pendaftaran Divisi Pelajar tidak dipungut biaya/);
});

test("extraction: body paragraphs are unchanged; header rows are not repeated as their own units", async () => {
  const raw = (await mammoth.extractRawText({ buffer: bytes })).value.split(/\n\s*\n/).map((item) => item.trim()).filter(Boolean);
  const rawSet = new Set(raw);
  const body = paragraphs.filter((paragraph, i) => units[i].kind === "paragraph");
  assert.equal(body.filter((paragraph) => !rawSet.has(paragraph)).length, 0, "every body paragraph is the old extraction's text");
  assert.equal(units.filter((unit) => unit.kind === "row").length, 71); // 82 rows - 11 header rows; the 1-column banner box is text
  assert.equal(paragraphs.length, 199);
  assert.ok(!paragraphs.some((paragraph) => /^\[Tabel 5[^\]]*\] No \| Kegiatan \| Tanggal/.test(paragraph)), "no header-only unit");
});

const { Document, Paragraph, Run, Text, Table, TableRow, TableCell } = documents;
const p = (text, bold = false) => Paragraph([Run([Text(text)], { isBold: bold })]);
const cell = (text, options, bold) => TableCell([p(text, bold)], options);

test("extraction: header rows, key-value tables and merged cells (synthetic document)", () => {
  const doc = Document([
    p("Tabel 1. Jadwal"),
    Table([
      TableRow([cell("Kegiatan", {}, true), cell("Tanggal", {}, true), cell("Jam", {}, true)], { isHeader: true }),
      TableRow([cell("Pendaftaran", { rowSpan: 2 }), cell("1 Mei", {}), cell("09.00", {})]),
      TableRow([cell("2 Mei", {}), cell("10.00", {})]),
      TableRow([cell("Penutupan", {}), cell("3 Mei, pukul 12.00", { colSpan: 2 })]),
    ]),
    p("Kontak"),
    Table([
      TableRow([cell("Surel", {}), cell("a@example.org", {})], { isHeader: true }),
      TableRow([cell("Telepon", {}), cell("+62 800", {})]),
    ]),
  ]);
  assert.deepEqual(unitsFromDocument(doc).paragraphs, [
    "Tabel 1. Jadwal",
    "[Tabel 1. Jadwal] Kegiatan: Pendaftaran | Tanggal: 1 Mei | Jam: 09.00",
    "[Tabel 1. Jadwal] Kegiatan: Pendaftaran | Tanggal: 2 Mei | Jam: 10.00", // vertically merged cell repeated
    "[Tabel 1. Jadwal] Kegiatan: Penutupan | Tanggal / Jam: 3 Mei, pukul 12.00", // horizontally merged cell
    "Kontak",
    "Surel | a@example.org", // key-value table: a header flag on a non-bold first row of 2 columns is ignored
    "Telepon | +62 800",
  ]);
});

// ---------------------------------------------------------------------------------------------
// 2. Chunk boundaries

const parts = planParts(source);

test("chunking: parts cover every unit exactly once, in order, and each part reports its unit range", () => {
  let next = 1;
  for (const part of parts) {
    assert.equal(part.firstParagraph, next, `part ${part.index} starts where the previous ended`);
    assert.equal(part.text, paragraphs.slice(part.firstParagraph - 1, part.lastParagraph).join("\n\n"), `part ${part.index} is exactly units ${part.firstParagraph}-${part.lastParagraph}`);
    next = part.lastParagraph + 1;
  }
  assert.equal(next, paragraphs.length + 1);
});

test("chunking: no boundary inside a table row; tables that fit in a part are not split; no part ends with a heading", () => {
  const tables = new Map();
  units.forEach((unit, i) => { if (unit.kind === "row") tables.set(unit.table, [...(tables.get(unit.table) ?? []), i + 1]); });
  const partOf = (unitNumber) => parts.find((part) => unitNumber >= part.firstParagraph && unitNumber <= part.lastParagraph).index;
  for (const [table, rows] of tables) {
    const size = rows.reduce((sum, n) => sum + paragraphs[n - 1].length + 2, 0);
    if (size <= PART_TARGET_CHARS) assert.equal(new Set(rows.map(partOf)).size, 1, `table ${table} (${size} chars) is in one part`);
  }
  for (const part of parts.slice(0, -1)) {
    const last = paragraphs[part.lastParagraph - 1];
    assert.ok(!isHeadingLike(last), `part ${part.index} ends with heading "${last}"`);
  }
});

test("chunking: a table split across parts (and across halves on retry) repeats its caption and column labels", () => {
  const header = Array.from({ length: 60 }, (_, i) => `[Tabel 9. Besar] Kegiatan: Kegiatan nomor ${i + 1} dengan uraian yang cukup panjang | Tanggal: ${i + 1} Mei 2027`);
  const doc = ["Tabel 9. Besar", ...header, "Paragraf penutup."].join("\n\n");
  const planned = planParts(doc, 1_500);
  assert.ok(planned.length > 2);
  for (const part of planned.slice(1)) {
    const first = part.text.split(/\n\s*\n/)[0];
    if (isTableRow(first)) assert.match(first, /^\[Tabel 9\. Besar\] Kegiatan: .* \| Tanggal: /);
  }
  // Every part starts at a unit boundary: no row is cut.
  for (const part of planned) assert.ok(part.text.split(/\n\s*\n/).every((unit) => doc.includes(unit)));
  for (const halfPart of halve(planned[1])) assert.match(halfPart.text.split(/\n\s*\n/)[0], /^\[Tabel 9\. Besar\]/);
  // The caption heading is never left alone at the end of a part.
  assert.ok(planned.every((part, i) => i === planned.length - 1 || !isHeadingLike(part.text.split(/\n\s*\n/).at(-1))));
});

// ---------------------------------------------------------------------------------------------
// 3. Evidence verification

test("matching normalizes whitespace (incl. NBSP), quotes, dashes and ×/x, and accepts a quote across one row's cells", () => {
  assert.ok(locateQuote(index, "Komponen tanpa lisensi yang jelas atau yang melarang penggunaan dalam kompetisi wajib dihapus paling lambat 3 × 24 jam"));
  assert.ok(locateQuote(index, "Pengecualian: tim peserta Program Inkubasi dapat terus menggunakannya"));
  assert.ok(locateQuote(index, "Grand Final 15-17 September 2027, Balai Konvensi Samudra Lestari,"));
  // Recorded quote that joined the cells of one row with line breaks (run 2).
  const span = locateQuote(index, "Batas pengumpulan proposal teknis\nMinggu, 20 Juni 2027\n23.59");
  assert.equal(span.quote, unitWith(/20 Juni 2027/));
  assert.deepEqual(span.cells, [1, 2, 3]);
  // A quote joining two different rows is rejected.
  assert.equal(locateQuote(index, "Batas pengumpulan proposal teknis Minggu, 20 Juni 2027 23.59 5 Penjurian Tahap 1"), undefined);
});

test("a number, list marker or yes/no word alone cannot be evidence; an answer cites its question", () => {
  // General rule (any document): fewer than 6 letters/digits, or one word without a digit.
  for (const quote of ["5.", "Tidak.", "Ya.", "23.59", "No"]) assert.equal(locateQuote(index, quote), undefined, quote);
  const { item } = mapOne("keyFacts", { label: "Jawaban", detail: "Tidak.", sourceQuote: "Tidak." });
  assert.equal(item, undefined, "a finding citing only 'Tidak.' is not kept as verified");
  // Recorded run 2 quote: the anchor is the whole answer, with the FAQ question as context.
  const answer = locateQuote(index, "Tidak. Solusi perangkat lunak saja diperkenankan pada seluruh track. Tim dengan perangkat keras");
  assert.match(answer.quote, /^Tidak\. Solusi perangkat lunak saja diperkenankan pada seluruh track\. Tim dengan perangkat keras/);
  assert.match(answer.context.quote, /\?$/);
  // "5." is no longer a sentence of its own.
  assert.deepEqual(splitSentences("5. Apakah tim boleh menggunakan perangkat keras?"), ["5. Apakah tim boleh menggunakan perangkat keras?"]);
  assert.deepEqual(splitSentences("Sdri. Nurul Aini — +62 800"), ["Sdri. Nurul Aini — +62 800"]);
});

test("Dataset Pendamping deletion with '3 x 24 jam' is not verified (general rule: numbers and named terms must be in the cited text)", () => {
  // Citing the dataset rule (30 days): the claimed duration is not in the evidence → unsupported.
  const dataset = mapOne("warnings", { label: "Penghapusan dataset", detail: "Dataset Pendamping wajib dihapus paling lambat 3 x 24 jam.", sourceQuote: "Dataset Pendamping hanya untuk keperluan Kompetisi, tidak boleh didistribusikan ulang, dan wajib dihapus paling lambat 30 hari" }).item;
  assert.equal(dataset.support, "unsupported");
  assert.ok(dataset.supportIssues.includes("number-not-in-evidence"));
  assert.equal(dataset.status, "needs-verification");
  // Citing the licence rule (3 x 24 jam): the dataset is not what that sentence is about → not verified.
  const licence = mapOne("warnings", { label: "Penghapusan dataset", detail: "Dataset Pendamping wajib dihapus paling lambat 3 x 24 jam.", sourceQuote: "Komponen tanpa lisensi yang jelas atau yang melarang penggunaan dalam kompetisi wajib dihapus paling lambat 3 x 24 jam" }).item;
  assert.notEqual(licence.support, "verified");
  assert.ok(licence.supportIssues.includes("named-term-not-in-evidence"));
  // The correct statements stay verified.
  assert.equal(mapOne("warnings", { label: "Penghapusan dataset", detail: "Dataset Pendamping wajib dihapus paling lambat 30 hari setelah hari terakhir Grand Final.", sourceQuote: "wajib dihapus paling lambat 30 hari setelah hari terakhir Grand Final" }).item.support, "verified");
});

test("drone: a drone-only quote for a list of prohibited items is partially supported; a statement assembled from two sentences is not verified", () => {
  // General rule: each listed item needs its own support.
  const list = mapOne("warnings", { label: "Barang terlarang", detail: "Dilarang di area pameran: drone, bahan kimia berbahaya, gas bertekanan, dan baterai litium di atas 100 Wh.", sourceQuote: "Drone tidak boleh diterbangkan di dalam ruangan." }).item;
  assert.equal(list.support, "partial");
  assert.ok(list.supportIssues.includes("item-not-in-evidence"));
  // General rule: one statement must come from one sentence ("Drone" from one, "dilarang di area pameran" from another).
  const combined = mapOne("warnings", { label: "Larangan drone", detail: "Drone dilarang di area pameran.", sourceQuote: "Drone tidak boleh diterbangkan di dalam ruangan. Sampel cairan paling banyak" }).item;
  assert.notEqual(combined.support, "verified");
  assert.ok(combined.supportIssues.includes("statements-combined"));
  // The recorded (correct) drone finding is verified, and its anchor now holds both sentences the quote touched.
  const recordedDrone = run1.warnings.find((item) => item.label === "Larangan drone");
  assert.equal(recordedDrone.support, "verified");
  assert.match(anchor(run1, recordedDrone).quote, /^Drone tidak boleh diterbangkan di dalam ruangan\. Sampel cairan .* dilarang di area pameran\.$/);
});

test("Divisi Pelajar 'sepenuhnya': the antecedent sentence is included and the broader scope is not verified", () => {
  for (const brief of [run1, run2]) {
    const item = brief.keyFacts.find((entry) => entry.label === "Kriteria penilaian pelajar");
    assert.equal(item.support, "unsupported");
    assert.deepEqual(item.supportIssues, ["reference-scope-broadened"]);
    // General rule for a referring word ("tersebut", "ini", "itu", "di atas"): the sentence it refers to is cited too.
    assert.match(anchor(brief, item).quote, /^Skor private dikonversi .*kriteria kinerja model Divisi Mahasiswa; .* Bagi Divisi Pelajar, kriteria tersebut dinilai sepenuhnya/);
  }
  // A claim that keeps the scope is verified.
  assert.equal(mapOne("keyFacts", { label: "Kriteria kinerja model pelajar", detail: "Bagi Divisi Pelajar, kriteria kinerja model dinilai sepenuhnya dari laporan teknis dan demo daring.", sourceQuote: "Bagi Divisi Pelajar, kriteria tersebut dinilai sepenuhnya dari laporan teknis dan demo daring." }).item.support, "verified");
});

test("demo score 'maksimal 50%' without 'dari nilai maksimumnya' is not verified (general rule: a percentage keeps its base)", () => {
  for (const brief of [run1, run2]) {
    const item = brief.warnings.find((entry) => entry.label === "Sanksi gangguan perangkat");
    assert.equal(item.support, "unsupported");
    assert.ok(item.supportIssues.includes("percentage-base-omitted"));
  }
  // Run 2's quote stopped before "50%"; the anchor is the full sentence, so the check sees the base.
  assert.equal(evaluateClaim("Nilai demo dikurangi 50%.", "nilai aspek demo langsung paling tinggi 50% dari nilai maksimumnya.").support, "unsupported");
  assert.equal(evaluateClaim("Nilai aspek demo langsung paling tinggi 50% dari nilai maksimumnya bila gangguan berasal dari perangkat tim.", "Apabila gangguan berasal dari perangkat tim, nilai aspek demo langsung paling tinggi 50% dari nilai maksimumnya.").support, "verified");
});

test("a repeated passage is cited where the claim belongs (recorded foreign-student rule)", () => {
  const item = run1.teamRequirements.find((entry) => entry.label === "Aturan mahasiswa asing");
  assert.equal(item.support, "verified");
  assert.match(anchor(run1, item).quote, /Warga Negara Asing/);
});

test("merge de-duplication never combines claims: the kept finding is checked against its own quote", () => {
  const part = (detail, quote) => geminiAnalysisSchema.parse({ ...empty, keyFacts: [{ label: "Biaya", detail, sourceQuote: quote }] });
  const { merged } = mergePartAnalyses([
    { index: 1, firstParagraph: 1, lastParagraph: 1, analysis: part("Divisi Pelajar tidak dipungut biaya.", "Pendaftaran Divisi Pelajar tidak dipungut biaya.") },
    { index: 2, firstParagraph: 2, lastParagraph: 2, analysis: part("Divisi Pelajar tidak dipungut biaya.", "Pendaftaran Divisi Pelajar tidak dipungut biaya.") },
  ]);
  assert.equal(merged.keyFacts.length, 1);
  const brief = mapGeminiAnalysis(source, paragraphs.map(() => null), merged);
  assert.equal(brief.keyFacts[0].support, "verified");
});

// ---------------------------------------------------------------------------------------------
// Replay of the recorded runs (baseline comparison)

test("replay: omissions drop from 41/46 to 0/5, and every remaining omission is a quote spanning two table rows", () => {
  assert.equal(run1.quality.omittedFindings, 0);
  assert.equal(run2.quality.omittedFindings, 5);
  // The five run-2 quotes each join cells of two consecutive rows (scoring table and overview table).
  const rejected = recorded("run2").attempts.filter((a) => a.analysis).flatMap((a) => [...a.analysis.keyFacts, a.analysis.overview.location])
    .filter((item) => item.sourceQuote && !locateQuote(index, item.sourceQuote, item.detail));
  assert.equal(rejected.length, 5);
  // Found only by joining 2-3 consecutive rows of one table.
  const acrossRows = (quote) => [2, 3].some((size) => paragraphs.some((_, i) => {
    const window = paragraphs.slice(i, i + size);
    return window.length === size && window.every(isTableRow)
      && matchKey(window.map((row) => rowValues(row).join(" ")).join(" ")).includes(matchKey(quote));
  }));
  for (const item of rejected) assert.ok(acrossRows(item.sourceQuote), `found only across rows: ${item.sourceQuote}`);
});

test("replay (Step 2A live run): rows quoted as written, with their [caption], are located; nothing is omitted", () => {
  assert.equal(run3.quality.omittedFindings, 0);
  const rowQuotes = recorded("run3-step2a").attempts.filter((a) => a.analysis).flatMap((a) => a.analysis.keyFacts)
    .filter((item) => item.sourceQuote && /^\[[^\]]+\]/.test(item.sourceQuote.trim()));
  assert.ok(rowQuotes.length > 0, "the run quotes rows with their caption");
  for (const item of rowQuotes) assert.ok(locateQuote(index, item.sourceQuote, item.detail), `row quote located: ${item.label}`);
});

test("replay: no citation is a bare fragment, and table facts cite their row with the cited cells", () => {
  for (const brief of [run1, run2, run3]) {
    assert.equal(brief.evidence.filter((entry) => entry.quote.length < 20).length, 0);
    for (const entry of brief.evidence.filter((e) => isTableRow(e.quote))) {
      assert.ok(paragraphs[entry.paragraph - 1] === entry.quote, "row citations are whole rows");
    }
  }
});

// ---------------------------------------------------------------------------------------------
// Step 2B prerequisites (must pass now)

test("2B prerequisite: the 20 Juni row and the TG-1 22 Juni sentence are both verified evidence with labels", () => {
  for (const brief of [run1, run2]) {
    const june20 = brief.importantDates.find((date) => /20 Juni 2027/.test(`${date.label} ${date.detail}`));
    const june22 = brief.importantDates.find((date) => /22 Juni 2027/.test(`${date.label} ${date.detail}`));
    assert.ok(june20 && june22);
    assert.equal(june20.support, "verified");
    assert.equal(june22.support, "verified");
    assert.equal(anchor(brief, june20).quote, unitWith(/20 Juni 2027/), "20 Juni cites its schedule row with the activity label");
    assert.match(anchor(brief, june22).quote, /Proposal teknis diunggah melalui portal paling lambat Selasa, 22 Juni 2027/);
    assert.notEqual(june20.evidenceId, june22.evidenceId);
  }
});

test("2B prerequisite: all three location statements are verifiable (venue, 'akan diumumkan kemudian', hybrid FAQ)", () => {
  const venueOverview = locateQuote(index, "Grand Final 15–17 September 2027, Balai Konvensi Samudra Lestari,"); // recorded, run 1 part 1
  const venueStages = locateQuote(index, "Luring, Makassar"); // recorded, run 1
  const toBeAnnounced = locateQuote(index, "Tempat penyelenggaraan Grand Final akan diumumkan kemudian melalui laman resmi"); // recorded, both runs
  const hybrid = locateQuote(index, "Panitia mempertimbangkan kemungkinan penyelenggaraan Grand Final secara hibrida dengan memperhatikan kesiapan tempat"); // recorded, both runs
  assert.match(venueOverview.quote, /^\[Tabel 1\. Ikhtisar Kompetisi\] Grand Final \| .*Makassar/);
  assert.match(venueStages.quote, /^\[Tabel 4\. Tahapan Kompetisi\] Tahap: 3 — Grand Final \| Format: Luring, Makassar/);
  assert.match(toBeAnnounced.quote, /akan diumumkan kemudian/);
  assert.match(hybrid.quote, /secara hibrida/);
  assert.equal(new Set([venueOverview, venueStages, toBeAnnounced, hybrid].map((span) => span.paragraph)).size, 4);
});

// ---------------------------------------------------------------------------------------------
// Step 2B targets (written now, skipped until Step 2B)

test("2B target: the deadline conflict (20 Juni row vs TG-1 22 Juni) is shown with both sources", { skip: "Step 2B" }, () => {
  for (const brief of [run1, run2]) {
    const conflicts = detectConflicts(brief);
    const deadline = conflicts.find((conflict) => /proposal/i.test(conflict.topic));
    assert.ok(deadline, "deadline conflict detected");
    assert.equal(deadline.items.length, 2);
  }
});

test("2B target: the location is shown as unconfirmed with three citations", { skip: "Step 2B" }, () => {
  for (const brief of [run1, run2]) {
    assert.equal(brief.overview.location.status, "needs-verification");
    const conflict = (brief.conflicts ?? []).find((entry) => entry.topic === "Location");
    assert.ok(conflict && conflict.items.length >= 3);
  }
});

test("documentParagraphs and the evidence index agree on unit numbering", () => {
  assert.deepEqual(documentParagraphs(source), paragraphs);
  assert.equal(index.units.length, paragraphs.length);
});
