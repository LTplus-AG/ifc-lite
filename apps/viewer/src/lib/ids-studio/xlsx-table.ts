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
/** Cells the table may hold, counting the blanks before each row's last cell. */
export const MAX_XLSX_CELLS = 2_000_000;
/** Cells merged ranges cover over all sheets, which exceljs fills on load. */
export const MAX_XLSX_MERGED_CELLS = 2_000_000;
/** Merged ranges over all sheets: exceljs checks each against every earlier one, so 20,000 take 20 s. */
export const MAX_XLSX_MERGES = 2000;
/** Characters of cell text the table may hold: one shared string may fill many cells. */
export const MAX_XLSX_TEXT = 8_000_000;
/** Compressed bytes fed to the inflater at a time; deflate gives at most ~1032× that per slice. */
const INFLATE_SLICE = 4096;

const broken = (cause?: unknown): Error => new Error('the xlsx file is not a zip it can read', { cause });
/** A workbook exceljs cannot load, with the reason exceljs gives when it words one itself. */
const unreadable = (cause?: unknown, why?: string): Error => new Error(`the xlsx file is not a workbook it can read${why ? `: ${why}` : ''}`, { cause });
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
  return joined(chunks);
}

function joined(chunks: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let n = 0;
  for (const c of chunks) {
    out.set(c, n);
    n += c.length;
  }
  return out;
}

const u16 = (b: Uint8Array, at: number): number => b[at] | (b[at + 1] << 8);
const u32 = (b: Uint8Array, at: number): number => (u16(b, at) | (u16(b, at + 2) << 16)) >>> 0;

/** Merged ranges and the cells they cover, counted over all sheets. */
interface Merges { ranges: number; cells: number }

/**
 * An element kept: the elements kept under it by local name, the attributes it keeps by the exact name exceljs
 * reads, whether it keeps its text, and how many of it a part may hold.
 */
interface Kept { kids?: string[]; attrs?: string[]; text?: boolean; max?: number }

/** Number formats and cell formats a workbook may hold: Excel's own limit on cell formats since Excel 2010. */
export const MAX_XLSX_FORMATS = 65_490;

/**
 * What exceljs reads that the table needs, from the root down. exceljs expands every other range it reads
 * (columns, validations, defined names, hyperlinks), and keeps one object per format, font or string, so nothing
 * else reaches it and those are counted.
 */
const TREES: Record<'worksheet' | 'workbook' | 'styleSheet' | 'sst' | 'Relationships', Record<string, Kept>> = {
  worksheet: {
    worksheet: { kids: ['sheetData', 'mergeCells'] },
    sheetData: { kids: ['row'] },
    row: { kids: ['c'], attrs: ['r'] },
    c: { kids: ['f', 'v', 'is'], attrs: ['r', 's', 't'] },
    f: { attrs: ['t', 'ref', 'si'], text: true },
    v: { text: true },
    is: { kids: ['t', 'r'] },
    r: { kids: ['t'] },
    t: { attrs: ['xml:space'], text: true },
    mergeCells: { kids: ['mergeCell'] },
    mergeCell: { attrs: ['ref'] },
  },
  workbook: {
    workbook: { kids: ['workbookPr', 'sheets'] },
    workbookPr: { attrs: ['date1904'] },
    sheets: { kids: ['sheet'] },
    sheet: { attrs: ['name', 'sheetId', 'state', 'r:id'] },
  },
  // A cell's number format is all the table reads of its style: whether it is a date.
  styleSheet: {
    styleSheet: { kids: ['numFmts', 'cellXfs'] },
    numFmts: { kids: ['numFmt'] },
    numFmt: { attrs: ['numFmtId', 'formatCode'], max: MAX_XLSX_FORMATS },
    cellXfs: { kids: ['xf'] },
    xf: { attrs: ['numFmtId'], max: MAX_XLSX_FORMATS },
  },
  sst: {
    sst: { kids: ['si'] },
    si: { kids: ['t', 'r'], max: MAX_XLSX_CELLS },
    r: { kids: ['t'] },
    t: { attrs: ['xml:space'], text: true },
  },
  // More relationships than the zip may hold parts would name parts it does not hold.
  Relationships: {
    Relationships: { kids: ['Relationship'] },
    Relationship: { attrs: ['Id', 'Type', 'Target', 'TargetMode'], max: MAX_XLSX_ENTRIES },
  },
};

/**
 * The parts exceljs reads that the table needs, and the tree each is rebuilt from: no drawing, table, comment,
 * theme or document property. Worksheets (`xl/worksheets/sheetN.xml`) are matched by name.
 */
const REBUILT = new Map<string, keyof typeof TREES>([
  ['_rels/.rels', 'Relationships'],
  ['xl/_rels/workbook.xml.rels', 'Relationships'],
  ['xl/workbook.xml', 'workbook'],
  ['xl/styles.xml', 'styleSheet'],
  ['xl/sharedStrings.xml', 'sst'],
]);

const local = (name: string): string => name.slice(name.indexOf(':') + 1);
/** Text escaped so it parses back as it was read: a CR, and in an attribute a line break or tab, as references. */
const escaped = (text: string, attribute = false): string => {
  if (!(attribute ? /[&<>"\r\n\t]/ : /[&<>\r]/).test(text)) return text;
  const marked = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#13;');
  return attribute ? marked.replace(/"/g, '&quot;').replace(/\n/g, '&#10;').replace(/\t/g, '&#9;') : marked;
};

/**
 * A part parsed with the parser exceljs uses and written again with only the elements and
 * attributes of its tree, so comments, entities or stray tags cannot carry anything else through. Merges are
 * counted as they are read.
 */
function rebuilt(Parser: typeof import('saxes').SaxesParser, xml: string, kind: keyof typeof TREES, merges: Merges): Uint8Array {
  const tree = TREES[kind];
  // Written as bytes a 64 KB piece at a time: millions of small appends to one string hold millions of rope nodes.
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  let out = '';
  const write = (text: string): void => {
    out += text;
    if (out.length < 65536) return;
    chunks.push(encoder.encode(out));
    out = '';
  };
  const seen: Record<string, number> = {};
  let sheets = 0;
  // The local name of each open element kept, or null under one dropped.
  const open: (string | null)[] = [];
  const parser = new Parser();
  // The parser's own errors mean a broken part; a limit a handler throws passes through as it is.
  parser.on('error', (cause) => {
    throw unreadable(cause);
  });
  parser.on('opentag', (node) => {
    const parent = open.at(-1);
    const name = local(node.name);
    if (parent === undefined && name !== kind) throw unreadable();
    const keep = parent === undefined || (!!parent && !!tree[parent].kids?.includes(name));
    open.push(keep ? name : null);
    if (!keep) return;
    const attributes = node.attributes as Record<string, string>;
    const max = tree[name].max;
    if (max !== undefined && (seen[name] = (seen[name] ?? 0) + 1) > max) throw new Error(`the xlsx file holds more than ${max.toLocaleString('en')} <${name}> elements`);
    // exceljs keeps rows, cells and sheets in arrays indexed by number: a number past the grid makes them vast.
    if (name === 'row' && attributes.r !== undefined && !isRow(attributes.r)) throw notCell(`row ${attributes.r}`);
    if (name === 'c' && attributes.r !== undefined && !cellAt(attributes.r)) throw notCell(attributes.r);
    // Sheets numbered in order, as they are listed; exceljs orders them by that list.
    if (name === 'sheet') attributes.sheetId = String(++sheets);
    if (name === 'mergeCell') {
      merges.cells += mergedCells(attributes.ref ?? '');
      if (++merges.ranges > MAX_XLSX_MERGES) throw new Error(`the workbook merges more than ${MAX_XLSX_MERGES.toLocaleString('en')} ranges`);
      if (merges.cells > MAX_XLSX_MERGED_CELLS) throw new Error(`the workbook merges more than ${MAX_XLSX_MERGED_CELLS.toLocaleString('en')} cells`);
    }
    write(`<${node.name}`);
    for (const k in attributes) {
      // The root keeps its namespace declarations, which prefixed names (`r:id`) need.
      const kept = parent === undefined ? k === 'xmlns' || k.startsWith('xmlns:') : !!tree[name].attrs?.includes(k);
      if (kept) write(` ${k}="${escaped(attributes[k], true)}"`);
    }
    write('>');
  });
  // exceljs reads no CDATA, so none is kept.
  parser.on('text', (t) => {
    const at = open.at(-1);
    if (at && tree[at].text) write(escaped(t));
  });
  // The part is written again as XML 1.0, where 1.1's control characters are not allowed.
  parser.on('xmldecl', (decl) => {
    if (decl.version !== undefined && decl.version !== '1.0') throw new Error('the xlsx file uses an XML version other than 1.0, which it cannot read');
  });
  parser.on('closetag', (node) => {
    if (open.pop()) write(`</${node.name}>`);
  });
  // Not closed, as exceljs does not close it: exceljs decides what to make of a part cut off or empty.
  parser.write(xml);
  chunks.push(encoder.encode(out));
  return joined(chunks);
}

/**
 * The zip's parts, inflated from the central directory (the table JSZip, and so exceljs, reads) with a
 * running byte budget, re-zipped without compression. exceljs reads only that copy, so it sees nothing
 * this did not count: no local header or overlapping entry can hide bytes from the budget. Only the parts
 * the table needs are kept, each rebuilt from what the table reads (`rebuilt`).
 */
export async function boundedXlsx(bytes: Uint8Array): Promise<Uint8Array> {
  const [{ Inflate, zipSync }, { SaxesParser }] = await Promise.all([import('fflate'), import('saxes')]);
  // The end-of-directory record: within the last 64 KB comment plus its own 22 bytes, the last whose directory
  // ends at it, or at a 56-byte zip64 end record that ends at the locator (20 bytes, pointing at that record, of at
  // most one disk) just before it, and with no count, disk, size or offset field all ones (JSZip's zip64 mark: zip64
  // is never needed under the 1 MB import cap). Any other signature, in a comment or bytes after the record, is
  // passed over; an archive with bytes before it is refused (JSZip would read it). Disk numbers are otherwise not
  // read, as the copy written for exceljs has none of its own.
  const directoryEnd = (at: number): number | undefined => {
    const from = u32(bytes, at + 16);
    const end = from + u32(bytes, at + 12);
    const viaZip64 = end + 76 === at && u32(bytes, end) === 0x06064b50 && u32(bytes, at - 20) === 0x07064b50 && u32(bytes, at - 12) === end && u32(bytes, at - 8) === 0 && u32(bytes, at - 4) <= 1;
    return u16(bytes, at + 10) > 0 && (end === at || viaZip64) && u32(bytes, from) === 0x02014b50 ? end : undefined;
  };
  let eocd = bytes.length - 22;
  let dirEnd: number | undefined;
  for (; eocd >= Math.max(0, bytes.length - 22 - 0xffff); eocd--) {
    if (u32(bytes, eocd) !== 0x06054b50) continue;
    // A size or offset of all ones names no directory; a count or disk of all ones is the rest of the mark.
    const marked = [4, 6, 8, 10].some((f) => u16(bytes, eocd + f) === 0xffff);
    if (!marked && (dirEnd = directoryEnd(eocd)) !== undefined) break;
  }
  if (dirEnd === undefined) throw broken();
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
    // exceljs strips a leading `/`. Only `REBUILT` names reach zipSync, so no `__proto__` part can.
    const kept = name.replace(/^\//, '');
    const kind = REBUILT.get(kept) ?? (/^xl\/worksheets\/sheet\d+\.xml$/.test(kept) ? 'worksheet' : undefined);
    if (kind) parts[kept] = rebuilt(SaxesParser, decoder.decode(out), kind, merges);
  }
  // The directory holds more records than the end record counts.
  if (at !== dirEnd) throw broken();
  return zipSync(parts, { level: 0 });
}

// exceljs reads more forms (`A1$`, `&#49;` before the XML is decoded): any reference not plainly a cell is refused.
const notRange = (ref: string): Error => new Error(`the worksheet merges "${ref.slice(0, 40)}", which is not a cell range`);
const notCell = (ref: string): Error => new Error(`the worksheet names "${ref.slice(0, 40)}", which is not a cell in the sheet`);

const ROW = /^[1-9]\d{0,6}$/;
const CELL = /^\$?([A-Z]{1,3})\$?(\d+)$/;
/** Whether `text` is a row number within Excel's 1,048,576 rows. */
const isRow = (text: string): boolean => ROW.test(text) && Number(text) <= 1_048_576;

/** A cell reference's column and row, 1-based (`B3` is [2, 3]), within Excel's 16,384 × 1,048,576 grid. */
function cellAt(ref: string): [number, number] | undefined {
  const m = CELL.exec(ref);
  const col = m ? [...m[1]].reduce((c, ch) => c * 26 + ch.charCodeAt(0) - 64, 0) : 0;
  return m && col <= 16384 && isRow(m[2]) ? [col, Number(m[2])] : undefined;
}

/** Cells a merged range (`A1:C2`) covers. */
function mergedCells(ref: string): number {
  const ends = ref.split(':').map(cellAt);
  if (ends.length > 2 || ends.some((e) => !e)) throw notRange(ref);
  const [from, to = from] = ends as [number, number][];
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
  // zipSync returns an array filling its own buffer, so the buffer is the zip. A part exceljs cannot make sense
  // of (empty, cut off, missing what it reads) makes it throw a TypeError, whose words mean nothing to a reader;
  // any other failure keeps its own words, which may quote the file, cut to 200 characters, after the refusal.
  try {
    await wb.xlsx.load(bounded.buffer as ArrayBuffer);
  } catch (cause) {
    const why = cause instanceof TypeError ? '' : cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : '';
    throw unreadable(cause, String(why).slice(0, 200) || undefined);
  }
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
