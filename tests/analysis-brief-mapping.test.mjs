// Analysis Brief mapping with two sanitized, fictional documents. Model output is mocked; the
// mapping must keep only findings whose quotes exist in the document, with paragraph/page anchors.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mapGeminiAnalysis } from "../lib/map-gemini-analysis.ts";
import { geminiAnalysisSchema } from "../lib/analysis-schema.ts";

const read = (name) => readFileSync(new URL(`./fixtures/documents/${name}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const hibah = read("hibah-nusantara-cerdas.txt");
const harbor = read("harbor-research-fellowship.txt");
const paragraphs = (source) => source.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
// Pretend the first half of each document is on page 1 and the rest on page 2.
const pages = (source) => paragraphs(source).map((_, i, all) => (i < all.length / 2 ? 1 : 2));

const q = (label, detail, sourceQuote) => ({ label, detail, sourceQuote });
const none = { label: "", detail: "Not stated in the source.", sourceQuote: "" };
const base = {
  keyFacts: [], importantDates: [], benefits: [], contacts: [], eligibility: [], requirements: [], teamRequirements: [], submissionSteps: [],
  costsAndFees: [], actionItems: [], warnings: [], unknowns: [], nextSteps: [],
  translation: { sourceLanguage: "", needed: false, summary: "", keyPoints: [] },
};

const hibahModel = geminiAnalysisSchema.parse({
  ...base,
  overview: {
    subject: "Hibah Inovasi Mahasiswa 2027", category: "Grant", summary: "Hibah hingga Rp 75 juta untuk tim mahasiswa.", audience: "Mahasiswa S1/D3/D4 aktif",
    organizer: q("Organizer", "Yayasan Nusantara Cerdas", "Yayasan Nusantara Cerdas membuka pendaftaran Hibah Inovasi Mahasiswa 2027"),
    location: q("Location", "Yogyakarta", "Program ini berlangsung di Yogyakarta."),
  },
  announcementType: q("Type", "Student innovation grant", "Yayasan Nusantara Cerdas membuka pendaftaran Hibah Inovasi Mahasiswa 2027"),
  keyFacts: [q("Purpose", "Technology solutions for villages", "mengembangkan solusi teknologi bagi masyarakat desa")],
  importantDates: [
    { label: "Opening", detail: "2 May 2027", originalWording: "2 Mei 2027", sourceQuote: "Pendaftaran dibuka pada 2 Mei 2027.", status: "stated", precision: "exact" },
    { label: "Proposal deadline", detail: "30 June 2027, 23:59 WIB", originalWording: "30 Juni 2027 pukul 23.59 WIB", sourceQuote: "Batas akhir pengajuan proposal adalah 30 Juni 2027 pukul 23.59 WIB.", status: "stated", precision: "exact" },
    { label: "Announcement", detail: "Mid-August 2027", originalWording: "pertengahan Agustus 2027", sourceQuote: "Pengumuman penerima hibah dijadwalkan pada pertengahan Agustus 2027.", status: "stated", precision: "approximate" },
  ],
  eligibility: [
    q("Student status", "Active S1 or D3/D4 students in Indonesia", "Peserta adalah mahasiswa aktif program sarjana (S1) atau diploma (D3/D4) dari perguruan tinggi di Indonesia."),
    q("No double funding", "Not receiving a similar grant in 2027", "Peserta tidak sedang menerima hibah sejenis dari yayasan lain pada tahun 2027."),
  ],
  teamRequirements: [
    q("Team size", "3 to 5 active students", "Setiap tim terdiri atas 3 sampai 5 mahasiswa aktif."),
    q("Supervisor", "One lecturer supervisor required", "Setiap tim wajib didampingi oleh satu dosen pembimbing."),
  ],
  requirements: [
    q("Proposal", "Max 15 pages, PDF", "proposal maksimal 15 halaman dalam format PDF"),
    q("Recommendation", "Letter from faculty leadership", "surat rekomendasi dari pimpinan fakultas"),
  ],
  submissionSteps: [
    q("Create account", "Register on the grant portal", "buat akun di portal hibah.example.org"),
    q("Upload", "Upload all required documents", "unggah seluruh dokumen wajib"),
  ],
  benefits: [q("Funding cap", "Up to Rp 75,000,000 per team", "Dana hibah maksimal Rp 75.000.000 per tim.")],
  costsAndFees: [
    q("Restriction", "No vehicles or member honoraria", "Dana tidak boleh digunakan untuk pembelian kendaraan atau honorarium anggota tim."),
    q("Fee", "No registration fee", "Tidak ada biaya pendaftaran."),
  ],
  actionItems: [q("Submit before deadline", "Press Kirim before the deadline", "tekan tombol Kirim sebelum batas akhir")],
  warnings: [q("Late proposals", "Late or incomplete proposals are not reviewed", "Proposal yang terlambat atau tidak lengkap tidak akan dinilai.")],
  contacts: [
    { type: "email", label: "Questions", value: "hibah@example.org", sourceQuote: "Pertanyaan dapat dikirim ke hibah@example.org." },
    // Invented by the model: not in the document, must be dropped.
    { type: "phone", label: "Hotline", value: "+62 274 555 0199", sourceQuote: "" },
  ],
});

const harborModel = geminiAnalysisSchema.parse({
  ...base,
  overview: {
    subject: "Coastal Data Fellowship 2027", category: "Fellowship", summary: "Six-month remote fellowship with a monthly stipend.", audience: "Early-career researchers",
    organizer: q("Organizer", "Harbor Research Collective", "The Harbor Research Collective invites applications for the Coastal Data Fellowship"),
    location: none,
  },
  announcementType: q("Type", "Research fellowship", "a six-month remote fellowship for early-career researchers"),
  importantDates: [
    { label: "Application deadline", detail: "15 March 2027", originalWording: "15 March 2027", sourceQuote: "The application deadline is 15 March 2027.", status: "stated", precision: "exact" },
  ],
  eligibility: [
    q("Degree", "Master's degree or doctoral enrolment", "Applicants must hold a master's degree or be enrolled in a doctoral program."),
    q("Individual applications", "No team applications", "Applicants must apply as individuals; team applications are not accepted."),
  ],
  requirements: [q("Documents", "CV, research statement, one reference letter", "Applicants must submit a CV of no more than two pages, a 1,000-word research statement, and one letter of reference.")],
  submissionSteps: [q("Online form", "Apply via the online form", "Submit the complete application through the online form at fellowship.example.org/apply.")],
  benefits: [q("Stipend", "USD 1,200 per month for six months", "Each fellow receives a monthly stipend of USD 1,200 for six months.")],
  costsAndFees: [
    q("Fee", "No application fee", "There is no application fee."),
    // Invented: the document says nothing about travel funding.
    q("Travel", "Travel costs reimbursed", "Travel costs are reimbursed up to USD 500."),
  ],
  unknowns: [{ label: "Location", detail: "The fellowship is remote; no physical location is stated." }],
});

test("two different documents produce different, document-specific briefs", () => {
  const a = mapGeminiAnalysis(hibah, pages(hibah), hibahModel, "ariaseta", "qwen3.7-plus");
  const b = mapGeminiAnalysis(harbor, pages(harbor), harborModel, "ariaseta", "qwen3.7-plus");
  assert.notEqual(a.overview.subject, b.overview.subject);
  assert.equal(a.overview.organizer.detail, "Yayasan Nusantara Cerdas");
  assert.equal(b.overview.organizer.detail, "Harbor Research Collective");
  assert.notDeepEqual(a.importantDates.map((d) => d.detail), b.importantDates.map((d) => d.detail));
  assert.ok(a.evidence.every((anchor) => hibah.includes(anchor.quote)));
  assert.ok(b.evidence.every((anchor) => harbor.includes(anchor.quote)));
  assert.equal(a.evidence.some((anchor) => harbor.includes(anchor.quote)), false, "no evidence leaks between documents");
});

test("every Analysis Brief section is filled from the grant notice with multiple cited items", () => {
  const brief = mapGeminiAnalysis(hibah, pages(hibah), hibahModel, "ariaseta", "qwen3.7-plus");
  assert.equal(brief.importantDates.length, 3);
  assert.equal(brief.eligibility.length, 2);
  assert.equal(brief.teamRequirements.length, 2);
  assert.equal(brief.requirements.length, 2);
  assert.equal(brief.submissionSteps.length, 2);
  assert.equal(brief.costsAndFees.length, 2);
  assert.equal(brief.benefits.length, 1);
  assert.equal(brief.actionItems.length, 1);
  assert.equal(brief.warnings.length, 1);
  assert.equal(brief.overview.location.detail, "Yogyakarta");
  // Dates keep their precision; the approximate announcement date needs verification.
  const deadline = brief.importantDates.find((d) => d.label.startsWith("Proposal deadline"));
  assert.equal(deadline.precision, "exact");
  assert.equal(brief.importantDates.find((d) => d.label.startsWith("Announcement")).precision, "approximate");
  assert.equal(brief.importantDates.find((d) => d.label.startsWith("Announcement")).status, "needs-verification");
});

test("citation integrity: each finding points to a real anchor with verbatim text, paragraph and page", () => {
  const brief = mapGeminiAnalysis(hibah, pages(hibah), hibahModel, "ariaseta", "qwen3.7-plus");
  const byId = new Map(brief.evidence.map((anchor) => [anchor.id, anchor]));
  const sourceParagraphs = paragraphs(hibah);
  const findings = [brief.announcementType, ...brief.importantDates, ...brief.eligibility, ...brief.teamRequirements, ...brief.requirements,
    ...brief.submissionSteps, ...brief.costsAndFees, ...brief.benefits, ...brief.actionItems, ...brief.warnings];
  for (const item of findings) {
    const anchor = byId.get(item.evidenceId);
    assert.ok(anchor, `${item.label} has an anchor`);
    assert.ok(sourceParagraphs[anchor.paragraph - 1].includes(anchor.quote), `${item.label}: quote is in paragraph ${anchor.paragraph}`);
    assert.ok(anchor.page === 1 || anchor.page === 2);
  }
  const team = byId.get(brief.teamRequirements[0].evidenceId);
  assert.equal(team.quote, "Setiap tim terdiri atas 3 sampai 5 mahasiswa aktif.");
  assert.equal(team.paragraph, 4);
  assert.deepEqual(brief.contacts.map((c) => c.value), ["hibah@example.org"], "invented hotline dropped");
});

test("missing information and invented items: explicit not-stated state and partial quality", () => {
  const brief = mapGeminiAnalysis(harbor, pages(harbor), harborModel, "ariaseta", "qwen3.7-plus");
  assert.deepEqual(brief.teamRequirements, [], "fellowship states no team rule");
  assert.equal(brief.overview.location.status, "unknown");
  assert.equal(brief.costsAndFees.length, 1, "invented travel reimbursement removed");
  assert.equal(brief.costsAndFees[0].detail, "No application fee");
  assert.ok(brief.unknowns.some((u) => u.label === "Unmatched AI citations"));
  assert.equal(brief.quality.status, "partial");
  assert.equal(brief.quality.omittedFindings, 1);
  // Placeholder for an empty section is "unknown", never an invented item.
  const noActions = mapGeminiAnalysis(harbor, pages(harbor), geminiAnalysisSchema.parse({ ...harborModel, actionItems: [], costsAndFees: [] }));
  assert.equal(noActions.actionItems.length, 1);
  assert.equal(noActions.actionItems[0].status, "unknown");
  assert.equal(noActions.costsAndFees[0].status, "unknown");
  assert.equal(noActions.quality.status, "complete");
});

test("older provider output without the Phase 3 fields still validates", () => {
  const { teamRequirements: _t, submissionSteps: _s, ...older } = hibahModel;
  const parsed = geminiAnalysisSchema.parse(older);
  assert.deepEqual(parsed.teamRequirements, []);
  assert.deepEqual(parsed.submissionSteps, []);
});

test("date precision follows the written wording, not a contradictory model label", () => {
  const model = geminiAnalysisSchema.parse({
    ...harborModel,
    importantDates: [
      // Live Ariaseta output: an explicit day labelled "ambiguous" but "exact".
      { label: "Deadline", detail: "15 Maret 2027", originalWording: "15 March 2027", sourceQuote: "The application deadline is 15 March 2027.", status: "ambiguous", precision: "exact" },
      // A month without a day labelled "exact" is still approximate.
      { label: "Notification", detail: "April 2027", originalWording: "April 2027", sourceQuote: "Selected fellows will be notified in April 2027.", status: "stated", precision: "exact" },
    ],
  });
  const brief = mapGeminiAnalysis(harbor, pages(harbor), model);
  assert.equal(brief.importantDates[0].precision, "exact");
  assert.equal(brief.importantDates[0].status, "supported");
  assert.equal(brief.importantDates[1].precision, "approximate");
  assert.equal(brief.importantDates[1].status, "needs-verification");
});
