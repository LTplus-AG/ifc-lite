/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * OOXML `xl/styles.xml` parser (built-in and custom number formats, date/time
 * format classification, and alignment indentation) and Excel serial date/time
 * formatting.
 */

import { XlsxReadError } from './xlsx-zip.js';
import {
  forEachElement,
  parseAttributes,
  readTagInner,
  sanitizeXml,
} from './xlsx-xml-scan.js';

export type CellDateKind = 'none' | 'date' | 'time' | 'elapsed-time';

export interface CellStyleInfo {
  readonly isDate: boolean;
  readonly dateKind: CellDateKind;
  readonly indent: number;
  readonly numFmt?: string;
}

const NUM_FMT_ATTRS = new Set(['numFmtId', 'formatCode']);
const XF_ATTRS = new Set(['numFmtId']);
const ALIGN_ATTRS = new Set(['indent']);

// 27 to 36 and 50 to 58 are the East Asian formats of ECMA-376 §18.8.30, which
// such workbooks use without a format code. 34, 35, 55 and 56 are a date in one
// language and a time in another, so those stay numbers.
const BUILTIN_DATE_FMT_IDS = new Set([14, 15, 16, 17, 22, 27, 28, 29, 30, 31, 36, 50, 51, 52, 53, 54, 57, 58]);
const BUILTIN_TIME_FMT_IDS = new Set([18, 19, 20, 21, 32, 33, 45, 47]);
const BUILTIN_ELAPSED_TIME_FMT_IDS = new Set([46]);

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

function classifyDateFormat(formatCode: string): CellDateKind {
  const unquoted = formatCode.replace(/"[^"]*"/g, '');
  const positiveRaw = unquoted.split(';')[0] ?? '';
  if (/\bgeneral\b/i.test(positiveRaw)) return 'none';
  const cleaned = positiveRaw.replace(/\\./g, '').replace(/[_*]./g, '');
  const hasElapsed = /\[[hms]+\]/i.test(cleaned);
  const stripped = cleaned
    .replace(/\[([hms]+)\]/gi, '$1')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/s+\.0+/gi, 's');
  if (/[#?0@]/.test(stripped)) return 'none';
  if (/[yd]/i.test(stripped)) return 'date';
  if (hasElapsed) return 'elapsed-time';
  if (/[hs]/i.test(stripped)) return 'time';
  if (/m/i.test(stripped)) return 'date';
  return 'none';
}

function classifyBuiltinDateFormat(numFmtId: number): CellDateKind {
  if (BUILTIN_DATE_FMT_IDS.has(numFmtId)) return 'date';
  if (BUILTIN_ELAPSED_TIME_FMT_IDS.has(numFmtId)) return 'elapsed-time';
  if (BUILTIN_TIME_FMT_IDS.has(numFmtId)) return 'time';
  return 'none';
}

function parseIntAttr(raw: string | undefined): number {
  if (raw === undefined) return Number.NaN;
  const trimmed = raw.trim();
  if (trimmed === '') return Number.NaN;
  return Number(trimmed);
}

/**
 * Parse `xl/styles.xml` into per-style-index metadata: date/time kind, number
 * format code (`numFmt`), and alignment indentation level (`indent`).
 */
export function parseCellStyles(rawXml: string, maxFormats: number): CellStyleInfo[] {
  const xml = sanitizeXml(rawXml, 'xl/styles.xml');
  const customFormats = new Map<number, string>();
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
        const id = parseIntAttr(attrs.numFmtId);
        if (Number.isInteger(id) && attrs.formatCode !== undefined) {
          customFormats.set(id, attrs.formatCode);
        }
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
    const numFmtId = parseIntAttr(attrs.numFmtId);
    const customFmt = Number.isInteger(numFmtId) ? customFormats.get(numFmtId) : undefined;
    const resolvedFmt = customFmt ?? (Number.isInteger(numFmtId) ? BUILTIN_NUM_FMTS.get(numFmtId) : undefined);
    const dateKind: CellDateKind = !Number.isInteger(numFmtId)
      ? 'none'
      : customFmt !== undefined
        ? classifyDateFormat(customFmt)
        : classifyBuiltinDateFormat(numFmtId);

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
      isDate: dateKind !== 'none',
      dateKind,
      indent,
      ...(resolvedFmt !== undefined && resolvedFmt !== 'General' ? { numFmt: resolvedFmt } : {}),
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

export function formatExcelDate(serial: number, date1904: boolean): string {
  if (!Number.isFinite(serial)) return '';
  const baseMs = date1904
    ? Date.UTC(1904, 0, 1)
    : Math.floor(serial) > 60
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
