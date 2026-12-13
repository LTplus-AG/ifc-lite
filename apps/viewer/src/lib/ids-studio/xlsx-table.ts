/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The first worksheet of an `.xlsx` as a requirement table. The file is
 * bounded before exceljs reads it: a 1 MB zip can inflate to gigabytes, and
 * one far-right cell (`XFD1`) can make every row 16,384 cells wide.
 */

import { sheetTableFromGrid, type SheetTable } from '@ifc-lite/ids-authoring';

/** Bytes the zip may inflate to, summed over its entries. */
export const MAX_XLSX_INFLATED = 32 * 1024 * 1024;
const MAX_XLSX_ENTRIES = 1000;
/** Cells the table may hold, counting the blanks before each row's last cell. */
export const MAX_XLSX_CELLS = 2_000_000;

/**
 * Inflate every entry once, counting bytes, and stop past the limit. The zip
 * directory's sizes are not trusted: a forged one would understate a bomb.
 */
async function checkInflatedSize(bytes: Uint8Array): Promise<void> {
  const { Unzip, UnzipInflate } = await import('fflate');
  let total = 0;
  let entries = 0;
  let failure: Error | undefined;
  const unzip = new Unzip((file) => {
    if (failure) return;
    if (++entries > MAX_XLSX_ENTRIES) {
      failure ??= new Error(`the xlsx file holds more than ${MAX_XLSX_ENTRIES} parts`);
      return;
    }
    file.ondata = (error, chunk) => {
      if (error) failure ??= error;
      total += chunk?.length ?? 0;
      if (total > MAX_XLSX_INFLATED) {
        failure ??= new Error(`the xlsx file unpacks to more than ${MAX_XLSX_INFLATED / (1024 * 1024)} MB`);
        file.terminate();
      }
    };
    file.start();
  });
  unzip.register(UnzipInflate);
  unzip.push(bytes, true);
  if (failure) throw failure;
}

/** A date as an ISO date, or date-time when it has a time; an invalid date is no value. */
function isoDate(date: Date): string {
  if (!Number.isFinite(date.getTime())) return '';
  const iso = date.toISOString();
  return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso.replace(/\.000Z$/, 'Z');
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
  await checkInflatedSize(new Uint8Array(bytes));
  const ExcelJS = (await exceljs).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes);
  const ws = wb.worksheets[0];
  if (!ws) throw new Error('the workbook has no worksheet');
  const grid: string[][] = [];
  const numbers: number[] = [];
  let cells = 0;
  ws.eachRow({ includeEmpty: false }, (row) => {
    // Only cells that exist (`getCell` would create every empty one), and a row only as wide as its last cell.
    const found: [number, string][] = [];
    row.eachCell({ includeEmpty: false }, (cell: CellLike, c) => {
      const text = cellValueText(cell.isMerged && cell.master ? cell.master.value : cell.value);
      if (text !== '') found.push([c, text]);
    });
    const width = found.reduce((w, [c]) => Math.max(w, c), 0);
    cells += width;
    if (cells > MAX_XLSX_CELLS) throw new Error(`the worksheet holds more than ${MAX_XLSX_CELLS.toLocaleString('en')} cells (row ${row.number})`);
    const texts = new Array<string>(width).fill('');
    for (const [c, text] of found) texts[c - 1] = text;
    grid.push(texts);
    numbers.push(row.number);
  });
  return sheetTableFromGrid(grid, name, numbers);
}
