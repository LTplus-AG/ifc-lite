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

interface TriviaSkipper {
  skip: (from: number, monotonic?: boolean) => number;
}

/**
 * Memoized STEP trivia skipper with a monotonic comment-closer cache over
 * `text[start..limit)`. Returns `-1` when an unclosed block comment is hit.
 */
function createTriviaSkipper(
  text: string,
  start: number,
  limit: number,
  lastCloser: number,
): TriviaSkipper {
  const closers: number[] = [];
  let closerScanned = start;
  let outerIdx = 0;
  let memo: Map<number, number> | undefined;

  const ensureCloser = (search: number): boolean => {
    if (lastCloser < search || search + 2 > limit) return false;
    while (closerScanned < limit && (closers.length === 0 || closers[closers.length - 1] < search)) {
      const hit = text.indexOf('*/', closerScanned);
      if (hit < 0 || hit + 2 > limit) {
        closerScanned = limit;
        break;
      }
      closers.push(hit);
      closerScanned = hit + 2;
    }
    return closers.length > 0 && closers[closers.length - 1] >= search;
  };

  const findCloserIdx = (search: number, hintIdx: number): number => {
    if (!ensureCloser(search)) return -1;
    if (hintIdx >= 0 && hintIdx < closers.length && (hintIdx === 0 || closers[hintIdx - 1] < search)) {
      let idx = hintIdx;
      while (idx < closers.length && closers[idx] < search) idx++;
      return idx < closers.length ? idx : -1;
    }
    let lo = 0;
    let hi = closers.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (closers[mid] < search) lo = mid + 1;
      else hi = mid;
    }
    return lo < closers.length ? lo : -1;
  };

  const skip = (from: number, monotonic = false): number => {
    const cachedStart = memo?.get(from);
    if (cachedStart !== undefined) return cachedStart;
    let p = from;
    let idx = -1;
    let trail: number[] | undefined;
    for (;;) {
      while (p < limit && isStepSpaceCode(text.charCodeAt(p))) p++;
      const cached = memo?.get(p);
      if (cached !== undefined) {
        p = cached;
        break;
      }
      if (p + 1 >= limit || text.charCodeAt(p) !== 0x2f /* / */ || text.charCodeAt(p + 1) !== 0x2a /* * */) {
        break;
      }
      (trail ??= []).push(p);
      const hint = idx >= 0 ? idx + 1 : monotonic ? outerIdx : -1;
      const nextIdx = findCloserIdx(p + 2, hint);
      if (nextIdx < 0) {
        p = -1;
        break;
      }
      if (idx < 0 && monotonic) outerIdx = nextIdx;
      idx = nextIdx;
      p = closers[idx] + 2;
      const cachedAfter = memo?.get(p);
      if (cachedAfter !== undefined) {
        p = cachedAfter;
        break;
      }
      trail.push(p);
    }
    if (trail !== undefined) {
      memo ??= new Map();
      for (const node of trail) memo.set(node, p);
    }
    return p;
  };

  return { skip };
}

function literalClosedCleanlyWith(text: string, end: number, trivia: TriviaSkipper): -1 | 0 | 1 {
  const after = text.charCodeAt(end);
  if (after === 0x2c || after === 0x29) return 1;
  let wrap = end;
  while (wrap < text.length && (text.charCodeAt(wrap) === 0x0a || text.charCodeAt(wrap) === 0x0d)) wrap++;
  if (wrap > end && text.charCodeAt(wrap) === 0x27) return 1;
  const next = trivia.skip(end);
  if (next < 0) return -1;
  const code = text.charCodeAt(next);
  return code === 0x2c || code === 0x29 ? 1 : 0;
}

/** Express id if `q` starts a record head (`#digits = (` or `#digits = TYPE (`), else undefined. */
function resyncRecordHeadIdWith(text: string, q: number, trivia: TriviaSkipper): number | undefined {
  if (text.charCodeAt(q) !== 0x23 /* # */) return undefined;
  let d = q + 1;
  while (d < text.length && isDigitCode(text.charCodeAt(d))) d++;
  if (d === q + 1) return undefined;
  const eq = trivia.skip(d);
  if (eq < 0 || text.charCodeAt(eq) !== 0x3d /* = */) return undefined;
  const afterEq = trivia.skip(eq + 1);
  if (afterEq < 0) return undefined;
  const id = Number(text.slice(q + 1, d));
  if (text.charCodeAt(afterEq) === 0x28 /* ( */) return id;
  if (!isTypeLeadCode(text.charCodeAt(afterEq))) return undefined;
  const open = trivia.skip(scanTypeTokenEnd(text, afterEq + 1));
  return open >= 0 && text.charCodeAt(open) === 0x28 /* ( */ ? id : undefined;
}

export function maxReservedIdFrom(text: string, from: number, lastCloser: number): number {
  let maxId = 0;
  const trivia = createTriviaSkipper(text, from, text.length, lastCloser);
  const checkedHeads = new Set<number>();
  const reserveAfterTrivia = (offset: number): void => {
    const q = trivia.skip(offset, true);
    if (q < 0 || checkedHeads.has(q)) return;
    checkedHeads.add(q);
    const id = resyncRecordHeadIdWith(text, q, trivia);
    if (id !== undefined && isValidExpressId(id) && id > maxId) maxId = id;
  };

  reserveAfterTrivia(from);
  let p = from;
  let afterDelim = false;
  while (p < text.length) {
    const c = text.charCodeAt(p);
    if (c === 0x0d || c === 0x0a) {
      while (p < text.length && isStepSpaceCode(text.charCodeAt(p))) p++;
      reserveAfterTrivia(p);
      afterDelim = false;
    } else if (isStepSpaceCode(c)) {
      p++;
    } else if (c === 0x2f /* / */ && text.charCodeAt(p + 1) === 0x2a /* * */) {
      const next = trivia.skip(p, true);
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
        if (end >= 0 && literalClosedCleanlyWith(text, end, trivia) === 1) {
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

function matchesResyncHeadWith(
  text: string,
  q: number,
  trivia: TriviaSkipper,
  failedHeads: Set<number>,
): boolean {
  if (failedHeads.has(q)) return false;
  const c = text.charCodeAt(q);
  if (c === 0x23 /* # */) {
    if (resyncRecordHeadIdWith(text, q, trivia) !== undefined) return true;
    failedHeads.add(q);
    return false;
  }
  if ((c === 0x45 || c === 0x65) && text.slice(q, q + 6).toUpperCase() === 'ENDSEC') {
    const semi = trivia.skip(q + 6);
    if (semi >= 0 && text.charCodeAt(semi) === 0x3b /* ; */) return true;
  }
  failedHeads.add(q);
  return false;
}

function resyncHeadAfterTriviaWith(
  text: string,
  from: number,
  trivia: TriviaSkipper,
  failedHeads: Set<number>,
  monotonic = false,
): number {
  const q = trivia.skip(from, monotonic);
  return q >= 0 && matchesResyncHeadWith(text, q, trivia, failedHeads) ? q : -1;
}

/** Recover the next declaration or ENDSEC boundary after an undoubled apostrophe. */
export function resyncStatement(text: string, from: number, lastCloser: number): { end: number; next: number } {
  const trivia = createTriviaSkipper(text, from, text.length, lastCloser);
  const failedHeads = new Set<number>();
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
      while (p < text.length && isStepSpaceCode(text.charCodeAt(p))) p++;
      const head = resyncHeadAfterTriviaWith(text, p, trivia, failedHeads, true);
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