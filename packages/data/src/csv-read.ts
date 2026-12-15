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

/**
 * How `parseCsvText` reads. `delimiter` defaults to `,`. `strict` rejects
 * malformed quoting. `unclosedQuote`: `'lenient'` (the default) reads the rest
 * of the text into that cell, `'error'` throws; strict mode always throws.
 * A blank line is one unquoted cell holding only whitespace:
 * `skipLeadingBlankLines` drops those before the header, and
 * `keepBlankLastLine` keeps a blank last line as an empty record instead of
 * dropping it like a stray final newline.
 */
interface CsvReadOptions {
  readonly delimiter?: string;
  readonly strict?: boolean;
  readonly unclosedQuote?: 'lenient' | 'error';
  readonly skipLeadingBlankLines?: boolean;
  readonly keepBlankLastLine?: boolean;
}

/** Fields per physical row, honouring quoting, and whether each row is a blank line. */
function splitRows(text: string, delimiter: string, strict: boolean, unclosedQuote: 'lenient' | 'error'): { rows: string[][]; blank: boolean[] } {
  const rows: string[][] = [];
  const blank: boolean[] = [];
  let field = '';
  // Whether `field` is still only whitespace, kept as it grows so a quote
  // never re-scans the cell it may open.
  let fieldBlank = true;
  let row: string[] = [];
  let inQuotes = false;
  let afterQuote = false;
  // Whether the row being read opened a quote: an explicitly quoted empty
  // record (`""`) is content, not a blank line.
  let rowQuoted = false;
  let i = 0;
  const n = text.length;
  const append = (s: string) => {
    field += s;
    if (fieldBlank && /\S/.test(s)) fieldBlank = false;
  };
  const pushField = () => {
    row.push(field);
    field = '';
    fieldBlank = true;
    afterQuote = false;
  };
  const pushRow = () => {
    const blankLine = row.length === 0 && fieldBlank && !rowQuoted;
    pushField();
    rows.push(row);
    blank.push(blankLine);
    row = [];
    rowQuoted = false;
  };
  while (i < n) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          append('"');
          i += 2;
          continue;
        }
        inQuotes = false;
        afterQuote = true;
        i += 1;
        continue;
      }
      append(ch);
      i += 1;
      continue;
    }
    if (strict && afterQuote && ch !== delimiter && ch !== '\r' && ch !== '\n') throw new Error('Malformed CSV quoting');
    if (strict && ch === '"' && field.length > 0) throw new Error('Malformed CSV quoting');
    // Lenient mode also opens a quote after spaces (`a, "b,c"`), as hand-written CSV has them.
    if (ch === '"' && (field.length === 0 || (!strict && fieldBlank))) {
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
    append(ch);
    i += 1;
  }
  if (inQuotes && (strict || unclosedQuote === 'error')) throw new Error('Unclosed CSV quote');
  // A trailing field/row with no terminating newline is still real content.
  // A quote still open at the end with nothing after it is no record.
  if (field.length > 0 || row.length > 0 || (rowQuoted && !inQuotes)) pushRow();
  return { rows, blank };
}

/** Parse CSV text into a header row and data rows. A blank last line (a
 *  file ending in an extra newline) is dropped unless `keepBlankLastLine`,
 *  but a quoted empty one (`""`) is always kept; a blank line elsewhere is
 *  kept as a one-empty-field row and reported like any other mismatch. */
export function parseCsvText(text: string, options: CsvReadOptions = {}): CsvParseResult {
  // Excel's "CSV UTF-8" export starts with a byte-order mark. Left in, it
  // becomes part of the first header ("\uFEFFGlobalId"), so the default
  // GlobalId key is not found — and a quoted first header keeps its quotes.
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const { rows: all, blank } = splitRows(text, options.delimiter ?? ',', options.strict ?? false, options.unclosedQuote ?? 'lenient');
  let first = 0;
  if (options.skipLeadingBlankLines) while (first < all.length && blank[first]) first++;
  let end = all.length;
  if (!options.keepBlankLastLine && end > first && blank[end - 1] && all[end - 1][0] === '') end--;
  if (end === first) return { header: [], rows: [] };
  const [header, ...dataRows] = all.slice(first, end);
  const width = header.length;
  const rows: CsvParseRow[] = dataRows.map((fields) => ({ fields, fieldCountMismatch: fields.length !== width }));
  return { header, rows };
}
