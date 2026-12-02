// Phase 1: context awareness and retrieval reliability. Mocked retrieval and providers only.
import test from "node:test";
import assert from "node:assert/strict";
import { runChatPipeline, preferDiscussedDocument } from "../lib/ai/chat-pipeline.ts";
import { dependsOnContext } from "../lib/ai/context-resolver.ts";
import { createDeadline } from "../lib/ai/request-deadline.ts";
import { searchTerms, orTsQuery } from "../lib/documents/search-query.ts";
import { answerBasisLabel, buildChatRequestBody, buildInvestigation, MAX_INVESTIGATION_BYTES } from "../lib/assistant-client.ts";
import { parseChatRequest } from "../lib/chat-request.ts";
import { selectAppKnowledge } from "../lib/knowledge/app-knowledge.ts";

const CONVERSATION = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const doc = (documentId, documentName, chunkId, text) => ({ documentId, documentName, chunkId, text, pageNumber: 1, sourceText: text, retrievalScore: 0.5 });
const finding = (label, detail) => ({ id: label, label, detail, status: "supported" });
const analysis = {
  overview: { subject: "Beasiswa Garuda 2026", category: "Scholarship", summary: "Beasiswa untuk mahasiswa S1.", audience: "Mahasiswa", organizer: finding("Penyelenggara", "Yayasan Garuda") },
  announcementType: finding("Jenis", "Beasiswa"),
  importantDates: [finding("Batas pendaftaran", "15 Juli 2026")],
  eligibility: [finding("Jenjang", "S1 semester 3-6")],
  requirements: [finding("Dokumen", "Transkrip dan surat rekomendasi")],
  costsAndFees: [], actionItems: [], warnings: [], unknowns: [finding("Kuota", "Tidak disebutkan")], evidence: [],
};

function deps(overrides = {}) {
  const seen = { general: [], grounded: [], neonQueries: [] };
  const base = {
    retrieveAstra: async () => ({ chunks: [], status: "available" }),
    retrieveNeon: async (query) => { seen.neonQueries.push(query); return { chunks: [], status: "available" }; },
    libraryStatus: async () => ({ documents: 0, indexed: 0 }),
    rerank: async (_q, chunks) => ({ items: chunks, status: "reranked" }),
    answerFromDocuments: async (_q, chunks) => {
      seen.grounded.push(chunks);
      return { answer: "Jawaban.", citations: [{ chunkId: chunks[0].chunkId, quote: chunks[0].text }], insufficientEvidence: false, provider: "gemini", modelId: "m" };
    },
    generalChat: async (input) => { seen.general.push(input); return { answer: "Jawaban umum.", provider: "gemini", modelId: "m", durationMs: 1, fallbackUsed: false }; },
  };
  return { deps: { ...base, ...overrides }, seen };
}
const run = (message, extra = {}, overrides = {}) => {
  const { deps: d, seen } = deps(overrides);
  return runChatPipeline({ message, history: [], requireDocuments: false, sessionId: "0f0e0d0c-0b0a-4998-8776-655443322110", conversationId: CONVERSATION, deadline: createDeadline(), ...extra }, d).then((result) => ({ result, seen }));
};

// 1. The frontend sends the active analysis, bounded and without document text.
test("1. Active investigation is built from the analysis, sent in the request body, bounded, and accepted by the server", () => {
  const investigation = buildInvestigation(analysis, false);
  assert.equal(investigation.subject, "Beasiswa Garuda 2026");
  assert.deepEqual(investigation.dates, ["Batas pendaftaran: 15 Juli 2026"]);
  assert.equal(investigation.organizer, "Yayasan Garuda");
  const body = buildChatRequestBody({ message: "Apa syaratnya?", conversationId: CONVERSATION, history: [], requireDocuments: false, investigation });
  assert.deepEqual(body.investigation, investigation);
  assert.equal(JSON.stringify(body).includes("sourceText"), false);
  const parsed = parseChatRequest(JSON.parse(JSON.stringify(body)));
  assert.equal(parsed.investigation.subject, "Beasiswa Garuda 2026");
  assert.deepEqual(parsed.investigation.requirements, ["Dokumen: Transkrip dan surat rekomendasi"]);

  const huge = { ...analysis, requirements: Array.from({ length: 50 }, (_, i) => finding(`Syarat ${i}`, "x".repeat(400))) };
  const bounded = buildInvestigation(huge, false);
  assert.ok(new TextEncoder().encode(JSON.stringify(bounded)).length <= MAX_INVESTIGATION_BYTES);
  assert.equal(buildInvestigation(null, false), undefined);
  assert.equal("investigation" in buildChatRequestBody({ message: "q", conversationId: CONVERSATION, history: [], requireDocuments: false }), false);
});

// 2. Context-dependent follow-ups use the active document.
test("2. \"Apa syaratnya?\" uses the active analysis and searches with its subject", async () => {
  const { result, seen } = await run("Apa syaratnya?", { investigation: buildInvestigation(analysis, false) });
  assert.equal(result.mode, "general");
  assert.equal(result.context.usedInvestigation, true);
  assert.match(seen.neonQueries[0], /Beasiswa Garuda 2026/);
  assert.match(seen.general[0].systemInstruction, /\[INV\][\s\S]*Transkrip dan surat rekomendasi/);
});

test("2b. \"Saya kesulitan memahami bagian ini\" uses the active analysis instead of asking a generic question", async () => {
  const { result, seen } = await run("Saya kesulitan memahami bagian ini", { investigation: buildInvestigation(analysis, false) });
  assert.notEqual(result.mode, "clarification");
  assert.equal(result.context.usedInvestigation, true);
  assert.match(seen.general[0].systemInstruction, /Beasiswa Garuda 2026/);
});

test("2c. \"Apa syaratnya?\" after a turn naming a document searches with that document's name", async () => {
  const history = [{ role: "user", text: "Saya sedang membahas dokumen Beasiswa Garuda 2026." }, { role: "assistant", text: "Baik." }];
  const { seen } = await run("Apa syaratnya?", { history });
  assert.match(seen.neonQueries[0], /Beasiswa Garuda 2026/);
});

// 3. Missing context triggers a short clarification; standalone questions are unaffected.
test("3. A context-dependent question with no context gets one clarification and no AI call", async () => {
  for (const message of ["Apa syaratnya?", "Batas waktunya kapan?", "Apa maksud bagian itu?", "Dokumen ini tentang apa?"]) {
    const { result, seen } = await run(message);
    assert.equal(result.mode, "clarification", message);
    assert.equal(result.provider, "none");
    assert.equal(seen.general.length + seen.grounded.length + seen.neonQueries.length, 0, `${message}: nothing searched or generated`);
    assert.match(result.answer, /mana yang Anda maksud/);
  }
  for (const message of ["Apa itu API?", "Apa syaratnya Beasiswa Garuda?", "Biasanya berapa lama proses seleksi beasiswa?", "Jelaskan fotosintesis"]) {
    assert.equal(dependsOnContext(message), false, message);
    const { result } = await run(message);
    assert.notEqual(result.mode, "clarification", message);
  }
});

// 4. Retrieval failure is never reported as missing documents.
test("4. Retrieval failure on a document question is a 503, never \"no documents\"", async () => {
  const neonDown = async () => ({ chunks: [], status: "unavailable", diagnostic: { source: "neon", stage: "neon_connection", category: "network_dns" } });
  const astraDown = async () => ({ chunks: [], status: "unavailable", diagnostic: { source: "astra", stage: "astra_connection", category: "timeout" } });
  for (const overrides of [
    { retrieveNeon: neonDown },
    { retrieveAstra: astraDown },
    { libraryStatus: async () => { throw new Error("db down"); } },
    { libraryStatus: () => new Promise(() => {}) },
  ]) {
    const { result } = await run("Menurut dokumen ini, kapan batas pendaftarannya?", { requireDocuments: true }, overrides);
    assert.equal(result.ok, false);
    assert.equal(result.status, 503);
    assert.equal(result.category, "retrieval_unavailable");
    assert.doesNotMatch(result.error, /Belum ada dokumen|no documents/i);
  }
  const own = await run("Ringkas dokumen yang saya unggah.", {}, { retrieveNeon: neonDown });
  assert.equal(own.result.status, 503);
});

test("4b. No documents, unprocessed documents and no matching passage are reported differently", async () => {
  const ask = (library, chunks = []) => run("Ringkas dokumen yang saya unggah.", {}, { libraryStatus: async () => library, retrieveNeon: async () => ({ chunks, status: "available" }) });
  assert.equal((await ask({ documents: 0, indexed: 0 })).result.noEvidenceReason, "no_documents");
  assert.equal((await ask({ documents: 2, indexed: 0 })).result.noEvidenceReason, "documents_not_indexed");
  assert.equal((await ask({ documents: 2, indexed: 2 })).result.noEvidenceReason, "no_relevant_evidence");
});

// 5. The document under discussion is preferred, others stay available.
test("5. Document name decides which document's passages come first, without excluding others", async () => {
  const other = doc("doc-y", "Lomba_Inovasi_2026.pdf", "doc-y:1", "Batas waktu pendaftaran 1 Mei 2026.");
  const garuda = doc("doc-x", "Beasiswa_Garuda_2026.pdf", "doc-x:1", "Batas waktu pendaftaran 15 Juli 2026.");
  const history = [{ role: "user", text: "Saya sedang membahas Beasiswa Garuda 2026." }, { role: "assistant", text: "Baik." }];
  const { result, seen } = await run("Batas waktunya kapan menurut dokumen itu?", { history, requireDocuments: true }, { retrieveNeon: async () => ({ chunks: [other, garuda], status: "available" }) });
  assert.equal(result.mode, "documents");
  assert.equal(seen.grounded[0][0].documentId, "doc-x", "discussed document first");
  assert.equal(seen.grounded[0].length, 2, "other document still available");
  assert.equal(result.retrieval.preferredDocument, "Beasiswa_Garuda_2026.pdf");
  assert.equal(result.citations[0].documentName, "Beasiswa_Garuda_2026.pdf");
  assert.match(result.answer, /15 Juli 2026/);

  // Generic words ("beasiswa", "2026" alone in both names) or a tie never pick a document.
  const a = doc("a", "Beasiswa_2026.pdf", "a:1", "x");
  const b = doc("b", "Beasiswa_Final.pdf", "b:1", "y");
  assert.equal(preferDiscussedDocument([a, b], "beasiswa ini").document, undefined);
  assert.equal(preferDiscussedDocument([b, a], "beasiswa garuda").document, undefined);
});

// Retrieval query: stopwords and all-word matching.
test("Indonesian stopwords are removed and any meaningful term can match", () => {
  assert.deepEqual(searchTerms("Apa saja syarat yang harus dipenuhi untuk beasiswa ini?"), ["syarat", "dipenuhi", "beasiswa"]);
  assert.equal(orTsQuery("Apa saja syarat yang harus dipenuhi?"), "syarat:* | dipenuhi:*");
  assert.equal(orTsQuery("apa yang itu?"), null);
  assert.equal(orTsQuery("biaya'); DROP TABLE x; --"), "biaya:* | drop:* | table:*");
});

// Application knowledge and citations.
test("ClearNotice feature questions use verified application knowledge; citations point only at supplied references", async () => {
  assert.deepEqual(selectAppKnowledge("Apa beda Source Document dan Evidence Ledger?").map((s) => s.id).sort(), ["evidence-ledger", "source-document"]);
  const { result } = await run("Apa beda Source Document dan Evidence Ledger?", {}, {
    generalChat: async () => ({ answer: "Source Document menampilkan teks lengkap [APP-1], Ledger memetakan bukti [APP-2]. Fitur X [APP-9] [DOC-3].", provider: "gemini", modelId: "m", durationMs: 1, fallbackUsed: false }),
  });
  assert.deepEqual(result.basis, ["application_knowledge"]);
  assert.deepEqual(result.citations.map((c) => c.label), ["APP-1", "APP-2"]);
  assert.doesNotMatch(result.answer, /APP-9|DOC-3/);
});

// 6. Structured states have honest labels in the UI.
test("6. Answer labels distinguish clarification, unprocessed documents, missing evidence and source basis", () => {
  assert.equal(answerBasisLabel("clarification", "none"), "Clarifying question · not an AI answer");
  assert.equal(answerBasisLabel("no_evidence", "none", [], "documents_not_indexed"), "Documents not searchable yet · not an AI answer");
  assert.equal(answerBasisLabel("no_evidence", "none", [], "no_documents"), "No saved documents · not an AI answer");
  assert.equal(answerBasisLabel("no_evidence", "none", [], "no_relevant_evidence"), "No matching document evidence · not an AI answer");
  assert.equal(answerBasisLabel("general", "gemini", ["active_analysis", "application_knowledge"]), "Based on active analysis + ClearNotice documentation · Gemini");
  assert.equal(answerBasisLabel("documents", "openrouter", ["uploaded_documents"]), "Based on your documents · OpenRouter");
  assert.equal(answerBasisLabel("general", "gemini", ["general_knowledge"]), "General AI knowledge, no document evidence · Gemini");
});
