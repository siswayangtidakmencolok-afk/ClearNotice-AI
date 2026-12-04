/**
 * Table-row evidence units as text (see docx-text.ts):
 *   "[Caption] Label: value | Label: value"   (table with a header row)
 *   "[Caption] Key | Value"                   (key–value table without a header row)
 * Shared by the server (evidence matching, chunk planning) and the browser (Source Document rendering),
 * so both read the same structure from the same text.
 */
export const TABLE_CELL_SEPARATOR = " | ";

export type RowCell = { label?: string; value: string; text: string };
export type ParsedRow = { caption?: string; cells: RowCell[] };

const CAPTION_PREFIX = /^\[([^\]]{1,200})\]\s+/;
/** "Label: value" — a short label without its own colon or full stop. */
const LABELLED = /^([^:.|]{1,60}):\s([\s\S]*)$/;

export function isTableRow(paragraph: string) {
  return paragraph.includes(TABLE_CELL_SEPARATOR);
}

export function parseRow(paragraph: string): ParsedRow | undefined {
  if (!isTableRow(paragraph)) return undefined;
  const captionMatch = paragraph.match(CAPTION_PREFIX);
  const body = captionMatch ? paragraph.slice(captionMatch[0].length) : paragraph;
  const cells = body.split(TABLE_CELL_SEPARATOR).map((text) => {
    const labelled = text.match(LABELLED);
    return labelled ? { label: labelled[1].trim(), value: labelled[2].trim(), text } : { value: text.trim(), text };
  });
  return { caption: captionMatch?.[1], cells };
}

/** The row's cell values only (no caption, no labels), joined by spaces: what a model usually quotes. */
export function rowValues(paragraph: string) {
  const row = parseRow(paragraph);
  return row ? row.cells.map((cell) => cell.value) : [paragraph];
}

/** The row without its caption: "Label: value | Label: value". */
export function rowWithoutCaption(paragraph: string) {
  const match = paragraph.match(CAPTION_PREFIX);
  return match ? paragraph.slice(match[0].length) : paragraph;
}
