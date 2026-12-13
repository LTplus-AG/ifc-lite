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
  detectSheetColumns,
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
import { xlsxTable } from './xlsx-table';

export { xlsxTable } from './xlsx-table';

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
 * Each delimiter splits the top lines; the one whose header row names the most
 * columns wins, then the one finding it highest, then the first listed. A title
 * or legend with a stray comma above a `;` header cannot decide it.
 */
function csvTable(bytes: ArrayBuffer, name: string): SheetTable {
  const text = decodeScheduleFileBytes(bytes);
  const head = text.slice(0, 64 * 1024);
  let best: { delimiter: string; fields: number; row: number } | undefined;
  for (const delimiter of DELIMITERS) {
    const grid = splitCsvRows(head, delimiter);
    const row = findHeaderRow(grid);
    if (row < 0) continue;
    const fields = Object.keys(detectSheetColumns(grid[row])).length;
    if (!best || fields > best.fields || (fields === best.fields && row < best.row)) best = { delimiter, fields, row };
  }
  const delimiter = best?.delimiter ?? detectDelimiter(head.split(/\r?\n/, 1)[0] ?? '');
  return sheetTableFromGrid(splitCsvRows(text, delimiter), name);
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
    exceljs?.catch(() => { /* swallow-ok: xlsxTable awaits this promise and reports the same rejection */ });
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
