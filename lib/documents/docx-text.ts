import mammoth from "mammoth";
import { TABLE_CELL_SEPARATOR } from "./table-units";

/**
 * DOCX text extraction that keeps table rows together.
 *
 * mammoth's extractRawText emits every paragraph inside a table cell as its own paragraph, so a table
 * row ("Deadline | 20 June | 23.59") became several unrelated paragraphs: a date lost its activity, an
 * amount lost its award and column, and a quote that kept a row together could not be verified.
 *
 * Body paragraphs are produced exactly as extractRawText produces them (same tree, same rules). Each
 * table row becomes ONE paragraph (an evidence unit):
 *
 *   [Tabel 5. Jadwal Kegiatan] No: 4 | Kegiatan: Batas pengumpulan proposal teknis | Tanggal: Minggu, 20 Juni 2027 | Waktu (WITA): 23.59
 *
 * - "[…]" is the table caption: the paragraph just before the table when it is a caption ("Tabel 5. …")
 *   or a heading. The caption paragraph itself is also kept as an ordinary paragraph.
 * - "Label: " is the column heading from the table's header row. A header row is a first row in bold,
 *   or a first row marked as a repeating header whose cells are all short; it is not repeated as its
 *   own unit. Two-column key–value tables without a header row stay "Key | Value".
 * - Merged cells: a cell spanning several columns is labelled with all their headings; a cell spanning
 *   several rows is repeated in each of those rows.
 * - Cells are separated by " | " (TABLE_CELL_SEPARATOR); the cell index in that split is the mapping
 *   from a unit back to its cells (see table-units.ts).
 * All text is document text: captions and labels are copied from the document, never invented.
 */

type DocNode = {
  type: string;
  value?: string;
  children?: DocNode[];
  styleName?: string | null;
  isHeader?: boolean;
  isBold?: boolean;
  colSpan?: number;
  rowSpan?: number;
};

export type DocxUnit =
  | { kind: "paragraph" }
  | { kind: "row"; table: number; row: number; cells: number };

/** Same rules as mammoth's raw-text conversion: text, tabs, and a paragraph break after each paragraph. */
function rawText(node: DocNode): string {
  if (node.type === "text") return node.value ?? "";
  if (node.type === "tab") return "\t";
  const tail = node.type === "paragraph" ? "\n\n" : "";
  return (node.children ?? []).map(rawText).join("") + tail;
}

const oneLine = (text: string) => text.split(/\n\s*\n/).map((part) => part.replace(/\s+/g, " ").trim()).filter(Boolean).join(" ");
/** A cell's paragraphs (and any nested table) on one line. */
const cellText = (cell: DocNode) => oneLine((cell.children ?? []).map(rawText).join("\n\n")).replaceAll("|", "/");

function allBold(node: DocNode) {
  const runs: boolean[] = [];
  const walk = (item: DocNode) => {
    if (item.type === "run" && rawText(item).trim()) runs.push(Boolean(item.isBold));
    (item.children ?? []).forEach(walk);
  };
  walk(node);
  return runs.length > 0 && runs.every(Boolean);
}

const CAPTION = /^(?:tabel|table|tab\.)\s*\d+/i;

function isHeaderRow(row: DocNode, cells: string[], columns: number) {
  if (allBold(row)) return true;
  return Boolean(row.isHeader) && columns > 2 && cells.every((cell) => cell.length <= 40);
}

type Emit = (text: string, unit: DocxUnit) => void;

function emitTable(table: DocNode, tableNumber: number, caption: string | undefined, emit: Emit) {
  const rows = (table.children ?? []).filter((row) => row.type === "tableRow");
  // Lay the cells out on a grid so merged cells land in the right columns.
  const carried = new Map<number, { text: string; left: number }>(); // column → cell continuing from a row above
  const grid: Array<Array<{ text: string; column: number; span: number }>> = [];
  for (const row of rows) {
    const cells: Array<{ text: string; column: number; span: number }> = [];
    let column = 0;
    const takeCarried = () => {
      while (carried.has(column)) {
        const cell = carried.get(column)!;
        cells.push({ text: cell.text, column, span: 1 });
        if (cell.left <= 1) carried.delete(column); else carried.set(column, { ...cell, left: cell.left - 1 });
        column += 1;
      }
    };
    for (const cell of (row.children ?? []).filter((item) => item.type === "tableCell")) {
      takeCarried();
      const span = Math.max(1, cell.colSpan ?? 1);
      const text = cellText(cell);
      cells.push({ text, column, span });
      if ((cell.rowSpan ?? 1) > 1) for (let c = column; c < column + span; c += 1) carried.set(c, { text, left: (cell.rowSpan ?? 1) - 1 });
      column += span;
    }
    takeCarried();
    grid.push(cells);
  }
  const columns = Math.max(0, ...grid.map((cells) => cells.reduce((sum, cell) => Math.max(sum, cell.column + cell.span), 0)));

  // A one-column table is a layout box, not a table: keep its paragraphs as ordinary paragraphs.
  if (columns <= 1) {
    for (const row of rows) for (const cell of row.children ?? []) {
      for (const part of rawText(cell).split(/\n\s*\n/).map((item) => item.trim()).filter(Boolean)) emit(part, { kind: "paragraph" });
    }
    return;
  }

  const headerCells = grid[0]?.map((cell) => cell.text) ?? [];
  const hasHeader = grid.length > 1 && rows[0] !== undefined && isHeaderRow(rows[0], headerCells, columns);
  const headings: string[] = new Array(columns).fill("");
  if (hasHeader) for (const cell of grid[0]) for (let c = cell.column; c < cell.column + cell.span; c += 1) headings[c] = cell.text;
  const prefix = caption ? `[${caption.replaceAll("]", ")").replaceAll("|", "/")}] ` : "";

  grid.forEach((cells, rowIndex) => {
    if (hasHeader && rowIndex === 0) return;
    if (!cells.some((cell) => cell.text)) return;
    const parts = cells.map((cell) => {
      const labels = [...new Set(headings.slice(cell.column, cell.column + cell.span).filter(Boolean))];
      return labels.length ? `${labels.join(" / ")}: ${cell.text}` : cell.text;
    });
    emit(`${prefix}${parts.join(TABLE_CELL_SEPARATOR)}`, { kind: "row", table: tableNumber, row: rowIndex + 1, cells: cells.length });
  });
}

/** Paragraphs (evidence units) of a DOCX file, with what each one is. */
export async function docxUnits(buffer: Buffer): Promise<{ paragraphs: string[]; units: DocxUnit[] }> {
  let tree: DocNode | undefined;
  await mammoth.convertToHtml({ buffer }, {
    transformDocument: (document: unknown) => { tree = document as DocNode; return document; },
  } as Parameters<typeof mammoth.convertToHtml>[1]);
  return unitsFromDocument(tree);
}

/** Evidence units of a mammoth document tree (exported for tests with hand-built tables). */
export function unitsFromDocument(tree: unknown): { paragraphs: string[]; units: DocxUnit[] } {
  const root = tree as DocNode | undefined;
  const paragraphs: string[] = [];
  const units: DocxUnit[] = [];
  const emit: Emit = (text, unit) => {
    const value = text.trim();
    if (!value) return;
    paragraphs.push(value);
    units.push(unit);
  };
  let tableNumber = 0;
  let previous: DocNode | undefined;
  const walk = (nodes: DocNode[]) => {
    for (const node of nodes) {
      if (node.type === "table") {
        tableNumber += 1;
        const before = previous ? oneLine(rawText(previous)) : "";
        const caption = before && before.length <= 160 && (CAPTION.test(before) || /^heading/i.test(previous?.styleName ?? "")) ? before : undefined;
        emitTable(node, tableNumber, caption, emit);
      } else if (node.type === "paragraph") {
        for (const part of rawText(node).split(/\n\s*\n/)) emit(part, { kind: "paragraph" });
      } else {
        walk(node.children ?? []);
        continue;
      }
      previous = node;
    }
  };
  if (root) walk(root.children ?? []);
  return { paragraphs, units };
}

export async function docxParagraphs(buffer: Buffer) {
  return (await docxUnits(buffer)).paragraphs;
}
