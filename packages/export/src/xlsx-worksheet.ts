/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Bounded OOXML worksheet parser (`<sheetData>`, `<row>`, `<c>`, and
 * `<mergeCells>`), handling missing or out-of-order row/cell references,
 * ignoring `<dimension>`, and filling omitted rows inside vertical merges in
 * `'repeat-master'` mode within the shared row, column, cell, and text limits.
 */

import { XlsxReadError, type XlsxLimits } from './xlsx-zip.js';
import {
  forEachElement,
  parseAttributes,
  readTagInner,
  sanitizeXml,
} from './xlsx-xml-scan.js';
import { parseXmlIndex } from './xlsx-number-format.js';
import type { SharedStringEntry } from './xlsx-xml.js';
import type { CellStyleInfo } from './xlsx-styles.js';
import { decodeXlsxCell, emptyCell, type XlsxCell } from './xlsx-cell-decode.js';
import {
  EXCEL_MAX_COLS,
  EXCEL_MAX_ROWS,
  parseCellRef,
  parseMergeRanges,
  type XlsxMergeRange,
} from './xlsx-cell-ref.js';

export interface XlsxRichRow {
  /** 1-based worksheet row number. */
  readonly rowNumber: number;
  /** Dense cell array `0..maxCol`, each entry carrying its 1-based `col`. */
  readonly cells: XlsxCell[];
}

const ROW_ATTRS = new Set(['r']);
const CELL_ATTRS = new Set(['r', 't', 's']);

function inferRowNumberFromCells(xml: string, start: number, end: number): number | undefined {
  let found: number | undefined;
  forEachElement(
    xml,
    'c',
    (el) => {
      const attrs = parseAttributes(xml, el.attrStart, el.attrEnd, ROW_ATTRS);
      if (!attrs.r) return;
      const parsed = parseCellRef(attrs.r);
      if (parsed) {
        found = parsed.row;
        return false;
      }
    },
    { start, end, withBody: false },
  );
  return found;
}

const cellKey = (row: number, col: number): number => row * (EXCEL_MAX_COLS + 1) + col;

/** Whether each number comes for the first time. Rows and columns nearly always go up, and then this needs no `Set`. */
function firstTimeCheck(): (value: number) => boolean {
  const ascending: number[] = [];
  let highest = -1;
  let seen: Set<number> | undefined;
  return (value) => {
    if (seen === undefined && value > highest) {
      highest = value;
      ascending.push(value);
      return true;
    }
    seen ??= new Set(ascending);
    if (seen.has(value)) return false;
    seen.add(value);
    return true;
  };
}

/** A formula, or a `<v>` or `<is>` with content, in the body of a cell. */
const CELL_CONTENT = /<(?:[^\s<>/:]+:)?(?:f[\s/>]|(?:v|is)(?:\s[^<>]*)?(?<!\/)>(?!\s*<\/))/;

/** Merged range per covered cell; `parseMergeRanges` bounds how many there are. */
function indexMergedCells(merges: readonly XlsxMergeRange[], warnings: string[]): Map<number, XlsxMergeRange> {
  const byCell = new Map<number, XlsxMergeRange>();
  const seen = new Set<string>();
  let overlaps = 0;
  let firstOverlap = '';
  for (const merge of merges) {
    // The same range twice contradicts nothing.
    const range = `${merge.startRow}:${merge.startCol}:${merge.endRow}:${merge.endCol}`;
    if (seen.has(range)) continue;
    seen.add(range);
    let other: XlsxMergeRange | undefined;
    for (let row = merge.startRow; row <= merge.endRow; row++) {
      for (let col = merge.startCol; col <= merge.endCol; col++) {
        const key = cellKey(row, col);
        const owner = byCell.get(key);
        if (owner === undefined) byCell.set(key, merge);
        else other ??= owner;
      }
    }
    if (other !== undefined && overlaps++ === 0) firstOverlap = `${merge.ref.slice(0, 40)} with ${other.ref.slice(0, 40)}`;
  }
  if (overlaps > 0) {
    warnings.push(`${overlaps} merged range(s) overlap an earlier one, to which the shared cells belong, so their values can be incomplete, the first is ${firstOverlap}`);
  }
  return byCell;
}

function refuseRepeatedCell(rowNumber: number, colIndex: number): never {
  throw new XlsxReadError('INVALID_XLSX', `Worksheet row ${rowNumber} gives the cell in column ${colIndex + 1} more than once.`);
}

export function parseWorksheet(
  rawXml: string,
  sharedStrings: readonly SharedStringEntry[],
  styles: readonly CellStyleInfo[],
  date1904: boolean,
  mergeMode: 'master-only' | 'repeat-master',
  limits: XlsxLimits,
): { rows: XlsxRichRow[]; merges: XlsxMergeRange[]; warnings: string[] } {
  const xml = sanitizeXml(rawXml, 'worksheet');
  const merges = parseMergeRanges(xml, limits);

  const masterValues = new Map<string, XlsxCell>();
  const parsedRows = new Map<number, Map<number, XlsxCell>>();
  const rowMaxCols = new Map<number, number>();
  const warnings: string[] = [];
  const mergeByCell = indexMergedCells(merges, warnings);
  let runningCells = 0;
  let emptyCells = 0;
  let totalText = 0;
  let coveredValues = 0;
  let firstCovered = '';
  const isNewRow = firstTimeCheck();

  const checkCells = (count: number, rowNumber: number): void => {
    if (count <= limits.maxCells) return;
    throw new XlsxReadError(
      'XLSX_LIMIT_EXCEEDED',
      `Worksheet exceeds the ${limits.maxCells}-cell limit (row ${rowNumber}).`,
      { details: { limitKind: 'cells', limit: limits.maxCells, row: rowNumber } },
    );
  };

  const setRowCell = (rowNumber: number, colIndex: number, cell: XlsxCell): void => {
    let rowMap = parsedRows.get(rowNumber);
    if (!rowMap) {
      if (parsedRows.size >= limits.maxRows) {
        throw new XlsxReadError(
          'XLSX_LIMIT_EXCEEDED',
          `Worksheet exceeds the ${limits.maxRows}-row limit.`,
          { details: { limitKind: 'rows', limit: limits.maxRows } },
        );
      }
      rowMap = new Map<number, XlsxCell>();
      parsedRows.set(rowNumber, rowMap);
      rowMaxCols.set(rowNumber, -1);
    }
    if (rowMap.has(colIndex)) refuseRepeatedCell(rowNumber, colIndex);
    rowMap.set(colIndex, cell);
    const prevMax = rowMaxCols.get(rowNumber) ?? -1;
    if (colIndex > prevMax) {
      const prevWidth = prevMax >= 0 ? prevMax + 1 : 0;
      const newWidth = colIndex + 1;
      runningCells += newWidth - prevWidth;
      checkCells(runningCells, rowNumber);
      rowMaxCols.set(rowNumber, colIndex);
    }
  };

  // Blank cells and rows leave no result, so nothing else bounds the work on them.
  const countEmpty = (rowNumber: number): void => {
    if (++emptyCells <= limits.maxEmptyCells) return;
    throw new XlsxReadError(
      'XLSX_LIMIT_EXCEEDED',
      `Worksheet holds more than ${limits.maxEmptyCells} empty cells and rows (row ${rowNumber}). Clear the formatting of unused cells and save the file again.`,
      { details: { limitKind: 'empty-cells', limit: limits.maxEmptyCells, row: rowNumber } },
    );
  };

  const sheetData = readTagInner(xml, 'sheetData');
  if (sheetData === undefined) {
    throw new XlsxReadError('INVALID_XLSX', 'Worksheet XML is missing <sheetData>.');
  }
  const sheetDataInner = sheetData;
  let seqRow = 0;

  forEachElement(sheetDataInner, 'row', (rowEl) => {
    const rowAttrs = parseAttributes(sheetDataInner, rowEl.attrStart, rowEl.attrEnd, ROW_ATTRS);
    const hasExplicitR = rowAttrs.r !== undefined && rowAttrs.r.trim() !== '';
    let rowNumber: number;
    if (hasExplicitR) {
      rowNumber = parseXmlIndex(rowAttrs.r!.trim());
    } else if (!rowEl.selfClosing && rowEl.bodyEnd > rowEl.bodyStart) {
      rowNumber = inferRowNumberFromCells(sheetDataInner, rowEl.bodyStart, rowEl.bodyEnd) ?? seqRow + 1;
    } else {
      rowNumber = seqRow + 1;
    }
    if (!Number.isInteger(rowNumber) || rowNumber < 1 || rowNumber > EXCEL_MAX_ROWS) {
      throw new XlsxReadError('INVALID_XLSX', `Invalid worksheet row number "${rowAttrs.r ?? ''}".`);
    }
    if (!isNewRow(rowNumber)) throw new XlsxReadError('INVALID_XLSX', `The worksheet gives row ${rowNumber} more than once.`);
    seqRow = rowNumber;
    if (rowEl.selfClosing || rowEl.bodyEnd <= rowEl.bodyStart) {
      countEmpty(rowNumber);
      return;
    }

    let nextCol = 0;
    let hasCells = false;
    const isNewCol = firstTimeCheck();
    forEachElement(
      sheetDataInner,
      'c',
      (cellEl) => {
        const attrs = parseAttributes(sheetDataInner, cellEl.attrStart, cellEl.attrEnd, CELL_ATTRS);
        let colIndex: number;
        if (attrs.r && attrs.r.trim() !== '') {
          const parsedRef = parseCellRef(attrs.r);
          if (!parsedRef) {
            throw new XlsxReadError('INVALID_XLSX', `Invalid cell reference "${attrs.r}" at row ${rowNumber}.`);
          }
          if (parsedRef.row !== rowNumber) {
            throw new XlsxReadError('INVALID_XLSX', `Cell reference "${attrs.r}" stands in row ${rowNumber}.`);
          }
          colIndex = parsedRef.col;
        } else {
          colIndex = nextCol;
        }
        if (!isNewCol(colIndex)) refuseRepeatedCell(rowNumber, colIndex);
        nextCol = colIndex + 1;
        hasCells = true;

        const colNumber = colIndex + 1;
        const merge = merges.length > 0 ? mergeByCell.get(cellKey(rowNumber, colNumber)) : undefined;
        const isSlave = merge !== undefined && (rowNumber !== merge.startRow || colNumber !== merge.startCol);
        if (isSlave) {
          if (!cellEl.selfClosing && CELL_CONTENT.test(sheetDataInner.slice(cellEl.bodyStart, cellEl.bodyEnd))) {
            if (coveredValues++ === 0) firstCovered = `row ${rowNumber}, column ${colNumber}`;
          }
          countEmpty(rowNumber);
          return;
        }

        const rawStyle = attrs.s?.trim();
        // Without `s`, a cell has the first cell format (ECMA-376 §18.3.1.4).
        const styleIdx = rawStyle ? parseXmlIndex(rawStyle) : 0;
        const style = styles[styleIdx];
        // The format decides whether a number is a date. Only 0 can be missing: it is the standard format.
        if (style === undefined && styleIdx !== 0) {
          throw new XlsxReadError('INVALID_XLSX', `The workbook has no cell format "${rawStyle}" (row ${rowNumber}, column ${colNumber}).`);
        }
        if (cellEl.selfClosing && !style?.indent && attrs.t === undefined) {
          countEmpty(rowNumber);
          return;
        }
        const cell = decodeXlsxCell(
          attrs.t ?? '',
          style,
          sheetDataInner,
          cellEl.bodyStart,
          cellEl.bodyEnd,
          rowNumber,
          colNumber,
          sharedStrings,
          date1904,
          warnings,
        );

        if (merge && rowNumber === merge.startRow && colNumber === merge.startCol) {
          masterValues.set(`${rowNumber}:${colNumber}`, cell);
        }
        const beyondColumns = colIndex >= limits.maxColumns;
        if (cell.kind === 'empty' && (cell.indent === 0 || beyondColumns)) {
          countEmpty(rowNumber);
          return;
        }
        // Only content counts here: a formatted blank cell far to the right is no reason to refuse.
        if (beyondColumns) {
          throw new XlsxReadError(
            'XLSX_LIMIT_EXCEEDED',
            `Worksheet row ${rowNumber} exceeds the ${limits.maxColumns}-column limit.`,
            { details: { limitKind: 'columns', limit: limits.maxColumns, row: rowNumber } },
          );
        }
        totalText += cell.value.length;
        if (totalText > limits.maxTextChars) {
          throw new XlsxReadError(
            'XLSX_LIMIT_EXCEEDED',
            `Worksheet text exceeds the ${limits.maxTextChars}-character limit (row ${rowNumber}).`,
            { details: { limitKind: 'text', limit: limits.maxTextChars, row: rowNumber } },
          );
        }
        setRowCell(rowNumber, colIndex, cell);
      },
      { start: rowEl.bodyStart, end: rowEl.bodyEnd },
    );
    if (!hasCells) countEmpty(rowNumber);
  });
  if (coveredValues > 0) {
    warnings.push(`${coveredValues} cell(s) hidden behind merged cells hold a value or a formula that was left out, the first at ${firstCovered}`);
  }

  if (mergeMode === 'repeat-master' && merges.length > 0) {
    for (const merge of merges) {
      const master = masterValues.get(`${merge.startRow}:${merge.startCol}`);
      if (!master || (master.kind === 'empty' && master.indent === 0)) continue;
      if (merge.endCol > limits.maxColumns) {
        throw new XlsxReadError(
          'XLSX_LIMIT_EXCEEDED',
          `Worksheet row ${merge.startRow} exceeds the ${limits.maxColumns}-column limit.`,
          { details: { limitKind: 'columns', limit: limits.maxColumns, row: merge.startRow } },
        );
      }
      for (let r = merge.startRow; r <= merge.endRow; r++) {
        for (let colNum = merge.startCol; colNum <= merge.endCol; colNum++) {
          if (r === merge.startRow && colNum === merge.startCol) continue;
          // Where ranges overlap, the first one has the cell.
          if (mergeByCell.get(cellKey(r, colNum)) !== merge) continue;
          totalText += master.value.length;
          if (totalText > limits.maxTextChars) {
            throw new XlsxReadError(
              'XLSX_LIMIT_EXCEEDED',
              `Worksheet text exceeds the ${limits.maxTextChars}-character limit (row ${r}).`,
              { details: { limitKind: 'text', limit: limits.maxTextChars, row: r } },
            );
          }
          setRowCell(r, colNum - 1, { ...master, col: colNum });
        }
      }
    }
  }

  const rowNumbers = Array.from(parsedRows.keys()).sort((a, b) => a - b);
  const rows: XlsxRichRow[] = [];
  for (const rowNumber of rowNumbers) {
    const rowMap = parsedRows.get(rowNumber)!;
    const maxCol = rowMaxCols.get(rowNumber) ?? -1;
    if (maxCol < 0) continue;
    const width = maxCol + 1;
    const cells: XlsxCell[] = new Array<XlsxCell>(width);
    for (let c = 0; c < width; c++) cells[c] = rowMap.get(c) ?? emptyCell(c + 1);
    rows.push({ rowNumber, cells });
  }

  return { rows, merges, warnings };
}
