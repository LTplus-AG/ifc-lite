/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The first worksheet of an `.xlsx` as a requirement table. The file is
 * bounded before exceljs reads it: a 1 MB zip can inflate to gigabytes, one
 * far-right cell (`XFD1`) can make every row 16,384 cells wide, and one shared
 * string can fill thousands of cells. exceljs expands ranges on load (merged
 * cells, column spans, data validations, defined names), so it gets only the
 * cells and merges the table needs.
 */

import { sheetTableFromGrid, type SheetTable } from '@ifc-lite/ids-authoring';

/** Bytes the zip may inflate to, summed over its entries. */
export const MAX_XLSX_INFLATED = 32 * 1024 * 1024;
export const MAX_XLSX_ENTRIES = 1000;
/**
 * Cells the table may hold, counting the blanks before each row's last cell; and, a budget of its own, cells
 * merged ranges cover over all sheets, which exceljs fills on load.
 */
export const MAX_XLSX_CELLS = 2_000_000;
/** Merged ranges over all sheets: exceljs checks each against every earlier one, so 20,000 take 20 s. */
export const MAX_XLSX_MERGES = 2000;
/** Characters of cell text the table may hold: one shared string may fill many cells. */
export const MAX_XLSX_TEXT = 8_000_000;
/** Compressed bytes fed to the inflater at a time; deflate gives at most ~1032× that per slice. */
const INFLATE_SLICE = 4096;

const broken = (cause?: unknown): Error => new Error('the xlsx file is not a zip it can read', { cause });
const tooBig = (): Error => new Error(`the xlsx file unpacks to more than ${MAX_XLSX_INFLATED / (1024 * 1024)} MB`);

/** Deflated `data` inflated a slice at a time, stopping once the output passes `budget` bytes, then throwing. */
export function inflateBounded(Inflate: typeof import('fflate').Inflate, data: Uint8Array, budget: number): Uint8Array {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const inflate = new Inflate((chunk) => {
    size += chunk.length;
    if (size <= budget) chunks.push(chunk);
  });
  try {
    for (let p = 0; p < data.length && size <= budget; p += INFLATE_SLICE) inflate.push(data.subarray(p, p + INFLATE_SLICE), p + INFLATE_SLICE >= data.length);
  } catch (cause) {
    throw broken(cause);
  }
  if (size > budget) throw tooBig();
  const out = new Uint8Array(size);
  let n = 0;
  for (const c of chunks) {
    out.set(c, n);
    n += c.length;
  }
  return out;
}

const u16 = (b: Uint8Array, at: number): number => b[at] | (b[at + 1] << 8);
const u32 = (b: Uint8Array, at: number): number => (u16(b, at) | (u16(b, at + 2) << 16)) >>> 0;

/** The parts exceljs reads that the table needs: no drawing, table, comment, theme or document property. */
const KEPT = /^(_rels\/\.rels|xl\/workbook\.xml|xl\/_rels\/workbook\.xml\.rels|xl\/sharedStrings\.xml|xl\/styles\.xml|xl\/worksheets\/sheet\d+\.xml)$/;

/** Merged ranges and the cells they cover, counted over all sheets. */
interface Merges { ranges: number; cells: number }

/** An element kept: the elements kept under it and the attributes it keeps, by local name; whether it keeps its text. */
interface Kept { kids?: string[]; attrs?: string[]; text?: boolean }

/**
 * What exceljs reads that the table needs, from the root down. exceljs expands every other range it reads
 * (columns, validations, defined names, hyperlinks), so nothing else reaches it.
 */
const TREES: Record<'worksheet' | 'workbook', Record<string, Kept>> = {
  worksheet: {
    worksheet: { kids: ['sheetData', 'mergeCells'] },
    sheetData: { kids: ['row'] },
    row: { kids: ['c'], attrs: ['r'] },
    c: { kids: ['f', 'v', 'is'], attrs: ['r', 's', 't'] },
    f: { attrs: ['t', 'ref', 'si'], text: true },
    v: { text: true },
    is: { kids: ['t', 'r'] },
    r: { kids: ['t'] },
    t: { attrs: ['space'], text: true },
    mergeCells: { kids: ['mergeCell'] },
    mergeCell: { attrs: ['ref'] },
  },
  workbook: {
    workbook: { kids: ['workbookPr', 'sheets'] },
    workbookPr: { attrs: ['date1904'] },
    sheets: { kids: ['sheet'] },
    sheet: { attrs: ['name', 'sheetId', 'state', 'id'] },
  },
};

const local = (name: string): string => name.slice(name.indexOf(':') + 1);
/** Text escaped so it parses back as it was read: a CR, and in an attribute a line break or tab, as references. */
const escaped = (text: string, attribute = false): string => {
  const marked = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#13;');
  return attribute ? marked.replace(/"/g, '&quot;').replace(/\n/g, '&#10;').replace(/\t/g, '&#9;') : marked;
};

/**
 * A worksheet or workbook part parsed with the parser exceljs uses and written again with only the elements and
 * attributes of its tree, so comments, entities or stray tags cannot carry anything else through. Merges are
 * counted as they are read.
 */
function rebuilt(Parser: typeof import('saxes').SaxesParser, xml: string, kind: keyof typeof TREES, merges: Merges): string {
  const tree = TREES[kind];
  const out: string[] = [];
  // The local name of each open element kept, or null under one dropped.
  const open: (string | null)[] = [];
  const parser = new Parser();
  // A limit a handler throws passes through as it is; the parser's own errors mean a broken part.
  let limit: unknown;
  const counted = (ref: string): void => {
    try {
      merges.cells += mergedCells(ref);
      if (++merges.ranges > MAX_XLSX_MERGES) throw new Error(`the workbook merges more than ${MAX_XLSX_MERGES.toLocaleString('en')} ranges`);
      if (merges.cells > MAX_XLSX_CELLS) throw new Error(`the workbook merges more than ${MAX_XLSX_CELLS.toLocaleString('en')} cells`);
    } catch (error) {
      throw (limit = error);
    }
  };
  parser.on('opentag', (node) => {
    const parent = open.at(-1);
    const name = local(node.name);
    const keep = parent === undefined ? name === kind : !!parent && !!tree[parent].kids?.includes(name);
    open.push(keep ? name : null);
    if (!keep) return;
    if (name === 'mergeCell') counted(String(node.attributes.ref ?? ''));
    // The root keeps its namespace declarations, which prefixed names (`r:id`) need.
    const attrs = Object.entries(node.attributes as Record<string, string>).filter(([k]) =>
      parent === undefined ? k === 'xmlns' || k.startsWith('xmlns:') : !!tree[name].attrs?.includes(local(k)));
    out.push(`<${node.name}${attrs.map(([k, v]) => ` ${k}="${escaped(v, true)}"`).join('')}>`);
  });
  // exceljs reads no CDATA, so none is kept.
  parser.on('text', (t) => {
    const at = open.at(-1);
    if (at && tree[at].text) out.push(escaped(t));
  });
  // The part is written again as XML 1.0, where 1.1's control characters are not allowed.
  parser.on('xmldecl', (decl) => {
    if (decl.version !== undefined && decl.version !== '1.0') throw (limit = new Error('the xlsx file uses an XML version other than 1.0, which it cannot read'));
  });
  parser.on('closetag', (node) => {
    if (open.pop()) out.push(`</${node.name}>`);
  });
  try {
    parser.write(xml).close();
  } catch (cause) {
    throw cause === limit ? cause : broken(cause);
  }
  if (out.length === 0) throw broken();
  return out.join('');
}

/**
 * The zip's parts, inflated from the central directory (the table JSZip, and so exceljs, reads) with a
 * running byte budget, re-zipped without compression. exceljs reads only that copy, so it sees nothing
 * this did not count: no local header or overlapping entry can hide bytes from the budget. Only the parts
 * the table needs are kept, sheets and the workbook rebuilt from what the table reads (`rebuilt`).
 */
export async function boundedXlsx(bytes: Uint8Array): Promise<Uint8Array> {
  const [{ Inflate, zipSync }, { SaxesParser }] = await Promise.all([import('fflate'), import('saxes')]);
  // The end-of-directory record: within the last 64 KB comment plus its own 22 bytes, the last whose directory
  // ends at it, or at a 56-byte zip64 end record that ends at the locator (20 bytes, pointing at that record, of at
  // most one disk) just before it. A comment may hold the signature, and bytes may follow the record; an archive with
  // bytes before it is refused (JSZip would read it). Disk numbers are not read, as the copy written for exceljs has
  // none of its own; but a record with any field all ones, JSZip's zip64 mark, ends the search refused.
  const directoryEnd = (at: number): number | undefined => {
    const from = u32(bytes, at + 16);
    const end = from + u32(bytes, at + 12);
    const zip64 = end + 76 === at && u32(bytes, end) === 0x06064b50 && u32(bytes, at - 20) === 0x07064b50 && u32(bytes, at - 12) === end && u32(bytes, at - 8) === 0 && u32(bytes, at - 4) <= 1;
    return u16(bytes, at + 10) > 0 && (end === at || zip64) && u32(bytes, from) === 0x02014b50 ? end : undefined;
  };
  let eocd = -1;
  let dirEnd: number | undefined;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 0xffff) && eocd < 0; at--) {
    if (u32(bytes, at) !== 0x06054b50) continue;
    // Zip64 values are never needed under the 1 MB import cap; a writer that forces them into every entry is not read.
    if ([4, 6, 8, 10].some((f) => u16(bytes, at + f) === 0xffff) || u32(bytes, at + 12) === 0xffffffff || u32(bytes, at + 16) === 0xffffffff) throw broken();
    if ((dirEnd = directoryEnd(at)) !== undefined) eocd = at;
  }
  if (eocd < 0 || dirEnd === undefined) throw broken();
  const count = u16(bytes, eocd + 10);
  if (count > MAX_XLSX_ENTRIES) throw new Error(`the xlsx file holds more than ${MAX_XLSX_ENTRIES} parts`);
  const parts: Record<string, Uint8Array> = {};
  const decoder = new TextDecoder();
  let total = 0;
  const merges: Merges = { ranges: 0, cells: 0 };
  let at = u32(bytes, eocd + 16);
  for (let i = 0; i < count; i++) {
    if (at + 46 > bytes.length || u32(bytes, at) !== 0x02014b50) throw broken();
    const flags = u16(bytes, at + 8);
    const method = u16(bytes, at + 10);
    const size = u32(bytes, at + 20);
    const nameLength = u16(bytes, at + 28);
    const local = u32(bytes, at + 42);
    const next = at + 46 + nameLength + u16(bytes, at + 30) + u16(bytes, at + 32);
    // A record runs past the directory.
    if (next > dirEnd) throw broken();
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    at = next;
    // Encrypted, or a method other than stored (0) or deflate (8): not an xlsx exceljs reads.
    if (flags & 1 || (method !== 0 && method !== 8)) throw broken();
    if (local + 30 > bytes.length || u32(bytes, local) !== 0x04034b50 || u16(bytes, local + 6) & 1) throw broken();
    const from = local + 30 + u16(bytes, local + 26) + u16(bytes, local + 28);
    if (from + size > bytes.length) throw broken();
    const data = bytes.subarray(from, from + size);
    const out = method === 0 ? data : inflateBounded(Inflate, data, MAX_XLSX_INFLATED - total);
    total += out.length;
    if (total > MAX_XLSX_INFLATED) throw tooBig();
    // exceljs strips a leading `/`. Only `KEPT` names reach zipSync, so no `__proto__` part can.
    const kept = name.replace(/^\//, '');
    if (!KEPT.test(kept)) continue;
    const kind = kept === 'xl/workbook.xml' ? 'workbook' : kept.startsWith('xl/worksheets/') ? 'worksheet' : undefined;
    parts[kept] = kind ? new TextEncoder().encode(rebuilt(SaxesParser, decoder.decode(out), kind, merges)) : out;
  }
  // The directory holds more records than the end record counts.
  if (at !== dirEnd) throw broken();
  return zipSync(parts, { level: 0 });
}

// exceljs reads more forms (`A1$`, `&#49;` before the XML is decoded): any reference not plainly a cell is refused.
const notRange = (ref: string): Error => new Error(`the worksheet merges "${ref.slice(0, 40)}", which is not a cell range`);

/** A cell reference's column and row, 1-based (`B3` is [2, 3]), within Excel's 16,384 × 1,048,576 grid. */
function cellAt(ref: string): [number, number] {
  const m = /^\$?([A-Z]{1,3})\$?([1-9]\d{0,6})$/.exec(ref);
  const col = m ? [...m[1]].reduce((c, ch) => c * 26 + ch.charCodeAt(0) - 64, 0) : 0;
  if (!m || col > 16384 || Number(m[2]) > 1048576) throw notRange(ref);
  return [col, Number(m[2])];
}

/** Cells a merged range (`A1:C2`) covers. */
function mergedCells(ref: string): number {
  const ends = ref.split(':');
  if (ends.length > 2) throw notRange(ref);
  const [from, to = from] = ends.map(cellAt);
  return (Math.abs(to[0] - from[0]) + 1) * (Math.abs(to[1] - from[1]) + 1);
}

/** A date as an ISO date, or date-time when it has a time; an invalid date is no value. */
function isoDate(date: Date): string {
  if (!Number.isFinite(date.getTime())) return '';
  const iso = date.toISOString();
  return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, iso.indexOf('T')) : iso.replace(/\.000Z$/, 'Z');
}

/**
 * A cell value as text, read from exceljs's value rather than its `text`, which drops a formula's
 * `0` or `false` result, prints `[object Object]` for an error, and throws on some hyperlinks.
 * A formula gives its result; an error (`#DIV/0!`) or a missing result is no value.
 */
export function cellValueText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'boolean') return String(value);
  if (value instanceof Date) return isoDate(value);
  if (typeof value !== 'object') return '';
  const v = value as Record<string, unknown>;
  if ('error' in v) return '';
  if ('formula' in v || 'sharedFormula' in v) return cellValueText(v.result);
  if (Array.isArray(v.richText)) return v.richText.map((run: unknown) => cellValueText((run as { text?: unknown } | null)?.text)).join('');
  if ('text' in v) return cellValueText(v.text); // a hyperlink: its text, plain or rich
  return '';
}

interface CellLike { value: unknown; isMerged?: boolean; master?: { value: unknown } }

/** The first worksheet as text cells, dates as ISO dates. exceljs loads only when a sheet is opened. */
export async function xlsxTable(bytes: ArrayBuffer, name: string, exceljs = import('exceljs')): Promise<SheetTable> {
  const bounded = await boundedXlsx(new Uint8Array(bytes));
  const ExcelJS = (await exceljs).default;
  const wb = new ExcelJS.Workbook();
  // zipSync returns an array filling its own buffer, so the buffer is the zip.
  await wb.xlsx.load(bounded.buffer as ArrayBuffer);
  const ws = wb.worksheets[0];
  if (!ws) throw new Error('the workbook has no worksheet');
  const grid: string[][] = [];
  const numbers: number[] = [];
  let cells = 0;
  let text = 0;
  ws.eachRow({ includeEmpty: false }, (row) => {
    // Only cells that exist (`getCell` would create every empty one), and a row only as wide as its last cell.
    const found: [number, string][] = [];
    row.eachCell({ includeEmpty: false }, (cell: CellLike, c) => {
      const value = cellValueText(cell.isMerged && cell.master ? cell.master.value : cell.value);
      if (value !== '') found.push([c, value]);
      text += value.length;
      // Per cell: one row may repeat one long shared string thousands of times.
      if (text > MAX_XLSX_TEXT) throw new Error(`the worksheet holds more than ${MAX_XLSX_TEXT.toLocaleString('en')} characters of text (row ${row.number})`);
    });
    const width = found.reduce((w, [c]) => Math.max(w, c), 0);
    cells += width;
    if (cells > MAX_XLSX_CELLS) throw new Error(`the worksheet holds more than ${MAX_XLSX_CELLS.toLocaleString('en')} cells (row ${row.number})`);
    const texts = new Array<string>(width).fill('');
    for (const [c, value] of found) texts[c - 1] = value;
    grid.push(texts);
    numbers.push(row.number);
  });
  return sheetTableFromGrid(grid, name, numbers);
}
