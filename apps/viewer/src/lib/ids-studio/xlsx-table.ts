/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The first worksheet of an `.xlsx` as a requirement table. The file is
 * bounded before exceljs reads it: a 1 MB zip can inflate to gigabytes, one
 * far-right cell (`XFD1`) can make every row 16,384 cells wide, and one shared
 * string can fill thousands of cells.
 */

import { sheetTableFromGrid, type SheetTable } from '@ifc-lite/ids-authoring';

/** Bytes the zip may inflate to, summed over its entries. */
export const MAX_XLSX_INFLATED = 32 * 1024 * 1024;
export const MAX_XLSX_ENTRIES = 1000;
/** Cells the table may hold, counting the blanks before each row's last cell. */
export const MAX_XLSX_CELLS = 2_000_000;
/**
 * Characters of cell text the table may hold: one shared string may fill many cells. It bounds the table built;
 * exceljs's load is bounded by the inflate budget and by the merged cells counted before it.
 */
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

/**
 * The zip's parts, inflated from the central directory (the table JSZip, and so exceljs, reads) with a
 * running byte budget, re-zipped without compression. exceljs reads only that copy, so it sees nothing
 * this did not count: no local header or overlapping entry can hide bytes from the budget.
 */
export async function boundedXlsx(bytes: Uint8Array): Promise<Uint8Array> {
  const { Inflate, zipSync } = await import('fflate');
  // The end-of-directory record: within the last 64 KB comment plus its own 22 bytes, its comment ending the file
  // (a comment may itself hold the signature).
  let eocd = -1;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 0xffff); at--) {
    if (u32(bytes, at) === 0x06054b50 && at + 22 + u16(bytes, at + 20) === bytes.length) { eocd = at; break; }
  }
  if (eocd < 0) throw broken();
  const count = u16(bytes, eocd + 10);
  // Zip64 (a count, size or offset of all ones) is never needed under the 1 MB import cap.
  if (count === 0xffff || u32(bytes, eocd + 12) === 0xffffffff || u32(bytes, eocd + 16) === 0xffffffff) throw broken();
  if (count > MAX_XLSX_ENTRIES) throw new Error(`the xlsx file holds more than ${MAX_XLSX_ENTRIES} parts`);
  const parts: Record<string, Uint8Array> = {};
  const decoder = new TextDecoder();
  let total = 0;
  let merged = 0;
  let at = u32(bytes, eocd + 16);
  for (let i = 0; i < count; i++) {
    if (at + 46 > bytes.length || u32(bytes, at) !== 0x02014b50) throw broken();
    const flags = u16(bytes, at + 8);
    const method = u16(bytes, at + 10);
    const size = u32(bytes, at + 20);
    const nameLength = u16(bytes, at + 28);
    const local = u32(bytes, at + 42);
    const next = at + 46 + nameLength + u16(bytes, at + 30) + u16(bytes, at + 32);
    // A record runs past the directory into the end record.
    if (next > eocd) throw broken();
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    at = next;
    // Encrypted, or a method other than stored (0) or deflate (8): not an xlsx exceljs reads. A part named
    // `__proto__` would become the prototype of zipSync's part maps, each byte a part: no xlsx has one.
    if (flags & 1 || (method !== 0 && method !== 8) || name === '__proto__') throw broken();
    if (local + 30 > bytes.length || u32(bytes, local) !== 0x04034b50 || u16(bytes, local + 6) & 1) throw broken();
    const from = local + 30 + u16(bytes, local + 26) + u16(bytes, local + 28);
    if (from + size > bytes.length) throw broken();
    const data = bytes.subarray(from, from + size);
    const out = method === 0 ? data : inflateBounded(Inflate, data, MAX_XLSX_INFLATED - total);
    total += out.length;
    if (total > MAX_XLSX_INFLATED) throw tooBig();
    parts[name] = out;
    if (/^xl\/worksheets\/[^/]+\.xml$/i.test(name)) merged += mergedCells(decoder.decode(out));
    // exceljs fills every cell of a merged range on load, before a row is read.
    if (merged > MAX_XLSX_CELLS) throw new Error(`the worksheet merges more than ${MAX_XLSX_CELLS.toLocaleString('en')} cells`);
  }
  return zipSync(parts, { level: 0 });
}

/** A cell reference's column and row, 1-based (`B3` is [2, 3]); undefined if it is not one. */
function cellAt(ref: string): [number, number] | undefined {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/.exec(ref.trim());
  if (!m) return undefined;
  const col = [...m[1].toUpperCase()].reduce((c, ch) => c * 26 + ch.charCodeAt(0) - 64, 0);
  return [col, Number(m[2])];
}

/** Cells the `<mergeCell ref="A1:C2">` ranges of a worksheet's XML cover, summed. */
export function mergedCells(xml: string): number {
  let cells = 0;
  for (const [, ref] of xml.matchAll(/<(?:\w+:)?mergeCell\b[^>]*?\bref\s*=\s*["']([^"']*)["']/g)) {
    const [from, to = from] = ref.split(':').map(cellAt);
    if (from && to) cells += (Math.abs(to[0] - from[0]) + 1) * (Math.abs(to[1] - from[1]) + 1);
  }
  return cells;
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
