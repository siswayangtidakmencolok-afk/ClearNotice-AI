// Mobile uploads: phones often label valid files "" or application/octet-stream (DOCX sometimes
// application/zip). /api/extract decides by content, so those files are extracted, while files whose
// bytes do not match their extension are still rejected. Runs the real route; no network.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

for (const key of ["SENTRY_DSN", "NEXT_PUBLIC_SENTRY_DSN"]) delete process.env[key];
const { detectUploadType, contentMatches } = await import("../lib/documents/upload-type.ts");
const { POST: extractRoute } = await import("../app/api/extract/route.ts");

const DOCX = new Uint8Array(readFileSync(new URL("./fixtures/ecosentra-v2.docx", import.meta.url)));
const TXT = new TextEncoder().encode("Batas akhir pendaftaran adalah 30 Juli 2027 pukul 23.59 WIB.\n\nPeserta wajib mahasiswa aktif.");

/** A minimal one-page PDF with selectable text (pdf.js rebuilds the cross-reference table). */
function tinyPdf(text) {
  const stream = `BT /F1 12 Tf 40 760 Td (${text}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let body = "%PDF-1.4\n";
  const offsets = [];
  objects.forEach((object, index) => { offsets.push(body.length); body += `${index + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(body);
}
const PDF = tinyPdf("Batas akhir pengiriman proposal adalah 30 Juli 2027 pukul 23.59 WIB melalui portal.");

const extract = async (name, type, bytes) => {
  const form = new FormData();
  form.set("file", new File([bytes], name, { type }));
  const response = await extractRoute(new Request("http://local/api/extract", { method: "POST", body: form }));
  return { status: response.status, body: await response.json() };
};

test("content signatures: PDF header, ZIP container, UTF-8 text", () => {
  assert.equal(contentMatches("pdf", PDF), true);
  assert.equal(contentMatches("docx", DOCX), true);
  assert.equal(contentMatches("txt", TXT), true);
  assert.equal(contentMatches("pdf", TXT), false);
  assert.equal(contentMatches("docx", PDF), false);
  assert.equal(contentMatches("txt", DOCX), false, "binary (NUL bytes) is not text");
  assert.equal(contentMatches("txt", new Uint8Array([0xc3, 0x28, 0x41])), false, "invalid UTF-8");
});

test("upload type: exact labels as before; generic mobile labels only with matching content", () => {
  // Exact labels (desktop pickers): unchanged.
  assert.equal(detectUploadType("a.pdf", "application/pdf", PDF), "pdf");
  assert.equal(detectUploadType("a.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", DOCX), "docx");
  assert.equal(detectUploadType("a.txt", "text/plain; charset=utf-8", TXT), "txt");
  assert.equal(detectUploadType("A.PDF", "application/pdf", PDF), "pdf", "upper-case extension");
  // Generic labels phones send: accepted when the bytes match.
  for (const label of ["", "application/octet-stream"]) {
    assert.equal(detectUploadType("a.pdf", label, PDF), "pdf");
    assert.equal(detectUploadType("a.docx", label, DOCX), "docx");
    assert.equal(detectUploadType("a.txt", label, TXT), "txt");
  }
  assert.equal(detectUploadType("a.docx", "application/zip", DOCX), "docx");
  // A name without an extension (some Android pickers): the exact label and the bytes must agree.
  assert.equal(detectUploadType("document", "application/pdf", PDF), "pdf");
  assert.equal(detectUploadType("document", "application/octet-stream", PDF), undefined, "nothing names the type");
  // Rejected: wrong content behind a generic label, contradicting labels, unsupported types.
  assert.equal(detectUploadType("a.pdf", "application/octet-stream", TXT), undefined);
  assert.equal(detectUploadType("a.docx", "", TXT), undefined);
  assert.equal(detectUploadType("a.txt", "", DOCX), undefined);
  assert.equal(detectUploadType("a.pdf", "image/png", PDF), undefined, "a specific label that contradicts the extension");
  assert.equal(detectUploadType("a.png", "image/png", PDF), undefined);
  assert.equal(detectUploadType("a.doc", "application/msword", DOCX), undefined, "legacy .doc is not supported");
});

test("/api/extract: valid files with mobile labels are extracted (were HTTP 415 before)", async () => {
  for (const [name, type, bytes, fileType] of [
    ["pengumuman.txt", "", TXT, "TXT"],
    ["pengumuman.txt", "application/octet-stream", TXT, "TXT"],
    ["panduan.docx", "application/octet-stream", DOCX, "DOCX"],
    ["panduan.docx", "", DOCX, "DOCX"],
    ["panduan.docx", "application/zip", DOCX, "DOCX"],
    ["proposal.pdf", "application/octet-stream", PDF, "PDF"],
    ["proposal.pdf", "application/pdf", PDF, "PDF"],
  ]) {
    const { status, body } = await extract(name, type, bytes);
    assert.equal(status, 200, `${name} as ${JSON.stringify(type)}: ${body.error ?? ""}`);
    assert.equal(body.fileType, fileType);
    assert.ok(body.source.length > 20);
    assert.equal(body.paragraphPages.length, body.source.split(/\n\s*\n/).length);
  }
  const pdf = await extract("proposal.pdf", "", PDF);
  assert.match(pdf.body.source, /30 Juli 2027/);
  assert.deepEqual(pdf.body.paragraphPages, [1], "page numbers come from the PDF");
});

test("/api/extract: unsupported and mislabelled files get a clear error, never a result", async () => {
  for (const [name, type, bytes] of [
    ["foto.png", "image/png", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])],
    ["proposal.pdf", "application/octet-stream", TXT],
    ["panduan.docx", "", TXT],
    ["lama.doc", "application/msword", DOCX],
  ]) {
    const { status, body } = await extract(name, type, bytes);
    assert.equal(status, 415, name);
    assert.match(body.error, /Unsupported document type\. Choose a PDF, DOCX, or TXT file\./);
    assert.equal(body.source, undefined);
  }
  const empty = await extract("kosong.txt", "text/plain", new Uint8Array());
  assert.equal(empty.status, 400);
  // Exact label but damaged content: the parser rejects it as before.
  const damaged = await extract("rusak.pdf", "application/pdf", new TextEncoder().encode("MZ not a pdf"));
  assert.equal(damaged.status, 422);
});
