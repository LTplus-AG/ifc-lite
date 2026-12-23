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
import { decodeXmlEntities, decodeXmlText, decodeXstringXml } from './xlsx-xml-entities.js';

export { decodeXmlEntities, decodeXmlText, decodeXstringXml };

/** Maximum decoded length for any XML attribute value inspected by the reader. */
export const MAX_XLSX_ATTR_CHARS = 16_384;

const VERSION_ATTRS = new Set(['version']);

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

const isNameStart = (code: number): boolean =>
  (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95;

const isNameChar = (code: number): boolean =>
  isNameStart(code) || (code >= 48 && code <= 57) || code === 45 || code === 46 || code === 58;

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
      if (i === nameStart) i++;
      continue;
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

    if (nameEnd === nameStart) continue;
    const name = xml.slice(nameStart, nameEnd);
    const wanted = (allowed === undefined && matchLocalNames === undefined)
      || (allowed !== undefined && allowed.has(name))
      || (matchLocalNames !== undefined && matchLocalNames.has(localName(name)));
    if (!wanted) continue;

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
 * non-1.0 XML declarations, and remove XML comments in linear time while
 * leaving CDATA sections intact.
 */
export function sanitizeXml(rawXml: string, partName: string): string {
  const text = rawXml.charCodeAt(0) === 0xfeff ? rawXml.slice(1) : rawXml;
  // XML reads every literal line end as one line feed; a real carriage return is written `&#13;`.
  const xml = text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text;
  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(xml)) {
    throw new XlsxReadError('INVALID_XLSX', `Disallowed XML declaration in "${partName}".`);
  }

  let declPos = xml.indexOf('<?xml');
  while (declPos >= 0) {
    const after = declPos + 5;
    if (after < xml.length && (isWhitespace(xml.charCodeAt(after)) || xml.charCodeAt(after) === 63)) {
      const declEnd = findPiEnd(xml, after);
      const xmlVersion = parseAttributes(xml, after, declEnd, VERSION_ATTRS).version;
      if (xmlVersion !== undefined && xmlVersion !== '1.0') {
        throw new XlsxReadError('INVALID_XLSX', `Unsupported XML version "${xmlVersion}" in "${partName}".`);
      }
      break;
    }
    declPos = xml.indexOf('<?xml', after);
  }

  if (!xml.includes('<!--')) return xml;
  const parts: string[] = [];
  let pos = 0;
  // Each position is looked up again only after it was passed: searching from
  // `pos` every time would take quadratic time in a crafted file.
  let commentAt = xml.indexOf('<!--');
  let cdataAt = xml.indexOf('<![CDATA[');
  while (pos < xml.length) {
    if (commentAt < pos) commentAt = xml.indexOf('<!--', pos);
    if (commentAt < 0) {
      parts.push(xml.slice(pos));
      break;
    }
    if (cdataAt >= 0 && cdataAt < pos) cdataAt = xml.indexOf('<![CDATA[', pos);
    if (cdataAt >= 0 && cdataAt < commentAt) {
      const cdataEnd = xml.indexOf(']]>', cdataAt + 9);
      if (cdataEnd < 0) throw new XlsxReadError('INVALID_XLSX', `Unclosed CDATA section in "${partName}".`);
      parts.push(xml.slice(pos, cdataEnd + 3));
      pos = cdataEnd + 3;
      continue;
    }
    if (commentAt > pos) parts.push(xml.slice(pos, commentAt));
    const commentEnd = xml.indexOf('-->', commentAt + 4);
    if (commentEnd < 0) throw new XlsxReadError('INVALID_XLSX', `Unclosed XML comment in "${partName}".`);
    pos = commentEnd + 3;
  }
  return parts.join('');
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

/** Find the balanced closing tag matching an already-opened `targetLocal` element. */
export function findClosingTag(
  xml: string,
  start: number,
  end: number,
  targetLocal: string,
): { closeStart: number; closeEnd: number } {
  let depth = 1;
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
      let nameEnd = lt + 2;
      while (nameEnd < end && isNameChar(xml.charCodeAt(nameEnd))) nameEnd++;
      const gt = xml.indexOf('>', nameEnd);
      if (gt < 0 || gt >= end) {
        throw new XlsxReadError('INVALID_XLSX', `Unclosed closing tag for <${targetLocal}> in XLSX XML.`);
      }
      if (localName(xml.slice(lt + 2, nameEnd)) === targetLocal) {
        depth -= 1;
        if (depth === 0) return { closeStart: lt, closeEnd: gt + 1 };
      }
      pos = gt + 1;
      continue;
    }
    const tag = scanTag(xml, lt, end);
    if (tag !== null) {
      if (!tag.selfClosing && tag.local === targetLocal) depth += 1;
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
    const { closeStart, closeEnd } = findClosingTag(xml, tag.tagEnd, end, targetLocal);
    const stop = visitor({
      attrStart: tag.attrStart, attrEnd: tag.attrEnd, bodyStart: tag.tagEnd, bodyEnd: closeStart, selfClosing: false,
    }) === false;
    if (stop) return;
    pos = closeEnd;
  }
}

/**
 * Return the inner XML of the first matching `tagName` element (`''` when the
 * element is self-closing, or `undefined` when absent).
 */
export function readTagInner(xml: string, tagName: string, start = 0, end = xml.length): string | undefined {
  let result: string | undefined;
  forEachElement(xml, tagName, (el) => {
    result = el.selfClosing ? '' : xml.slice(el.bodyStart, el.bodyEnd);
    return false;
  }, { start, end, withBody: true });
  return result;
}
