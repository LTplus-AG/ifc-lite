/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * STEP statement declaration scanner for `export-schedule-strip.ts`: walks
 * complete `#id=TYPE(...);` statements, reserves declared express IDs, and
 * resyncs past stray apostrophes while skipping STEP trivia and clean
 * literals.
 */

import { stepStringLiteralEnd } from '@ifc-lite/encoding';
import { literalClosedCleanly, skipStepTrivia } from '@ifc-lite/export';
import { STEP_TRIVIA } from '@ifc-lite/parser';

export interface StepEntityStatement {
  kind: 'entity';
  start: number;
  end: number;
  id: number;
  idKey: string;
  typeUpper: string;
  attrStart: number;
  /** One past the closing parenthesis, or -1 for an incomplete record. */
  attrEnd: number;
  /** True when the statement was delimited by resync after an unclean apostrophe. */
  resynced: boolean;
}

export interface StepUnmatchedStatement {
  kind: 'unmatched';
  start: number;
  end: number;
  resynced: boolean;
}

export type StepStatement = StepEntityStatement | StepUnmatchedStatement;

export interface StepScanStop {
  offset: number;
  reason: 'unterminated-literal' | 'unclosed-comment';
  idKey?: string;
  typeUpper?: string;
  attrStart?: number;
}

export const normalizeExpressIdKey = (digits: string): string => digits.replace(/^0+(?=\d)/, '');

/** Reserve all declared ids, including complex instances. Only read owners at statement boundaries. */
export function scheduleSourceIds(text: string): { maxId: number; ownerHistoryId: number | undefined } {
  let maxId = 0;
  let ownerHistoryId: number | undefined;
  const declarations = stepDeclarations(text);
  for (;;) {
    const next = declarations.next();
    if (next.done) {
      if (next.value !== undefined) {
        maxId = Math.max(maxId, maxReservedIdFrom(text, next.value.offset, text.lastIndexOf('*/')));
      }
      break;
    }
    if (next.value.kind !== 'entity') continue;
    const { id, typeUpper } = next.value;
    if (isValidExpressId(id)) {
      maxId = Math.max(maxId, id);
      if (typeUpper === 'IFCOWNERHISTORY') ownerHistoryId ??= id;
    }
  }
  return { maxId, ownerHistoryId };
}

const isValidExpressId = (id: number): boolean => Number.isSafeInteger(id);

function maxReservedIdFrom(text: string, from: number, lastCloser: number): number {
  let maxId = 0;
  const reserveAfterTrivia = (offset: number): void => {
    const q = skipTriviaBounded(text, offset, lastCloser);
    if (q < 0) return;
    const id = resyncRecordHeadId(text, q, lastCloser);
    if (id !== undefined && isValidExpressId(id) && id > maxId) maxId = id;
  };

  reserveAfterTrivia(from);
  let p = from;
  let afterDelim = false;
  while (p < text.length) {
    const c = text.charCodeAt(p);
    if (c === 0x0d || c === 0x0a) {
      p += c === 0x0d && text.charCodeAt(p + 1) === 0x0a ? 2 : 1;
      reserveAfterTrivia(p);
      afterDelim = false;
    } else if (isStepSpaceCode(c)) {
      p++;
    } else if (c === 0x2f /* / */ && text.charCodeAt(p + 1) === 0x2a /* * */) {
      const next = skipTriviaBounded(text, p, lastCloser);
      if (next >= 0) {
        p = next;
        reserveAfterTrivia(p);
      } else {
        afterDelim = false;
        p++;
      }
    } else if (c === 0x27 /* ' */) {
      if (afterDelim) {
        const end = stepStringLiteralEnd(text, p);
        if (end >= 0 && literalClosedCleanlyBounded(text, end, lastCloser) === 1) {
          let wrap = end;
          while (wrap < text.length && (text.charCodeAt(wrap) === 0x0a || text.charCodeAt(wrap) === 0x0d)) wrap++;
          if (wrap > end && text.charCodeAt(wrap) === 0x27) {
            p = wrap;
            afterDelim = true;
          } else {
            p = end;
            afterDelim = false;
          }
          continue;
        }
      }
      afterDelim = false;
      p++;
    } else if (c === 0x3b /* ; */) {
      p++;
      reserveAfterTrivia(p);
      afterDelim = false;
    } else {
      afterDelim = c === 0x2c /* , */ || c === 0x28 /* ( */;
      p++;
    }
  }
  return maxId;
}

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
export function createCommentCloserFinder(body: string): (search: number) => number {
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

/** Skip STEP trivia without repeated `indexOf('*\/')` scans past `lastCloser`. */
function skipTriviaBounded(text: string, from: number, lastCloser: number): number {
  if (lastCloser >= from + 2) return skipStepTrivia(text, from);
  let i = from;
  while (i < text.length && isStepSpaceCode(text.charCodeAt(i))) i++;
  return text.charCodeAt(i) === 0x2f && text.charCodeAt(i + 1) === 0x2a ? -1 : i;
}

function literalClosedCleanlyBounded(text: string, end: number, lastCloser: number): -1 | 0 | 1 {
  if (lastCloser < end + 2 && skipTriviaBounded(text, end, lastCloser) < 0) return -1;
  return literalClosedCleanly(text, end);
}

/** True when `quotePos` follows a `,` or `(` argument delimiter modulo STEP trivia within `[from, quotePos)`. */
function followsArgDelimiter(text: string, from: number, quotePos: number, lastCloser: number): boolean {
  let q = quotePos;
  while (q > from && isStepSpaceCode(text.charCodeAt(q - 1))) q--;
  if (q <= from) return false;
  const lead = text.charCodeAt(q - 1);
  if (lead === 0x2c /* , */ || lead === 0x28 /* ( */) return true;
  if (q - from < 5 || text.charCodeAt(q - 2) !== 0x2a /* * */ || lead !== 0x2f /* / */) return false;
  const lastOpener = text.lastIndexOf('/*', q - 4);
  if (lastOpener <= from) return false;
  for (let k = lastOpener - 1; k >= from; k--) {
    const code = text.charCodeAt(k);
    if ((code === 0x2c /* , */ || code === 0x28 /* ( */) && skipTriviaBounded(text, k + 1, lastCloser) === quotePos) {
      return true;
    }
  }
  return false;
}

/** Express id if `q` starts a record head (`#digits = (` or `#digits = TYPE (`), else undefined. */
function resyncRecordHeadId(text: string, q: number, lastCloser: number): number | undefined {
  if (text.charCodeAt(q) !== 0x23 /* # */) return undefined;
  let d = q + 1;
  while (d < text.length && isDigitCode(text.charCodeAt(d))) d++;
  if (d === q + 1) return undefined;
  const eq = skipTriviaBounded(text, d, lastCloser);
  if (eq < 0 || text.charCodeAt(eq) !== 0x3d /* = */) return undefined;
  const afterEq = skipTriviaBounded(text, eq + 1, lastCloser);
  if (afterEq < 0) return undefined;
  const id = Number(text.slice(q + 1, d));
  if (text.charCodeAt(afterEq) === 0x28 /* ( */) return id;
  if (!isTypeLeadCode(text.charCodeAt(afterEq))) return undefined;
  const open = skipTriviaBounded(text, scanTypeTokenEnd(text, afterEq + 1), lastCloser);
  return open >= 0 && text.charCodeAt(open) === 0x28 /* ( */ ? id : undefined;
}

/** `lastCloser` is `text.lastIndexOf('*\/')`, computed once per text. */
function matchesResyncHead(text: string, q: number, lastCloser: number): boolean {
  const c = text.charCodeAt(q);
  if (c === 0x23 /* # */) return resyncRecordHeadId(text, q, lastCloser) !== undefined;
  if ((c === 0x45 || c === 0x65) && text.slice(q, q + 6).toUpperCase() === 'ENDSEC') {
    const semi = skipTriviaBounded(text, q + 6, lastCloser);
    return semi >= 0 && text.charCodeAt(semi) === 0x3b /* ; */;
  }
  return false;
}

/** Where a declaration or ENDSEC head starts after STEP trivia from `from`, or -1. */
function resyncHeadAfterTrivia(text: string, from: number, lastCloser: number): number {
  const q = skipTriviaBounded(text, from, lastCloser);
  return q >= 0 && matchesResyncHead(text, q, lastCloser) ? q : -1;
}

/** Recover the next declaration or ENDSEC boundary after an undoubled apostrophe. */
function resyncStatement(text: string, from: number, lastCloser: number): { end: number; next: number } {
  let p = from;
  let windowStart = from;
  while (p < text.length) {
    const c = text.charCodeAt(p);
    if (c === 0x27 /* ' */ && followsArgDelimiter(text, windowStart, p, lastCloser)) {
      const end = stepStringLiteralEnd(text, p);
      if (end >= 0 && literalClosedCleanlyBounded(text, end, lastCloser) === 1) {
        p = end;
        windowStart = end;
        continue;
      }
    }
    if (c === 0x0d || c === 0x0a) {
      const lineEnd = p;
      p += c === 0x0d && text.charCodeAt(p + 1) === 0x0a ? 2 : 1;
      const head = resyncHeadAfterTrivia(text, p, lastCloser);
      if (head >= 0) return { end: lineEnd, next: head };
    } else if (c === 0x3b /* ; */) {
      const afterSemi = p + 1;
      const head = resyncHeadAfterTrivia(text, afterSemi, lastCloser);
      if (head >= 0) return { end: afterSemi, next: head };
      p = afterSemi;
    } else {
      p++;
    }
  }
  return { end: text.length, next: text.length };
}

/**
 * Walk complete statements, including header text, so only a real declaration can supply an id.
 * Returns a `StepScanStop` describing where an unterminated quote or unclosed comment ended the
 * scan early, or `undefined` on normal completion.
 */
export function* stepDeclarations(text: string): Generator<StepStatement, StepScanStop | undefined> {
  const head = new RegExp(`(${STEP_TRIVIA})#(\\d+)${STEP_TRIVIA}=${STEP_TRIVIA}([A-Z0-9_]*)${STEP_TRIVIA}`, 'iy');
  const tail = new RegExp(`${STEP_TRIVIA};`, 'y');
  const lastCloser = text.lastIndexOf('*/');
  let i = 0;
  while (i < text.length) {
    const start = i;
    head.lastIndex = i;
    const match = head.exec(text);
    if (match) i = head.lastIndex;
    const attrStart = i;
    const hasArgs = text[attrStart] === '(';
    let attrEnd = -1;
    let resyncEnd: number | undefined;
    let sawQuote = false;
    let depth = 0;
    while (i < text.length) {
      const c = text[i++];
      if (c === "'") {
        sawQuote = true;
        // Includes doubled quotes and PAGE directive operands (#7589).
        const quoteStart = i - 1;
        const end = stepStringLiteralEnd(text, quoteStart);
        const closed = end < 0 ? -1 : literalClosedCleanlyBounded(text, end, lastCloser);
        if (closed < 0) {
          return {
            offset: match ? start + match[1].length : start,
            reason: end < 0 ? 'unterminated-literal' : 'unclosed-comment',
            ...(match
              ? { idKey: normalizeExpressIdKey(match[2]), typeUpper: match[3].toUpperCase(), attrStart }
              : {}),
          };
        }
        if (closed === 0) {
          const resync = resyncStatement(text, quoteStart + 1, lastCloser);
          resyncEnd = resync.end;
          i = resync.next;
          break;
        }
        i = end;
      } else if (c === '/' && text[i] === '*') {
        const next = skipTriviaBounded(text, i - 1, lastCloser);
        if (next < 0) {
          return {
            offset: match ? start + match[1].length : start,
            reason: 'unclosed-comment',
            ...(match
              ? { idKey: normalizeExpressIdKey(match[2]), typeUpper: match[3].toUpperCase(), attrStart }
              : {}),
          };
        }
        i = next;
      } else if (c === ';') break;
      else if (c === '(') depth++;
      else if (c === ')' && --depth === 0 && hasArgs) {
        tail.lastIndex = i;
        if (tail.test(text)) {
          attrEnd = i;
          i = tail.lastIndex;
          break;
        }
      }
    }
    if (!match) {
      if (resyncEnd !== undefined || sawQuote) {
        yield {
          kind: 'unmatched',
          start,
          end: resyncEnd ?? i,
          resynced: resyncEnd !== undefined,
        };
      }
      continue;
    }
    const declStart = start + match[1].length;
    yield {
      kind: 'entity',
      start: declStart,
      end: resyncEnd ?? i,
      id: Number(match[2]),
      idKey: normalizeExpressIdKey(match[2]),
      typeUpper: match[3].toUpperCase(),
      attrStart,
      attrEnd,
      resynced: resyncEnd !== undefined,
    };
  }
}
