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

export function planParts(source: string, targetChars = PART_TARGET_CHARS): DocumentPart[] {
  const paragraphs = documentParagraphs(source);
  const parts: DocumentPart[] = [];
  let buffer: string[] = [];
  let first = 0;
  const flush = (last: number) => {
    if (!buffer.length) return;
    parts.push({ index: parts.length + 1, firstParagraph: first, lastParagraph: last, text: buffer.join("\n\n") });
    buffer = [];
  };
  paragraphs.forEach((paragraph, offset) => {
    const number = offset + 1;
    if (paragraph.length > targetChars) {
      flush(number - 1);
      for (const piece of splitLongParagraph(paragraph, targetChars)) {
        parts.push({ index: parts.length + 1, firstParagraph: number, lastParagraph: number, text: piece });
      }
      return;
    }
    const length = buffer.reduce((sum, item) => sum + item.length + 2, 0);
    if (buffer.length && length + paragraph.length > targetChars) flush(number - 1);
    if (!buffer.length) first = number;
    buffer.push(paragraph);
  });
  flush(paragraphs.length);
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
  return scope ? `[${scope}]\n\n${part.text}` : part.text;
}
