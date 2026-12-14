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

import { joined, MAX_XLSX_CELLS, MAX_XLSX_ENTRIES, MAX_XLSX_INFLATED, neededPart, rebuiltParts, tooBig, unreadable } from './xlsx-parts';

export { MAX_XLSX_CELLS, MAX_XLSX_FORMATS, MAX_XLSX_MERGED_CELLS } from './xlsx-parts';

/** Characters of cell text the table may hold: one shared string may fill many cells. */
export const MAX_XLSX_TEXT = 8_000_000;
/** Compressed bytes fed to the inflater at a time; deflate gives at most ~1032× that per slice. */
const INFLATE_SLICE = 4096;

const broken = (cause?: unknown): Error => new Error('the xlsx file is not a zip it can read', { cause });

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

const u16 = (b: Uint8Array, at: number): number => b[at] | (b[at + 1] << 8);
const u32 = (b: Uint8Array, at: number): number => (u16(b, at) | (u16(b, at + 2) << 16)) >>> 0;
/** Whether a central directory record's extra fields (`length` bytes from `at`) hold a Unicode path (0x7075). */
function unicodePath(b: Uint8Array, at: number, length: number): boolean {
  for (let i = at; i + 4 <= at + length; i += 4 + u16(b, i + 2)) if (u16(b, i) === 0x7075) return true;
  return false;
}

/**
 * The zip's parts, inflated from the central directory (the table JSZip, and so exceljs, reads) with a
 * running byte budget, re-zipped without compression. exceljs reads only that copy, so it sees nothing
 * this did not count: no local header or overlapping entry can hide bytes from the budget. Only the parts
 * the table needs are kept, each rebuilt from what the table reads (`rebuiltParts`), counted over the workbook.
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
  const raw = new Map<string, Uint8Array>();
  const names = new Set<string>();
  // Names read as JSZip reads valid UTF-8, a leading BOM kept. One that is not valid UTF-8 is refused: in a browser
  // JSZip reads some invalid bytes (overlong forms) as ASCII, so such a name could stand for any part.
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let total = 0;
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
    const nameAt = at + 46;
    let name: string;
    try {
      name = decoder.decode(bytes.subarray(nameAt, nameAt + nameLength));
    } catch (cause) {
      throw new Error('the xlsx file names an entry in bytes that are not UTF-8', { cause });
    }
    // JSZip may take a Unicode path field (0x7075) for an entry's name, before it decides whether the entry is a
    // directory: the table would read it by another name than exceljs does, so any such field is refused.
    if (unicodePath(bytes, at + 46 + nameLength, u16(bytes, at + 30))) {
      throw new Error(`the xlsx file names an entry "${name.slice(0, 40)}" in a way it does not read`);
    }
    // exceljs reads no directory (JSZip's test: the DOS directory bit, or a trailing `/`). JSZip also makes a
    // directory of an entry with a Unix directory mode, and then fails to load unless the name ends in `/`.
    const attrs = u32(bytes, at + 38);
    const dir = attrs & 0x10 || name.endsWith('/');
    if (!dir && bytes[at + 5] === 3 && (attrs >>> 16) & 0x4000) throw broken();
    // JSZip renames a file whose name has a `.`, `..` or empty segment; it is refused for the same reason.
    if (!dir && /\/\/|(^|\/)\.\.?(\/|$)/.test(name)) {
      throw new Error(`the xlsx file names a part "${name.slice(0, 40)}" in a way it does not read`);
    }
    at = next;
    // Encrypted, or a method other than stored (0) or deflate (8): not an xlsx exceljs reads.
    if (flags & 1 || (method !== 0 && method !== 8)) throw broken();
    if (local + 30 > bytes.length || u32(bytes, local) !== 0x04034b50 || u16(bytes, local + 6) & 1) throw broken();
    // exceljs only reads the rebuilt copy, but on the file as given it would name each part from its local header
    // (JSZip does), and this reads the directory: the two must be the same bytes, so the table reads what exceljs
    // would read on the original.
    if (u16(bytes, local + 26) !== nameLength || local + 30 + nameLength > bytes.length) throw broken();
    for (let k = 0; k < nameLength; k++) if (bytes[local + 30 + k] !== bytes[nameAt + k]) throw broken();
    const from = local + 30 + nameLength + u16(bytes, local + 28);
    if (from + size > bytes.length) throw broken();
    const data = bytes.subarray(from, from + size);
    const out = method === 0 ? data : inflateBounded(Inflate, data, MAX_XLSX_INFLATED - total);
    total += out.length;
    if (total > MAX_XLSX_INFLATED) throw tooBig();
    if (dir) continue;
    // exceljs strips a leading `/`. A part named twice (`/xl/workbook.xml` and `xl/workbook.xml`) is refused, not
    // read once and counted once: which copy exceljs would read is not for this to guess.
    const kept = name.replace(/^\//, '');
    names.add(kept);
    if (!neededPart(kept)) continue;
    if (raw.has(kept)) throw new Error(`the xlsx file holds "${kept.slice(0, 40)}" twice`);
    raw.set(kept, out);
  }
  // The directory holds more records than the end record counts.
  if (at !== dirEnd) throw broken();
  // Only names `rebuiltParts` asks for reach zipSync, so no `__proto__` part can.
  return zipSync(rebuiltParts(SaxesParser, raw, names), { level: 0 });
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
 * A formula gives its result; an error (`#DIV/0!`) or a missing result is no value. Text read from an object is
 * kept in `seen` by that object and by its rich text, which exceljs shares between every cell that shows one shared
 * string and every cell of a merge: each is then read once, not once per cell.
 */
export function cellValueText(value: unknown, seen = new WeakMap<object, string>()): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'boolean') return String(value);
  if (value instanceof Date) return isoDate(value);
  if (typeof value !== 'object') return '';
  const known = seen.get(value);
  if (known !== undefined) return known;
  const text = objectText(value as Record<string, unknown>, seen);
  seen.set(value, text);
  return text;
}

function objectText(v: Record<string, unknown>, seen: WeakMap<object, string>): string {
  if ('error' in v) return '';
  if ('formula' in v || 'sharedFormula' in v) return cellValueText(v.result, seen);
  const runs = v.richText;
  if (Array.isArray(runs)) {
    const known = seen.get(runs);
    if (known !== undefined) return known;
    const text = runs.map((run: unknown) => cellValueText((run as { text?: unknown } | null)?.text, seen)).join('');
    seen.set(runs, text);
    return text;
  }
  if ('text' in v) return cellValueText(v.text, seen); // a hyperlink: its text, plain or rich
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
  // any other failure with a reason in words keeps it after the refusal, cut to 200 characters: it may quote the file.
  try {
    await wb.xlsx.load(bounded.buffer as ArrayBuffer);
  } catch (cause) {
    const why = cause instanceof TypeError ? '' : cause instanceof Error ? cause.message : cause;
    throw unreadable(cause, typeof why === 'string' && why ? why.slice(0, 200) : undefined);
  }
  const ws = wb.worksheets[0];
  if (!ws) throw new Error('the workbook has no worksheet');
  const grid: string[][] = [];
  const numbers: number[] = [];
  let cells = 0;
  let text = 0;
  const seen = new WeakMap<object, string>();
  ws.eachRow({ includeEmpty: false }, (row) => {
    // Only cells that exist (`getCell` would create every empty one), and a row only as wide as its last cell.
    const found: [number, string][] = [];
    row.eachCell({ includeEmpty: false }, (cell: CellLike, c) => {
      const value = cellValueText(cell.isMerged && cell.master ? cell.master.value : cell.value, seen);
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
