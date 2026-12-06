import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { getDocument, GlobalWorkerOptions } from "pdfjs-dist/legacy/build/pdf.mjs";
import { pdfPageParagraphs } from "./pdf-paragraphs";
import { docxParagraphs } from "./docx-text";
import { detectUploadType, UNSUPPORTED_UPLOAD_MESSAGE, type UploadExtension } from "./upload-type";

/** Largest upload a serverless request reliably carries. */
export const MAX_FILE_SIZE = 4 * 1024 * 1024;
const MIN_PDF_TEXT_CHARS = 40;

const requireFromApp = createRequire(`${process.cwd()}/package.json`);
GlobalWorkerOptions.workerSrc = pathToFileURL(requireFromApp.resolve("pdfjs-dist/legacy/build/pdf.worker.mjs")).href;

export const MIME_TYPES: Record<UploadExtension, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain; charset=utf-8",
};

export type ExtractedFile = {
  ok: true;
  extension: UploadExtension;
  bytes: Uint8Array;
  source: string;
  paragraphPages: Array<number | null>;
  paragraphCount: number;
  /** PDF page count; DOCX and TXT have no fixed pages. */
  pageCount: number | null;
};
export type ExtractionFailure = { ok: false; status: number; error: string; unexpected?: boolean };

/**
 * Text of an uploaded PDF, DOCX or TXT file, one paragraph per block (PDF paragraphs keep their page).
 * `maxChars` is the longest text the caller accepts; longer text is refused with a clear message, never cut.
 */
export async function extractFile(file: File, maxChars: number): Promise<ExtractedFile | ExtractionFailure> {
  if (file.size === 0) return { ok: false, status: 400, error: "The selected document is empty." };
  if (file.size > MAX_FILE_SIZE) return { ok: false, status: 413, error: "Documents must be 4 MB or smaller for reliable serverless upload." };
  const bytes = new Uint8Array(await file.arrayBuffer());
  // Phones often label valid files "" or application/octet-stream; the content decides (upload-type.ts).
  const extension = detectUploadType(file.name, file.type, bytes);
  if (!extension) return { ok: false, status: 415, error: UNSUPPORTED_UPLOAD_MESSAGE };
  try {
    const paragraphs: string[] = [];
    const paragraphPages: Array<number | null> = [];
    let pageCount: number | null = null;
    if (extension === "pdf") {
      // pdf.js may take ownership of the buffer it is given; the caller keeps `bytes` for storage.
      const pdf = await getDocument({ data: bytes.slice(), useSystemFonts: true }).promise;
      pageCount = pdf.numPages;
      for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
        const page = await pdf.getPage(pageNumber);
        const content = await page.getTextContent();
        // Keep paragraph structure inside each page so evidence quotes map to a paragraph and page.
        for (const paragraph of pdfPageParagraphs(content.items.filter((item) => "str" in item))) {
          paragraphs.push(paragraph);
          paragraphPages.push(pageNumber);
        }
      }
    } else if (extension === "docx") {
      // Table rows stay one paragraph each ("cell | cell | cell"); see lib/documents/docx-text.ts.
      for (const paragraph of await docxParagraphs(Buffer.from(bytes))) { paragraphs.push(paragraph); paragraphPages.push(null); }
    } else {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/\r\n?/g, "\n");
      for (const paragraph of text.split(/\n\s*\n/).map((item) => item.trim()).filter(Boolean)) { paragraphs.push(paragraph); paragraphPages.push(null); }
    }
    const source = paragraphs.join("\n\n").trim();
    if (!source) return { ok: false, status: 422, error: extension === "pdf" ? "This PDF has no selectable text. It may be scanned or image-only; OCR is not supported yet." : "No readable text was found in this document." };
    if (extension === "pdf" && source.length < MIN_PDF_TEXT_CHARS) return { ok: false, status: 422, error: "This PDF has too little selectable text. It may be scanned or image-only; OCR is not supported yet." };
    if (source.length > maxChars) return { ok: false, status: 413, error: `Extracted text is over the ${maxChars.toLocaleString("en-US")} character limit. Upload a shorter document.` };
    return { ok: true, extension, bytes, source, paragraphPages, paragraphCount: paragraphs.length, pageCount };
  } catch (error) {
    if (error instanceof TypeError) return { ok: false, status: 422, error: "The text file is not valid UTF-8. Save it as UTF-8 and upload again." };
    return { ok: false, status: 422, error: "The document could not be extracted. Check that it is not damaged or password-protected.", unexpected: true };
  }
}

export function wordCount(text: string) {
  return text.match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu)?.length ?? 0;
}
