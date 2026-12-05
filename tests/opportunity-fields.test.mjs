// Opportunity extraction prompt (program_name, organizer, eligibility, registration_deadline,
// required_documents, cost, official_registration_link) mapped onto the existing analysis: the rules are in
// the shared provider prompt, and the seven fields are derived after the evidence check. Mocked model
// output only; no network.
import test from "node:test";
import assert from "node:assert/strict";

const { mapGeminiAnalysis } = await import("../lib/map-gemini-analysis.ts");
const { normalizeDate, NOT_SPECIFIED } = await import("../lib/analysis/opportunity-fields.ts");
const { ANALYSIS_INSTRUCTIONS, EXTENDED_FIELD_RULES } = await import("../lib/ai/analysis-instructions.ts");
const { analyzeWithCompatibleProvider } = await import("../lib/ai/compatible-analysis-providers.ts");
const { geminiAnalysisSchema } = await import("../lib/analysis-schema.ts");

const P = {
  title: "Beasiswa Talenta Muda Nusantara 2027",
  organizer: "Yayasan Cendekia Bangsa membuka pendaftaran Beasiswa Talenta Muda Nusantara 2027 bagi mahasiswa sarjana.",
  eligibility: "Pendaftar wajib berstatus mahasiswa aktif semester tiga sampai tujuh dengan IPK minimal 3,25.",
  documents: "Dokumen yang wajib diunggah adalah transkrip nilai, surat rekomendasi dosen, dan esai motivasi.",
  deadline: "Batas akhir pendaftaran adalah 15 Agustus 2027 pukul 23.59 WIB.",
  result: "Pengumuman hasil seleksi dilakukan pada 1 Oktober 2027.",
  start: "Program pembinaan dimulai pada 1 November 2027 di kampus masing-masing.",
  free: "Pendaftaran tidak dipungut biaya apa pun.",
  funding: "Dana beasiswa paling banyak Rp 12.000.000 per semester untuk biaya pendidikan.",
  link: "Pendaftaran dilakukan melalui https://beasiswa.example.org/daftar sebelum batas akhir.",
};
const doc = (...keys) => keys.map((key) => P[key]).join("\n\n");
const norm = (text) => text.replace(/\s+/g, " ").trim();
const finding = (label, detail, sourceQuote) => ({ label, detail, sourceQuote });
const date = (label, detail, sourceQuote, status = "stated", precision = "exact") => ({ label, detail, originalWording: detail, sourceQuote, status, precision });

/** Model output in the existing schema; `parts` adds or replaces fields. */
function model(parts = {}) {
  const none = finding("Not stated", "Not stated in the source.", "");
  return geminiAnalysisSchema.parse({
    overview: { subject: P.title, category: "Scholarship", summary: "Beasiswa untuk mahasiswa sarjana.", audience: "Mahasiswa sarjana", organizer: none, location: none },
    announcementType: none, keyFacts: [], importantDates: [], benefits: [], contacts: [], eligibility: [], requirements: [], teamRequirements: [],
    submissionSteps: [], costsAndFees: [], actionItems: [], warnings: [], unknowns: [], nextSteps: [],
    translation: { sourceLanguage: "id", needed: false, summary: "", keyPoints: [] },
    ...parts,
  });
}
const COMPLETE = {
  overview: { subject: P.title, category: "Scholarship", summary: "Beasiswa untuk mahasiswa sarjana.", audience: "Mahasiswa sarjana", organizer: finding("Penyelenggara", "Yayasan Cendekia Bangsa", "Yayasan Cendekia Bangsa membuka pendaftaran Beasiswa Talenta Muda Nusantara 2027"), location: finding("Not stated", "Not stated in the source.", "") },
  eligibility: [finding("Syarat pendaftar", "Mahasiswa aktif semester tiga sampai tujuh dengan IPK minimal 3,25", P.eligibility)],
  requirements: [finding("Dokumen wajib", "Transkrip nilai, surat rekomendasi dosen, dan esai motivasi", P.documents)],
  importantDates: [date("Batas akhir pendaftaran", "15 Agustus 2027 pukul 23.59 WIB", P.deadline), date("Pengumuman hasil seleksi", "1 Oktober 2027", P.result)],
  costsAndFees: [finding("Biaya pendaftaran", "Pendaftaran tidak dipungut biaya apa pun", P.free)],
  contacts: [{ type: "registration_url", label: "Tautan pendaftaran", value: "https://beasiswa.example.org/daftar", sourceQuote: P.link }],
};
const fields = (source, output) => mapGeminiAnalysis(source, [], output, "ariaseta").opportunity;
/** Every evidence segment is copied verbatim from the document. */
const assertGrounded = (source, opportunity) => {
  for (const [name, field] of Object.entries(opportunity)) {
    if (field.value === NOT_SPECIFIED && !field.evidence) continue;
    assert.ok(field.evidence, `${name} has evidence`);
    for (const segment of field.evidence.split(" … ")) assert.ok(norm(source).includes(norm(segment)), `${name} evidence is verbatim: ${segment}`);
  }
};

test("the extraction rules are in the shared prompt used by every provider (Gemini included)", () => {
  for (const rule of [/never use external knowledge/, /Announcement dates, program start dates, event dates and result dates/, /Never add a missing year, month or day/,
    /If the notice says nothing about cost, do not describe the program as free/, /never construct, repair or complete a URL, and never return a Markdown link/]) {
    assert.match(EXTENDED_FIELD_RULES, rule);
    assert.match(ANALYSIS_INSTRUCTIONS, rule);
  }
});

test("complete announcement: all seven fields, each with verbatim evidence; deadline as YYYY-MM-DD", () => {
  const source = doc("title", "organizer", "eligibility", "documents", "deadline", "result", "free", "link");
  const o = fields(source, model(COMPLETE));
  assert.equal(o.program_name.value, P.title);
  assert.equal(o.organizer.value, "Yayasan Cendekia Bangsa");
  assert.match(o.eligibility.value, /IPK minimal 3,25/);
  assert.match(o.required_documents.value, /surat rekomendasi dosen/);
  assert.deepEqual([o.registration_deadline.value, o.registration_deadline.evidence], ["2027-08-15", P.deadline]);
  assert.match(o.cost.value, /tidak dipungut biaya/);
  assert.equal(o.official_registration_link.value, "https://beasiswa.example.org/daftar");
  assert.ok(Object.values(o).every((field) => field.value !== NOT_SPECIFIED));
  assertGrounded(source, o);
});

test("missing cost: Not specified, never assumed free; a funding amount is not a cost", () => {
  const source = doc("title", "organizer", "eligibility", "deadline", "funding");
  const { costsAndFees: _cost, ...rest } = COMPLETE;
  void _cost;
  assert.deepEqual(fields(source, model({ ...rest, contacts: [] })).cost, { value: NOT_SPECIFIED, evidence: "" });
  const withFunding = fields(source, model({ ...rest, contacts: [], costsAndFees: [finding("Dana beasiswa", "Dana paling banyak Rp 12.000.000 per semester", P.funding)] }));
  assert.deepEqual(withFunding.cost, { value: NOT_SPECIFIED, evidence: "" });
});

test("missing registration link: Not specified, and a link the model invented is not used", () => {
  const source = doc("title", "organizer", "deadline", "free");
  const output = model({ ...COMPLETE, contacts: [{ type: "registration_url", label: "Tautan pendaftaran", value: "https://beasiswa.example.org/daftar", sourceQuote: "" }] });
  const analysis = mapGeminiAnalysis(source, [], output, "ariaseta");
  assert.deepEqual(analysis.opportunity.official_registration_link, { value: NOT_SPECIFIED, evidence: "" });
  assert.equal(analysis.quality.status, "partial", "the invented link is reported as omitted");
});

test("missing deadline: announcement, result and start dates are never the registration deadline", () => {
  const source = doc("title", "organizer", "result", "start");
  const o = fields(source, model({ ...COMPLETE, importantDates: [date("Pengumuman hasil seleksi", "1 Oktober 2027", P.result), date("Program dimulai", "1 November 2027", P.start)] }));
  assert.deepEqual(o.registration_deadline, { value: NOT_SPECIFIED, evidence: "" });
});

test("ambiguous deadline: hedged or conflicting → Not specified; month only → YYYY-MM; no year is guessed", () => {
  const hedged = "Pendaftaran ditutup pada akhir Agustus 2027 melalui laman panitia.";
  let o = fields(hedged, model({ importantDates: [date("Batas akhir pendaftaran", "akhir Agustus 2027", hedged, "ambiguous", "approximate")] }));
  assert.deepEqual(o.registration_deadline, { value: NOT_SPECIFIED, evidence: "" });

  const month = "Pendaftaran ditutup pada Agustus 2027 melalui laman panitia resmi.";
  o = fields(month, model({ importantDates: [date("Batas akhir pendaftaran", "Agustus 2027", month, "ambiguous", "approximate")] }));
  assert.equal(o.registration_deadline.value, "2027-08", "only the stated month and year");

  const noYear = "Batas akhir pendaftaran adalah 15 Agustus pukul 23.59 WIB melalui portal.";
  o = fields(noYear, model({ importantDates: [date("Batas akhir pendaftaran", "15 Agustus pukul 23.59 WIB", noYear)] }));
  assert.doesNotMatch(o.registration_deadline.value, /20\d\d/, "a missing year is never added");

  const other = "Batas akhir pendaftaran gelombang kedua adalah 20 Agustus 2027 pukul 23.59 WIB.";
  const conflict = `${P.deadline}\n\n${other}`;
  o = fields(conflict, model({ importantDates: [date("Batas akhir pendaftaran", "15 Agustus 2027", P.deadline), date("Batas akhir pendaftaran", "20 Agustus 2027", other)] }));
  assert.equal(o.registration_deadline.value, NOT_SPECIFIED);
  assert.deepEqual(o.registration_deadline.evidence.split(" … ").sort(), [P.deadline, other].sort(), "the conflict is documented with both quotations");
});

test("explicitly free program: the stated wording is the cost", () => {
  const free = "Participation in the bootcamp is free of charge for all selected students.";
  const o = fields(free, model({ costsAndFees: [finding("Participation fee", "Free of charge for selected students", free)] }));
  assert.deepEqual(o.cost, { value: "Free of charge for selected students", evidence: free });
});

test("evidence not in the source: the value is Not specified and the invented text never appears", () => {
  const source = doc("title", "eligibility", "documents");
  const invented = {
    ...COMPLETE,
    overview: { ...COMPLETE.overview, subject: "Beasiswa Global Unggulan Dunia", organizer: finding("Penyelenggara", "Kementerian Fiktif", "Kementerian Fiktif menyelenggarakan program beasiswa ini secara resmi") },
    importantDates: [date("Batas akhir pendaftaran", "30 September 2027", "Batas akhir pendaftaran adalah 30 September 2027 pukul 23.59 WIB")],
    costsAndFees: [finding("Biaya pendaftaran", "Gratis", "Pendaftaran gratis untuk seluruh peserta dari semua kampus")],
    contacts: [{ type: "registration_url", label: "Tautan", value: "https://fiktif.example.org/daftar", sourceQuote: "" }],
  };
  const analysis = mapGeminiAnalysis(source, [], model(invented), "ariaseta");
  const o = analysis.opportunity;
  for (const name of ["program_name", "organizer", "registration_deadline", "cost", "official_registration_link"]) assert.deepEqual(o[name], { value: NOT_SPECIFIED, evidence: "" }, name);
  assert.equal(JSON.stringify(o).match(/Kementerian Fiktif|30 September|fiktif\.example|Global Unggulan/), null);
  assert.equal(analysis.quality.status, "partial");
  assertGrounded(source, o);
});

test("invalid JSON or schema from the provider is rejected, never mapped to a result", async () => {
  const config = { provider: "ariaseta", label: "Ariaseta", url: "https://ariaseta.invalid/v1/chat/completions", apiKey: "test-only-placeholder", model: "qwen3.7-plus", strictSchema: true, extraBody: {} };
  const reply = (content) => async () => new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }] }), { status: 200, headers: { "Content-Type": "application/json" } });
  await assert.rejects(analyzeWithCompatibleProvider(config, P.deadline, "test", 5_000, reply("```json\n{\"program_name\": ")), (error) => error.category === "invalid_json");
  await assert.rejects(analyzeWithCompatibleProvider(config, P.deadline, "test", 5_000, reply(JSON.stringify({ program_name: { value: "x", evidence: "" } }))), (error) => error.category === "json_validation");
  await assert.rejects(analyzeWithCompatibleProvider(config, P.deadline, "test", 5_000, reply("")), (error) => error.category === "invalid_response");
});

test("date normalisation: complete dates only; swappable numeric dates and hedged wording are left alone", () => {
  assert.equal(normalizeDate("15 Agustus 2027 pukul 23.59 WIB"), "2027-08-15");
  assert.equal(normalizeDate("August 15, 2027"), "2027-08-15");
  assert.equal(normalizeDate("2027-08-15"), "2027-08-15");
  assert.equal(normalizeDate("25/08/2027"), "2027-08-25");
  assert.equal(normalizeDate("05/08/2027"), undefined, "day and month could be swapped");
  assert.equal(normalizeDate("Agustus 2027"), "2027-08");
  assert.equal(normalizeDate("15 Agustus"), undefined);
  assert.equal(normalizeDate("31 Februari 2027"), undefined, "no such day");
  assert.equal(normalizeDate("sekitar 15 Agustus 2027"), undefined);
});
