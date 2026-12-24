/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Cell references and merged ranges for `xlsx-worksheet.ts`. */

import { XlsxReadError, type XlsxLimits } from './xlsx-zip.js';
import { forEachElement, parseAttributes, readTagInner } from './xlsx-xml-scan.js';

export interface XlsxMergeRange {
  readonly ref: string;
  /** 1-based inclusive column and row bounds. */
  readonly startCol: number;
  readonly startRow: number;
  readonly endCol: number;
  readonly endRow: number;
}

export const EXCEL_MAX_ROWS = 1_048_576;
export const EXCEL_MAX_COLS = 16_384;

const MERGE_CELL_ATTRS = new Set(['ref']);

function colLettersToIndex(letters: string): number {
  let col = 0;
  for (let i = 0; i < letters.length; i++) col = col * 26 + (letters.charCodeAt(i) - 64);
  return col - 1;
}

export function parseCellRef(ref: string): { col: number; row: number } | null {
  const m = /^\$?([A-Za-z]{1,3})\$?([1-9]\d{0,6})$/.exec(ref.trim());
  if (!m) return null;
  const col = colLettersToIndex(m[1]!.toUpperCase());
  const row = Number(m[2]!);
  if (col < 0 || col >= EXCEL_MAX_COLS || row < 1 || row > EXCEL_MAX_ROWS) return null;
  return { col, row };
}

export function parseMergeRanges(xml: string, limits: XlsxLimits): XlsxMergeRange[] {
  const block = readTagInner(xml, 'mergeCells');
  if (!block) return [];
  const merges: XlsxMergeRange[] = [];
  let coveredTotal = 0;

  forEachElement(
    block,
    'mergeCell',
    (el) => {
      if (merges.length >= limits.maxMerges) {
        throw new XlsxReadError('XLSX_LIMIT_EXCEEDED', `Worksheet exceeds the ${limits.maxMerges}-merged-range limit.`, {
          details: { limitKind: 'merges', limit: limits.maxMerges },
        });
      }
      const ref = parseAttributes(block, el.attrStart, el.attrEnd, MERGE_CELL_ATTRS).ref?.trim() ?? '';
      const parts = ref.split(':');
      if (parts.length < 1 || parts.length > 2) {
        throw new XlsxReadError('INVALID_XLSX', `Invalid merged cell range "${ref.slice(0, 40)}".`);
      }
      const start = parseCellRef(parts[0]!);
      const end = parts[1] !== undefined ? parseCellRef(parts[1]!) : start;
      if (!start || !end) {
        throw new XlsxReadError('INVALID_XLSX', `Invalid merged cell range "${ref.slice(0, 40)}".`);
      }
      const startCol = Math.min(start.col, end.col) + 1;
      const endCol = Math.max(start.col, end.col) + 1;
      const startRow = Math.min(start.row, end.row);
      const endRow = Math.max(start.row, end.row);
      coveredTotal += (endRow - startRow + 1) * (endCol - startCol + 1);
      if (coveredTotal > limits.maxMergedCells) {
        throw new XlsxReadError('XLSX_LIMIT_EXCEEDED', `Worksheet merges more than ${limits.maxMergedCells} cells.`, {
          details: { limitKind: 'merged-cells', limit: limits.maxMergedCells },
        });
      }
      merges.push({ ref, startCol, startRow, endCol, endRow });
    },
    { withBody: false },
  );

  return merges;
}
