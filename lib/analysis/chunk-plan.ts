import { isTableRow, TABLE_CELL_SEPARATOR } from "../documents/table-units";

/**
 * Splits a document into parts for analysis. Shared by the browser (to send parts) and the server
 * (to validate them and to report coverage).
 *
 * - Paragraphs are numbered exactly as the evidence mapper numbers them (blank-line separated,
 *   trimmed, empty ones removed), so part ranges and evidence anchors use the same paragraph IDs.
 * - Parts keep whole paragraphs; a paragraph longer than the part size is split at sentence (or, as a
 *   last resort, word) boundaries. Every character of every paragraph belongs to exactly one part:
 *   nothing is truncated.
 * - The part size is measured, not arbitrary: Ariaseta qwen3.7-plus writes ~55-60 output tokens/s and a
 *   ~6,000-character part produced up to 3,100 output tokens (52 s, 2026-12-03), and a dense
 *   ~3,500-character part (team, funding and schedule rules) still exceeded Ariaseta's 33 s share of
 *   the budget. ~3,000 characters keeps a part's analysis inside it.
 */
export const PART_TARGET_CHARS = 3_000;
/**
 * Most text a user may paste or extract (the UI and API limit). Separate from provider request limits
 * (lib/ai/request-size.ts): a document of this size is analysed in parts.
 */
export const MAX_SOURCE_CHARS = 120_000;
/** Largest part text the part endpoint accepts (a part plus slack for one long sentence). */
export const PART_MAX_CHARS = 6_000;

export type DocumentPart = {
  /** 1-based. */
  index: number;
  /** 1-based paragraph numbers, inclusive. A split long paragraph gives several parts with the same number. */
  firstParagraph: number;
  lastParagraph: number;
  text: string;
};

export function documentParagraphs(source: string) {
  return source.split(/\n\s*\n/).map((item) => item.trim()).filter(Boolean);
}

/** Splits one over-long paragraph into pieces of at most `limit` characters, at sentence or word boundaries. */
function splitLongParagraph(paragraph: string, limit: number): string[] {
  const sentences = paragraph.match(/[^.!?]+(?:[.!?]+|$)\s*/g) ?? [paragraph];
  const pieces: string[] = [];
  let current = "";
  const push = () => { if (current.trim()) pieces.push(current.trim()); current = ""; };
  for (const sentence of sentences) {
    if (sentence.length > limit) {
      push();
      // A single sentence longer than the limit: split between words.
      let chunk = "";
      for (const word of sentence.split(/(\s+)/)) {
        if (chunk.length + word.length > limit && chunk.trim()) { pieces.push(chunk.trim()); chunk = ""; }
        chunk += word;
      }
      if (chunk.trim()) pieces.push(chunk.trim());
      continue;
    }
    if (current.length + sentence.length > limit) push();
    current += sentence;
  }
  push();
  return pieces;
}

/** Table-row units (see lib/documents/table-units.ts). Kept whole: a row is never split across parts. */
const isRow = (paragraph: string) => isTableRow(paragraph);
/** The caption prefix of a row, used to tell consecutive tables apart. */
const tableKey = (paragraph: string) => (paragraph.match(/^\[[^\]]{1,200}\]/)?.[0] ?? "") + "#" + paragraph.split(TABLE_CELL_SEPARATOR).length;
/**
 * A heading or caption: a short line that does not end like a sentence ("5.  Format dan Tahapan",
 * "Tabel 5. Jadwal Kegiatan", "TG-1  Proposal Teknis"). A part never ends with one.
 */
export function isHeadingLike(paragraph: string) {
  return !isRow(paragraph) && paragraph.length <= 120 && !/[.;,!?:]["'”’)]?$/.test(paragraph.trim()) && !/\n/.test(paragraph);
}

/**
 * Plans parts of about `targetChars`:
 * - whole paragraphs and whole table rows only (an over-long body paragraph is split at sentences; a
 *   table row never is);
 * - a table that fits in one part is not split; a larger one is split between rows. Every row unit
 *   repeats its table caption and column labels, so a part that continues a table starts with them;
 * - a part never ends with a heading or caption: it moves to the next part with its content.
 */
export function planParts(source: string, targetChars = PART_TARGET_CHARS): DocumentPart[] {
  const paragraphs = documentParagraphs(source);
  const parts: DocumentPart[] = [];
  let buffer: string[] = [];
  let first = 0;
  const length = () => buffer.reduce((sum, item) => sum + item.length + 2, 0);
  /** Ends the current part before paragraph `next` (1-based), carrying trailing headings into the next part. */
  const flush = (next: number) => {
    if (!buffer.length) return;
    let carry = 0;
    while (carry < buffer.length - 1 && isHeadingLike(buffer[buffer.length - 1 - carry])) carry += 1;
    const kept = buffer.slice(0, buffer.length - carry);
    const carried = buffer.slice(buffer.length - carry);
    parts.push({ index: parts.length + 1, firstParagraph: first, lastParagraph: next - 1 - carry, text: kept.join("\n\n") });
    buffer = carried;
    first = next - carry;
  };
  // Length of the table that starts at `offset` (0-based), or 0 when that paragraph is not a table's first row.
  const tableLength = (offset: number) => {
    if (!isRow(paragraphs[offset]) || (offset > 0 && isRow(paragraphs[offset - 1]) && tableKey(paragraphs[offset - 1]) === tableKey(paragraphs[offset]))) return 0;
    let total = 0;
    for (let i = offset; i < paragraphs.length && isRow(paragraphs[i]) && tableKey(paragraphs[i]) === tableKey(paragraphs[offset]); i += 1) total += paragraphs[i].length + 2;
    return total;
  };

  paragraphs.forEach((paragraph, offset) => {
    const number = offset + 1;
    if (paragraph.length > targetChars && !isRow(paragraph)) {
      flush(number);
      // Headings carried into this position belong with the long paragraph's first piece.
      const pieces = splitLongParagraph(paragraph, targetChars);
      if (buffer.length) pieces[0] = `${buffer.join("\n\n")}\n\n${pieces[0]}`;
      const from = buffer.length ? first : number;
      buffer = [];
      pieces.forEach((piece, position) => {
        parts.push({ index: parts.length + 1, firstParagraph: position === 0 ? from : number, lastParagraph: number, text: piece });
      });
      return;
    }
    const table = tableLength(offset);
    // Keep a table that fits in one part together: start a new part before it rather than inside it.
    if (buffer.length && table && table <= targetChars && length() + table > targetChars) flush(number);
    else if (buffer.length && length() + paragraph.length > targetChars) flush(number);
    if (!buffer.length) first = number;
    buffer.push(paragraph);
  });
  if (buffer.length) parts.push({ index: parts.length + 1, firstParagraph: first, lastParagraph: paragraphs.length, text: buffer.join("\n\n") });
  return parts;
}

/**
 * Text sent to the provider for one part. The header is instructions only; the evidence mapper checks
 * quotes against the original document, so text from the header can never become evidence.
 */
export function partPrompt(part: Pick<DocumentPart, "index" | "firstParagraph" | "lastParagraph" | "text">, total: number) {
  const scope = total > 1
    ? `This is part ${part.index} of ${total} of one document (paragraphs ${part.firstParagraph}-${part.lastParagraph}). Extract only what this part states; other parts are analysed separately. Leave unknowns and nextSteps empty. Write overview.summary as one sentence about this part.${part.index === 1 ? "" : " Leave translation.summary empty and translation.keyPoints empty."}`
    : "";
  // Table rows are single lines ("[Caption] Column: value | Column: value"); say so, so a fact taken from
  // a row is quoted from that one row.
  const tables = part.text.split(/\n\s*\n/).some((paragraph) => isTableRow(paragraph))
    ? "Table rows are written on one line as \"[Table caption] Column: value | Column: value\". Quote a fact from a table with the values of its own row only, never across two rows."
    : "";
  const header = [scope, tables].filter(Boolean).join(" ");
  return header ? `[${header}]\n\n${part.text}` : part.text;
}
