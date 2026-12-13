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
  typeUpper: string;
  attrStart: number;
  /** One past the closing parenthesis, or -1 for an incomplete record. */
  attrEnd: number;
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
        maxId = Math.max(maxId, maxReservedIdFrom(text, next.value, text.lastIndexOf('*/')));
      }
      break;
    }
    const { id, typeUpper } = next.value;
    maxId = Math.max(maxId, id);
    if (typeUpper === 'IFCOWNERHISTORY') ownerHistoryId ??= id;
  }
  return { maxId, ownerHistoryId };
}

function maxReservedIdFrom(text: string, from: number, lastCloser: number): number {
  let maxId = 0;
  for (let p = text.indexOf('#', from); p !== -1; p = text.indexOf('#', p + 1)) {
    let d = p + 1;
    while (d < text.length && isDigitCode(text.charCodeAt(d))) d++;
    if (d === p + 1) continue;
    const eq = skipTriviaBounded(text, d, lastCloser);
    if (eq >= 0 && text.charCodeAt(eq) === 0x3d /* = */) {
      const id = Number(text.slice(p + 1, d));
      if (Number.isSafeInteger(id) && id > maxId) maxId = id;
    }
    p = d - 1;
  }
  return maxId;
}

const isDigitCode = (code: number): boolean => code >= 0x30 && code <= 0x39;

const isStepSpaceCode = (code: number): boolean => code === 0x20 || (code >= 0x09 && code <= 0x0d);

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

function delimBeforeTrivia(text: string, from: number, quotePos: number, nearest: boolean, lastCloser: number): boolean {
  let k = quotePos;
  for (;;) {
    while (k > from && isStepSpaceCode(text.charCodeAt(k - 1))) k--;
    if (k - from < 4 || text.charCodeAt(k - 2) !== 0x2a || text.charCodeAt(k - 1) !== 0x2f) break;
    let open: number;
    if (nearest) {
      open = text.lastIndexOf('/*', k - 4);
      if (open < from) break;
    } else {
      const prev = text.lastIndexOf('*/', k - 4);
      const floor = prev >= from ? prev + 2 : from;
      open = text.indexOf('/*', floor);
      if (open === -1 || open + 2 > k - 2) break;
    }
    k = open;
  }
  if (k <= from) return false;
  const code = text.charCodeAt(k - 1);
  return (code === 0x2c /* , */ || code === 0x28 /* ( */) && skipTriviaBounded(text, k, lastCloser) === quotePos;
}

/** True when `quotePos` follows a `,` or `(` argument delimiter modulo STEP trivia within `[from, quotePos)`. */
function followsArgDelimiter(text: string, from: number, quotePos: number, lastCloser: number): boolean {
  return delimBeforeTrivia(text, from, quotePos, true, lastCloser)
    || delimBeforeTrivia(text, from, quotePos, false, lastCloser);
}

/** `lastCloser` is `text.lastIndexOf('*\/')`, computed once per text. */
function matchesResyncHead(text: string, q: number, lastCloser: number): boolean {
  const c = text.charCodeAt(q);
  if (c === 0x23 /* # */) {
    let d = q + 1;
    while (d < text.length && isDigitCode(text.charCodeAt(d))) d++;
    if (d === q + 1) return false;
    const eq = skipTriviaBounded(text, d, lastCloser);
    if (eq < 0 || text.charCodeAt(eq) !== 0x3d /* = */) return false;
    const afterEq = skipTriviaBounded(text, eq + 1, lastCloser);
    if (afterEq < 0) return false;
    if (text.charCodeAt(afterEq) === 0x28 /* ( */) return true;
    if (!isTypeLeadCode(text.charCodeAt(afterEq))) return false;
    let kw = afterEq + 1;
    while (
      kw < text.length
      && isTypeTokenCode(text.charCodeAt(kw))
      && !(text.charCodeAt(kw) === 0x2f && text.charCodeAt(kw + 1) === 0x2a)
    ) kw++;
    const open = skipTriviaBounded(text, kw, lastCloser);
    return open >= 0 && text.charCodeAt(open) === 0x28 /* ( */;
  }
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
  while (p < text.length) {
    const c = text.charCodeAt(p);
    if (c === 0x27 /* ' */ && followsArgDelimiter(text, from, p, lastCloser)) {
      const end = stepStringLiteralEnd(text, p);
      if (end >= 0 && literalClosedCleanlyBounded(text, end, lastCloser) === 1) {
        p = end;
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
    const id = Number(match[2]);
    if (Number.isFinite(id)) {
      const declStart = start + match[1].length;
      yield { start: declStart, end: resyncEnd ?? i, id, typeUpper: match[3].toUpperCase(), attrStart, attrEnd };
    }
  }
}
