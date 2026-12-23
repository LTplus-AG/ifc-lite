/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Bounded OOXML `.xlsx` worksheet reader in pure TypeScript.
 *
 * Reports sheets with their hidden state, typed cells, cell indentation,
 * merged ranges, number formats, cached and uncached formulas, and error
 * cells. Only the selected worksheet is inflated. `@ifc-lite/flow-nodes` has a
 * separate reader (`readXlsxTable`) for its own tables.
 */

import {
  DEFAULT_XLSX_LIMITS,
  XlsxReadError,
  openBoundedZip,
  type BoundedZipArchive,
  type XlsxLimits,
} from './xlsx-zip.js';
import {
  parsePackageWorkbookPath,
  parseRelationships,
  parseSharedStrings,
  parseWorkbook,
  type XlsxSheetState,
} from './xlsx-xml.js';
import { parseCellStyles } from './xlsx-styles.js';
import type { XlsxMergeRange } from './xlsx-cell-ref.js';
import { parseWorksheet, type XlsxRichRow } from './xlsx-worksheet.js';

export {
  MAX_XLSX_CELLS,
  MAX_XLSX_COLS,
  MAX_XLSX_EMPTY_CELLS,
  MAX_XLSX_ROWS,
  MAX_XLSX_TEXT_CHARS,
  XlsxReadError,
  type XlsxLimitKind,
} from './xlsx-zip.js';

export interface XlsxSheetDescriptor {
  readonly name: string;
  /** 0-based order among readable worksheets in workbook order. */
  readonly index: number;
  readonly state: XlsxSheetState;
}

export interface XlsxWorkbookSheet {
  readonly sheetName: string;
  readonly sheetIndex: number;
  readonly sheetState: XlsxSheetState;
  readonly sheetNames: string[];
  readonly sheets: XlsxSheetDescriptor[];
  readonly merges: XlsxMergeRange[];
  readonly rows: XlsxRichRow[];
  readonly warnings: string[];
}

export interface XlsxReadOptions {
  /** Select worksheet by exact tab name. */
  readonly sheet?: string;
  /** Select worksheet by 0-based index among readable worksheets. */
  readonly sheetIndex?: number;
  /** When neither `sheet` nor `sheetIndex` is given, prefer the first visible worksheet before hidden ones. */
  readonly visibleOnlyDefault?: boolean;
  /** How merged cells are populated: `'master-only'` skips slave cells (default); `'repeat-master'` fills slave cells with the master value. */
  readonly mergeMode?: 'master-only' | 'repeat-master';
  /**
   * Override safety limits for compressed/inflated bytes, rows, columns, cells, empty cells, shared strings, merges, formats, or text.
   * Whole numbers of 0 or more; anything else but `undefined` throws a `RangeError`.
   */
  readonly limits?: Partial<XlsxLimits>;
}

/** The defaults with the given limits. `undefined` keeps the default; any other value that is no limit is refused. */
function resolveLimits(given: Partial<XlsxLimits> = {}): XlsxLimits {
  const limits: { -readonly [K in keyof XlsxLimits]: number } = { ...DEFAULT_XLSX_LIMITS };
  for (const key of Object.keys(limits) as Array<keyof XlsxLimits>) {
    const value = given[key];
    if (value === undefined) continue;
    // Every comparison with NaN is false, so an unchecked value would switch its limit off.
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError(`Invalid limit ${key}: ${value}. Expected a whole number of 0 or more.`);
    }
    limits[key] = value;
  }
  return limits;
}

function buildArchiveResolver(archive: BoundedZipArchive): (target: string) => string | undefined {
  const lowerMap = new Map<string, string>();
  for (const name of archive.names) {
    const key = name.toLowerCase();
    if (!lowerMap.has(key)) lowerMap.set(key, name);
  }
  return (target: string): string | undefined => {
    if (archive.names.has(target)) return target;
    let decoded = target;
    if (target.includes('%')) {
      try {
        decoded = decodeURIComponent(target);
      } catch {
        // swallow-ok: malformed percent-encoding falls through to case-insensitive lookup
      }
      if (archive.names.has(decoded)) return decoded;
    }
    return lowerMap.get(decoded.toLowerCase());
  };
}

function decodeUtf8Xml(decoder: TextDecoder, bytes: Uint8Array, partName: string): string {
  try {
    return decoder.decode(bytes);
  } catch (cause) {
    throw new XlsxReadError('INVALID_XLSX', `XLSX part "${partName}" contains invalid UTF-8 bytes.`, { cause });
  }
}

function loadWorkbookIndex(bytes: Uint8Array, limits: XlsxLimits) {
  const archive = openBoundedZip(bytes, limits);
  const resolveEntry = buildArchiveResolver(archive);
  const decoder = new TextDecoder('utf-8', { fatal: true });

  const rootRelsPath = resolveEntry('_rels/.rels');
  const rootRelsBytes = rootRelsPath ? archive.readEntry(rootRelsPath) : undefined;
  const declaredWorkbook = rootRelsBytes
    ? parsePackageWorkbookPath(decodeUtf8Xml(decoder, rootRelsBytes, rootRelsPath!))
    : undefined;
  const workbookTarget = declaredWorkbook ?? 'xl/workbook.xml';
  const slashIdx = workbookTarget.lastIndexOf('/');
  const baseDir = slashIdx >= 0 ? workbookTarget.slice(0, slashIdx) : '';
  const fileName = slashIdx >= 0 ? workbookTarget.slice(slashIdx + 1) : workbookTarget;
  const relsTarget = baseDir ? `${baseDir}/_rels/${fileName}.rels` : `_rels/${fileName}.rels`;

  const workbookPath = resolveEntry(workbookTarget);
  const relsPath = resolveEntry(relsTarget);
  const workbookBytes = workbookPath ? archive.readEntry(workbookPath) : undefined;
  const relsBytes = relsPath ? archive.readEntry(relsPath) : undefined;
  if (!workbookBytes || !relsBytes) {
    throw new XlsxReadError('INVALID_XLSX', 'XLSX archive is missing xl/workbook.xml or its relationships.');
  }

  const rels = parseRelationships(decodeUtf8Xml(decoder, relsBytes, relsPath!), baseDir);
  const { sheets: allSheets, date1904 } = parseWorkbook(decodeUtf8Xml(decoder, workbookBytes, workbookPath!), rels, limits.maxEntries);
  const files = new Set<string>();
  const readable = allSheets.map((s) => {
    const resolved = resolveEntry(s.target);
    if (resolved === undefined) {
      throw new XlsxReadError('INVALID_XLSX', `Worksheet "${s.name}" is missing from the XLSX archive.`);
    }
    if (files.has(resolved)) {
      throw new XlsxReadError('INVALID_XLSX', `Worksheet "${s.name}" has the same file as another worksheet.`);
    }
    files.add(resolved);
    return { ...s, target: resolved };
  });
  const descriptors: XlsxSheetDescriptor[] = readable.map((s, index) => ({
    name: s.name,
    index,
    state: s.state,
  }));
  return { archive, resolveEntry, rels, readable, descriptors, date1904, decoder };
}

/**
 * Read one worksheet from an `.xlsx` workbook into rich typed cells
 * (preserving dates, shared/rich strings, number formats, indentation, merged
 * ranges, formula/error states, and sheet visibility metadata). Only the
 * selected worksheet is inflated.
 */
export function readXlsxWorkbook(bytes: Uint8Array, options: XlsxReadOptions = {}): XlsxWorkbookSheet {
  const limits = resolveLimits(options.limits);
  const { archive, resolveEntry, rels, readable, descriptors, date1904, decoder } = loadWorkbookIndex(bytes, limits);

  if (readable.length === 0) {
    throw new XlsxReadError('EMPTY_SHEET', 'The XLSX workbook contains no readable worksheets.', {
      details: { sheets: descriptors },
    });
  }

  let chosenIdx = -1;
  if (options.sheet !== undefined) {
    chosenIdx = readable.findIndex((s) => s.name === options.sheet);
    if (chosenIdx < 0) {
      throw new XlsxReadError(
        'SHEET_NOT_FOUND',
        `Worksheet "${options.sheet}" not found. Available sheets: ${descriptors.map((s) => s.name).join(', ')}.`,
        { details: { sheet: options.sheet, sheets: descriptors } },
      );
    }
  } else if (options.sheetIndex !== undefined) {
    if (!Number.isInteger(options.sheetIndex) || options.sheetIndex < 0 || options.sheetIndex >= readable.length) {
      throw new XlsxReadError(
        'SHEET_NOT_FOUND',
        `Worksheet at index ${options.sheetIndex} not found (workbook has ${readable.length} worksheet(s)).`,
        { details: { sheetIndex: options.sheetIndex, sheets: descriptors } },
      );
    }
    chosenIdx = options.sheetIndex;
  } else if (options.visibleOnlyDefault) {
    const visibleIdx = readable.findIndex((s) => s.state === 'visible');
    chosenIdx = visibleIdx >= 0 ? visibleIdx : 0;
  } else {
    chosenIdx = 0;
  }

  const chosen = readable[chosenIdx]!;
  // Without its strings or formats a cell would lose its text, or a date would be read as a number.
  const readPart = (declared: string | undefined, standard: string): string | undefined => {
    const path = resolveEntry(declared ?? standard);
    if (path !== undefined) return decodeUtf8Xml(decoder, archive.readEntry(path)!, path);
    if (declared === undefined) return undefined;
    throw new XlsxReadError('INVALID_XLSX', `"${declared}" is missing from the XLSX archive.`);
  };
  const stringsXml = readPart(rels.sharedStringsTarget, 'xl/sharedStrings.xml');
  const sharedStrings = stringsXml !== undefined ? parseSharedStrings(stringsXml, limits.maxSharedStrings, limits.maxTextChars) : [];
  const stylesXml = readPart(rels.stylesTarget, 'xl/styles.xml');
  const styles = stylesXml !== undefined ? parseCellStyles(stylesXml, limits.maxFormats) : [];

  const sheetBytes = archive.readEntry(chosen.target)!;
  const { rows, merges, warnings } = parseWorksheet(
    decodeUtf8Xml(decoder, sheetBytes, chosen.target),
    sharedStrings,
    styles,
    date1904,
    options.mergeMode ?? 'master-only',
    limits,
  );

  return {
    sheetName: chosen.name,
    sheetIndex: chosenIdx,
    sheetState: chosen.state,
    sheetNames: descriptors.map((d) => d.name),
    sheets: descriptors,
    merges,
    rows,
    warnings,
  };
}
