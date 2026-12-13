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
import { literalClosedCleanly, skipStepTrivia, stepRecordFrame } from '@ifc-lite/export';
import { STEP_TRIVIA } from '@ifc-lite/parser';

export interface StepEntityStatement {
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
        maxId = Math.max(maxId, maxReservedIdFrom(text, next.value, text.lastIndexOf('*/')));
      }
      break;
    }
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

const isDigitCode = (code: number): boolean => code >= 0x30 && code <= 0x39;

export const isStepSpaceCode = (code: number): boolean => code === 0x20 || (code >= 0x09 && code <= 0x0d);

function isTypeLeadCode(code: number): boolean {
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)
    || code === 0x5f /* _ */ || code === 0x21 /* ! */ || code >= 0x80;
}

function isTypeTokenCode(code: number): boolean {
  return !isStepSpaceCode(code) && code !== 0x28 /* ( */ && code !== 0x29 /* ) */
    && code !== 0x27 /* ' */ && code !== 0x2c /* , */ && code !== 0x3b /* ; */
    && code !== 0x3d /* = */;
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
  let kw = afterEq + 1;
  while (
    kw < text.length
    && isTypeTokenCode(text.charCodeAt(kw))
    && !(text.charCodeAt(kw) === 0x2f && text.charCodeAt(kw + 1) === 0x2a)
  ) kw++;
  const open = skipTriviaBounded(text, kw, lastCloser);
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

/** True when a block comment opened inside `raw` is not closed within `raw`. */
export function hasUnclosedBlockComment(raw: string): boolean {
  let i = raw.indexOf('/*');
  while (i !== -1) {
    const close = raw.indexOf('*/', i + 2);
    if (close === -1) return true;
    i = raw.indexOf('/*', close + 2);
  }
  return false;
}

/** True when the next comment delimiter after `from` is a closing token with no opener before it. */
export function hasUnmatchedCommentCloserAfter(text: string, from: number): boolean {
  const close = text.indexOf('*/', from);
  if (close === -1) return false;
  const open = text.indexOf('/*', from);
  return open === -1 || close < open;
}

function isAsciiIdentCode(code: number): boolean {
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)
    || isDigitCode(code) || code === 0x5f /* _ */;
}

/** True when `raw` starts a `#digits=TYPE(` record head at `from` (modulo STEP trivia) with TYPE in `types`. */
function isRecordHeadOfTypeAt(raw: string, from: number, lastCloser: number, types: ReadonlySet<string>): boolean {
  const q = skipTriviaBounded(raw, from, lastCloser);
  if (q < 0 || q >= raw.length || raw.charCodeAt(q) !== 0x23 /* # */) return false;
  let d = q + 1;
  while (d < raw.length && isDigitCode(raw.charCodeAt(d))) d++;
  if (d === q + 1) return false;
  const eq = skipTriviaBounded(raw, d, lastCloser);
  if (eq < 0 || eq >= raw.length || raw.charCodeAt(eq) !== 0x3d /* = */) return false;
  const typeStart = skipTriviaBounded(raw, eq + 1, lastCloser);
  if (typeStart < 0 || typeStart >= raw.length) return false;
  let typeEnd = typeStart;
  while (typeEnd < raw.length && isAsciiIdentCode(raw.charCodeAt(typeEnd))) typeEnd++;
  if (typeEnd === typeStart) return false;
  const open = skipTriviaBounded(raw, typeEnd, lastCloser);
  if (open < 0 || open >= raw.length || raw.charCodeAt(open) !== 0x28 /* ( */) return false;
  return types.has(raw.slice(typeStart, typeEnd).toUpperCase());
}

/** True when `raw` contains a `#digits=TYPE(` head with TYPE in `types` at start, after `;`, or after a line break. */
export function hasRecordHeadOfType(raw: string, types: ReadonlySet<string>): boolean {
  const lastCloser = raw.lastIndexOf('*/');
  let skippedCommentsUntil = 0;
  let i = 0;
  let atBoundary = true;
  while (i < raw.length) {
    if (atBoundary) {
      while (i < raw.length && isStepSpaceCode(raw.charCodeAt(i))) i++;
      atBoundary = false;
      if (i >= raw.length) break;
      const c = raw.charCodeAt(i);
      if (c === 0x23 /* # */) {
        if (isRecordHeadOfTypeAt(raw, i, lastCloser, types)) return true;
      } else if (c === 0x2f /* / */ && raw.charCodeAt(i + 1) === 0x2a /* * */ && i >= skippedCommentsUntil) {
        const afterTrivia = skipTriviaBounded(raw, i, lastCloser);
        if (afterTrivia > skippedCommentsUntil) skippedCommentsUntil = afterTrivia;
        if (afterTrivia >= 0 && raw.charCodeAt(afterTrivia) === 0x23 /* # */ && isRecordHeadOfTypeAt(raw, afterTrivia, lastCloser, types)) {
          return true;
        }
      }
      if (c === 0x3b /* ; */) atBoundary = true;
      i++;
      continue;
    }
    const c = raw.charCodeAt(i);
    if (c === 0x3b /* ; */ || c === 0x0a /* \n */ || c === 0x0d /* \r */) atBoundary = true;
    i++;
  }
  return false;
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
 * Returns the offset of the stopped statement (and trailing text) when an unterminated quote
 * or unclosed comment ends the scan early, or `undefined` on normal completion.
 */
export function* stepDeclarations(text: string): Generator<StepEntityStatement, number | undefined> {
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
    let depth = 0;
    while (i < text.length) {
      const c = text[i++];
      if (c === "'") {
        // Includes doubled quotes and PAGE directive operands (#7589).
        const quoteStart = i - 1;
        const end = stepStringLiteralEnd(text, quoteStart);
        const closed = end < 0 ? -1 : literalClosedCleanlyBounded(text, end, lastCloser);
        if (closed < 0) return match ? start + match[1].length : start;
        if (closed === 0) {
          const resync = resyncStatement(text, quoteStart + 1, lastCloser);
          resyncEnd = resync.end;
          i = resync.next;
          if (match && hasArgs && match[3]) {
            const declStart = start + match[1].length;
            const frame = stepRecordFrame(text.slice(declStart, resyncEnd));
            if (frame) attrEnd = declStart + frame.close + 1;
          }
          break;
        }
        i = end;
      } else if (c === '/' && text[i] === '*') {
        const next = skipTriviaBounded(text, i - 1, lastCloser);
        if (next < 0) return match ? start + match[1].length : start;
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
    if (!match) continue;
    const declStart = start + match[1].length;
    yield {
      start: declStart,
      end: resyncEnd ?? i,
      id: Number(match[2]),
      idKey: normalizeExpressIdKey(match[2]),
      typeUpper: match[3].toUpperCase(),
      attrStart,
      attrEnd,
      resynced: resyncEnd !== undefined && hasArgs,
    };
  }
}
