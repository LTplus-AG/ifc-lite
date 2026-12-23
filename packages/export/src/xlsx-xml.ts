/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Bounded OOXML XML parser for workbook sheets (including hidden state),
 * package and workbook relationships, and shared strings (stripping phonetic
 * `<rPh>` runs and distinguishing rich text).
 */

import { XlsxReadError } from './xlsx-zip.js';
import { decodeOoxmlEscapes } from './xlsx-xml-entities.js';
import {
  decodeXmlEntities,
  decodeXmlText,
  decodeXstringXml,
  findClosingTag,
  forEachElement,
  localName,
  parseAttributes,
  readTagInner,
  sanitizeXml,
  scanTag,
  skipSpecialMarkup,
} from './xlsx-xml-scan.js';

export {
  decodeXmlEntities,
  decodeXmlText,
  localName,
  parseAttributes,
  readTagInner,
  sanitizeXml,
};

export type XlsxSheetState = 'visible' | 'hidden' | 'veryHidden';

export interface WorkbookSheetEntry {
  readonly name: string;
  readonly state: XlsxSheetState;
  readonly target: string;
}

export interface WorkbookRelationshipTarget {
  readonly target: string;
  readonly type: string;
}

export interface WorkbookRelationships {
  readonly byId: Map<string, WorkbookRelationshipTarget>;
  readonly sharedStringsTarget?: string;
  readonly stylesTarget?: string;
}

export interface SharedStringEntry {
  readonly text: string;
  readonly isRichText: boolean;
  /** First `_xHHHH_` sequence that names no character and was kept as written. */
  readonly keptEscape?: string;
}

const REL_ATTRS = new Set(['Id', 'Target', 'Type', 'TargetMode']);
const WORKBOOK_PR_ATTRS = new Set(['date1904']);
const SHEET_ATTRS = new Set(['name', 'state']);
const SHEET_LOCAL_ATTRS = new Set(['id']);
/** Tabs that are no worksheet: charts, and the dialogs and macro sheets of old versions. */
const SHEET_TYPES_WITHOUT_CELLS = /\/(?:chartsheet|dialogsheet|xlMacrosheet|xlIntlMacrosheet)$/;

/**
 * Extract concatenated `<t>` runs in linear time while skipping phonetic ruby
 * `<rPh>` blocks and handling self-closing `<t/>` / `<rPh/>` tags accurately.
 */
export function extractTextRuns(
  fragment: string,
  start = 0,
  end = fragment.length,
): SharedStringEntry {
  const parts: string[] = [];
  let isRichText = false;
  let keptEscape: string | undefined;
  const onKeptEscape = (escape: string): void => {
    keptEscape ??= escape;
  };
  let pos = start;

  while (pos < end) {
    const lt = fragment.indexOf('<', pos);
    if (lt < 0 || lt >= end) break;
    const next = lt + 1 < end ? fragment.charCodeAt(lt + 1) : 0;
    if (next === 33 || next === 63) {
      pos = skipSpecialMarkup(fragment, lt, end);
      continue;
    }
    if (next === 47) {
      const gt = fragment.indexOf('>', lt + 2);
      if (gt < 0 || gt >= end) {
        throw new XlsxReadError('INVALID_XLSX', 'Unclosed XML closing tag in XLSX text run.');
      }
      pos = gt + 1;
      continue;
    }
    const tag = scanTag(fragment, lt, end);
    if (tag === null) {
      pos = lt + 1;
      continue;
    }
    if (tag.local === 'rPh') {
      pos = tag.selfClosing ? tag.tagEnd : findClosingTag(fragment, tag.tagEnd, end, 'rPh').closeEnd;
      continue;
    }
    if (tag.local === 'r') {
      isRichText = true;
      pos = tag.tagEnd;
      continue;
    }
    if (tag.local === 't') {
      if (tag.selfClosing) {
        pos = tag.tagEnd;
      } else {
        const { closeStart, closeEnd } = findClosingTag(fragment, tag.tagEnd, end, 't');
        parts.push(decodeXstringXml(fragment.slice(tag.tagEnd, closeStart), onKeptEscape));
        pos = closeEnd;
      }
      continue;
    }
    pos = tag.tagEnd;
  }

  return { text: parts.join(''), isRichText, ...(keptEscape !== undefined ? { keptEscape } : {}) };
}

/**
 * Resolve an OPC relationship `Target` relative to `baseDir` (e.g. `'xl'` for
 * `xl/workbook.xml`), handling leading `/`, `./`, `../`, and backslashes.
 */
export function resolveOpcTarget(baseDir: string, target: string): string | undefined {
  const raw = target.trim().replace(/\\/g, '/');
  if (raw.length === 0 || raw.includes('\0')) return undefined;
  const combined = raw.startsWith('/')
    ? raw.slice(1)
    : baseDir.length > 0
      ? `${baseDir}/${raw}`
      : raw;
  const stack: string[] = [];
  for (const seg of combined.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (stack.length === 0) return undefined;
      stack.pop();
      continue;
    }
    stack.push(seg);
  }
  return stack.length > 0 ? stack.join('/') : undefined;
}

/** Locate the primary workbook part path declared in `_rels/.rels`, if present. */
export function parsePackageWorkbookPath(rawRelsXml: string): string | undefined {
  const xml = sanitizeXml(rawRelsXml, '_rels/.rels');
  let found: string | undefined;
  forEachElement(
    xml,
    'Relationship',
    (el) => {
      const attrs = parseAttributes(xml, el.attrStart, el.attrEnd, REL_ATTRS);
      if (attrs.TargetMode?.toLowerCase() === 'external') return;
      const relType = attrs.Type ?? '';
      if (!relType.endsWith('/officeDocument') || !attrs.Target) return;
      found = resolveOpcTarget('', attrs.Target);
      if (found !== undefined) return false;
    },
    { withBody: false },
  );
  return found;
}

export function parseRelationships(rawXml: string, baseDir = 'xl'): WorkbookRelationships {
  const xml = sanitizeXml(rawXml, `${baseDir}/_rels/workbook.xml.rels`);
  const byId = new Map<string, WorkbookRelationshipTarget>();
  let sharedStringsTarget: string | undefined;
  let stylesTarget: string | undefined;
  const ids = new Set<string>();

  forEachElement(
    xml,
    'Relationship',
    (el) => {
      const attrs = parseAttributes(xml, el.attrStart, el.attrEnd, REL_ATTRS);
      if (attrs.Id !== undefined) {
        if (ids.has(attrs.Id)) {
          throw new XlsxReadError('INVALID_XLSX', `The workbook gives relationship "${attrs.Id.slice(0, 40)}" twice.`);
        }
        ids.add(attrs.Id);
      }
      const type = attrs.Type ?? '';
      const isStrings = type.endsWith('/sharedStrings');
      const isStyles = type.endsWith('/styles');
      const resolved = attrs.TargetMode?.toLowerCase() === 'external' || !attrs.Target
        ? undefined
        : resolveOpcTarget(baseDir, attrs.Target);
      if (isStrings || isStyles) {
        const known = isStrings ? sharedStringsTarget : stylesTarget;
        if (resolved === undefined || (known !== undefined && known !== resolved)) {
          throw new XlsxReadError('INVALID_XLSX', `The workbook has no single file for its ${isStrings ? 'shared strings' : 'cell formats'}.`);
        }
        if (isStrings) sharedStringsTarget = resolved;
        else stylesTarget = resolved;
      }
      if (attrs.Id && resolved !== undefined) byId.set(attrs.Id, { target: resolved, type });
    },
    { withBody: false },
  );

  return { byId, sharedStringsTarget, stylesTarget };
}

function findRelIdAttr(attrs: Record<string, string>): string | undefined {
  if (attrs['r:id']) return attrs['r:id'];
  if (attrs.id) return attrs.id;
  for (const [key, val] of Object.entries(attrs)) {
    if (localName(key) === 'id' && val) return val;
  }
  return undefined;
}

export function parseWorkbook(
  rawWorkbookXml: string,
  rels: WorkbookRelationships,
  maxEntries: number,
): { sheets: WorkbookSheetEntry[]; date1904: boolean } {
  const workbookXml = sanitizeXml(rawWorkbookXml, 'xl/workbook.xml');
  let date1904 = false;
  forEachElement(
    workbookXml,
    'workbookPr',
    (el) => {
      const prAttrs = parseAttributes(workbookXml, el.attrStart, el.attrEnd, WORKBOOK_PR_ATTRS);
      if (prAttrs.date1904 === '1' || prAttrs.date1904?.toLowerCase() === 'true') {
        date1904 = true;
      }
    },
    { withBody: false },
  );

  const sheets: WorkbookSheetEntry[] = [];
  const names = new Set<string>();
  let count = 0;
  forEachElement(
    workbookXml,
    'sheet',
    (el) => {
      if (++count > maxEntries) {
        throw new XlsxReadError('XLSX_LIMIT_EXCEEDED', `The workbook declares more than ${maxEntries} sheets.`, {
          details: { limitKind: 'entries', limit: maxEntries },
        });
      }
      const attrs = parseAttributes(workbookXml, el.attrStart, el.attrEnd, SHEET_ATTRS, SHEET_LOCAL_ATTRS);
      const name = attrs.name !== undefined ? decodeOoxmlEscapes(attrs.name) : undefined;
      const relId = findRelIdAttr(attrs);
      // Leaving a sheet out would move the next one to its place, and the reader would return the wrong table.
      if (!name) throw new XlsxReadError('INVALID_XLSX', 'The workbook has a sheet without a name.');
      const rel = relId ? rels.byId.get(relId) : undefined;
      if (!rel) {
        throw new XlsxReadError('INVALID_XLSX', `Worksheet "${name}" has no valid relationship to its content.`);
      }
      if (names.has(name)) throw new XlsxReadError('INVALID_XLSX', `The workbook has two sheets named "${name}".`);
      names.add(name);
      if (SHEET_TYPES_WITHOUT_CELLS.test(rel.type)) return;
      if (!rel.type.endsWith('/worksheet')) {
        throw new XlsxReadError('INVALID_XLSX', `Worksheet "${name}" points to a file that is no worksheet.`);
      }
      const state: XlsxSheetState = attrs.state === 'hidden' || attrs.state === 'veryHidden' ? attrs.state : 'visible';
      sheets.push({ name, state, target: rel.target });
    },
    { withBody: false },
  );

  return { sheets, date1904 };
}

const EMPTY_SHARED_STRING: SharedStringEntry = { text: '', isRichText: false };

export function parseSharedStrings(rawXml: string, maxStrings: number, maxTextChars: number): SharedStringEntry[] {
  const xml = sanitizeXml(rawXml, 'xl/sharedStrings.xml');
  const out: SharedStringEntry[] = [];
  let totalChars = 0;

  forEachElement(xml, 'si', (el) => {
    if (out.length >= maxStrings) {
      throw new XlsxReadError('XLSX_LIMIT_EXCEEDED', `The workbook has more than ${maxStrings} shared strings.`, {
        details: { limitKind: 'shared-strings', limit: maxStrings },
      });
    }
    const entry: SharedStringEntry = el.selfClosing
      ? EMPTY_SHARED_STRING
      : extractTextRuns(xml, el.bodyStart, el.bodyEnd);
    totalChars += entry.text.length;
    if (totalChars > maxTextChars) {
      throw new XlsxReadError(
        'XLSX_LIMIT_EXCEEDED',
        `Shared strings exceed the ${maxTextChars}-character text limit.`,
        { details: { limitKind: 'text', limit: maxTextChars } },
      );
    }
    out.push(entry);
  });

  return out;
}
