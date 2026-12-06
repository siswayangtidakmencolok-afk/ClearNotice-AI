import type { DocumentChunk } from "./types";

const MAX_CHUNK_LENGTH = 1_200;

/**
 * Sentence spans of a paragraph: a sentence ends at . ! ? followed by whitespace, so the dots inside
 * "panitia@example.org", "Rp100.000", "3,25" or a URL never split it. Spans are offsets into the paragraph.
 */
function sentenceSpans(paragraph: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  const end = /[.!?]+(?=\s)/g;
  let start = 0;
  for (let match = end.exec(paragraph); match; match = end.exec(paragraph)) {
    const stop = match.index + match[0].length;
    spans.push([start, stop]);
    start = stop;
  }
  if (start < paragraph.length) spans.push([start, paragraph.length]);
  return spans;
}

/**
 * Passages for retrieval and citations. Each passage is an exact slice of one source paragraph (whitespace
 * inside it included), so a verbatim quote of the source can be verified against its passage; sentences are
 * grouped up to MAX_CHUNK_LENGTH, and a single longer sentence is cut into pieces of that length.
 */
export function chunkDocument(input: {
  documentId: string;
  documentName: string;
  sourceText: string;
  paragraphPages?: Array<number | null>;
}): DocumentChunk[] {
  const paragraphs = input.sourceText.split(/\n\s*\n/).map((text) => text.trim()).filter(Boolean);
  const chunks: DocumentChunk[] = [];
  paragraphs.forEach((paragraph, paragraphIndex) => {
    const pageNumber = input.paragraphPages?.[paragraphIndex] ?? null;
    const push = (text: string) => {
      const normalized = text.trim();
      if (!normalized) return;
      chunks.push({
        documentId: input.documentId,
        documentName: input.documentName,
        chunkId: `${input.documentId}:${chunks.length + 1}`,
        text: normalized,
        pageNumber,
        sourceText: input.sourceText,
        retrievalScore: 0,
      });
    };
    let groupStart = -1;
    let groupEnd = -1;
    const flush = () => { if (groupStart >= 0) push(paragraph.slice(groupStart, groupEnd)); groupStart = -1; groupEnd = -1; };
    for (const [start, stop] of sentenceSpans(paragraph)) {
      if (stop - start > MAX_CHUNK_LENGTH) {
        flush();
        for (let offset = start; offset < stop; offset += MAX_CHUNK_LENGTH) push(paragraph.slice(offset, Math.min(stop, offset + MAX_CHUNK_LENGTH)));
        continue;
      }
      if (groupStart >= 0 && stop - groupStart > MAX_CHUNK_LENGTH) flush();
      if (groupStart < 0) groupStart = start;
      groupEnd = stop;
    }
    flush();
  });
  return chunks;
}
