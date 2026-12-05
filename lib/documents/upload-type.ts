/**
 * Decides which supported document type an uploaded file is: PDF, DOCX or TXT.
 *
 * The browser's MIME label is not reliable on phones: Android file managers, Google Drive, WhatsApp
 * downloads and some iOS share sheets report "" or "application/octet-stream" (DOCX sometimes
 * "application/zip") for valid files. Those labels are accepted when the bytes match the type
 * named by the extension, so a label alone never decides. A specific label that contradicts the
 * extension (for example "image/png" on a ".pdf") is still rejected.
 */
export type UploadExtension = "pdf" | "docx" | "txt";

const EXACT_MIME: Record<UploadExtension, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain",
};
/** Labels phones use when they do not know the type; accepted only with matching content. */
const GENERIC_MIME = new Set(["", "application/octet-stream", "binary/octet-stream", "application/x-download", "application/force-download"]);
const ZIP_MIME = new Set(["application/zip", "application/x-zip-compressed", "application/x-zip"]);

export const UNSUPPORTED_UPLOAD_MESSAGE = "Unsupported document type. Choose a PDF, DOCX, or TXT file.";

function startsWith(bytes: Uint8Array, signature: number[], offset = 0) {
  return signature.every((value, index) => bytes[offset + index] === value);
}

/** The content matches the type: PDF header, ZIP container (DOCX), or UTF-8 text without NUL bytes. */
export function contentMatches(extension: UploadExtension, bytes: Uint8Array) {
  if (extension === "pdf") {
    // "%PDF-" must appear within the first 1024 bytes (PDF 32000-1, annex H).
    const head = bytes.subarray(0, 1024);
    for (let index = 0; index + 5 <= head.length; index += 1) if (startsWith(head, [0x25, 0x50, 0x44, 0x46, 0x2d], index)) return true;
    return false;
  }
  if (extension === "docx") return startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]);
  const sample = bytes.subarray(0, 64 * 1024);
  if (sample.includes(0)) return false;
  try {
    // A cut multi-byte character at the end of the sample is not an error.
    new TextDecoder("utf-8", { fatal: true }).decode(sample.length < bytes.length ? sample.subarray(0, Math.max(0, sample.length - 4)) : sample);
    return true;
  } catch {
    return false;
  }
}

/** Normalised MIME label: lower case, without parameters ("text/plain; charset=utf-8" → "text/plain"). */
const baseMime = (mime: string) => mime.split(";")[0].trim().toLowerCase();

/**
 * The supported type of an upload, or undefined when it is not a supported document.
 * - A known extension with its exact MIME label is accepted as before (the parser still checks it).
 * - A known extension with a generic label ("" / octet-stream; ZIP labels for DOCX) is accepted only
 *   when the bytes match the type.
 * - A file name without a known extension is accepted when its exact MIME label and bytes agree
 *   (some Android pickers give names without an extension).
 */
export function detectUploadType(name: string, mime: string, bytes: Uint8Array): UploadExtension | undefined {
  const label = baseMime(mime);
  const extension = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  if (extension === "pdf" || extension === "docx" || extension === "txt") {
    if (label === EXACT_MIME[extension]) return extension;
    const generic = GENERIC_MIME.has(label) || (extension === "docx" && ZIP_MIME.has(label));
    return generic && contentMatches(extension, bytes) ? extension : undefined;
  }
  if (extension && name.length - extension.length > 1) return undefined;
  const byLabel = (Object.keys(EXACT_MIME) as UploadExtension[]).find((key) => EXACT_MIME[key] === label);
  return byLabel && contentMatches(byLabel, bytes) ? byLabel : undefined;
}
