/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure lexical helpers for STEP record heads, trivia, and refusal labels,
 * shared by `export-schedule-step-scan.ts` and `export-schedule-strip.ts`.
 */

import { stepStringLiteralEnd } from '@ifc-lite/encoding';

export const normalizeExpressIdKey = (digits: string): string => digits.replace(/^0+(?=\d)/, '');

export const isDigitCode = (code: number): boolean => code >= 0x30 && code <= 0x39;

export const isStepSpaceCode = (code: number): boolean => code === 0x20 || (code >= 0x09 && code <= 0x0d);

function isTypeTokenCode(code: number): boolean {
  return !isStepSpaceCode(code) && code !== 0x28 /* ( */ && code !== 0x29 /* ) */
    && code !== 0x27 /* ' */ && code !== 0x2c /* , */ && code !== 0x3b /* ; */
    && code !== 0x3d /* = */;
}

/** End offset of a raw STEP type keyword tail starting at `from` within `[from, end)`. */
export function scanTypeTokenEnd(text: string, from: number, end = text.length): number {
  let i = from;
  while (
    i < end
    && isTypeTokenCode(text.charCodeAt(i))
    && !(text.charCodeAt(i) === 0x2f && i + 1 < end && text.charCodeAt(i + 1) === 0x2a)
  ) i++;
  return i;
}

const isAsciiLetterCode = (code: number): boolean =>
  (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);

const isKeywordLeadCode = (code: number): boolean =>
  isAsciiLetterCode(code) || code >= 0x80;

/** A keyword lead core's record-head check accepts after `=`: `[A-Za-z]`, `!` or non-ASCII (scanner.rs next_entity). */
const isRecordHeadLeadCode = (code: number): boolean => isKeywordLeadCode(code) || code === 0x21 /* ! */;

const isStepKeywordContCode = (code: number): boolean =>
  isKeywordLeadCode(code) || isDigitCode(code) || code === 0x5f /* _ */;

/**
 * End offset of a STEP entity type keyword starting at `from` within
 * `[from, end)`: lead `[A-Za-z]` or non-ASCII (`>= 0x80`, matching the Rust
 * `EntityScanner`), followed by `[A-Za-z0-9_]` or non-ASCII. Returns -1 when
 * `from` does not start a valid keyword. A `!` lead is handled by callers.
 */
export function scanStepKeywordEnd(text: string, from: number, end = text.length): number {
  let i = from;
  if (i >= end || !isKeywordLeadCode(text.charCodeAt(i))) return -1;
  i++;
  while (i < end && isStepKeywordContCode(text.charCodeAt(i))) i++;
  return i;
}

/** End offset of a record-head type token at `from` (core's lead, then `scanTypeTokenEnd`), or -1 when `from` is not a valid lead. */
export function scanRecordHeadEnd(text: string, from: number, end = text.length): number {
  if (from >= end || !isRecordHeadLeadCode(text.charCodeAt(from))) return -1;
  return scanTypeTokenEnd(text, from + 1, end);
}

/** Label a record's type for error messages, falling back to `(complex instance)` only when the head opens with `(`. */
export function formatRecordTypeLabel(text: string, typeUpper: string, attrStart: number): string {
  if (typeUpper) {
    if (
      attrStart >= typeUpper.length
      && attrStart < text.length
      && text.slice(attrStart - typeUpper.length, attrStart).toUpperCase() === typeUpper
    ) {
      const end = scanTypeTokenEnd(text, attrStart);
      if (end > attrStart) return text.slice(attrStart - typeUpper.length, end).toUpperCase();
    }
    return typeUpper;
  }
  if (attrStart >= 0 && attrStart < text.length) {
    if (text.charCodeAt(attrStart) === 0x28 /* ( */) return 'complex instance';
    const headEnd = scanRecordHeadEnd(text, attrStart);
    if (headEnd >= 0) return text.slice(attrStart, headEnd).toUpperCase();
  }
  return 'unknown type';
}

/** First non-trivia character offset in `text[start..end)`, stopping at any unclosed comment. */
export function firstNonTriviaOffset(text: string, start: number, end = text.length): number {
  let off = start;
  for (;;) {
    while (off < end && isStepSpaceCode(text.charCodeAt(off))) off++;
    if (off + 1 >= end || text.charCodeAt(off) !== 0x2f /* / */ || text.charCodeAt(off + 1) !== 0x2a /* * */) {
      return off;
    }
    const close = text.indexOf('*/', off + 2);
    if (close < 0 || close + 2 > end) return off;
    off = close + 2;
  }
}

/** Lazy block-comment closer lookup within `body`, indexing closers at most once. */
function createCommentCloserFinder(body: string): (search: number) => number {
  let closers: number[] | undefined;
  return (search: number): number => {
    if (closers === undefined) {
      closers = [];
      for (let c = body.indexOf('*/'); c >= 0; c = body.indexOf('*/', c + 2)) closers.push(c);
    }
    let lo = 0;
    let hi = closers.length;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (closers[mid] < search) lo = mid + 1; else hi = mid; }
    return lo < closers.length ? closers[lo] : -1;
  };
}

/**
 * True when `text[start..end)` contains `#digits = (` or `#digits = token (` modulo STEP trivia. The token
 * takes core's record-head lead (`[A-Za-z]`, `!` or non-ASCII) and reads as `scanTypeTokenEnd` does. Core needs
 * only the lead; requiring `(` is an accepted false pass for paren-free prose.
 */
export function hasLiteralRecordBoundary(text: string, start: number, end: number): boolean {
  if (end - start < 4) return false;
  const body = text.slice(start, end);
  let hash = body.indexOf('#');
  if (hash < 0) return false;
  const len = body.length;
  const findCloser = createCommentCloserFinder(body);
  let triviaMemo: Map<number, number> | undefined;
  let failedEq: Set<number> | undefined;
  let failedHead: Set<number> | undefined;
  const skipTrivia = (from: number): number => {
    let p = from;
    let trail: number[] | undefined;
    for (;;) {
      while (p < len && isStepSpaceCode(body.charCodeAt(p))) p++;
      if (p + 1 >= len || body.charCodeAt(p) !== 0x2f /* / */ || body.charCodeAt(p + 1) !== 0x2a /* * */) break;
      const close = findCloser(p + 2);
      if (close < 0) { p = -1; break; }
      p = close + 2;
      const cached = triviaMemo?.get(p);
      if (cached !== undefined) { p = cached; break; }
      (trail ??= []).push(p);
    }
    if (trail !== undefined && (trail.length > 1 || p !== trail[0])) {
      triviaMemo ??= new Map();
      for (const node of trail) triviaMemo.set(node, p);
    }
    return p;
  };
  for (; hash >= 0; hash = body.indexOf('#', hash + 1)) {
    let q = hash + 1;
    while (q < len && isDigitCode(body.charCodeAt(q))) q++;
    if (q === hash + 1) continue;
    const eq = skipTrivia(q);
    if (eq < 0 || eq >= len || body.charCodeAt(eq) !== 0x3d /* = */ || failedEq?.has(eq)) continue;
    const head = skipTrivia(eq + 1);
    if (head >= 0 && head < len) {
      if (body.charCodeAt(head) === 0x28 /* ( */) return true;
      if (!failedHead?.has(head)) {
        const headEnd = scanRecordHeadEnd(body, head, len);
        const open = headEnd >= 0 ? skipTrivia(headEnd) : -1;
        if (open >= 0 && open < len && body.charCodeAt(open) === 0x28 /* ( */) return true;
        (failedHead ??= new Set()).add(head);
      }
    }
    (failedEq ??= new Set()).add(eq);
  }
  return false;
}

function matchesAsciiKeyword(text: string, pos: number, upper: string): boolean {
  if (pos + upper.length > text.length) return false;
  for (let k = 0; k < upper.length; k++) {
    let c = text.charCodeAt(pos + k);
    if (c >= 0x61 && c <= 0x7a) c -= 0x20;
    if (c !== upper.charCodeAt(k)) return false;
  }
  return true;
}

const MAX_HEADER_BYTES = 256 * 1024;
const MAX_HEADER_WALK_BYTES = 16 * MAX_HEADER_BYTES;

const isAsciiIdentCode = (code: number): boolean =>
  isAsciiLetterCode(code) || isDigitCode(code) || code === 0x5f /* _ */;

/** Skip STEP spaces and closed block comments within `[from, limit)`; returns -1 on an unclosed comment. */
function skipHeaderTrivia(text: string, from: number, limit: number): number {
  const next = firstNonTriviaOffset(text, from, limit);
  return next + 1 < limit && text.charCodeAt(next) === 0x2f /* / */ && text.charCodeAt(next + 1) === 0x2a /* * */ ? -1 : next;
}

/** If `i` opens a literal or comment within `limit`, return its end offset, -1 if unclosed, or -2 otherwise. */
function skipHeaderLexical(text: string, i: number, limit: number): number {
  const c = text.charCodeAt(i);
  if (c === 0x27 /* ' */) {
    const end = stepStringLiteralEnd(text, i);
    return end >= 0 && end <= limit ? end : -1;
  }
  if (c === 0x2f /* / */ && i + 1 < limit && text.charCodeAt(i + 1) === 0x2a /* * */) {
    const close = text.indexOf('*/', i + 2);
    return close >= 0 && close + 2 <= limit ? close + 2 : -1;
  }
  return -2;
}

function matchesBoundedKeyword(text: string, i: number, limit: number, upper: string): boolean {
  const end = i + upper.length;
  return end <= limit
    && (i === 0 || !isAsciiIdentCode(text.charCodeAt(i - 1)))
    && matchesAsciiKeyword(text, i, upper)
    && (end === limit || !isAsciiIdentCode(text.charCodeAt(end)));
}

/** True when `text[start..end)` is `<trivia><upper><trivia>;` (ASCII case-insensitive). */
export function isSectionKeyword(text: string, start: number, end: number, upper: string): boolean {
  const q = firstNonTriviaOffset(text, start, end);
  if (q + upper.length >= end || !matchesAsciiKeyword(text, q, upper)) return false;
  const after = firstNonTriviaOffset(text, q + upper.length, end);
  return after === end - 1 && text.charCodeAt(after) === 0x3b /* ; */;
}

function hasBalancedCleanArgs(text: string, open: number, end: number): boolean {
  if (open >= end - 1 || text.charCodeAt(open) !== 0x28 /* ( */) return false;
  let depth = 0;
  for (let i = open; i < end - 1; ) {
    const lex = skipHeaderLexical(text, i, end - 1);
    if (lex === -1) return false;
    if (lex >= 0) { i = lex; continue; }
    const c = text.charCodeAt(i);
    if (c === 0x23 /* # */) return false;
    if (c === 0x28 /* ( */) depth++;
    else if (c === 0x29 /* ) */ && --depth === 0) {
      return firstNonTriviaOffset(text, i + 1, end) === end - 1;
    }
    i++;
  }
  return false;
}

/** True when `text[start..end)` is a single `KEYWORD(...);` header entity with no bare `#`. */
export function isCleanHeaderStatement(text: string, start: number, end: number): boolean {
  if (end <= start || text.charCodeAt(end - 1) !== 0x3b /* ; */) return false;
  const q = firstNonTriviaOffset(text, start, end);
  if (q >= end || !isAsciiLetterCode(text.charCodeAt(q))) return false;
  let k = q + 1;
  while (k < end && isAsciiIdentCode(text.charCodeAt(k))) k++;
  const open = firstNonTriviaOffset(text, k, end);
  return hasBalancedCleanArgs(text, open, end);
}

/** True when `text[start..end)` is a well-formed `DATA;` or ed.3 `DATA(...);` section marker with no bare `#`. */
export function isDataSectionMarker(text: string, start: number, end: number): boolean {
  if (end <= start || text.charCodeAt(end - 1) !== 0x3b /* ; */) return false;
  const q = firstNonTriviaOffset(text, start, end);
  if (q + 4 >= end || !matchesAsciiKeyword(text, q, 'DATA')) return false;
  const after = firstNonTriviaOffset(text, q + 4, end);
  return after === end - 1 || hasBalancedCleanArgs(text, after, end);
}

/**
 * Offset just past the `;` ending a `DATA;` or ed.3 `DATA(...);` marker whose
 * `;` or `(` is at `then` within `limit`, or -1 if malformed/incomplete.
 */
function dataMarkerEnd(text: string, then: number, limit: number): number {
  if (text.charCodeAt(then) === 0x3b /* ; */) return then + 1;
  let depth = 0;
  for (let i = then; i < limit; ) {
    const lex = skipHeaderLexical(text, i, limit);
    if (lex === -1) return -1;
    if (lex >= 0) { i = lex; continue; }
    const c = text.charCodeAt(i);
    if (c === 0x28 /* ( */) depth++;
    else if (c === 0x29 /* ) */ && --depth === 0) {
      const semi = skipHeaderTrivia(text, i + 1, limit);
      return semi >= 0 && semi < limit && text.charCodeAt(semi) === 0x3b /* ; */ ? semi + 1 : -1;
    }
    i++;
  }
  return -1;
}

function findDataMarkerInWindow(text: string, limit: number): number {
  let seenHeader = false;
  let lastToken = 0;
  for (let i = 0; i < limit; ) {
    const c = text.charCodeAt(i);
    const lex = skipHeaderLexical(text, i, limit);
    if (lex === -1) return -1;
    if (lex >= 0) {
      if (c === 0x27 /* ' */) lastToken = 0x27;
      i = lex;
      continue;
    }
    if (isStepSpaceCode(c)) { i++; continue; }
    if (!seenHeader && (c === 0x48 || c === 0x68) && matchesBoundedKeyword(text, i, limit, 'HEADER')) {
      const after = skipHeaderTrivia(text, i + 6, limit);
      if (after < 0) return -1;
      if (after < limit && text.charCodeAt(after) === 0x3b /* ; */) {
        seenHeader = true;
        lastToken = 0x3b;
        i = after + 1;
        continue;
      }
    }
    if ((c === 0x44 || c === 0x64) && matchesBoundedKeyword(text, i, limit, 'DATA')) {
      const after = skipHeaderTrivia(text, i + 4, limit);
      if (after < 0) return -1;
      const next = after < limit ? text.charCodeAt(after) : 0;
      if (next === 0x3b /* ; */ || next === 0x28 /* ( */) {
        if (!seenHeader && lastToken === 0x3d /* = */) {
          lastToken = next;
          i = after + 1;
          continue;
        }
        return dataMarkerEnd(text, after, limit);
      }
    }
    lastToken = c;
    i++;
  }
  return -1;
}

function findDataMarkerPastWindow(text: string, limit: number): number {
  let at = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  let opened = false;
  for (;;) {
    const start = skipHeaderTrivia(text, at, limit);
    if (start < 0 || start >= limit || text.charCodeAt(start) === 0x23 /* # */) return -1;
    let kwEnd = start;
    while (kwEnd < limit && (isAsciiIdentCode(text.charCodeAt(kwEnd)) || text.charCodeAt(kwEnd) === 0x2d)) kwEnd++;
    const kwLen = kwEnd - start;
    const opens = (kwLen === 12 && matchesAsciiKeyword(text, start, 'ISO-10303-21'))
      || (kwLen === 6 && matchesAsciiKeyword(text, start, 'HEADER'));
    if ((!opened && !opens) || (kwLen === 16 && matchesAsciiKeyword(text, start, 'END-ISO-10303-21'))) return -1;
    opened = true;
    if (kwLen === 4 && matchesAsciiKeyword(text, start, 'DATA')) {
      const then = skipHeaderTrivia(text, kwEnd, limit);
      if (then < 0 || then >= limit) return -1;
      const next = text.charCodeAt(then);
      if (next === 0x3b /* ; */ || next === 0x28 /* ( */) return dataMarkerEnd(text, then, limit);
    }
    let semi = -1;
    for (let i = kwEnd; i < limit; ) {
      const lex = skipHeaderLexical(text, i, limit);
      if (lex === -1) return -1;
      if (lex >= 0) { i = lex; continue; }
      if (text.charCodeAt(i) === 0x3b /* ; */) { semi = i; break; }
      i++;
    }
    if (semi < 0) return -1;
    at = semi + 1;
  }
}

/** Map a UTF-8 byte cap to the largest fitting UTF-16 prefix (linear, bounded by `maxBytes`). */
function utf8ByteLimit(
  text: string,
  maxBytes: number,
  startOffset = 0,
  startBytes = 0,
): { limit: number; bytes: number; truncated: boolean } {
  const len = text.length;
  if (startBytes + (len - startOffset) * 3 <= maxBytes) {
    return { limit: len, bytes: startBytes, truncated: false };
  }
  let bytes = startBytes;
  let i = startOffset;
  while (i < len) {
    const c = text.charCodeAt(i);
    let step = 1;
    let width = 3;
    if (c <= 0x7f) width = 1;
    else if (c <= 0x7ff) width = 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < len) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) { step = 2; width = 4; }
    }
    if (bytes + width > maxBytes) return { limit: i, bytes, truncated: true };
    bytes += width;
    i += step;
  }
  return { limit: len, bytes, truncated: false };
}

/**
 * Locate the offset immediately after the first `DATA;` or ed.3 `DATA(...);`
 * marker, matching Rust `data_section_start` (`scanner_header.rs`). Returns -1
 * when no marker is found.
 */
export function findDataSectionStart(text: string): number {
  const window = utf8ByteLimit(text, MAX_HEADER_BYTES);
  const inWindow = findDataMarkerInWindow(text, window.limit);
  if (inWindow >= 0) return inWindow;
  if (window.truncated) {
    const walk = utf8ByteLimit(text, MAX_HEADER_WALK_BYTES, window.limit, window.bytes);
    return findDataMarkerPastWindow(text, walk.limit);
  }
  return -1;
}
