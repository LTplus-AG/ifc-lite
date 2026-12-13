/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Opening files in IDS Studio (IDS-040): an IDS (`.ids` / `.xml`), a Studio
 * bundle (`.idsz`: the XML plus its `studio.json` sidecar), an IDS-Light
 * file (`.yaml` / `.yml` / `.json`) or a requirements sheet (`.xlsx` /
 * `.csv`). Opening creates a new Studio document; it is not an edit of the
 * open one. The foreign formats are built by `@ifc-lite/ids-authoring`
 * through its ops; `state` keeps the one history entry, which names the
 * file, and `notes` lists what the import changed or left out.
 */

import { parseIDS } from '@ifc-lite/ids';
import {
  attachSidecar,
  fromIdsDocument,
  importIdsLight,
  findHeaderRow,
  importSheet,
  MAX_IMPORT_BYTES,
  sheetTableFromGrid,
  readIdsz,
  TOO_LARGE,
  type ImportOutcome,
  type SheetTable,
  type StudioDocument,
  type StudioState,
} from '@ifc-lite/ids-authoring';
import { detectDelimiter, splitCsvRows } from '@/components/viewer/schedule/import/csv';
import { decodeScheduleFileBytes } from '@/components/viewer/schedule/import/decode-text';
import { loadStudioContexts } from './context';

type StudioFileFormat = 'ids' | 'idsz' | 'yaml' | 'xlsx' | 'csv';

export type ImportResult =
  | { ok: true; doc: StudioDocument; format: StudioFileFormat; binding?: 'exact' | 'reidentified' | 'fresh'; state?: StudioState; notes?: string[] }
  | { ok: false; error: string };

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const line = (n: { ref: string; message: string }): string => `${n.ref}: ${n.message}`;

export function importIdsXml(xml: string): ImportResult {
  try {
    return { ok: true, doc: fromIdsDocument(parseIDS(xml)), format: 'ids' };
  } catch (error) {
    return { ok: false, error: message(error) };
  }
}

/** A bundle keeps its node ids and sidecar (comments, suppressions, custom sets) when the XML still matches it. */
export function importIdsz(bytes: Uint8Array, previous?: StudioDocument): ImportResult {
  try {
    const bundle = readIdsz(bytes);
    const ids = parseIDS(bundle.xml);
    if (!bundle.sidecar) return { ok: true, doc: fromIdsDocument(ids), format: 'idsz' };
    const attached = attachSidecar(ids, bundle.sidecar, previous ? { previous } : {});
    return { ok: true, doc: attached.doc, format: 'idsz', binding: attached.binding };
  } catch (error) {
    return { ok: false, error: message(error) };
  }
}

function fromOutcome(outcome: ImportOutcome, format: 'yaml' | 'xlsx' | 'csv'): ImportResult {
  if (!outcome.ok) return { ok: false, error: outcome.errors.map(line).join('; ') };
  return { ok: true, doc: outcome.state.doc, format, state: outcome.state, notes: outcome.notes.map(line) };
}

const DELIMITERS = [',', ';', '\t', '|'];

/**
 * CSV bytes (UTF-8, or UTF-16 as Excel's "Unicode Text" writes it) as a table.
 * The delimiter is the one whose split of the top lines finds a header row,
 * so a title or legend above the header cannot decide it.
 */
function csvTable(bytes: ArrayBuffer, name: string): SheetTable {
  const text = decodeScheduleFileBytes(bytes);
  const head = text.slice(0, 64 * 1024);
  const delimiter = DELIMITERS.find((d) => findHeaderRow(splitCsvRows(head, d)) >= 0) ?? detectDelimiter(head.split(/\r?\n/, 1)[0] ?? '');
  return sheetTableFromGrid(splitCsvRows(text, delimiter), name);
}

/** A cell as text; a date, typed or computed by a formula, as an ISO date (exceljs `text` gives `Date.toString()`). */
function cellText(cell: { value: unknown; result?: unknown; text: string }): string {
  const date = [cell.value, cell.result].find((v): v is Date => v instanceof Date);
  if (!date) return cell.text;
  const iso = date.toISOString();
  return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso.replace(/\.000Z$/, 'Z');
}

/** The first worksheet as text cells, dates as ISO dates. exceljs loads only when a sheet is opened. */
export async function xlsxTable(bytes: ArrayBuffer, name: string, exceljs = import('exceljs')): Promise<SheetTable> {
  const ExcelJS = (await exceljs).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes);
  const ws = wb.worksheets[0];
  if (!ws) throw new Error('the workbook has no worksheet');
  const grid: string[][] = [];
  const numbers: number[] = [];
  const columns = ws.columnCount; // a getter that scans every row: read it once
  ws.eachRow({ includeEmpty: false }, (row) => {
    // Only cells that exist: `getCell` would create every empty one.
    const cells = new Array<string>(columns).fill('');
    row.eachCell({ includeEmpty: false }, (cell, c) => {
      cells[c - 1] = cellText(cell);
    });
    grid.push(cells);
    numbers.push(row.number);
  });
  return sheetTableFromGrid(grid, name, numbers);
}

const stem = (fileName: string): string => fileName.replace(/\.[^.]+$/, '');

/** Read a picked or dropped file by its extension. */
export async function importStudioFile(file: File, previous?: StudioDocument): Promise<ImportResult> {
  const name = file.name;
  const sheet = /\.csv$/i.test(name) ? 'csv' : /\.xlsx$/i.test(name) ? 'xlsx' : undefined;
  const light = /\.(ya?ml|json)$/i.test(name);
  try {
    if (/\.idsz$/i.test(name)) return importIdsz(new Uint8Array(await file.arrayBuffer()), previous);
    if (!light && !sheet) return importIdsXml(await file.text());
    if (file.size > MAX_IMPORT_BYTES) return { ok: false, error: line(TOO_LARGE) };
    // With the schema tables, gate findings become notes and sheets get standard data types.
    // Both are extras: when the tables do not load, the file still opens without them.
    // Started now so the exceljs chunk loads alongside the tables.
    const exceljs = sheet === 'xlsx' ? import('exceljs') : undefined;
    // Handled here so a failed chunk load is not also an unhandled rejection; xlsxTable still sees it.
    exceljs?.catch(() => undefined);
    const gateLoad = loadStudioContexts().then((c) => c.gate, (error: unknown) => {
      console.warn('[ids-studio] importing without schema tables', error);
      return undefined;
    });
    const [bytes, gate] = await Promise.all([file.arrayBuffer(), gateLoad]);
    if (!sheet) return fromOutcome(importIdsLight(decodeScheduleFileBytes(bytes).replace(/^\ufeff/, ''), { ref: name, gate }), 'yaml');
    const table = sheet === 'csv' ? csvTable(bytes, stem(name)) : await xlsxTable(bytes, stem(name), exceljs);
    return fromOutcome(importSheet(table, { format: sheet, ref: name, gate }), sheet);
  } catch (error) {
    return { ok: false, error: message(error) };
  }
}
