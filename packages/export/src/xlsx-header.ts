/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Header-row selection and list-export banner detection for
 * `readXlsxWorkbook`.
 *
 * Decides which row holds the column headers, skips list-export banners
 * (rows 1–3), and names repeated or empty header cells, so callers need no
 * rules of their own.
 */

import { XlsxReadError } from './xlsx-zip.js';
import type { XlsxCell } from './xlsx-cell-decode.js';
import type { XlsxMergeRange } from './xlsx-cell-ref.js';
import type { XlsxWorkbookSheet } from './xlsx-reader.js';
import type { XlsxRichRow } from './xlsx-worksheet.js';

export interface XlsxHeaderSelectionOptions {
  /** Explicit 1-based worksheet row number to use as the header row. */
  readonly headerRow?: number;
  /** Auto-skip IFClite list-export title/metadata banner (rows 1–3) when `headerRow` is omitted (default: true). */
  readonly autoDetectListBanner?: boolean;
}

export interface XlsxHeaderSelection {
  /** 1-based Excel row number of the selected header row. */
  readonly headerRowNumber: number;
  /** True when rows 1–3 were auto-skipped as an IFClite list-export banner. */
  readonly listBannerSkipped: boolean;
  /** Deduplicated header names (`col<N>` for blank headers, `_2`/`_3` for repeats). */
  readonly headers: string[];
  /** Trimmed raw header text as written in the sheet before deduplication. */
  readonly rawHeaders: string[];
  /** Rows below the selected header row. */
  readonly dataRows: XlsxRichRow[];
}

function nonEmptyCells(row: XlsxRichRow): number {
  let count = 0;
  for (const c of row.cells) if (c.value.trim() !== '') count++;
  return count;
}

/** Only blank cells or spaces. An error or a formula without a saved result has no text either, but is content. */
function isBlankRow(row: XlsxRichRow): boolean {
  return row.cells.every((c) => c.value.trim() === '' && c.kind !== 'error' && c.kind !== 'formula-uncached');
}

/**
 * Return the banner cell at column 1 when `row` carries a single logical
 * banner value—either one non-empty cell in column 1 (`master-only`) or that
 * value repeated solely across a row-spanning merge starting at column 1
 * (`repeat-master`).
 */
function singleBannerCell(row: XlsxRichRow, merges: readonly XlsxMergeRange[]): XlsxCell | null {
  const filled = row.cells.filter((c) => c.value.trim() !== '');
  if (filled.length === 0) return null;
  const first = filled[0]!;
  if (first.col !== 1) return null;
  if (filled.length === 1) return first;
  const bannerMerge = merges.find(
    (m) => m.startRow === row.rowNumber && m.endRow === row.rowNumber && m.startCol === 1,
  );
  if (!bannerMerge) return null;
  for (let i = 1; i < filled.length; i++) {
    const cell = filled[i]!;
    if (cell.col > bannerMerge.endCol || cell.value !== first.value) return null;
  }
  return first;
}

/**
 * `1,234 rows · <date>`, after an optional warning and in the digits of any
 * language. The length is bounded because the text comes from the file.
 */
const LIST_EXPORT_METADATA = /(?:^|· )\p{Nd}[\p{Nd}\p{P}\p{Zs}]{0,30} rows · \S/u;

/**
 * Detect IFClite's `toXlsx` list-export layout:
 *   - row 1: single title cell (often merged across columns)
 *   - row 2: single metadata cell (often merged across columns or separated with `·` / `•`)
 *   - row 3: blank (omitted)
 *   - row 4: header row (not merged across all columns)
 *
 * A list of one column has no merged ranges and looks like any short column of
 * text, so there row 2 must hold the row count and date the writer puts in it.
 */
function detectListExportHeaderRow(
  rows: readonly XlsxRichRow[],
  merges: readonly XlsxMergeRange[],
): number | null {
  const byNum = new Map<number, XlsxRichRow>();
  for (const r of rows) {
    if (r.rowNumber > 4) break;
    if (!isBlankRow(r)) byNum.set(r.rowNumber, r);
  }
  const r1 = byNum.get(1);
  const r2 = byNum.get(2);
  const r4 = byNum.get(4);
  if (!r1 || !r2 || byNum.has(3) || !r4) return null;
  const r1First = singleBannerCell(r1, merges);
  const r2First = singleBannerCell(r2, merges);
  if (!r1First || !r2First) return null;

  const r4Width = r4.cells.length;
  const r4MergedAll = merges.some(
    (m) => m.startRow === 4 && m.endRow === 4 && m.startCol === 1 && m.endCol >= r4Width,
  );
  if (r4MergedAll) return null;
  if (nonEmptyCells(r4) < 2) {
    return singleBannerCell(r4, merges) && LIST_EXPORT_METADATA.test(r2First.value) ? 4 : null;
  }

  const hasBannerMerges = merges.some(
    (m) => m.startRow === 1 && m.endRow === 1 && m.startCol === 1 && m.endCol >= r4Width,
  ) && merges.some(
    (m) => m.startRow === 2 && m.endRow === 2 && m.startCol === 1 && m.endCol >= r4Width,
  );
  const hasMetadataSep = r2First.value.includes(' · ') || r2First.value.includes(' • ');
  return hasBannerMerges || hasMetadataSep ? 4 : null;
}

/** Deduplicate trimmed header cells (`col<N>` for blank headers, `_2`/`_3` for repeats). */
export function deduplicateXlsxHeaders(rawHeaders: readonly string[]): string[] {
  const reserved = new Set(rawHeaders.map((h) => h.trim()).filter(Boolean));
  const used = new Set<string>();
  const next = new Map<string, number>();

  const claim = (base: string): string => {
    let candidate = base;
    let n = next.get(base) ?? 2;
    while (reserved.has(candidate) || used.has(candidate)) {
      candidate = `${base}_${n++}`;
    }
    next.set(base, n);
    used.add(candidate);
    return candidate;
  };

  return rawHeaders.map((raw, i) => {
    const trimmed = raw.trim();
    if (!trimmed) return claim(`col${i + 1}`);
    if (!used.has(trimmed)) {
      used.add(trimmed);
      return trimmed;
    }
    return claim(trimmed);
  });
}

/**
 * Select the header row of a parsed worksheet, auto-skipping IFClite's
 * 3-row list-export banner unless an explicit `headerRow` is supplied.
 */
export function selectXlsxHeaderRow(
  sheet: Pick<XlsxWorkbookSheet, 'rows' | 'merges'>,
  options: XlsxHeaderSelectionOptions = {},
): XlsxHeaderSelection {
  if (sheet.rows.length === 0) {
    throw new XlsxReadError('EMPTY_SHEET', 'The worksheet is empty.');
  }

  let headerIdx: number;
  let listBannerSkipped = false;

  if (options.headerRow !== undefined) {
    if (!Number.isInteger(options.headerRow) || options.headerRow < 1) {
      throw new XlsxReadError(
        'INVALID_HEADER_ROW',
        `Invalid headerRow ${options.headerRow}: expected a positive integer.`,
        { details: { headerRow: options.headerRow } },
      );
    }
    headerIdx = sheet.rows.findIndex((r) => r.rowNumber === options.headerRow);
    if (headerIdx < 0) {
      throw new XlsxReadError(
        'EMPTY_SHEET',
        `Header row ${options.headerRow} was not found or is empty.`,
        { details: { headerRow: options.headerRow } },
      );
    }
  } else {
    const detected = options.autoDetectListBanner !== false
      ? detectListExportHeaderRow(sheet.rows, sheet.merges)
      : null;
    if (detected !== null) {
      headerIdx = sheet.rows.findIndex((r) => r.rowNumber === detected);
      listBannerSkipped = true;
    } else {
      // Rows of indented blank cells or spaces are kept as rows, but name no column.
      headerIdx = sheet.rows.findIndex((r) => !isBlankRow(r));
      if (headerIdx < 0) throw new XlsxReadError('EMPTY_SHEET', 'The worksheet holds no values.');
    }
  }

  const headerRow = sheet.rows[headerIdx]!;
  const dataRows = sheet.rows.slice(headerIdx + 1);
  let maxWidth = headerRow.cells.length;
  for (const row of dataRows) {
    if (row.cells.length > maxWidth) maxWidth = row.cells.length;
  }
  const rawHeaders = Array.from({ length: maxWidth }, (_, i) => (headerRow.cells[i]?.value ?? '').trim());
  const headers = deduplicateXlsxHeaders(rawHeaders);

  return {
    headerRowNumber: headerRow.rowNumber,
    listBannerSkipped,
    headers,
    rawHeaders,
    dataRows,
  };
}
