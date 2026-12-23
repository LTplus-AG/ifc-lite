/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Cell reference, merged-cell range, and typed cell value decoding for
 * `xlsx-worksheet.ts`.
 */

import { guardSpreadsheetFormula } from './csv-cell.js';
import { XlsxReadError, type XlsxLimits } from './xlsx-zip.js';
import {
  decodeXmlText,
  decodeXstringXml,
  findClosingTag,
  forEachElement,
  parseAttributes,
  readTagInner,
  scanTag,
  skipSpecialMarkup,
} from './xlsx-xml-scan.js';
import { extractTextRuns, type SharedStringEntry } from './xlsx-xml.js';
import { formatExcelDate, formatExcelTime, isExcelDateSerial, type CellStyleInfo } from './xlsx-styles.js';

export interface XlsxMergeRange {
  readonly ref: string;
  /** 1-based inclusive column and row bounds. */
  readonly startCol: number;
  readonly startRow: number;
  readonly endCol: number;
  readonly endRow: number;
}

export type XlsxCellKind =
  | 'empty'
  | 'string'
  | 'number'
  | 'boolean'
  | 'date'
  | 'richText'
  | 'formula'
  | 'formula-uncached'
  | 'error';

export interface XlsxCell {
  /** Cell value as text (`''` for empty, uncached formulas, and error cells). */
  readonly value: string;
  readonly kind: XlsxCellKind;
  /** 1-based column number (`A` = 1). */
  readonly col: number;
  /** Alignment indent level (`<alignment indent="N"/>`), 0 when absent. */
  readonly indent: number;
  /**
   * Stored number of `'number'` and numeric `'formula'` cells, and of cells whose
   * `value` is a time: a time-only format shows no date, but the number can have one.
   */
  readonly rawNumber?: number;
  /** Resolved number format string from `xl/styles.xml` when present (excluding `General`). */
  readonly numFmt?: string;
  /** Spreadsheet error code (e.g. `#N/A`, `#DIV/0!`) when `kind === 'error'`. */
  readonly error?: string;
  /** True when a text cell carries a CWE-1236 formula-guard leading apostrophe. */
  readonly guardedFormulaText?: boolean;
}

export const EXCEL_MAX_ROWS = 1_048_576;
export const EXCEL_MAX_COLS = 16_384;

const MERGE_CELL_ATTRS = new Set(['ref']);

const hasFormulaGuardPrefix = (text: string): boolean =>
  text.startsWith("'") && guardSpreadsheetFormula(text.slice(1), { exemptNumbers: false }) === text;

export function emptyCell(col: number): XlsxCell {
  return { value: '', kind: 'empty', col, indent: 0 };
}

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

interface CellChildren {
  hasFormula: boolean;
  vText: string | undefined;
  isEntry: SharedStringEntry | undefined;
  /** First `_xHHHH_` sequence in a string `<v>` that was kept as written. */
  keptEscape: string | undefined;
}

function scanCellChildren(xml: string, start: number, end: number, isXstringV: boolean): CellChildren {
  let hasFormula = false;
  let vText: string | undefined;
  let isEntry: SharedStringEntry | undefined;
  let keptEscape: string | undefined;
  let pos = start;

  while (pos < end) {
    const lt = xml.indexOf('<', pos);
    if (lt < 0 || lt >= end) break;
    const next = lt + 1 < end ? xml.charCodeAt(lt + 1) : 0;
    if (next === 33 || next === 63) {
      pos = skipSpecialMarkup(xml, lt, end);
      continue;
    }
    if (next === 47) {
      const gt = xml.indexOf('>', lt + 2);
      if (gt < 0 || gt >= end) throw new XlsxReadError('INVALID_XLSX', 'Unclosed XML closing tag in worksheet cell.');
      pos = gt + 1;
      continue;
    }
    const tag = scanTag(xml, lt, end);
    if (tag === null) {
      pos = lt + 1;
      continue;
    }
    if (tag.local === 'f') {
      hasFormula = true;
      pos = tag.selfClosing ? tag.tagEnd : findClosingTag(xml, tag.tagEnd, end, 'f').closeEnd;
      continue;
    }
    if (tag.local === 'v') {
      if (tag.selfClosing) {
        if (vText === undefined) vText = '';
        pos = tag.tagEnd;
      } else {
        const { closeStart, closeEnd } = findClosingTag(xml, tag.tagEnd, end, 'v');
        if (vText === undefined) {
          const rawV = xml.slice(tag.tagEnd, closeStart);
          vText = isXstringV
            ? decodeXstringXml(rawV, (escape) => { keptEscape ??= escape; })
            : decodeXmlText(rawV);
        }
        pos = closeEnd;
      }
      continue;
    }
    if (tag.local === 'is') {
      if (tag.selfClosing) {
        if (isEntry === undefined) isEntry = { text: '', isRichText: false };
        pos = tag.tagEnd;
      } else {
        const { closeStart, closeEnd } = findClosingTag(xml, tag.tagEnd, end, 'is');
        if (isEntry === undefined) isEntry = extractTextRuns(xml, tag.tagEnd, closeStart);
        pos = closeEnd;
      }
      continue;
    }
    pos = tag.selfClosing ? tag.tagEnd : findClosingTag(xml, tag.tagEnd, end, tag.local).closeEnd;
  }

  return { hasFormula, vText, isEntry, keptEscape };
}

function warnKeptEscape(
  escape: string | undefined,
  rowNumber: number,
  colNumber: number,
  warnings: string[],
): void {
  if (escape === undefined) return;
  warnings.push(`Row ${rowNumber}, column ${colNumber}: "${escape}" is not a valid character escape and was kept as text`);
}

function uncachedFormulaCell(
  rowNumber: number,
  colNumber: number,
  indent: number,
  fmtExtra: { numFmt?: string },
  warnings: string[],
): XlsxCell {
  warnings.push(`Row ${rowNumber}, column ${colNumber}: formula cell has no cached value`);
  return { value: '', kind: 'formula-uncached', col: colNumber, indent, ...fmtExtra };
}

/**
 * Excel writes some decimals with up to 17 digits: 1.1 is stored as
 * `1.1000000000000001`. When 15 digits or fewer name the same number, that is
 * what the cell shows and what the text should be.
 */
function numberText(stored: string, value: number): string {
  const digits = (text: string): number =>
    text.replace(/[eE].*$/, '').replace(/[^0-9]/g, '').replace(/^0+/, '').length;
  if (stored.length < 16 || !/[.eE]/.test(stored)) return stored;
  const count = digits(stored);
  if (count < 16 || count > 17) return stored;
  const shortest = String(value);
  return digits(shortest) <= 15 ? shortest : stored;
}

export function decodeXlsxCell(
  cellType: string,
  style: CellStyleInfo | undefined,
  xml: string,
  bodyStart: number,
  bodyEnd: number,
  rowNumber: number,
  colNumber: number,
  sharedStrings: readonly SharedStringEntry[],
  date1904: boolean,
  warnings: string[],
): XlsxCell {
  const indent = style?.indent ?? 0;
  const numFmt = style?.numFmt;
  const fmtExtra = numFmt !== undefined ? { numFmt } : {};
  const { hasFormula, vText, isEntry, keptEscape } = bodyEnd > bodyStart
    ? scanCellChildren(xml, bodyStart, bodyEnd, cellType === 'str')
    : { hasFormula: false, vText: undefined, isEntry: undefined, keptEscape: undefined };

  if (cellType === 'e') {
    const code = vText?.trim() || '#ERROR';
    warnings.push(`Row ${rowNumber}, column ${colNumber}: spreadsheet formula error ${code}`);
    return { value: '', kind: 'error', col: colNumber, indent, error: code, ...fmtExtra };
  }
  if (cellType === 's') {
    if (vText === undefined || vText.trim() === '') {
      return hasFormula
        ? uncachedFormulaCell(rowNumber, colNumber, indent, fmtExtra, warnings)
        : { value: '', kind: 'empty', col: colNumber, indent };
    }
    const idx = Number(vText.trim());
    if (!Number.isInteger(idx) || idx < 0 || idx >= sharedStrings.length) {
      throw new XlsxReadError('INVALID_XLSX', `Out-of-range shared string index ${vText} at row ${rowNumber}.`);
    }
    const entry = sharedStrings[idx]!;
    if (entry.text === '') return { value: '', kind: 'empty', col: colNumber, indent };
    warnKeptEscape(entry.keptEscape, rowNumber, colNumber, warnings);
    const kind: XlsxCellKind = hasFormula ? 'formula' : entry.isRichText ? 'richText' : 'string';
    return {
      value: entry.text,
      kind,
      col: colNumber,
      indent,
      ...(hasFormulaGuardPrefix(entry.text) ? { guardedFormulaText: true } : {}),
      ...fmtExtra,
    };
  }
  if (cellType === 'inlineStr') {
    const entry: SharedStringEntry = isEntry ?? { text: '', isRichText: false };
    if (entry.text === '') return { value: '', kind: 'empty', col: colNumber, indent };
    warnKeptEscape(entry.keptEscape, rowNumber, colNumber, warnings);
    const kind: XlsxCellKind = entry.isRichText ? 'richText' : 'string';
    return {
      value: entry.text,
      kind,
      col: colNumber,
      indent,
      ...(hasFormulaGuardPrefix(entry.text) ? { guardedFormulaText: true } : {}),
      ...fmtExtra,
    };
  }
  if (cellType === 'str') {
    if (vText === undefined) {
      return hasFormula
        ? uncachedFormulaCell(rowNumber, colNumber, indent, fmtExtra, warnings)
        : { value: '', kind: 'empty', col: colNumber, indent };
    }
    if (vText === '') {
      return hasFormula
        ? { value: '', kind: 'formula', col: colNumber, indent, ...fmtExtra }
        : { value: '', kind: 'empty', col: colNumber, indent };
    }
    warnKeptEscape(keptEscape, rowNumber, colNumber, warnings);
    return {
      value: vText,
      kind: hasFormula ? 'formula' : 'string',
      col: colNumber,
      indent,
      ...(hasFormulaGuardPrefix(vText) ? { guardedFormulaText: true } : {}),
      ...fmtExtra,
    };
  }
  if (cellType === 'b') {
    const trimmed = vText?.trim();
    if (trimmed === undefined || trimmed === '') {
      return hasFormula
        ? uncachedFormulaCell(rowNumber, colNumber, indent, fmtExtra, warnings)
        : { value: '', kind: 'empty', col: colNumber, indent };
    }
    const lower = trimmed.toLowerCase();
    if (lower !== '1' && lower !== '0' && lower !== 'true' && lower !== 'false') {
      throw new XlsxReadError(
        'INVALID_XLSX',
        `Invalid boolean cell value "${trimmed.slice(0, 40)}" at row ${rowNumber}, column ${colNumber}.`,
      );
    }
    const boolText = lower === '1' || lower === 'true' ? 'true' : 'false';
    return { value: boolText, kind: hasFormula ? 'formula' : 'boolean', col: colNumber, indent, ...fmtExtra };
  }
  if (cellType === 'd') {
    const trimmed = vText?.trim();
    if (trimmed === undefined || trimmed === '') {
      return hasFormula
        ? uncachedFormulaCell(rowNumber, colNumber, indent, fmtExtra, warnings)
        : { value: '', kind: 'empty', col: colNumber, indent };
    }
    return { value: trimmed, kind: hasFormula ? 'formula' : 'date', col: colNumber, indent, ...fmtExtra };
  }
  if (cellType !== '' && cellType !== 'n') {
    throw new XlsxReadError(
      'INVALID_XLSX',
      `Unsupported cell type "${cellType.slice(0, 40)}" at row ${rowNumber}, column ${colNumber}.`,
    );
  }

  const rawNumText = vText?.trim() ?? '';
  if (rawNumText === '') {
    return hasFormula
      ? uncachedFormulaCell(rowNumber, colNumber, indent, fmtExtra, warnings)
      : { value: '', kind: 'empty', col: colNumber, indent };
  }
  const parsedNum = Number(rawNumText);
  if (!Number.isFinite(parsedNum)) {
    throw new XlsxReadError(
      'INVALID_XLSX',
      `Invalid numeric cell value "${rawNumText.slice(0, 40)}" at row ${rowNumber}, column ${colNumber}.`,
    );
  }
  let dateKind = style?.dateKind ?? 'none';
  const elapsed = dateKind === 'elapsed-time';
  if (dateKind !== 'none' && !isExcelDateSerial(elapsed ? Math.abs(parsedNum) : parsedNum, date1904)) {
    warnings.push(`Row ${rowNumber}, column ${colNumber}: ${rawNumText} is outside the dates of Excel and was read as a number`);
    dateKind = 'none';
  }
  if (dateKind === 'date') {
    const iso = formatExcelDate(parsedNum, date1904);
    if (!date1904 && Math.floor(parsedNum) === 60) {
      warnings.push(`Row ${rowNumber}, column ${colNumber}: 29 February 1900 does not exist and was read as 1 March 1900`);
    }
    return { value: iso, kind: hasFormula ? 'formula' : 'date', col: colNumber, indent, ...fmtExtra };
  }
  if (dateKind !== 'none') {
    const timeText = formatExcelTime(parsedNum, elapsed);
    return { value: timeText, kind: hasFormula ? 'formula' : 'date', col: colNumber, indent, rawNumber: parsedNum, ...fmtExtra };
  }
  return {
    value: numberText(rawNumText, parsedNum),
    kind: hasFormula ? 'formula' : 'number',
    col: colNumber,
    indent,
    rawNumber: parsedNum,
    ...fmtExtra,
  };
}
