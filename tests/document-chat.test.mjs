// Document Library chat: cross-section retrieval, follow-ups, the link/contact guard and conversation history,
// on the Ecosentra AI Challenge 2027 test document (tests/fixtures/ecosentra-v2.docx). The model is mocked;
// retrieval, citation checks and the guard are the real code.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

for (const key of ["OPENROUTER_API_KEY", "OPENROUTER_MODEL", "SENTRY_DSN", "NEXT_PUBLIC_SENTRY_DSN"]) delete process.env[key];
const { docxParagraphs } = await import("../lib/documents/docx-text.ts");
const { chunkDocument } = await import("../lib/documents/chunk.ts");
const { selectContext, expandQuery, removeUnsupportedContacts } = await import("../lib/documents/context-selection.ts");
const { answerFromDocuments } = await import("../lib/ai/document-intelligence.ts");
const { encodeBasis, decodeBasis, documentConversationFrom } = await import("../lib/history/document-conversation.ts");

const load = async (file, id, name) => {
  const source = (await docxParagraphs(readFileSync(new URL(`./fixtures/${file}`, import.meta.url)))).join("\n\n");
  return { source, chunks: chunkDocument({ documentId: id, documentName: name, sourceText: source }) };
};
const ECO_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "22222222-2222-4222-8222-222222222222";
const eco = await load("ecosentra-v2.docx", ECO_ID, "Ecosentra AI Challenge 2027");
const other = await load("Dokumen1_Panduan_Hibah_Tunas_Inovasi_2027_SIMULASI_v2.docx", OTHER_ID, "Panduan Hibah Tunas Inovasi 2027");
const texts = (selection) => selection.chunks.map((chunk) => chunk.text).join("\n");
const position = (chunks, needle) => chunks.findIndex((chunk) => chunk.text.includes(needle));

test("passages are exact slices of the source: emails, amounts and links are never broken apart", () => {
  for (const chunk of eco.chunks) assert.ok(eco.source.includes(chunk.text), `${chunk.chunkId} is verbatim`);
  assert.ok(eco.chunks.some((chunk) => chunk.text.includes("panitia@ecosentra-challenge.example / teknis@ecosentra-challenge.example")));
  assert.ok(eco.chunks.some((chunk) => chunk.text.includes("Rp100.000")));
  assert.equal(eco.chunks.some((chunk) => /challenge\. example|Rp100\. 000/.test(chunk.text)), false, "no space inserted inside an address or amount");
});

test("the test document is long: passages from the first to the last section are searched", () => {
  assert.ok(eco.chunks.length >= 150, `${eco.chunks.length} passages`);
  const { stats } = selectContext("Apa saja syarat peserta?", eco.chunks);
  assert.equal(stats.searched, eco.chunks.length);
  assert.ok(stats.selected <= 60 && stats.selected >= 8);
});

test("deadline question: registration periods and the proposal submission deadline are both retrieved, separately", () => {
  const selection = selectContext("Kapan batas akhir pendaftaran dan kapan batas pengumpulan proposal?", eco.chunks);
  const text = texts(selection);
  assert.match(text, /Pendaftaran tim — Periode Reguler \| Tanggal: 24 Mei – 13 Juni 2027/, "registration (regular period)");
  assert.match(text, /Pendaftaran tim — Periode Early Bird/, "registration (early bird)");
  assert.match(text, /Batas pengumpulan proposal teknis \| Tanggal: Minggu, 20 Juni 2027/, "proposal deadline in the schedule table");
  assert.match(text, /Proposal teknis diunggah melalui portal paling lambat Selasa, 22 Juni 2027/, "proposal deadline in TG-1 (the conflicting date)");
});

test("eligibility rules are retrieved from every section that states them", () => {
  const text = texts(selectContext("Siapa saja yang memenuhi syarat menjadi peserta?", eco.chunks));
  assert.match(text, /Siswa aktif SMA, SMK, MA, atau sederajat/, "4.1 student division");
  assert.match(text, /Mahasiswa magister dan doktor tidak memenuhi syarat/, "4.2 university division");
  assert.match(text, /Peserta merupakan Warga Negara Indonesia/, "4.3 general rules");
  assert.match(text, /Panitia, juri, karyawan mitra, dan keluarga intinya tidak dapat menjadi peserta/, "4.3 exclusions");
});

test("follow-up feedback ('jelaskan lebih lengkap') keeps the topic and retrieves more of it", () => {
  const first = selectContext("Apa syarat peserta Divisi Mahasiswa?", eco.chunks);
  const history = [{ role: "user", content: "Apa syarat peserta Divisi Mahasiswa?" }, { role: "assistant", content: "Mahasiswa aktif D3, D4 atau S1." }];
  const follow = selectContext("Jelaskan lebih lengkap", eco.chunks, history);
  assert.equal(follow.stats.followUp, true);
  assert.equal(expandQuery("Jelaskan lebih lengkap", history).complete, true);
  assert.ok(follow.stats.selected >= first.stats.selected, `${follow.stats.selected} ≥ ${first.stats.selected}`);
  assert.match(texts(follow), /Mahasiswa magister dan doktor tidak memenuhi syarat/);
  assert.equal(selectContext("Jelaskan lebih lengkap", eco.chunks, []).stats.followUp, false, "without history it is not a follow-up");
});

test("distant sections: the contact section near the end of the document is found", () => {
  const selection = selectContext("Bagaimana cara menghubungi narahubung Divisi Mahasiswa?", eco.chunks);
  assert.match(texts(selection), /Narahubung Divisi Mahasiswa \| Sdr\. Rendra Kusuma Baharuddin — \+62 800-0000-2702/);
  assert.ok(position(eco.chunks, "Narahubung Divisi Mahasiswa") > eco.chunks.length * 0.8, "the passage is in the last fifth of the document");
});

test("missing links and contacts are never invented: anything not written in the passages is removed", () => {
  const selection = selectContext("Apa link portal pendaftaran dan kontak panitia?", eco.chunks);
  const answer = "Daftar di https://ecosentra-challenge.example/daftar atau ecosentra-challenge.example/portal. Hubungi panitia@ecosentra-challenge.example, pendaftaran@ecosentra.id, atau +62 811-2222-3333. Narahubung Divisi Mahasiswa: +62 800-0000-2702. Batas 13 Juni 2027, biaya Rp100.000.";
  const guarded = removeUnsupportedContacts(answer, selection.chunks);
  for (const invented of ["https://ecosentra-challenge.example/daftar", "ecosentra-challenge.example/portal", "pendaftaran@ecosentra.id", "+62 811-2222-3333"]) assert.equal(guarded.text.includes(invented), false, invented);
  for (const written of ["panitia@ecosentra-challenge.example", "+62 800-0000-2702", "13 Juni 2027", "Rp100.000"]) assert.ok(guarded.text.includes(written), written);
  assert.equal(guarded.removed, 4);
});

test("selected document context: only the selected documents are searched; with two, both contribute", () => {
  const ecoOnly = selectContext("Apa syarat peserta dan batas pendaftaran?", eco.chunks);
  assert.ok(ecoOnly.chunks.every((chunk) => chunk.documentId === ECO_ID));
  const both = selectContext("Apa syarat peserta dan batas pendaftaran?", [...eco.chunks, ...other.chunks]);
  assert.equal(both.stats.documents, 2);
  assert.ok(both.chunks.some((chunk) => chunk.documentId === ECO_ID) && both.chunks.some((chunk) => chunk.documentId === OTHER_ID), "each selected document gets a share");
});

test("grounded answer: the conversation and 'complete' style reach the model; invented links and quotes are dropped", async () => {
  const selection = selectContext("Apa link pendaftaran?", eco.chunks);
  const quote = selection.chunks.find((chunk) => chunk.text.includes("Periode Reguler")) ?? selection.chunks[0];
  const saved = { fetch: globalThis.fetch, key: process.env.OPENROUTER_API_KEY };
  process.env.OPENROUTER_API_KEY = "test-only-placeholder";
  let sent;
  globalThis.fetch = async (_url, init) => {
    sent = JSON.parse(init.body);
    const content = JSON.stringify({ answer: "Pendaftaran melalui https://ecosentra-challenge.example/daftar.", insufficientEvidence: false, citations: [{ chunkId: quote.chunkId, quote: quote.text.slice(0, 60) }, { chunkId: quote.chunkId, quote: "kutipan yang tidak ada di dokumen sama sekali" }] });
    return new Response(JSON.stringify({ model: "baidu/ernie-5.5-flash-preview:free", choices: [{ message: { content }, finish_reason: "stop" }] }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const history = [{ role: "user", content: "Kapan pendaftaran ditutup?" }, { role: "assistant", content: "13 Juni 2027." }];
    const result = await answerFromDocuments("Jelaskan lebih lengkap", selection.chunks, "req-test", true, 5_000, { conversation: history, complete: true });
    const payload = JSON.parse(sent.messages.at(-1).content);
    assert.deepEqual(payload.conversation, history);
    assert.equal(payload.answerStyle, "complete");
    assert.equal(result.answer.includes("ecosentra-challenge.example/daftar"), false);
    assert.equal(result.removedUnsupportedContacts, 1);
    assert.equal(result.citations.length, 1, "the quote that is not in the document is dropped");
  } finally {
    globalThis.fetch = saved.fetch;
    if (saved.key === undefined) delete process.env.OPENROUTER_API_KEY; else process.env.OPENROUTER_API_KEY = saved.key;
  }
});

test("conversation history: selected documents, citations and turns survive a save and reopen", () => {
  const citation = { chunkId: `${ECO_ID}:66`, quote: "Pendaftaran tim — Periode Reguler", documentId: ECO_ID, documentName: "Ecosentra AI Challenge 2027", pageNumber: null };
  const messages = [
    { role: "user", content: "Kapan pendaftaran ditutup?", mode: "documents", basis: encodeBasis([ECO_ID]) },
    { role: "assistant", content: "13 Juni 2027.", mode: "documents", provider: "openrouter", basis: encodeBasis([ECO_ID], [citation]) },
  ];
  const reopened = documentConversationFrom(messages);
  assert.equal(reopened.isDocument, true);
  assert.deepEqual(reopened.documentIds, [ECO_ID]);
  assert.deepEqual(reopened.turns.map((turn) => [turn.role, turn.content]), [["user", "Kapan pendaftaran ditutup?"], ["assistant", "13 Juni 2027."]]);
  assert.deepEqual(reopened.turns[1].citations, [citation]);
  // Older history (general chat, plain basis strings) still reads, and is not treated as a document conversation.
  const old = documentConversationFrom([{ role: "user", content: "Halo", mode: "", basis: [] }, { role: "assistant", content: "Hai", mode: "general", basis: ["astra"] }]);
  assert.equal(old.isDocument, false);
  assert.deepEqual(decodeBasis(["astra", "document:not-a-uuid", "citation:{bad json"]), { documentIds: [], citations: [], feedback: false });
});
