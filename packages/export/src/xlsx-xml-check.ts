/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Structure check for the XML parts of `xlsx-reader.ts`: one root element, and
 * every tag closed by its own name in the right order. The scanner reads only
 * the elements it looks for, so without this check a part that is cut off would
 * give the first half of a table as if it were the whole one.
 */

import { XlsxReadError } from './xlsx-zip.js';

/** Far more levels than any workbook part has. */
const MAX_XML_DEPTH = 256;

const isSpace = (code: number): boolean => code === 32 || code === 9 || code === 10 || code === 13;

/** Whether an element name can start with `code`. Letters beyond ASCII are taken as valid. */
const startsName = (code: number): boolean =>
  (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 58 || code >= 128;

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

/** Refuse a part whose tags do not form one complete element. `xml` has no comments and no DTD any more. */
export function checkXmlStructure(xml: string, partName: string): void {
  const refuse = (problem: string): never => {
    throw new XlsxReadError('INVALID_XLSX', `Malformed XML in "${partName}": ${problem}.`);
  };
  const open: string[] = [];
  let rootSeen = false;
  let pos = 0;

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
      continue;
    }
    if (next === 63) {
      const end = xml.indexOf('?>', lt + 2);
      if (end < 0) refuse('a processing instruction is cut off');
      pos = end + 2;
      continue;
    }
    if (next === 33) {
      const end = open.length > 0 && xml.startsWith('<![CDATA[', lt) ? xml.indexOf(']]>', lt + 9) : -1;
      if (end < 0) refuse('unexpected markup');
      pos = end + 3;
      continue;
    }

    if (!startsName(next)) refuse('"<" does not start a tag');
    let nameEnd = lt + 2;
    while (nameEnd < xml.length) {
      const ch = xml.charCodeAt(nameEnd);
      if (isSpace(ch) || ch === 47 || ch === 62) break;
      nameEnd++;
    }
    const gt = findTagEnd(xml, nameEnd);
    if (gt < 0) refuse('a tag is cut off');
    if (open.length === 0) {
      if (rootSeen) refuse('more than one root element');
      rootSeen = true;
    }
    if (xml.charCodeAt(gt - 1) !== 47) {
      if (open.length >= MAX_XML_DEPTH) refuse(`elements nested more than ${MAX_XML_DEPTH} deep`);
      open.push(xml.slice(lt + 1, nameEnd));
    }
    pos = gt + 1;
  }

  if (open.length > 0) refuse(`<${open[open.length - 1]!.slice(0, 40)}> is never closed`);
  if (!rootSeen) refuse('no element');
}
