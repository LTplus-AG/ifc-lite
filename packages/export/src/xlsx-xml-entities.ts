/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Plain XML 1.0 entity decoding and OOXML `ST_Xstring` (`_xHHHH_`) decoding.
 *
 * Plain XML entity decoding (`decodeXmlEntities`, `decodeXmlText`) never
 * touches `_xHHHH_` sequences so URI/ID attributes (`Target`, `Id`, `r`, …)
 * are preserved verbatim. `ST_Xstring` decoding (`decodeXstringXml`) decodes
 * XML entities and `_xHHHH_` escapes in one pass from left to right, each
 * escape once, so `_x005F_` becomes `_` and never starts another escape. Inside
 * CDATA only `_xHHHH_` escapes are decoded.
 *
 * XML character references to illegal code points are malformed XML and refused.
 * Two `_xHHHH_` escapes in a row that hold the halves of a UTF-16 surrogate pair
 * give one character. A sequence that names no character (NUL, a lone half) is
 * ordinary text to XML, so it is kept as written and reported to the caller.
 */

import { XlsxReadError } from './xlsx-zip.js';

/** A known entity, or a bare `&` that starts none and is refused. */
const XML_ENTITY_RE = /&(?:(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);)?/g;
/** One escape, or the two escapes of a surrogate pair. */
const OOXML_ESCAPE = '_x([Dd][89ABab][0-9A-Fa-f]{2}__x[Dd][C-Fc-f][0-9A-Fa-f]{2}|[0-9A-Fa-f]{4})_';
const OOXML_ESCAPE_RE = new RegExp(OOXML_ESCAPE, 'g');
const XSTRING_PLAIN_RE = new RegExp(`${XML_ENTITY_RE.source}|${OOXML_ESCAPE}`, 'g');

/** Called with each `_xHHHH_` sequence that names no character and stays literal text. */
export type KeptEscapeHandler = (escape: string) => void;

function isValidXmlChar(code: number): boolean {
  return code === 0x09
    || code === 0x0a
    || code === 0x0d
    || (code >= 0x20 && code <= 0xd7ff)
    || (code >= 0xe000 && code <= 0xfffd)
    || (code >= 0x10000 && code <= 0x10ffff);
}

function decodeEntity(full: string, entity: string): string {
  switch (entity) {
    case 'amp': return '&';
    case 'lt': return '<';
    case 'gt': return '>';
    case 'quot': return '"';
    case 'apos': return "'";
    default: {
      const code = entity.startsWith('#x')
        ? parseInt(entity.slice(2), 16)
        : parseInt(entity.slice(1), 10);
      if (!Number.isInteger(code) || !isValidXmlChar(code)) {
        throw new XlsxReadError('INVALID_XLSX', `Disallowed XML character reference "${full}".`);
      }
      return String.fromCodePoint(code);
    }
  }
}

/**
 * Decode one match of `OOXML_ESCAPE`. NUL and lone UTF-16 surrogates are not text,
 * so such a sequence is taken as literal text: kept as written and reported.
 */
function decodeOoxmlEscape(full: string, hex: string, onKeptEscape?: KeptEscapeHandler): string {
  const code = parseInt(hex, 16); // Of a pair: the first half, as parsing stops at `_`.
  if (hex.length > 4) return String.fromCharCode(code, parseInt(hex.slice(-4), 16));
  if (code === 0 || (code >= 0xd800 && code <= 0xdfff)) {
    onKeptEscape?.(full);
    return full;
  }
  return String.fromCharCode(code);
}

function invalidEntity(text: string, at: number): never {
  throw new XlsxReadError('INVALID_XLSX', `Invalid XML entity "${/^&[^;\s]{0,20};?/.exec(text.slice(at, at + 22))![0]}".`);
}

/** Decode plain XML 1.0 entities only (does NOT decode OOXML `_xHHHH_` escapes). */
export function decodeXmlEntities(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(XML_ENTITY_RE, (full, entity: string | undefined, at: number) =>
    entity !== undefined ? decodeEntity(full, entity) : invalidEntity(text, at));
}

/** Decode `_xHHHH_` escapes only, for an attribute whose XML entities are decoded already. */
export function decodeOoxmlEscapes(text: string, onKeptEscape?: KeptEscapeHandler): string {
  if (!text.includes('_x')) return text;
  return text.replace(OOXML_ESCAPE_RE, (full, hex: string) => decodeOoxmlEscape(full, hex, onKeptEscape));
}

function decodeXstringPlain(text: string, onKeptEscape?: KeptEscapeHandler): string {
  if (!text.includes('&') && !text.includes('_x')) return text;
  return text.replace(
    XSTRING_PLAIN_RE,
    (full, entity: string | undefined, hex: string | undefined, at: number) => {
      if (hex !== undefined) return decodeOoxmlEscape(full, hex, onKeptEscape);
      return entity !== undefined ? decodeEntity(full, entity) : invalidEntity(text, at);
    },
  );
}

function walkCdata(
  raw: string,
  decodePlain: (segment: string) => string,
  onCdata: (segment: string) => string,
): string {
  const onPlain = (segment: string): string => {
    if (segment.includes('<')) throw new XlsxReadError('INVALID_XLSX', 'XML element inside a text in XLSX XML.');
    return decodePlain(segment);
  };
  if (!raw.includes('<![CDATA[')) return onPlain(raw);
  const parts: string[] = [];
  let pos = 0;
  while (pos < raw.length) {
    const start = raw.indexOf('<![CDATA[', pos);
    if (start < 0) {
      parts.push(onPlain(raw.slice(pos)));
      break;
    }
    if (start > pos) parts.push(onPlain(raw.slice(pos, start)));
    const end = raw.indexOf(']]>', start + 9);
    if (end < 0) throw new XlsxReadError('INVALID_XLSX', 'Unclosed CDATA section in XLSX XML.');
    parts.push(onCdata(raw.slice(start + 9, end)));
    pos = end + 3;
  }
  return parts.join('');
}

/** Decode plain XML element text, preserving `<![CDATA[...]]>` blocks verbatim. */
export function decodeXmlText(raw: string): string {
  return walkCdata(raw, decodeXmlEntities, (cdata) => cdata);
}

/**
 * Decode OOXML `ST_Xstring` element text (such as `<t>` and string-formula `<v>`):
 * XML entities and `_xHHHH_` escapes on plain segments, only `_xHHHH_` escapes
 * inside CDATA blocks. `onKeptEscape` receives sequences left as written.
 */
export function decodeXstringXml(raw: string, onKeptEscape?: KeptEscapeHandler): string {
  return walkCdata(
    raw,
    (segment) => decodeXstringPlain(segment, onKeptEscape),
    (segment) => decodeOoxmlEscapes(segment, onKeptEscape),
  );
}
