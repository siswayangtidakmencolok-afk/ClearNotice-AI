import { splitSentences } from "../sentence-segmenter";
import { parseRow } from "../documents/table-units";

/**
 * Locates a model-supplied quote in the source document and returns the evidence span to cite.
 *
 * A quote is accepted only when it is literally present in ONE evidence unit (a paragraph, or one table
 * row; see lib/documents/docx-text.ts):
 * - Matching ignores case, whitespace (incl. NBSP), curly/straight quotes, dash variants, "×"/"x" and
 *   table cell separators. A quote may span the cells of one row, with or without the row's caption
 *   and column labels ("20 Juni 2027 23.59" matches "Tanggal: Minggu, 20 Juni 2027 | Waktu (WITA): 23.59").
 * - A quote of at least 20 characters may start and end anywhere inside the unit; a shorter one must be
 *   a whole sentence or a whole cell.
 * - A quote with almost no content ("5.", "Tidak.", "23.59") cannot support anything and is rejected.
 * - A quote shortened with an ellipsis is accepted when all fragments are found, in order, in one unit.
 * - The cited span is every sentence the quote touches. For a table row it is the whole row, with the
 *   cited cells recorded. When the first cited sentence refers back ("tersebut", "ini", "itu", "di
 *   atas"), the sentence before it is included; an answer that starts with a yes/no word cites the
 *   question paragraph before it as context.
 * - Quotes spanning two units (two paragraphs or two rows) are rejected.
 */

export function normalizeForMatch(value: string) {
  return value
    .normalize("NFKC")
    .replace(/[‘’‚‛′]/g, "'")
    .replace(/[“”„‟″]/g, "\"")
    .replace(/[‐-―−]/g, "-")
    .replace(/×/g, "x")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Comparison key: normalized, lower case, table cell separators and the brackets around a row's caption
 * ("[Tabel 5. …] No: 4 | …") treated as spaces, so a row quoted as written, or without its caption and
 * labels, matches the same unit.
 */
export function matchKey(value: string) {
  return normalizeForMatch(value).replace(/\s*[|[\]]\s*/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
}

const MIN_PARTIAL_QUOTE_CHARS = 20;
const MIN_FRAGMENT_CHARS = 8;
/** Words that make a sentence depend on the one before it. */
export const BACK_REFERENCE = /(?<![\p{L}])(?:tersebut|ini|itu|di atas(?!\s*\d))(?![\p{L}])|\bthe (?:above|aforementioned)\b/iu;
const YES_NO_ANSWER = /^(?:ya|tidak|bisa|boleh|yes|no)\b[.,!]/i;

type Range = { start: number; end: number };
type RowVariant = { key: string; cells: Range[] };
type IndexedSentence = { text: string; start: number; end: number; keyStart: number; keyEnd: number };
type IndexedUnit = {
  number: number;
  text: string;
  key: string;
  sentences: IndexedSentence[];
  /** Table rows only: the row as text with caption+labels, with labels, and values only. */
  variants?: RowVariant[];
  cellKeys?: string[];
};
export type SourceIndex = { units: IndexedUnit[] };
export type LocatedSpan = {
  paragraph: number;
  quote: string;
  /** Table rows: 0-based indexes of the cited cells. */
  cells?: number[];
  /** Text the span depends on (the question an answer belongs to, or the sentence it refers back to). */
  context?: { paragraph: number; quote: string };
};

function joinKeys(parts: string[]): RowVariant {
  const cells: Range[] = [];
  let key = "";
  for (const part of parts) {
    const value = matchKey(part);
    const start = key ? key.length + 1 : 0;
    key = key ? `${key} ${value}` : value;
    cells.push({ start, end: start + value.length });
  }
  return { key, cells };
}

export function buildSourceIndex(source: string): SourceIndex {
  const units = source.split(/\n\s*\n/).map((item) => item.trim()).filter(Boolean).map((text, offset): IndexedUnit => {
    const row = parseRow(text);
    if (row) {
      const labelled = joinKeys(row.cells.map((cell) => cell.text));
      const values = joinKeys(row.cells.map((cell) => cell.value));
      const withCaption = row.caption ? joinKeys([row.caption, ...row.cells.map((cell) => cell.text)]) : undefined;
      if (withCaption) withCaption.cells = withCaption.cells.slice(1);
      return {
        number: offset + 1,
        text,
        key: matchKey(text),
        sentences: [],
        variants: [labelled, values, ...(withCaption ? [withCaption] : [])],
        cellKeys: row.cells.flatMap((cell) => [matchKey(cell.value), matchKey(cell.text)]),
      };
    }
    const sentences: IndexedSentence[] = [];
    let cursor = 0;
    let keyLength = 0;
    for (const sentence of splitSentences(text)) {
      const start = text.indexOf(sentence, cursor);
      const end = start + sentence.length;
      cursor = end;
      const key = matchKey(sentence);
      if (!key) continue;
      const keyStart = keyLength ? keyLength + 1 : 0;
      sentences.push({ text: sentence, start, end, keyStart, keyEnd: keyStart + key.length });
      keyLength = keyStart + key.length;
    }
    return { number: offset + 1, text, key: sentences.map((sentence) => matchKey(sentence.text)).join(" "), sentences };
  });
  return { units };
}

/** Letters and digits in a quote; fewer than 6, or a single word without a digit, says nothing on its own. */
export function isTrivialQuote(key: string) {
  const content = key.replace(/[^\p{L}\p{N}]/gu, "");
  const words = key.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word));
  return content.length < 6 || (words.length < 2 && !/\d/.test(key));
}

function questionContext(index: SourceIndex, unit: IndexedUnit, quote: string): LocatedSpan["context"] {
  const previous = index.units[unit.number - 2];
  if (!previous || previous.variants) return undefined;
  if (YES_NO_ANSWER.test(quote.trim()) && /\?\s*$/.test(previous.text)) return { paragraph: previous.number, quote: previous.text };
  return undefined;
}

function sentenceSpan(index: SourceIndex, unit: IndexedUnit, keyFrom: number, keyTo: number): LocatedSpan {
  if (!unit.sentences.length) return { paragraph: unit.number, quote: unit.text };
  let first = Math.max(0, unit.sentences.findIndex((sentence) => sentence.keyEnd > keyFrom));
  let last = unit.sentences.length - 1;
  for (let i = unit.sentences.length - 1; i >= 0; i -= 1) {
    if (unit.sentences[i].keyStart < keyTo) { last = i; break; }
  }
  const refersBack = BACK_REFERENCE.test(unit.sentences[first].text);
  if (refersBack && first > 0) first -= 1;
  const quote = unit.text.slice(unit.sentences[first].start, unit.sentences[last].end);
  let context = questionContext(index, unit, quote);
  if (!context && refersBack && first === 0) {
    const previous = index.units[unit.number - 2];
    if (previous && !previous.variants) context = { paragraph: previous.number, quote: previous.text };
  }
  return { paragraph: unit.number, quote, ...(context ? { context } : {}) };
}

function rowSpan(unit: IndexedUnit, variant: RowVariant, keyFrom: number, keyTo: number): LocatedSpan {
  const cells = variant.cells.map((range, cell) => ({ range, cell }))
    .filter(({ range }) => range.end > keyFrom && range.start < keyTo).map(({ cell }) => cell);
  return { paragraph: unit.number, quote: unit.text, cells };
}

function findIn(unit: IndexedUnit, target: string, index: SourceIndex): LocatedSpan | undefined {
  if (unit.variants) {
    for (const variant of unit.variants) {
      const at = variant.key.indexOf(target);
      if (at >= 0 && (target.length >= MIN_PARTIAL_QUOTE_CHARS || unit.cellKeys!.includes(target))) return rowSpan(unit, variant, at, at + target.length);
    }
    return undefined;
  }
  if (target.length >= MIN_PARTIAL_QUOTE_CHARS) {
    const at = unit.key.indexOf(target);
    return at >= 0 ? sentenceSpan(index, unit, at, at + target.length) : undefined;
  }
  const sentence = unit.sentences.find((item) => matchKey(item.text) === target);
  return sentence ? sentenceSpan(index, unit, sentence.keyStart, sentence.keyEnd) : undefined;
}

/** `claim` (optional) picks between identical passages when the quote occurs more than once. */
export function locateQuote(index: SourceIndex, quote: string, claim?: string): LocatedSpan | undefined {
  const target = matchKey(quote);
  if (!target || isTrivialQuote(target)) return undefined;
  const fragments = target.split(/\s*(?:\.{3}|…)\s*/).map((item) => item.trim()).filter(Boolean);

  if (fragments.length > 1) {
    if (fragments.some((fragment) => fragment.length < MIN_FRAGMENT_CHARS)) return undefined;
    for (const unit of index.units) {
      for (const variant of unit.variants ?? [{ key: unit.key, cells: [] }]) {
        let cursor = 0;
        let from = -1;
        let ok = true;
        for (const fragment of fragments) {
          const at = variant.key.indexOf(fragment, cursor);
          if (at < 0) { ok = false; break; }
          if (from < 0) from = at;
          cursor = at + fragment.length;
        }
        if (ok) return unit.variants ? rowSpan(unit, variant, from, cursor) : sentenceSpan(index, unit, from, cursor);
      }
    }
    return undefined;
  }

  const found = index.units.map((unit) => findIn(unit, target, index)).filter((span): span is LocatedSpan => Boolean(span));
  if (found.length <= 1 || !claim) return found[0];
  // The same words occur in several places: cite the passage that best matches what the claim is about.
  const claimWords = new Set(matchKey(claim).match(/\p{L}{4,}/gu) ?? []);
  const overlap = (span: LocatedSpan) => new Set((matchKey(`${span.context?.quote ?? ""} ${span.quote}`).match(/\p{L}{4,}/gu) ?? []).filter((word) => claimWords.has(word))).size;
  return found.reduce((best, span) => (overlap(span) > overlap(best) ? span : best));
}

/** The first unit containing `value` (case-insensitive, or by digits for phone numbers), cited as a sentence or as its row. */
export function locateValue(index: SourceIndex, value: string, digitsOnly = false): LocatedSpan | undefined {
  const digits = (text: string) => text.replace(/\D/g, "");
  const wanted = digitsOnly ? digits(value) : matchKey(value);
  if (!wanted) return undefined;
  const contains = (text: string) => digitsOnly ? digits(text).includes(wanted) : matchKey(text).includes(wanted);
  for (const unit of index.units) {
    if (!contains(unit.text)) continue;
    if (unit.variants) {
      const cells = parseRow(unit.text)!.cells.map((cell, i) => (contains(cell.value) ? i : -1)).filter((i) => i >= 0);
      return { paragraph: unit.number, quote: unit.text, cells };
    }
    const sentence = unit.sentences.find((item) => contains(item.text));
    return sentence ? sentenceSpan(index, unit, sentence.keyStart, sentence.keyEnd) : { paragraph: unit.number, quote: unit.text };
  }
  return undefined;
}
