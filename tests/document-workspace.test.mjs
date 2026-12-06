// Persistent Document Workspace: upload stores the original file + text + passages in one transaction, the
// saved list comes from the database, delete goes through the backend, Compare uses profiles (not full text),
// and feedback reaches the model as a revision of the previous answer with its cited passages kept.
// The real routes and store run against an in-memory fake of Neon's HTTP protocol; nothing leaves the process.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

for (const key of ["OPENROUTER_API_KEY", "OPENROUTER_MODEL", "SENTRY_DSN", "NEXT_PUBLIC_SENTRY_DSN", "COHERE_API_KEY"]) delete process.env[key];
process.env.DATABASE_URL = "postgresql://fake:fake@fake-db.invalid/neondb";
// The driver keeps its own fetch reference; route it through the (test-replaced) global fetch.
const { neonConfig } = await import("@neondatabase/serverless");
neonConfig.fetchFunction = (...args) => globalThis.fetch(...args);

const documentsRoute = await import("../app/api/documents/route.ts");
const documentRoute = await import("../app/api/documents/[id]/route.ts");
const fileRoute = await import("../app/api/documents/[id]/file/route.ts");
const profilesRoute = await import("../app/api/documents/profiles/route.ts");
const askRoute = await import("../app/api/documents/ask/route.ts");
const extractRoute = await import("../app/api/extract/route.ts");
const { sessionCookieHeader } = await import("../lib/session.ts");
const { selectContext, expandQuery } = await import("../lib/documents/context-selection.ts");
const { encodeBasis, documentConversationFrom } = await import("../lib/history/document-conversation.ts");
const { buildProfile } = await import("../lib/documents/profile.ts");

const ECO = readFileSync(new URL("./fixtures/ecosentra-v2.docx", import.meta.url));
const OTHER = readFileSync(new URL("./fixtures/Dokumen1_Panduan_Hibah_Tunas_Inovasi_2027_SIMULASI_v2.docx", import.meta.url));
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

// ---- fake Neon -------------------------------------------------------------------------------
/** In-memory tables behind Neon's HTTP protocol ({query, params} or {queries: [...]}; text rows). */
function fakeNeon({ filesTable = true } = {}) {
  let db = { documents: [], chunks: [], files: [] };
  const missing = () => { const error = new Error("relation \"clearnotice_document_files\" does not exist"); error.code = "42P01"; throw error; };
  const ids = (literal) => String(literal).replace(/^\{|\}$/g, "").split(",").map((id) => id.replace(/^"|"$/g, "")).filter(Boolean);
  const rows = (names, list) => ({ fields: names.map((name) => ({ name, dataTypeID: 25 })), rows: list.map((row) => names.map((name) => row[name] == null ? null : String(row[name]))) });
  const words = (text) => text.trim().split(/\s+/).filter(Boolean).length;
  const run = (query, p, state) => {
    const q = query.replace(/\s+/g, " ");
    if (q.startsWith("INSERT INTO clearnotice_documents ")) { state.documents.push({ id: p[0], session: p[1], name: p[2], type: p[3], source: p[4], created: new Date(Date.now() + state.documents.length).toISOString() }); return rows([], []); }
    if (q.startsWith("INSERT INTO clearnotice_document_chunks")) { for (const item of JSON.parse(p[2])) state.chunks.push({ document: p[0], session: p[1], chunkId: item.chunk_id, text: item.chunk_text, page: item.page_number }); return rows([], []); }
    if (q.startsWith("INSERT INTO clearnotice_document_files")) { if (!filesTable) missing(); state.files.push({ document: p[0], session: p[1], name: p[2], mime: p[3], size: Number(p[4]), pages: p[5] == null ? null : Number(p[5]), words: Number(p[6]), chars: Number(p[7]), hex: String(p[8]) }); return rows([], []); }
    if (q.startsWith("SELECT d.id::text, d.name, d.file_type")) {
      const joined = q.includes("LEFT JOIN clearnotice_document_files");
      if (joined && !filesTable) missing();
      const list = state.documents.filter((d) => d.session === p[0]).sort((a, b) => b.created.localeCompare(a.created)).map((d) => {
        const file = state.files.find((f) => f.document === d.id);
        return { id: d.id, name: d.name, file_type: d.type, created_at: d.created, char_count: d.source.length, chunk_count: state.chunks.filter((c) => c.document === d.id).length, size_bytes: file?.size, mime_type: file?.mime, page_count: file?.pages, word_count: file?.words };
      });
      return rows(["id", "name", "file_type", "created_at", "char_count", "chunk_count", ...(joined ? ["size_bytes", "mime_type", "page_count", "word_count"] : [])], list);
    }
    if (q.startsWith("DELETE FROM clearnotice_documents")) {
      const gone = state.documents.filter((d) => d.id === p[0] && d.session === p[1]);
      state.documents = state.documents.filter((d) => !gone.includes(d));
      state.chunks = state.chunks.filter((c) => !gone.some((d) => d.id === c.document)); // ON DELETE CASCADE
      state.files = state.files.filter((f) => !gone.some((d) => d.id === f.document));
      return rows(["id"], gone);
    }
    if (q.startsWith("SELECT file_name, mime_type")) {
      if (!filesTable) missing();
      const file = state.files.find((f) => f.document === p[0] && f.session === p[1]);
      return rows(["file_name", "mime_type", "content"], file ? [{ file_name: file.name, mime_type: file.mime, content: Buffer.from(file.hex.slice(2), "hex").toString("base64") }] : []);
    }
    if (q.startsWith("SELECT id::text, left(source_text")) return rows(["id", "opening", "words"], state.documents.filter((d) => d.session === p[2] && ids(p[3]).includes(d.id)).map((d) => ({ id: d.id, opening: d.source.slice(0, Number(p[0])), words: words(d.source) })));
    if (q.startsWith("SELECT id::text, name, source_text FROM clearnotice_documents")) return rows(["id", "name", "source_text"], state.documents.filter((d) => d.session === p[0] && ids(p[1]).includes(d.id)).map((d) => ({ id: d.id, name: d.name, source_text: d.source })));
    if (q.startsWith("SELECT c.document_id::text, c.chunk_id")) return rows(["document_id", "chunk_id", "chunk_text", "page_number"], state.chunks.filter((c) => c.session === p[0] && ids(p[1]).includes(c.document)).map((c) => ({ document_id: c.document, chunk_id: c.chunkId, chunk_text: c.text, page_number: c.page })));
    throw new Error(`fake Neon: unexpected query ${q.slice(0, 80)}`);
  };
  const handle = (body) => {
    try {
      if (body.queries) {
        const copy = structuredClone(db); // a transaction applies all statements or none
        const results = body.queries.map((item) => run(item.query, item.params, copy));
        db = copy;
        return new Response(JSON.stringify({ results }), { status: 200 });
      }
      return new Response(JSON.stringify(run(body.query, body.params, db)), { status: 200 });
    } catch (error) {
      if (!error.code) throw error;
      return new Response(JSON.stringify({ message: error.message, code: error.code }), { status: 400 });
    }
  };
  return { handle, get db() { return db; } };
}

/** Routes every outbound request: Neon to the fake, OpenRouter to `model` (recorded), anything else fails. */
async function withBackend(neon, run, model) {
  const original = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith("https://api.invalid/sql")) return neon.handle(JSON.parse(init.body));
    if (url.includes("openrouter.ai") && model) { const body = JSON.parse(init.body); sent.push(body); return model(body); }
    throw new Error(`unexpected request to ${url}`);
  };
  try { return await run(sent); } finally { globalThis.fetch = original; }
}

const session = randomUUID();
const cookie = sessionCookieHeader(session).split(";")[0];
const request = (path, init = {}) => new Request(`http://localhost${path}`, { ...init, headers: { cookie, ...(init.headers ?? {}) } });
const uploadForm = (bytes, name, type) => { const form = new FormData(); form.set("file", new File([bytes], name, { type })); return form; };
const upload = (bytes, name, type) => documentsRoute.POST(request("/api/documents", { method: "POST", body: uploadForm(bytes, name, type) }));
const list = async () => (await (await documentsRoute.GET(request("/api/documents"))).json()).documents;
const params = (id) => ({ params: Promise.resolve({ id }) });

// ---- tests -----------------------------------------------------------------------------------
test("upload stores the original file, its text and its passages; the list (from the database) shows it after a reload", async () => {
  const neon = fakeNeon();
  await withBackend(neon, async () => {
    const response = await upload(ECO, "Ecosentra AI Challenge 2027.docx", DOCX);
    const body = await response.json();
    assert.equal(response.status, 201, JSON.stringify(body));
    assert.equal(body.fileStored, true);
    assert.ok(body.chunkCount >= 150);
    assert.equal(neon.db.documents.length, 1);
    assert.equal(neon.db.files.length, 1, "the original file is stored in the same transaction");
    assert.equal(neon.db.chunks.length, body.chunkCount);

    // A new request (a refresh, or the next visit with the same session cookie) reads the stored list.
    const [document] = await list();
    assert.equal(document.id, body.documentId);
    assert.equal(document.name, "Ecosentra AI Challenge 2027.docx");
    assert.equal(document.fileType, "DOCX");
    assert.equal(document.file.sizeBytes, ECO.byteLength);
    assert.equal(document.file.pageCount, null, "DOCX has no fixed pages");
    assert.ok(document.wordCount > 1000, `${document.wordCount} words`);
    assert.equal(document.chunkCount, body.chunkCount);

    // The stored file opens and is byte-for-byte the uploaded file.
    const opened = await fileRoute.GET(request(`/api/documents/${document.id}/file`), params(document.id));
    assert.equal(opened.status, 200);
    assert.equal(opened.headers.get("content-type"), DOCX);
    assert.match(opened.headers.get("content-disposition"), /^inline; filename="Ecosentra AI Challenge 2027\.docx"/);
    assert.deepEqual(Buffer.from(await opened.arrayBuffer()), ECO);
  });
});

test("a long document (over the 120,000-character analysis limit) is saved whole and listed", async () => {
  const neon = fakeNeon();
  const sections = Array.from({ length: 900 }, (_, index) => `Bagian ${index + 1}. Ketentuan nomor ${index + 1} berlaku untuk seluruh peserta program dan wajib dibaca dengan saksama sebelum mendaftar ke panitia penyelenggara pada periode yang ditentukan. Peserta yang melanggar ketentuan ini dapat didiskualifikasi oleh panitia.`);
  const text = sections.join("\n\n");
  assert.ok(text.length > 200_000, `${text.length} characters`);
  await withBackend(neon, async () => {
    // The analysis pipeline still refuses it (one analysis run), with a clear message…
    const extract = await extractRoute.POST(new Request("http://localhost/api/extract", { method: "POST", body: uploadForm(Buffer.from(text), "panjang.txt", "text/plain") }));
    assert.equal(extract.status, 413);
    assert.match((await extract.json()).error, /120,000 character analysis limit/);
    // …but the library keeps the whole text and every passage.
    const response = await upload(Buffer.from(text), "panjang.txt", "text/plain");
    const body = await response.json();
    assert.equal(response.status, 201, JSON.stringify(body));
    const [document] = await list();
    assert.equal(document.charCount, text.length, "nothing was cut");
    assert.ok(document.chunkCount >= 900);
    assert.ok(neon.db.chunks.some((chunk) => chunk.text.includes("Bagian 900.")), "the last section is searchable");
  });
});

test("without migration 0003 the upload fails clearly and stores nothing; the list still loads", async () => {
  const neon = fakeNeon({ filesTable: false });
  await withBackend(neon, async () => {
    const response = await upload(ECO, "Ecosentra.docx", DOCX);
    const body = await response.json();
    assert.equal(response.status, 503);
    assert.equal(body.category, "schema_missing");
    assert.equal(body.stage, "saving");
    assert.match(body.error, /0003_document_files\.sql/);
    assert.equal(neon.db.documents.length, 0, "no document without its file: the transaction was rolled back");
    assert.equal(neon.db.chunks.length, 0);
    assert.deepEqual(await list(), []);
  });
});

test("extraction failures are reported before anything is saved", async () => {
  const neon = fakeNeon();
  await withBackend(neon, async () => {
    const empty = await upload(Buffer.alloc(0), "kosong.txt", "text/plain");
    assert.equal(empty.status, 400);
    const wrong = await upload(Buffer.from("GIF89a……"), "gambar.gif", "image/gif");
    assert.equal(wrong.status, 415);
    assert.equal((await wrong.json()).stage, "extraction");
    assert.equal(neon.db.documents.length, 0);
  });
});

test("delete goes through the backend: the document, its passages and its file are removed; other sessions cannot delete", async () => {
  const neon = fakeNeon();
  await withBackend(neon, async () => {
    const { documentId } = await (await upload(ECO, "Ecosentra.docx", DOCX)).json();
    const stranger = sessionCookieHeader(randomUUID()).split(";")[0];
    const denied = await documentRoute.DELETE(new Request(`http://localhost/api/documents/${documentId}`, { method: "DELETE", headers: { cookie: stranger } }), params(documentId));
    assert.equal(denied.status, 404);
    assert.equal(neon.db.documents.length, 1);

    const deleted = await documentRoute.DELETE(request(`/api/documents/${documentId}`, { method: "DELETE" }), params(documentId));
    assert.equal(deleted.status, 200);
    assert.deepEqual([neon.db.documents.length, neon.db.chunks.length, neon.db.files.length], [0, 0, 0]);
    assert.deepEqual(await list(), [], "gone after a reload too");
    assert.equal((await documentRoute.DELETE(request(`/api/documents/${documentId}`, { method: "DELETE" }), params(documentId))).status, 404);
    assert.equal((await documentRoute.DELETE(request("/api/documents/not-an-id", { method: "DELETE" }), params("not-an-id"))).status, 400);
  });
});

test("Compare returns document profiles and their differences, not the documents' contents", async () => {
  const neon = fakeNeon();
  await withBackend(neon, async () => {
    const a = (await (await upload(ECO, "Ecosentra AI Challenge 2027.docx", DOCX)).json()).documentId;
    const b = (await (await upload(OTHER, "Panduan Hibah Tunas Inovasi 2027.docx", DOCX)).json()).documentId;
    const response = await profilesRoute.POST(request("/api/documents/profiles", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ documentIds: [a, b] }) }));
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.equal(body.basis, "metadata-and-opening");
    assert.deepEqual(body.profiles.map((profile) => profile.id), [a, b]);
    for (const profile of body.profiles) {
      assert.ok(profile.sizeBytes > 0 && profile.wordCount > 0 && profile.passages > 0 && profile.charCount > 0);
      assert.ok(profile.purpose === null || profile.purpose.length <= 330);
    }
    assert.equal(body.profiles[0].kind, "Competition");
    assert.equal(body.profiles[1].kind, "Guidelines");
    assert.ok(body.differences.some((line) => /similar length|longest text/.test(line)), body.differences.join("\n"));
    assert.ok(body.differences.some((line) => /different kinds of document/.test(line)), "a competition and grant guidelines are told apart");
    assert.ok(body.differences.some((line) => /uploaded first/.test(line)));
    // The whole response is a short profile: the contact section near the end of the document is not in it.
    assert.ok(JSON.stringify(body).length < 6_000, `${JSON.stringify(body).length} bytes`);
    assert.equal(JSON.stringify(body).includes("Rendra Kusuma Baharuddin"), false);
    const one = await profilesRoute.POST(request("/api/documents/profiles", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ documentIds: [a] }) }));
    assert.equal(one.status, 400, "two or more documents are needed");
  });
});

test("profile description uses only the document's own text and says when it read the opening only", () => {
  const profile = buildProfile({ id: "x", name: "notice.txt", fileType: "TXT", createdAt: "2027-01-01T00:00:00Z", chunkCount: 3, file: null, wordCount: 0, charCount: 50_000,
    opening: "PENGUMUMAN BEASISWA DAERAH 2027\n\n1. Ketentuan Umum\n\nBeasiswa ini diberikan kepada mahasiswa aktif yang berdomisili di kabupaten dan memenuhi persyaratan akademik yang ditetapkan panitia." });
  assert.equal(profile.title, "PENGUMUMAN BEASISWA DAERAH 2027");
  assert.equal(profile.kind, "Announcement");
  assert.match(profile.purpose, /^Beasiswa ini diberikan kepada mahasiswa aktif/);
  assert.deepEqual(profile.headings, ["1. Ketentuan Umum"]);
  assert.equal(profile.partial, true);
  assert.equal(profile.sizeBytes, null, "documents saved before files were stored have no size, never a guessed one");
});

test("feedback is a follow-up asking for more: it keeps the earlier question's topic and retrieves more of it", async () => {
  const neon = fakeNeon();
  await withBackend(neon, async () => {
    await upload(ECO, "Ecosentra.docx", DOCX);
    const chunks = neon.db.chunks.map((chunk) => ({ documentId: chunk.document, documentName: "Ecosentra", chunkId: chunk.chunkId, text: chunk.text, pageNumber: null, sourceText: "", retrievalScore: 0 }));
    const history = [{ role: "user", content: "Apa syarat peserta Divisi Mahasiswa?" }, { role: "assistant", content: "Mahasiswa aktif D3, D4 atau S1." }];
    const plain = selectContext("Saya masih belum memahami bagian ini, tolong pakai bahasa sederhana", chunks, history);
    const feedback = selectContext("Saya masih belum memahami bagian ini, tolong pakai bahasa sederhana", chunks, history, { feedback: true });
    assert.equal(feedback.stats.followUp, true);
    assert.equal(expandQuery("Jawaban ini terlalu singkat", history, true).complete, true);
    assert.ok(feedback.stats.selected >= plain.stats.selected);
    assert.match(feedback.chunks.map((chunk) => chunk.text).join("\n"), /Mahasiswa magister dan doktor tidak memenuhi syarat/);
  });
});

test("feedback through /api/documents/ask: the model gets feedback, the earlier turns and the previously cited passage", async () => {
  const neon = fakeNeon();
  process.env.OPENROUTER_API_KEY = "test-only-placeholder";
  try {
    await withBackend(neon, async (sent) => {
      const { documentId } = await (await upload(ECO, "Ecosentra.docx", DOCX)).json();
      const contact = neon.db.chunks.find((chunk) => chunk.text.includes("Narahubung Divisi Mahasiswa"));
      const history = [
        { role: "user", content: "Siapa narahubung Divisi Mahasiswa?" },
        { role: "assistant", content: `Sdr. Rendra Kusuma Baharuddin.\n\nSumber yang dikutip: “${contact.text.slice(0, 120)}” (Ecosentra.docx)` },
      ];
      const response = await askRoute.POST(request("/api/documents/ask", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
        question: "Jawabanmu belum menjawab pertanyaan saya: bagaimana cara menghubunginya?", documentIds: [documentId], consentToOpenRouter: true, feedback: true, citedChunkIds: [contact.chunkId], history,
      }) }));
      const body = await response.json();
      assert.equal(response.status, 200, JSON.stringify(body));
      const payload = JSON.parse(sent[0].messages.at(-1).content);
      assert.equal(payload.feedback, true);
      assert.equal(payload.answerStyle, "complete");
      assert.deepEqual(payload.conversation.map((turn) => turn.role), ["user", "assistant"]);
      assert.match(payload.conversation[1].content, /Sumber yang dikutip/);
      assert.ok(JSON.stringify(payload.evidence).includes(contact.chunkId), "the passage the previous answer cited is still evidence");
      assert.match(sent[0].messages[0].content, /When feedback is true/);
      assert.equal(body.retrieval.followUp, true);
    }, () => new Response(JSON.stringify({ model: "baidu/ernie-5.5-flash-preview:free", choices: [{ message: { content: JSON.stringify({ answer: "Hubungi narahubung melalui nomor yang tercantum.", insufficientEvidence: false, citations: [] }) }, finish_reason: "stop" }] }), { status: 200, headers: { "Content-Type": "application/json" } }));
  } finally { delete process.env.OPENROUTER_API_KEY; }
});

test("feedback turns are saved in history and reopen as feedback", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const reopened = documentConversationFrom([
    { role: "user", content: "Apa syaratnya?", mode: "documents", basis: encodeBasis([id]) },
    { role: "assistant", content: "Mahasiswa aktif.", mode: "documents", basis: encodeBasis([id], []) },
    { role: "user", content: "Jawaban ini terlalu singkat.", mode: "documents", basis: encodeBasis([id], [], true) },
  ]);
  assert.deepEqual(reopened.documentIds, [id]);
  assert.deepEqual(reopened.turns.map((turn) => Boolean(turn.feedback)), [false, false, true]);
});
