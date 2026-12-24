/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * OOXML `xl/styles.xml` parser (built-in and custom number formats, and
 * alignment indentation) and Excel serial date/time
 * formatting.
 */

import { XlsxReadError } from './xlsx-zip.js';
import { parseNumberFormat, parseXmlIndex, type CellDateKind, type NumberFormatSection } from './xlsx-number-format.js';
import { decodeOoxmlEscapes } from './xlsx-xml-entities.js';
import {
  forEachElement,
  parseAttributes,
  readTagInner,
  sanitizeXml,
} from './xlsx-xml-scan.js';

export interface CellStyleInfo {
  /** What the cell shows for a number; use `dateKindOf`. A list has one entry per section of the format. */
  readonly dateKind: CellDateKind | readonly NumberFormatSection[];
  readonly indent: number;
  readonly numFmt?: string;
  /** Id of a number format nobody defines: not the workbook, and not the standard for every language. */
  readonly undefinedFormat?: number;
}

/** Workbooks define the number formats from this id on themselves. */
export const FIRST_CUSTOM_FORMAT = 164;

/** Whether a cell of this style shows `value` as a date or a time. */
export function dateKindOf(style: CellStyleInfo | undefined, value: number): CellDateKind {
  const kind = style?.dateKind ?? 'none';
  if (typeof kind === 'string') return kind;
  // Without a section that applies, Excel shows no value at all.
  return kind.find((section) => section.applies(value))?.dateKind ?? 'none';
}

const NUM_FMT_ATTRS = new Set(['numFmtId', 'formatCode']);
const XF_ATTRS = new Set(['numFmtId']);
const ALIGN_ATTRS = new Set(['indent']);

// 27 to 36 and 50 to 58 are the East Asian formats of ECMA-376 §18.8.30, and 59
// to 81 the Thai ones. Such workbooks use them without a format code. 34, 35, 55
// and 56 are a date in one language and a time in another, so those stay numbers
// with a warning, like the ids the standard says nothing about.
const BUILTIN_DATE_FMT_IDS = new Set([
  14, 15, 16, 17, 22, 27, 28, 29, 30, 31, 36, 50, 51, 52, 53, 54, 57, 58, 71, 72, 73, 74, 77, 81,
]);
const BUILTIN_TIME_FMT_IDS = new Set([18, 19, 20, 21, 32, 33, 45, 47, 75, 76, 78, 80]);
const BUILTIN_ELAPSED_TIME_FMT_IDS = new Set([46, 79]);
/** Formats for numbers that have no code in `BUILTIN_NUM_FMTS`: General, currencies, and the Thai ones. */
const BUILTIN_NUMBER_FMT_IDS = new Set([0, 5, 6, 7, 8, 41, 42, 43, 44, 59, 60, 61, 62, 67, 68, 69, 70]);

/** Standard ECMA-376 §18.8.30 built-in number format codes (omitting 0 = General). */
const BUILTIN_NUM_FMTS = new Map<number, string>([
  [1, '0'],
  [2, '0.00'],
  [3, '#,##0'],
  [4, '#,##0.00'],
  [9, '0%'],
  [10, '0.00%'],
  [11, '0.00E+00'],
  [12, '# ?/?'],
  [13, '# ??/??'],
  [14, 'mm-dd-yy'],
  [15, 'd-mmm-yy'],
  [16, 'd-mmm'],
  [17, 'mmm-yy'],
  [18, 'h:mm AM/PM'],
  [19, 'h:mm:ss AM/PM'],
  [20, 'h:mm'],
  [21, 'h:mm:ss'],
  [22, 'm/d/yy h:mm'],
  [37, '#,##0 ;(#,##0)'],
  [38, '#,##0 ;[Red](#,##0)'],
  [39, '#,##0.00;(#,##0.00)'],
  [40, '#,##0.00;[Red](#,##0.00)'],
  [45, 'mm:ss'],
  [46, '[h]:mm:ss'],
  [47, 'mmss.0'],
  [48, '##0.0E+0'],
  [49, '@'],
]);

function isKnownFormat(numFmtId: number): boolean {
  return BUILTIN_NUM_FMTS.has(numFmtId) || BUILTIN_NUMBER_FMT_IDS.has(numFmtId) || classifyBuiltinDateFormat(numFmtId) !== 'none';
}

function classifyBuiltinDateFormat(numFmtId: number): CellDateKind {
  if (BUILTIN_DATE_FMT_IDS.has(numFmtId)) return 'date';
  if (BUILTIN_ELAPSED_TIME_FMT_IDS.has(numFmtId)) return 'elapsed-time';
  if (BUILTIN_TIME_FMT_IDS.has(numFmtId)) return 'time';
  return 'none';
}

/** The number format id in `raw`; none means 0, the standard format. */
function parseFormatId(raw: string | undefined): number {
  const id = raw === undefined ? 0 : parseXmlIndex(raw.trim());
  if (Number.isNaN(id)) throw new XlsxReadError('INVALID_XLSX', `Invalid number format id "${raw!.slice(0, 40)}" in the workbook.`);
  return id;
}

/**
 * Parse `xl/styles.xml` into per-style-index metadata: date/time kind, number
 * format code (`numFmt`), and alignment indentation level (`indent`).
 */
export function parseCellStyles(rawXml: string, maxFormats: number): CellStyleInfo[] {
  const xml = sanitizeXml(rawXml, 'xl/styles.xml');
  const customFormats = new Map<number, string>();
  const parsedFormats = new Map<number, NumberFormatSection[]>();
  let fmtCount = 0;

  const numFmtsInner = readTagInner(xml, 'numFmts');
  if (numFmtsInner) {
    forEachElement(
      numFmtsInner,
      'numFmt',
      (el) => {
        if (++fmtCount > maxFormats) {
          throw new XlsxReadError('XLSX_LIMIT_EXCEEDED', `The workbook declares more than ${maxFormats} number formats.`, {
            details: { limitKind: 'formats', limit: maxFormats },
          });
        }
        const attrs = parseAttributes(numFmtsInner, el.attrStart, el.attrEnd, NUM_FMT_ATTRS);
        // Without an id no cell can use the format; it is not a new meaning for format 0.
        if (attrs.formatCode === undefined || attrs.numFmtId === undefined) return;
        const id = parseFormatId(attrs.numFmtId);
        const code = decodeOoxmlEscapes(attrs.formatCode);
        if ((customFormats.get(id) ?? code) !== code) {
          throw new XlsxReadError('INVALID_XLSX', `The workbook defines number format ${id} twice.`);
        }
        customFormats.set(id, code);
      },
      { withBody: false },
    );
  }

  const styles: CellStyleInfo[] = [];
  const cellXfsInner = readTagInner(xml, 'cellXfs');
  if (!cellXfsInner) return styles;

  forEachElement(cellXfsInner, 'xf', (el) => {
    if (styles.length >= maxFormats) {
      throw new XlsxReadError('XLSX_LIMIT_EXCEEDED', `The workbook declares more than ${maxFormats} cell formats.`, {
        details: { limitKind: 'formats', limit: maxFormats },
      });
    }
    const attrs = parseAttributes(cellXfsInner, el.attrStart, el.attrEnd, XF_ATTRS);
    const numFmtId = parseFormatId(attrs.numFmtId);
    const customFmt = customFormats.get(numFmtId);
    const resolvedFmt = customFmt ?? BUILTIN_NUM_FMTS.get(numFmtId);
    let dateKind: CellStyleInfo['dateKind'] = classifyBuiltinDateFormat(numFmtId);
    if (customFmt !== undefined) {
      const sections = parsedFormats.get(numFmtId) ?? parseNumberFormat(customFmt);
      parsedFormats.set(numFmtId, sections);
      dateKind = sections;
    }

    let indent = 0;
    if (!el.selfClosing && el.bodyEnd > el.bodyStart) {
      forEachElement(
        cellXfsInner,
        'alignment',
        (alignEl) => {
          const alignAttrs = parseAttributes(cellXfsInner, alignEl.attrStart, alignEl.attrEnd, ALIGN_ATTRS);
          const parsed = alignAttrs.indent ? Number.parseInt(alignAttrs.indent, 10) : 0;
          if (Number.isInteger(parsed) && parsed > 0) indent = parsed;
        },
        { start: el.bodyStart, end: el.bodyEnd, withBody: false },
      );
    }

    styles.push({
      dateKind,
      indent,
      ...(resolvedFmt !== undefined && resolvedFmt !== 'General' ? { numFmt: resolvedFmt } : {}),
      ...(customFmt === undefined && !isKnownFormat(numFmtId) ? { undefinedFormat: numFmtId } : {}),
    });
  });

  return styles;
}

/** Day number of 31 December 9999, the last date of Excel, in each date system. */
const LAST_DAY_1900 = 2_958_465;
const LAST_DAY_1904 = 2_957_003;

/** Whether `serial` is a day Excel has a date for, once rounded to the millisecond. */
export function isExcelDateSerial(serial: number, date1904: boolean): boolean {
  const lastDay = date1904 ? LAST_DAY_1904 : LAST_DAY_1900;
  return serial >= 0 && Math.round(serial * 86_400_000) < (lastDay + 1) * 86_400_000;
}

/** The day of `serial` once it is rounded to the millisecond, as `formatExcelDate` shows it. */
export function excelDay(serial: number): number {
  return Math.floor(Math.round(serial * 86_400_000) / 86_400_000);
}

export function formatExcelDate(serial: number, date1904: boolean): string {
  if (!Number.isFinite(serial)) return '';
  const baseMs = date1904
    ? Date.UTC(1904, 0, 1)
    : excelDay(serial) > 60
      ? Date.UTC(1899, 11, 30)
      : Date.UTC(1899, 11, 31);
  const roundedMs = Math.round(serial * 86_400_000);
  const date = new Date(baseMs + roundedMs);
  if (!Number.isFinite(date.getTime())) return '';
  const iso = date.toISOString();
  return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso.replace(/\.000Z$/, 'Z');
}

/** `hh:mm:ss`, plus `.SSS` when the value has a fraction of a second. */
export function formatExcelTime(serial: number, elapsed: boolean): string {
  if (!Number.isFinite(serial)) return '';
  const dayMs = 86_400_000;
  const roundedMs = Math.round((elapsed ? Math.abs(serial) : serial) * dayMs);
  const totalMs = elapsed ? roundedMs : ((roundedMs % dayMs) + dayMs) % dayMs;
  const totalSec = Math.floor(totalMs / 1000);
  const ms = totalMs % 1000;
  const pad = (value: number): string => String(value).padStart(2, '0');
  const sign = elapsed && serial < 0 && totalMs > 0 ? '-' : '';
  const fraction = ms > 0 ? `.${String(ms).padStart(3, '0')}` : '';
  return `${sign}${pad(Math.floor(totalSec / 3600))}:${pad(Math.floor((totalSec % 3600) / 60))}:${pad(totalSec % 60)}${fraction}`;
}
