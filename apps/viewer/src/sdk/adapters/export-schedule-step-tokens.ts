/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure lexical helpers for STEP record heads, trivia, and refusal labels,
 * shared by `export-schedule-step-scan.ts` and `export-schedule-strip.ts`.
 */

export const normalizeExpressIdKey = (digits: string): string => digits.replace(/^0+(?=\d)/, '');

export const isDigitCode = (code: number): boolean => code >= 0x30 && code <= 0x39;

export const isStepSpaceCode = (code: number): boolean => code === 0x20 || (code >= 0x09 && code <= 0x0d);

export function isTypeLeadCode(code: number): boolean {
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)
    || code === 0x5f /* _ */ || code === 0x21 /* ! */ || code >= 0x80;
}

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

const isStepKeywordContCode = (code: number): boolean =>
  isKeywordLeadCode(code) || isDigitCode(code) || code === 0x5f /* _ */;

/**
 * End offset of a STEP entity type keyword starting at `from` within
 * `[from, end)`: lead `[A-Za-z]` or non-ASCII (`>= 0x80`, matching the Rust
 * `EntityScanner`), optionally prefixed with `!` for a user-defined keyword,
 * followed by `[A-Za-z0-9_]` or non-ASCII (`>= 0x80`). Returns -1 when `from`
 * does not start a valid keyword.
 */
function scanStepKeywordEnd(text: string, from: number, end = text.length): number {
  let i = from;
  if (i < end && text.charCodeAt(i) === 0x21 /* ! */) i++;
  if (i >= end || !isKeywordLeadCode(text.charCodeAt(i))) return -1;
  i++;
  while (i < end && isStepKeywordContCode(text.charCodeAt(i))) i++;
  return i;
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
    const lead = text.charCodeAt(attrStart);
    if (lead === 0x28 /* ( */) return 'complex instance';
    if (isTypeLeadCode(lead)) return text.slice(attrStart, scanTypeTokenEnd(text, attrStart + 1)).toUpperCase();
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

/** True when `text[start..end)` contains `#digits = (` or `#digits = [!]KEYWORD (` (any case or non-ASCII, as the parser reads keywords) modulo STEP trivia. */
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
        const kwEnd = scanStepKeywordEnd(body, head, len);
        const open = kwEnd >= 0 ? skipTrivia(kwEnd) : -1;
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

export type StepSectionMarker = 'data' | 'header' | 'aux' | 'endsec';

/**
 * Classify an unmatched non-resynced STEP statement `text[start..end)` when
 * it is a section directive (`HEADER;`, `DATA;`, ed.3 `DATA(...);`,
 * `ANCHOR;`, `REFERENCE;`, `SIGNATURE;`, or `ENDSEC;`). Every block comment
 * in `[start, end)` is already closed, so `firstNonTriviaOffset` is exact
 * and bounded to `[start, end)`.
 */
export function classifyStepSectionMarker(
  text: string,
  start: number,
  end: number,
  firstZeroClose: number,
  inData: boolean,
): StepSectionMarker | undefined {
  const q = firstNonTriviaOffset(text, start, end);
  if (q >= end) return undefined;
  if (matchesAsciiKeyword(text, q, 'DATA')) {
    const after = firstNonTriviaOffset(text, q + 4, end);
    if (after >= end) return undefined;
    if (text.charCodeAt(after) === 0x3b /* ; */) return 'data';
    if (
      !inData
      && text.charCodeAt(after) === 0x28 /* ( */
      && firstZeroClose > after
      && firstNonTriviaOffset(text, firstZeroClose, end) === end - 1
      && text.charCodeAt(end - 1) === 0x3b /* ; */
    ) {
      return 'data';
    }
    return undefined;
  }
  for (const [kw, kind] of [
    ['ENDSEC', 'endsec'],
    ['HEADER', 'header'],
    ['ANCHOR', 'aux'],
    ['REFERENCE', 'aux'],
    ['SIGNATURE', 'aux'],
  ] as const) {
    if (matchesAsciiKeyword(text, q, kw)) {
      const after = firstNonTriviaOffset(text, q + kw.length, end);
      return after < end && text.charCodeAt(after) === 0x3b /* ; */ ? kind : undefined;
    }
  }
  return undefined;
}
