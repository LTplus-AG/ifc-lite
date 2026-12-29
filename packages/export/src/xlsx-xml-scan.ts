/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Linear-time OOXML XML scanner used by the modules of `xlsx-reader.ts`.
 *
 * Avoids backtracking regular expressions over element bodies or attributes,
 * respects single- and double-quoted attribute values (including embedded `>`
 * or `/` characters), handles self-closing tags and CDATA sections, and skips
 * unrequested attribute values without allocating copies.
 */

import { XlsxReadError } from './xlsx-zip.js';
import { checkXmlStructure, isNameChar, isNameStart } from './xlsx-xml-check.js';
import { decodeXmlEntities, decodeXmlText, decodeXstringXml } from './xlsx-xml-entities.js';

export { decodeXmlEntities, decodeXmlText, decodeXstringXml };

/** Maximum decoded length for any XML attribute value inspected by the reader. */
export const MAX_XLSX_ATTR_CHARS = 16_384;

const VERSION_ATTRS = new Set(['version']);

/** What `sanitizeXml` stops at: comments, CDATA sections, DTD declarations and processing instructions. */
const CHECKED_MARKUP = /<!--|<!\[CDATA\[|<![Dd][Oo][Cc][Tt][Yy][Pp][Ee]\b|<![Ee][Nn][Tt][Ii][Tt][Yy]\b|<\?/g;

export interface ScannedTag {
  readonly name: string;
  readonly local: string;
  readonly attrStart: number;
  readonly attrEnd: number;
  readonly tagEnd: number;
  readonly selfClosing: boolean;
}

export interface ScannedElement {
  readonly attrStart: number;
  readonly attrEnd: number;
  readonly bodyStart: number;
  readonly bodyEnd: number;
  readonly selfClosing: boolean;
}

export function localName(tag: string): string {
  const idx = tag.indexOf(':');
  return idx >= 0 ? tag.slice(idx + 1) : tag;
}

const isWhitespace = (code: number): boolean =>
  code === 32 || code === 9 || code === 10 || code === 13;

/**
 * Parse XML attributes in `xml[start..end)` linearly. When `allowed` or
 * `matchLocalNames` is supplied, attributes outside those sets are skipped
 * without slicing or entity decoding.
 */
export function parseAttributes(
  xml: string,
  start = 0,
  end = xml.length,
  allowed?: ReadonlySet<string>,
  matchLocalNames?: ReadonlySet<string>,
): Record<string, string> {
  const attrs: Record<string, string> = {};
  let i = start;
  while (i < end) {
    while (i < end && isWhitespace(xml.charCodeAt(i))) i++;
    if (i >= end) break;
    const ch = xml.charCodeAt(i);
    if (ch === 47 || ch === 62 || ch === 63) break;

    const nameStart = i;
    while (i < end) {
      const c = xml.charCodeAt(i);
      if (isWhitespace(c) || c === 61 || c === 47 || c === 62 || c === 63) break;
      i++;
    }
    const nameEnd = i;
    while (i < end && isWhitespace(xml.charCodeAt(i))) i++;
    if (i >= end || xml.charCodeAt(i) !== 61) {
      throw new XlsxReadError('INVALID_XLSX', `XML attribute "${xml.slice(nameStart, nameEnd).slice(0, 40)}" without a value in XLSX archive.`);
    }
    i++;
    while (i < end && isWhitespace(xml.charCodeAt(i))) i++;
    if (i >= end) throw new XlsxReadError('INVALID_XLSX', 'Malformed XML attribute value in XLSX archive.');

    const quoteCode = xml.charCodeAt(i);
    if (quoteCode !== 34 && quoteCode !== 39) {
      throw new XlsxReadError('INVALID_XLSX', 'Unquoted XML attribute value in XLSX archive.');
    }
    const valStart = i + 1;
    const valEnd = xml.indexOf(quoteCode === 34 ? '"' : "'", valStart);
    if (valEnd < 0 || valEnd >= end) {
      throw new XlsxReadError('INVALID_XLSX', 'Unclosed XML attribute value in XLSX archive.');
    }
    i = valEnd + 1;

    if (nameEnd === nameStart) throw new XlsxReadError('INVALID_XLSX', 'XML attribute without a name in XLSX archive.');
    const name = xml.slice(nameStart, nameEnd);
    const wanted = (allowed === undefined && matchLocalNames === undefined)
      || (allowed !== undefined && allowed.has(name))
      || (matchLocalNames !== undefined && matchLocalNames.has(localName(name)));
    if (!wanted) continue;

    if (Object.hasOwn(attrs, name)) {
      throw new XlsxReadError('INVALID_XLSX', `XML attribute "${name}" is given twice in one tag in XLSX archive.`);
    }
    if (valEnd - valStart > MAX_XLSX_ATTR_CHARS) {
      throw new XlsxReadError(
        'XLSX_LIMIT_EXCEEDED',
        `XLSX XML attribute "${name}" exceeds the ${MAX_XLSX_ATTR_CHARS}-character limit.`,
        { details: { limitKind: 'text', limit: MAX_XLSX_ATTR_CHARS } },
      );
    }
    attrs[name] = decodeXmlEntities(xml.slice(valStart, valEnd));
  }
  return attrs;
}

function findPiEnd(xml: string, start: number): number {
  let i = start;
  while (i < xml.length) {
    const ch = xml.charCodeAt(i);
    if (ch === 34 || ch === 39) {
      const closeQuote = xml.indexOf(ch === 34 ? '"' : "'", i + 1);
      if (closeQuote < 0) throw new XlsxReadError('INVALID_XLSX', 'Unclosed XML declaration attribute in XLSX archive.');
      i = closeQuote + 1;
      continue;
    }
    if (ch === 63 && i + 1 < xml.length && xml.charCodeAt(i + 1) === 62) return i;
    i++;
  }
  throw new XlsxReadError('INVALID_XLSX', 'Unclosed XML processing instruction in XLSX archive.');
}

/**
 * Strip a leading UTF-8 BOM, normalize line ends, reject disallowed DTD/ENTITY declarations and
 * non-1.0 XML declarations, and remove comments and processing instructions in
 * linear time while leaving CDATA sections intact. Text in a comment or CDATA
 * section is no declaration. What is left must be one complete element, and comes
 * back without elements of other namespaces.
 */
export function sanitizeXml(rawXml: string, partName: string): string {
  const text = rawXml.charCodeAt(0) === 0xfeff ? rawXml.slice(1) : rawXml;
  // XML reads every literal line end as one line feed; a real carriage return is written `&#13;`.
  const xml = text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text;
  const parts: string[] = [];
  let pos = 0;
  let versionChecked = false;
  const markup = new RegExp(CHECKED_MARKUP);
  for (let found = markup.exec(xml); found !== null; found = markup.exec(xml)) {
    const at = found.index;
    if (xml.startsWith('<!--', at)) {
      const end = xml.indexOf('-->', at + 4);
      if (end < 0) throw new XlsxReadError('INVALID_XLSX', `Unclosed XML comment in "${partName}".`);
      parts.push(xml.slice(pos, at));
      pos = markup.lastIndex = end + 3;
    } else if (xml.startsWith('<![', at)) {
      const end = xml.indexOf(']]>', at + 9);
      if (end < 0) throw new XlsxReadError('INVALID_XLSX', `Unclosed CDATA section in "${partName}".`);
      markup.lastIndex = end + 3;
    } else if (xml.startsWith('<!', at)) {
      throw new XlsxReadError('INVALID_XLSX', `Disallowed XML declaration in "${partName}".`);
    } else {
      let end: number;
      if (!versionChecked && /^<\?xml[ \t\n?]/.test(xml.slice(at, at + 6))) {
        end = findPiEnd(xml, at + 5);
        const { version } = parseAttributes(xml, at + 5, end, VERSION_ATTRS);
        if (version !== undefined && version !== '1.0') {
          throw new XlsxReadError('INVALID_XLSX', `Unsupported XML version "${version}" in "${partName}".`);
        }
        versionChecked = true;
      } else {
        end = xml.indexOf('?>', at + 2);
        if (end < 0) throw new XlsxReadError('INVALID_XLSX', `Unclosed XML processing instruction in "${partName}".`);
      }
      parts.push(xml.slice(pos, at));
      pos = markup.lastIndex = end + 2;
    }
  }
  parts.push(xml.slice(pos));
  return checkXmlStructure(parts.join(''), partName);
}

/** Advance past a CDATA block, XML comment, processing instruction, or markup declaration at `lt`. */
export function skipSpecialMarkup(xml: string, lt: number, end: number): number {
  if (xml.startsWith('<![CDATA[', lt)) {
    const close = xml.indexOf(']]>', lt + 9);
    if (close < 0 || close + 3 > end) throw new XlsxReadError('INVALID_XLSX', 'Unclosed CDATA section in XLSX XML.');
    return close + 3;
  }
  if (xml.startsWith('<!--', lt)) {
    const close = xml.indexOf('-->', lt + 4);
    if (close < 0 || close + 3 > end) throw new XlsxReadError('INVALID_XLSX', 'Unclosed XML comment in XLSX XML.');
    return close + 3;
  }
  if (xml.startsWith('<?', lt)) {
    const close = xml.indexOf('?>', lt + 2);
    if (close < 0 || close + 2 > end) throw new XlsxReadError('INVALID_XLSX', 'Unclosed XML processing instruction in XLSX XML.');
    return close + 2;
  }
  const gt = xml.indexOf('>', lt + 2);
  if (gt < 0 || gt >= end) throw new XlsxReadError('INVALID_XLSX', 'Unclosed XML markup declaration in XLSX XML.');
  return gt + 1;
}

/** Scan an opening or self-closing XML tag starting at `lt` (`xml[lt] === '<'`). */
export function scanTag(xml: string, lt: number, end = xml.length): ScannedTag | null {
  if (lt + 1 >= end || !isNameStart(xml.charCodeAt(lt + 1))) return null;
  let nameEnd = lt + 2;
  while (nameEnd < end && isNameChar(xml.charCodeAt(nameEnd))) nameEnd++;
  if (nameEnd >= end) throw new XlsxReadError('INVALID_XLSX', 'Unclosed XML tag in XLSX archive.');
  const sep = xml.charCodeAt(nameEnd);
  if (!isWhitespace(sep) && sep !== 47 && sep !== 62) return null;

  let i = nameEnd;
  while (i < end) {
    const ch = xml.charCodeAt(i);
    if (ch === 34 || ch === 39) {
      const closeQuote = xml.indexOf(ch === 34 ? '"' : "'", i + 1);
      if (closeQuote < 0 || closeQuote >= end) {
        throw new XlsxReadError('INVALID_XLSX', 'Unclosed XML attribute value in XLSX archive.');
      }
      i = closeQuote + 1;
      continue;
    }
    if (ch === 62) {
      const selfClosing = i > nameEnd && xml.charCodeAt(i - 1) === 47;
      const name = xml.slice(lt + 1, nameEnd);
      return {
        name,
        local: localName(name),
        attrStart: nameEnd,
        attrEnd: selfClosing ? i - 1 : i,
        tagEnd: i + 1,
        selfClosing,
      };
    }
    i++;
  }
  throw new XlsxReadError('INVALID_XLSX', 'Unclosed XML tag in XLSX archive.');
}

/** Find the balanced closing tag matching an already-opened `targetLocal` element, and whether one of that name is inside. */
export function findClosingTag(
  xml: string,
  start: number,
  end: number,
  targetLocal: string,
): { closeStart: number; closeEnd: number; nested: boolean } {
  let depth = 1;
  let nested = false;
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
      if (gt < 0 || gt >= end) {
        throw new XlsxReadError('INVALID_XLSX', `Unclosed closing tag for <${targetLocal}> in XLSX XML.`);
      }
      if (localName(xml.slice(lt + 2, gt).trimEnd()) === targetLocal) {
        depth -= 1;
        if (depth === 0) return { closeStart: lt, closeEnd: gt + 1, nested };
      }
      pos = gt + 1;
      continue;
    }
    const tag = scanTag(xml, lt, end);
    if (tag !== null) {
      if (tag.local === targetLocal) {
        nested = true;
        if (!tag.selfClosing) depth += 1;
      }
      pos = tag.tagEnd;
    } else {
      pos = lt + 1;
    }
  }
  throw new XlsxReadError('INVALID_XLSX', `Unclosed <${targetLocal}> element in XLSX XML.`);
}

/**
 * Iterate every element matching `targetLocal` in `xml[start..end)` linearly,
 * handling self-closing tags without swallowing subsequent tags. Return
 * `false` from `visitor` to stop iteration early.
 */
export function forEachElement(
  xml: string,
  targetLocal: string,
  visitor: (el: ScannedElement) => boolean | void,
  options: { start?: number; end?: number; withBody?: boolean } = {},
): void {
  const start = options.start ?? 0;
  const end = options.end ?? xml.length;
  const withBody = options.withBody !== false;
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
      if (gt < 0 || gt >= end) throw new XlsxReadError('INVALID_XLSX', 'Unclosed XML closing tag in XLSX archive.');
      pos = gt + 1;
      continue;
    }
    const tag = scanTag(xml, lt, end);
    if (tag === null) {
      pos = lt + 1;
      continue;
    }
    if (tag.local !== targetLocal) {
      pos = tag.tagEnd;
      continue;
    }
    if (tag.selfClosing || !withBody) {
      const stop = visitor({
        attrStart: tag.attrStart, attrEnd: tag.attrEnd, bodyStart: tag.tagEnd, bodyEnd: tag.tagEnd, selfClosing: tag.selfClosing,
      }) === false;
      if (stop) return;
      pos = tag.tagEnd;
      continue;
    }
    const { closeStart, closeEnd, nested } = findClosingTag(xml, tag.tagEnd, end, targetLocal);
    if (nested) throw new XlsxReadError('INVALID_XLSX', `<${targetLocal}> inside another <${targetLocal}> in XLSX XML.`);
    const stop = visitor({
      attrStart: tag.attrStart, attrEnd: tag.attrEnd, bodyStart: tag.tagEnd, bodyEnd: closeStart, selfClosing: false,
    }) === false;
    if (stop) return;
    pos = closeEnd;
  }
}

/**
 * Return the inner XML of the only `tagName` element (`''` when the element is
 * self-closing, or `undefined` when absent). More than one is refused.
 */
export function readTagInner(xml: string, tagName: string, start = 0, end = xml.length): string | undefined {
  let result: string | undefined;
  forEachElement(xml, tagName, (el) => {
    if (result !== undefined) throw new XlsxReadError('INVALID_XLSX', `XLSX XML has more than one <${tagName}>.`);
    result = el.selfClosing ? '' : xml.slice(el.bodyStart, el.bodyEnd);
  }, { start, end, withBody: true });
  return result;
}
