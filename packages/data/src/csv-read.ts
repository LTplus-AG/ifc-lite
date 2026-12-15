/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The RFC 4180 CSV text reader shared by `@ifc-lite/flow-nodes` (CSV and
 * Influx nodes) and `@ifc-lite/mutations` (`CsvConnector`). It lives here
 * because mutations cannot depend on flow-nodes, and both depend on this package.
 * This is a READER, not the CWE-1236 escaper — writing goes through
 * `@ifc-lite/export`'s `tableToCsv`/`escapeCsvCell`, the one canonical
 * implementation `scripts/check-csv-escaper-copies.mjs` gates.
 *
 * Handles quoted fields (`"a,b"`), doubled-quote escaping (`"a""b"` → `a"b`),
 * and both `\n` and `\r\n` line endings. A field is never dropped: a row with
 * too few or too many fields relative to the header is still parsed and
 * returned, with a `fieldCountMismatch` flag the caller reports instead of
 * silently truncating or padding.
 */

interface CsvParseRow {
  readonly fields: readonly string[];
  /** True when this row's field count does not match the header's. */
  readonly fieldCountMismatch: boolean;
}

export interface CsvParseResult {
  readonly header: readonly string[];
  readonly rows: readonly CsvParseRow[];
}

/** Split raw CSV text into fields per physical row, honouring quoting. */
function splitRows(text: string, delimiter: string, strict: boolean, unclosedQuote: UnclosedQuote): string[][] {
  const rows: string[][] = [];
  let field = '';
  let row: string[] = [];
  let inQuotes = false;
  let afterQuote = false;
  // Whether the row being read, and the last row pushed, opened a quote: an
  // explicitly quoted empty record (`""`) is content, not a blank line.
  let rowQuoted = false;
  let lastRowQuoted = false;
  let i = 0;
  const n = text.length;
  const pushField = () => {
    row.push(field);
    field = '';
    afterQuote = false;
  };
  const pushRow = () => {
    pushField();
    rows.push(row);
    row = [];
    lastRowQuoted = rowQuoted;
    rowQuoted = false;
  };
  while (i < n) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        afterQuote = true;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }
    if (strict && afterQuote && ch !== delimiter && ch !== '\r' && ch !== '\n') throw new Error('Malformed CSV quoting');
    if (strict && ch === '"' && field.length > 0) throw new Error('Malformed CSV quoting');
    // Lenient mode also opens a quote after spaces (`a, "b,c"`), as hand-written CSV has them.
    if (ch === '"' && (field.length === 0 || (!strict && field.trim() === ''))) {
      field = '';
      inQuotes = true;
      rowQuoted = true;
      i += 1;
      continue;
    }
    if (ch === delimiter) {
      pushField();
      i += 1;
      continue;
    }
    if (ch === '\r' && text[i + 1] === '\n') {
      pushRow();
      i += 2;
      continue;
    }
    if (ch === '\n' || ch === '\r') {
      pushRow();
      i += 1;
      continue;
    }
    field += ch;
    i += 1;
  }
  if (inQuotes && (strict || unclosedQuote === 'error')) throw new Error('Unclosed CSV quote');
  // A trailing field/row with no terminating newline is still real content.
  if (field.length > 0 || row.length > 0 || rowQuoted) pushRow();
  // The blank line a final newline leaves is not a record.
  const last = rows[rows.length - 1];
  if (last && last.length === 1 && last[0] === '' && !lastRowQuoted) rows.pop();
  return rows;
}

/**
 * What a quote that never closes does: `'lenient'` (the default) reads the rest
 * of the text into that cell, `'error'` throws. Strict mode always throws.
 */
export type UnclosedQuote = 'lenient' | 'error';

/** Parse CSV text into a header row and data rows. A blank trailing row (a
 *  file ending in a newline) is dropped, but a quoted empty one (`""`) is
 *  kept; a genuinely blank line elsewhere is kept as a one-empty-field row
 *  and reported like any other mismatch. */
export function parseCsvText(text: string, delimiter = ',', strict = false, unclosedQuote: UnclosedQuote = 'lenient'): CsvParseResult {
  // Excel's "CSV UTF-8" export starts with a byte-order mark. Left in, it
  // becomes part of the first header ("\uFEFFGlobalId"), so the default
  // GlobalId key is not found — and a quoted first header keeps its quotes.
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const all = splitRows(text, delimiter, strict, unclosedQuote);
  if (all.length === 0) return { header: [], rows: [] };
  const [header, ...dataRows] = all;
  const width = header.length;
  const rows: CsvParseRow[] = dataRows.map((fields) => ({ fields, fieldCountMismatch: fields.length !== width }));
  return { header, rows };
}
