/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared trivia-skipping and resync helpers for `export-schedule-step-scan.ts`:
 * skips STEP trivia with a memoized comment-closer cache, validates u32 express
 * IDs, recovers declaration boundaries after undoubled apostrophes, and scans
 * remaining express IDs after an early stop.
 */

import { stepStringLiteralEnd } from '@ifc-lite/encoding';
import {
  isDigitCode,
  isStepSpaceCode,
  scanRecordHeadEnd,
} from './export-schedule-step-tokens.js';

export const MAX_EXPRESS_ID = 0xffffffff;

export const isValidExpressId = (id: number): boolean =>
  Number.isInteger(id) && id >= 0 && id <= MAX_EXPRESS_ID;

export interface TriviaSkipper {
  skip: (from: number, monotonic?: boolean) => number;
}

/**
 * Memoized STEP trivia skipper with a monotonic comment-closer cache over
 * `text[start..limit)`. Returns `-1` when an unclosed block comment is hit.
 */
export function createTriviaSkipper(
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

/** Offset after any run of CR/LF characters starting at `from`. */
function skipLineBreaks(text: string, from: number): number {
  let p = from;
  while (p < text.length && (text.charCodeAt(p) === 0x0a || text.charCodeAt(p) === 0x0d)) p++;
  return p;
}

export function literalClosedCleanlyWith(text: string, end: number, trivia: TriviaSkipper): -1 | 0 | 1 {
  const after = text.charCodeAt(end);
  if (after === 0x2c || after === 0x29) return 1;
  const wrap = skipLineBreaks(text, end);
  if (wrap > end && text.charCodeAt(wrap) === 0x27) return 1;
  const next = trivia.skip(end);
  if (next < 0) return -1;
  const code = text.charCodeAt(next);
  return code === 0x2c || code === 0x29 ? 1 : 0;
}

export interface ResyncHeadCache {
  /** Offsets already known not to start a valid resync target (`#digits = ...` or `ENDSEC;`). */
  failedHeads: Set<number>;
  /** `=` offsets already known not to lead into `(` or `<record-head-token> (`. */
  failedEq: Set<number>;
  /** Post-`=` non-trivia offsets already known not to start `<record-head-token> (`; separate from `failedHeads` so `ENDSEC;` remains matchable. */
  failedAfterEq: Set<number>;
}

export function createResyncHeadCache(): ResyncHeadCache {
  return {
    failedHeads: new Set<number>(),
    failedEq: new Set<number>(),
    failedAfterEq: new Set<number>(),
  };
}

/** Express id if `q` starts a record head (`#digits = (` or `#digits = TYPE (`), else undefined. */
function resyncRecordHeadIdWith(
  text: string,
  q: number,
  trivia: TriviaSkipper,
  cache: Pick<ResyncHeadCache, 'failedEq' | 'failedAfterEq'>,
): number | undefined {
  if (text.charCodeAt(q) !== 0x23 /* # */) return undefined;
  let d = q + 1;
  while (d < text.length && isDigitCode(text.charCodeAt(d))) d++;
  if (d === q + 1) return undefined;
  const eq = trivia.skip(d);
  if (eq < 0 || text.charCodeAt(eq) !== 0x3d /* = */ || cache.failedEq.has(eq)) return undefined;
  const afterEq = trivia.skip(eq + 1);
  const id = Number(text.slice(q + 1, d));
  if (afterEq >= 0) {
    if (text.charCodeAt(afterEq) === 0x28 /* ( */) return id;
    if (!cache.failedAfterEq.has(afterEq)) {
      const headEnd = scanRecordHeadEnd(text, afterEq);
      const open = headEnd >= 0 ? trivia.skip(headEnd) : -1;
      if (open >= 0 && text.charCodeAt(open) === 0x28 /* ( */) return id;
      cache.failedAfterEq.add(afterEq);
    }
  }
  cache.failedEq.add(eq);
  return undefined;
}

export function maxReservedIdFrom(text: string, from: number, trivia: TriviaSkipper): number {
  let maxId = 0;
  const checkedHeads = new Set<number>();
  const headCache = { failedEq: new Set<number>(), failedAfterEq: new Set<number>() };
  const reserveAfterTrivia = (offset: number): void => {
    const q = trivia.skip(offset, true);
    if (q < 0 || checkedHeads.has(q)) return;
    checkedHeads.add(q);
    const id = resyncRecordHeadIdWith(text, q, trivia, headCache);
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
          const wrap = skipLineBreaks(text, end);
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

function matchesResyncHeadWith(
  text: string,
  q: number,
  trivia: TriviaSkipper,
  cache: ResyncHeadCache,
): boolean {
  if (cache.failedHeads.has(q)) return false;
  const c = text.charCodeAt(q);
  if (c === 0x23 /* # */) {
    if (resyncRecordHeadIdWith(text, q, trivia, cache) !== undefined) return true;
    cache.failedHeads.add(q);
    return false;
  }
  if ((c === 0x45 || c === 0x65) && text.slice(q, q + 6).toUpperCase() === 'ENDSEC') {
    const semi = trivia.skip(q + 6);
    if (semi >= 0 && text.charCodeAt(semi) === 0x3b /* ; */) return true;
  }
  cache.failedHeads.add(q);
  return false;
}

function resyncHeadAfterTriviaWith(
  text: string,
  from: number,
  trivia: TriviaSkipper,
  cache: ResyncHeadCache,
  monotonic = false,
): number {
  const q = trivia.skip(from, monotonic);
  return q >= 0 && matchesResyncHeadWith(text, q, trivia, cache) ? q : -1;
}

/** Recover the next declaration or ENDSEC boundary after an undoubled apostrophe. */
export function resyncStatement(
  text: string,
  from: number,
  trivia: TriviaSkipper,
  cache: ResyncHeadCache,
): { end: number; next: number } {
  let delimTargetSource: Map<number, number> | undefined;
  let p = from;
  let windowStart = from;
  while (p < text.length) {
    const c = text.charCodeAt(p);
    if (c === 0x27 /* ' */ && (delimTargetSource?.get(p) ?? -1) >= windowStart) {
      const end = stepStringLiteralEnd(text, p);
      if (end >= 0 && literalClosedCleanlyWith(text, end, trivia) === 1) {
        p = end;
        windowStart = end;
        continue;
      }
    }
    if (c === 0x0d || c === 0x0a) {
      const lineEnd = p;
      while (p < text.length && isStepSpaceCode(text.charCodeAt(p))) p++;
      const head = resyncHeadAfterTriviaWith(text, p, trivia, cache, true);
      if (head >= 0) return { end: lineEnd, next: head };
    } else if (c === 0x3b /* ; */) {
      const afterSemi = p + 1;
      const head = resyncHeadAfterTriviaWith(text, afterSemi, trivia, cache, true);
      if (head >= 0) return { end: afterSemi, next: head };
      p = afterSemi;
    } else if (c === 0x2c /* , */ || c === 0x28 /* ( */) {
      const target = trivia.skip(p + 1, true);
      if (target >= 0 && text.charCodeAt(target) === 0x27 /* ' */) {
        (delimTargetSource ??= new Map()).set(target, p);
      }
      p++;
    } else {
      p++;
    }
  }
  return { end: text.length, next: text.length };
}