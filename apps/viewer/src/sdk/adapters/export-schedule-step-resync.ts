/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Resync and bounded-trivia helpers for `export-schedule-step-scan.ts`:
 * recovers declaration boundaries after undoubled apostrophes and scans
 * remaining express IDs after an early stop.
 */

import { stepStringLiteralEnd } from '@ifc-lite/encoding';
import { literalClosedCleanly, skipStepTrivia } from '@ifc-lite/export';
import {
  isDigitCode,
  isStepSpaceCode,
  isTypeLeadCode,
  scanTypeTokenEnd,
} from './export-schedule-step-tokens.js';

export const isValidExpressId = (id: number): boolean => Number.isSafeInteger(id);

export function maxReservedIdFrom(text: string, from: number, lastCloser: number): number {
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
export function skipTriviaBounded(text: string, from: number, lastCloser: number): number {
  if (lastCloser >= from + 2) return skipStepTrivia(text, from);
  let i = from;
  while (i < text.length && isStepSpaceCode(text.charCodeAt(i))) i++;
  return text.charCodeAt(i) === 0x2f && text.charCodeAt(i + 1) === 0x2a ? -1 : i;
}

export function literalClosedCleanlyBounded(text: string, end: number, lastCloser: number): -1 | 0 | 1 {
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
export function resyncStatement(text: string, from: number, lastCloser: number): { end: number; next: number } {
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