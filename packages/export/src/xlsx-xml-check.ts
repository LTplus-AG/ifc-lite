/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Structure check for the XML parts of `xlsx-reader.ts`: one root element, and
 * every tag closed by its own name in the right order. The scanner reads only
 * the elements it looks for, so without this check a part that is cut off would
 * give the first half of a table as if it were the whole one.
 *
 * The scanner compares names without their prefix, so elements of other
 * namespaces are taken out here, with all they hold: a program may put its own
 * `<c>` or `<row>` anywhere. One without a namespace, or in the other form of the
 * spreadsheet namespace, is a mistake of the writer and refused. `<extLst>`, the
 * place for extensions, goes too. Of `<mc:AlternateContent>`, only the
 * `<mc:Fallback>` stays (ECMA-376 part 3).
 */

import { XlsxReadError } from './xlsx-zip.js';

/** Far more levels than any workbook part has. */
const MAX_XML_DEPTH = 256;
/** The namespace of worksheets in the usual and in the Strict form. */
const SPREADSHEET_NS = new Set([
  'http://schemas.openxmlformats.org/spreadsheetml/2006/main',
  'http://purl.oclc.org/ooxml/spreadsheetml/main',
]);
const COMPATIBILITY_NS = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
/** The elements the scanner reads values, formats and sheets from. */
const READ_ELEMENTS = new Set([
  'Relationship', 'sheets', 'sheet', 'workbookPr', 'sst', 'si', 'r', 't', 'numFmts', 'numFmt', 'cellXfs', 'xf', 'alignment',
  'sheetData', 'row', 'c', 'f', 'v', 'is', 'mergeCells', 'mergeCell',
]);

const isSpace = (code: number): boolean => code === 32 || code === 9 || code === 10 || code === 13;

/** Whether a name can start with `code`. Every letter beyond ASCII is taken as valid. */
export const isNameStart = (code: number): boolean =>
  (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code >= 128;

/** Whether `code` can stand in a name, the colon behind a prefix included. */
export const isNameChar = (code: number): boolean =>
  isNameStart(code) || (code >= 48 && code <= 57) || code === 45 || code === 46 || code === 58;

/** Namespaces declared on one element, by prefix (`''` for the default one). */
interface NamespaceScope {
  readonly depth: number;
  readonly byPrefix: Map<string, string>;
  readonly outer: NamespaceScope | undefined;
}

function hasText(xml: string, start: number, end: number): boolean {
  for (let i = start; i < end; i++) if (!isSpace(xml.charCodeAt(i))) return true;
  return false;
}

/** Position of the `>` that ends the tag, skipping quoted values; -1 when there is none. */
function findTagEnd(xml: string, start: number): number {
  for (let i = start; i < xml.length; i++) {
    const ch = xml.charCodeAt(i);
    if (ch === 62) return i;
    if (ch === 60) return -1;
    if (ch === 34 || ch === 39) {
      i = xml.indexOf(ch === 34 ? '"' : "'", i + 1);
      if (i < 0) return -1;
    }
  }
  return -1;
}

/** The attributes in `text` as written, up to the first malformed one, which the scanner reports. */
function* rawAttributes(text: string): Generator<[name: string, value: string]> {
  const attribute = /\s*([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
  for (let found = attribute.exec(text); found !== null; found = attribute.exec(text)) {
    yield [found[1]!, found[2] ?? found[3] ?? ''];
  }
}

/**
 * Refuse a part whose tags do not form one complete element, and return it
 * without the elements of other namespaces. `xml` has no comments, no
 * processing instructions and no DTD any more.
 */
export function checkXmlStructure(xml: string, partName: string): string {
  const refuse = (problem: string): never => {
    throw new XlsxReadError('INVALID_XLSX', `Malformed XML in "${partName}": ${problem}.`);
  };
  const open: string[] = [];
  /** What stays, up to `keptTo`. */
  const kept: string[] = [];
  let keptTo = 0;
  /** Depth of the element that is being taken out, or -1. */
  let cutDepth = -1;
  /** Depths of the open elements of which only the content stays. */
  const unwrapped: number[] = [];
  let scope: NamespaceScope | undefined;
  let rootNamespace: string | undefined;
  /** Whether names without a prefix are in the namespace of the root, as nearly all of them are. */
  let plainIsRoot = false;
  let nextDeclaration = xml.indexOf('xmlns');
  let pos = 0;

  const namespaceOf = (prefix: string): string => {
    for (let at = scope; at !== undefined; at = at.outer) {
      const uri = at.byPrefix.get(prefix);
      if (uri !== undefined) return uri;
    }
    return prefix === '' ? '' : refuse(`the prefix "${prefix.slice(0, 40)}" is not declared`);
  };

  const setScope = (next: NamespaceScope | undefined): void => {
    scope = next;
    plainIsRoot = rootNamespace !== undefined && namespaceOf('') === rootNamespace;
  };

  /** Whether the element stays, goes, or leaves its content behind. */
  const fateOf = (name: string, attributes: string): 'keep' | 'cut' | 'unwrap' => {
    const colon = name.indexOf(':');
    const local = name.slice(colon + 1);
    const uri = namespaceOf(colon < 0 ? '' : name.slice(0, colon));
    if (rootNamespace === undefined) {
      rootNamespace = uri;
      setScope(scope);
    }
    if (uri === rootNamespace) return local === 'extLst' ? 'cut' : 'keep';
    // Not from another program, but a mistake of the writer: leaving it out would lose rows or values.
    if (READ_ELEMENTS.has(local) && (uri === '' || SPREADSHEET_NS.has(uri))) {
      refuse(`<${name.slice(0, 40)}> ${uri === '' ? 'has no namespace' : 'has another namespace than the file'}`);
    }
    if (uri !== COMPATIBILITY_NS) return 'cut';
    if (local === 'AlternateContent' || local === 'Fallback') return 'unwrap';
    if (local === 'Choice') {
      const requires = [...rawAttributes(attributes)].find(([attr]) => attr === 'Requires')?.[1].trim() ?? '';
      // A choice in the language of the workbook itself would be the one to read. No known program writes one.
      if (requires.split(/\s+/).every((prefix) => prefix === '' || namespaceOf(prefix) === rootNamespace)) {
        refuse('an alternative without a requirement');
      }
    }
    return 'cut';
  };

  for (;;) {
    const lt = xml.indexOf('<', pos);
    if (open.length === 0 && hasText(xml, pos, lt < 0 ? xml.length : lt)) refuse('text outside the root element');
    if (lt < 0) break;
    const next = xml.charCodeAt(lt + 1);

    if (next === 47) {
      const gt = xml.indexOf('>', lt + 2);
      if (gt < 0) refuse('a closing tag is cut off');
      const name = xml.slice(lt + 2, gt).trimEnd();
      const expected = open.pop();
      if (name !== expected) refuse(`</${name.slice(0, 40)}> closes ${expected === undefined ? 'nothing' : `<${expected.slice(0, 40)}>`}`);
      pos = gt + 1;
      const depth = open.length;
      if (cutDepth === depth) {
        cutDepth = -1;
        keptTo = pos;
      } else if (unwrapped.length > 0 && unwrapped[unwrapped.length - 1] === depth) {
        unwrapped.pop();
        kept.push(xml.slice(keptTo, lt));
        keptTo = pos;
      }
      if (scope?.depth === depth) setScope(scope.outer);
      continue;
    }
    if (next === 33) {
      const end = open.length > 0 && xml.startsWith('<![CDATA[', lt) ? xml.indexOf(']]>', lt + 9) : -1;
      if (end < 0) refuse('unexpected markup');
      pos = end + 3;
      continue;
    }

    if (!isNameStart(next)) refuse('"<" does not start a tag');
    let nameEnd = lt + 2;
    let hasPrefix = false;
    for (let ch = xml.charCodeAt(nameEnd); isNameChar(ch); ch = xml.charCodeAt(++nameEnd)) if (ch === 58) hasPrefix = true;
    const behind = xml.charCodeAt(nameEnd);
    const gt = findTagEnd(xml, nameEnd);
    if (gt < 0) refuse('a tag is cut off');
    if (!isSpace(behind) && behind !== 47 && behind !== 62) refuse('a tag has an invalid name');
    if (open.length === 0 && rootNamespace !== undefined) refuse('more than one root element');
    const selfClosing = xml.charCodeAt(gt - 1) === 47;
    const depth = open.length;
    pos = gt + 1;

    if (cutDepth < 0) {
      if (nextDeclaration >= 0 && nextDeclaration < lt) nextDeclaration = xml.indexOf('xmlns', lt);
      const outer = scope;
      if (nextDeclaration >= 0 && nextDeclaration < gt) {
        const byPrefix = new Map<string, string>();
        for (const [attr, uri] of rawAttributes(xml.slice(nameEnd, gt))) {
          if (attr === 'xmlns') byPrefix.set('', uri);
          else if (attr.startsWith('xmlns:')) byPrefix.set(attr.slice(6), uri);
        }
        if (byPrefix.size > 0) setScope({ depth, byPrefix, outer });
      }
      const fate = plainIsRoot && !hasPrefix && !xml.startsWith('extLst', lt + 1)
        ? 'keep'
        : fateOf(xml.slice(lt + 1, nameEnd), xml.slice(nameEnd, gt));
      if (fate !== 'keep') {
        kept.push(xml.slice(keptTo, lt));
        keptTo = pos;
        if (!selfClosing) {
          if (fate === 'cut') cutDepth = depth;
          else unwrapped.push(depth);
        }
      }
      if (selfClosing && scope !== outer) setScope(outer);
    }
    if (!selfClosing) {
      if (depth >= MAX_XML_DEPTH) refuse(`elements nested more than ${MAX_XML_DEPTH} deep`);
      open.push(xml.slice(lt + 1, nameEnd));
    }
  }

  if (open.length > 0) refuse(`<${open[open.length - 1]!.slice(0, 40)}> is never closed`);
  if (rootNamespace === undefined) refuse('no element');
  if (keptTo === 0) return xml;
  kept.push(xml.slice(keptTo));
  return kept.join('');
}
