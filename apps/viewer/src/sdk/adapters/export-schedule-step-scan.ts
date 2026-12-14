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
import {
  findDataSectionStart,
  isCleanHeaderStatement,
  isDigitCode,
  isSectionKeyword,
  isStepSpaceCode,
  isTypeLeadCode,
  normalizeExpressIdKey,
  scanTypeTokenEnd,
} from './export-schedule-step-tokens.js';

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
  /** True when an apostrophe appeared outside block comments in the statement body. */
  hasQuote: boolean;
}

export interface StepUnmatchedStatement {
  kind: 'unmatched';
  start: number;
  end: number;
  resynced: boolean;
  /** True from the parser's DATA section start through EOF (or from 0 when no DATA marker exists). */
  inData: boolean;
  /** True when an apostrophe appeared outside block comments in the statement. */
  hasQuote: boolean;
}

export type StepStatement = StepEntityStatement | StepUnmatchedStatement;

export interface StepScanStop {
  offset: number;
  reason: 'unterminated-literal' | 'unclosed-comment';
  idKey?: string;
  typeUpper?: string;
  attrStart?: number;
}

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
 * When `head` stops before a non-ASCII or user-defined (`!`) type keyword, extend
 * `rawType` through the full keyword and trailing trivia to the opening `(`.
 */
function extendRawRecordHead(
  text: string,
  rawType: string,
  attrStart: number,
  lastCloser: number,
): { typeUpper: string; attrStart: number } | undefined {
  let kwStart: number;
  let kwEnd: number;
  if (rawType.length === 0) {
    if (attrStart >= text.length || !isTypeLeadCode(text.charCodeAt(attrStart))) return undefined;
    kwStart = attrStart;
    kwEnd = scanTypeTokenEnd(text, attrStart + 1);
  } else {
    if (attrStart === 0 || text.charCodeAt(attrStart - 1) !== rawType.charCodeAt(rawType.length - 1)) {
      return undefined;
    }
    kwStart = attrStart - rawType.length;
    kwEnd = scanTypeTokenEnd(text, attrStart);
    if (kwEnd <= attrStart) return undefined;
  }
  const open = skipTriviaBounded(text, kwEnd, lastCloser);
  if (open < 0 || text.charCodeAt(open) !== 0x28 /* ( */) return undefined;
  return { typeUpper: text.slice(kwStart, kwEnd).toUpperCase(), attrStart: open };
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
  const dataStart = findDataSectionStart(text);
  let fallbackHeader: 0 | 1 | 2 = dataStart >= 0 ? 2 : 0;
  while (i < text.length) {
    const start = i;
    head.lastIndex = i;
    const match = head.exec(text);
    if (match) i = head.lastIndex;
    let typeUpper = match ? match[3].toUpperCase() : '';
    let attrStart = i;
    let hasArgs = match !== null && text.charCodeAt(attrStart) === 0x28 /* ( */;
    if (match && !hasArgs) {
      const extended = extendRawRecordHead(text, match[3], attrStart, lastCloser);
      if (extended) {
        ({ typeUpper, attrStart } = extended);
        i = attrStart;
        hasArgs = true;
      }
    }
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
              ? { idKey: normalizeExpressIdKey(match[2]), typeUpper, attrStart }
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
              ? { idKey: normalizeExpressIdKey(match[2]), typeUpper, attrStart }
              : {}),
          };
        }
        i = next;
      } else if (c === ';') break;
      else if (c === '(') depth++;
      else if (c === ')' && depth > 0 && --depth === 0 && hasArgs) {
        tail.lastIndex = i;
        if (tail.test(text)) {
          attrEnd = i;
          i = tail.lastIndex;
          break;
        }
        hasArgs = false;
      }
    }
    if (!match) {
      const stmtEnd = resyncEnd ?? i;
      if (fallbackHeader === 0 && resyncEnd === undefined && !sawQuote && isSectionKeyword(text, start, stmtEnd, 'HEADER')) {
        fallbackHeader = 1;
        continue;
      }
      if (fallbackHeader === 1 && resyncEnd === undefined && !sawQuote && isSectionKeyword(text, start, stmtEnd, 'ENDSEC')) {
        fallbackHeader = 2;
        continue;
      }
      if (resyncEnd !== undefined || sawQuote) {
        const inData = dataStart >= 0
          ? stmtEnd > dataStart
          : fallbackHeader !== 1 || resyncEnd !== undefined || !isCleanHeaderStatement(text, start, stmtEnd);
        yield {
          kind: 'unmatched',
          start,
          end: stmtEnd,
          resynced: resyncEnd !== undefined,
          inData,
          hasQuote: sawQuote,
        };
      }
      continue;
    }
    if (fallbackHeader !== 2) fallbackHeader = 2;
    const declStart = start + match[1].length;
    yield {
      kind: 'entity',
      start: declStart,
      end: resyncEnd ?? i,
      id: Number(match[2]),
      idKey: normalizeExpressIdKey(match[2]),
      typeUpper,
      attrStart,
      attrEnd,
      resynced: resyncEnd !== undefined,
      hasQuote: sawQuote,
    };
  }
}
