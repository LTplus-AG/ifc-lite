/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Linear-time embedded record-boundary scan for `step-record-frame.ts`,
 * matched half of `rust/export/src/step_record_boundary.rs`.
 */

import { stepStringLiteralEnd } from '@ifc-lite/encoding';
import { isStepSpaceCode, skipStepTrivia } from './step-slot-grammar.js';

const isDigitCode = (code: number): boolean => code >= 0x30 && code <= 0x39;

function isTypeLeadCode(code: number): boolean {
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)
    || code === 0x5f /* _ */ || code === 0x21 /* ! */ || code >= 0x80;
}

function isTypeTokenCode(code: number): boolean {
  return !isStepSpaceCode(code) && code !== 0x28 /* ( */ && code !== 0x29 /* ) */
    && code !== 0x27 /* ' */ && code !== 0x2c /* , */ && code !== 0x3b /* ; */
    && code !== 0x3d /* = */;
}

/**
 * Whether a string literal closing at `end` is followed by a parameter
 * separator (`,` or `)` after trivia) or a wrapped doubled-quote continuation
 * per ISO 10303-21 clause 5.6. Returns -1 when trivia hits an unterminated
 * comment (not a stray apostrophe).
 */
export function literalClosedCleanly(text: string, end: number): -1 | 0 | 1 {
  const after = text.charCodeAt(end);
  if (after === 0x2c || after === 0x29) return 1;
  let wrap = end;
  while (wrap < text.length && (text.charCodeAt(wrap) === 0x0a || text.charCodeAt(wrap) === 0x0d)) wrap++;
  if (wrap > end && text.charCodeAt(wrap) === 0x27) return 1;
  const next = skipStepTrivia(text, end);
  if (next < 0) return -1;
  const code = text.charCodeAt(next);
  return code === 0x2c || code === 0x29 ? 1 : 0;
}

/**
 * Whether `text[start..close]` contains `;` + trivia + `#digits` + trivia + `=` +
 * trivia + record head (`TYPE (` or complex `(`). Clean literals and comments
 * are skipped only until the first unclosed comment, unclean literal, or
 * apostrophe not following `,` or `(` (modulo trivia, or a wrapped literal
 * continuation); from that point onward the scan switches to raw and treats
 * every boundary as real.
 */
export function hasEmbeddedRecordBoundary(text: string, start: number, close: number): boolean {
  const closers: number[] = [];
  let closerScanned = start;
  let outerIdx = 0;
  let triviaMemo: Map<number, number> | undefined;
  let failedHeads: Set<number> | undefined;
  let failedEq: Set<number> | undefined;
  // Kept strictly separate from failedHeads so a #id=... head landed on after '=' stays matchable after ';'.
  let failedAfterEq: Set<number> | undefined;

  const ensureCloser = (search: number): boolean => {
    while (closerScanned < close && (closers.length === 0 || closers[closers.length - 1] < search)) {
      const hit = text.indexOf('*/', closerScanned);
      if (hit === -1 || hit + 2 > close) {
        closerScanned = close;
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

  const skipCommentToClose = (from: number): number => {
    const idx = findCloserIdx(from + 2, outerIdx);
    if (idx === -1) return -1;
    outerIdx = idx;
    return closers[idx] + 2;
  };

  const skipTriviaToClose = (from: number, monotonic = false): number => {
    const cachedStart = triviaMemo?.get(from);
    if (cachedStart !== undefined) return cachedStart;
    let p = from;
    let idx = -1;
    let trail: number[] | undefined;
    for (;;) {
      while (p < close && isStepSpaceCode(text.charCodeAt(p))) p++;
      const cached = triviaMemo?.get(p);
      if (cached !== undefined) {
        p = cached;
        break;
      }
      if (p + 1 >= close || text.charCodeAt(p) !== 0x2f /* / */ || text.charCodeAt(p + 1) !== 0x2a /* * */) {
        break;
      }
      (trail ??= []).push(p);
      const hint = idx >= 0 ? idx + 1 : monotonic ? outerIdx : -1;
      const nextIdx = findCloserIdx(p + 2, hint);
      if (nextIdx === -1) {
        p = -1;
        break;
      }
      if (idx < 0 && monotonic) outerIdx = nextIdx;
      idx = nextIdx;
      p = closers[idx] + 2;
      const cachedAfter = triviaMemo?.get(p);
      if (cachedAfter !== undefined) {
        p = cachedAfter;
        break;
      }
      trail.push(p);
    }
    if (trail !== undefined) {
      triviaMemo ??= new Map();
      for (const node of trail) triviaMemo.set(node, p);
    }
    return p;
  };

  const isHeadAt = (p0: number): boolean => {
    if (text.charCodeAt(p0) !== 0x23 /* # */) return false;
    let p = p0 + 1;
    const digits = p;
    while (p < close && isDigitCode(text.charCodeAt(p))) p++;
    if (p === digits) return false;
    const eq = skipTriviaToClose(p);
    if (eq === -1 || eq >= close || text.charCodeAt(eq) !== 0x3d /* = */ || failedEq?.has(eq)) return false;
    const afterEq = skipTriviaToClose(eq + 1);
    if (afterEq !== -1 && afterEq < close) {
      const lead = text.charCodeAt(afterEq);
      if (lead === 0x28 /* ( */) return true;
      if (!failedAfterEq?.has(afterEq)) {
        if (isTypeLeadCode(lead)) {
          let kw = afterEq + 1;
          while (
            kw < close
            && isTypeTokenCode(text.charCodeAt(kw))
            && !(text.charCodeAt(kw) === 0x2f && kw + 1 < close && text.charCodeAt(kw + 1) === 0x2a)
          ) kw++;
          const open = skipTriviaToClose(kw);
          if (open !== -1 && open < close && text.charCodeAt(open) === 0x28 /* ( */) return true;
        }
        (failedAfterEq ??= new Set()).add(afterEq);
      }
    }
    (failedEq ??= new Set()).add(eq);
    return false;
  };

  const hasRecordBoundaryAt = (from: number): boolean => {
    const p = skipTriviaToClose(from, true);
    if (p === -1 || p >= close || failedHeads?.has(p)) return false;
    if (isHeadAt(p)) return true;
    (failedHeads ??= new Set()).add(p);
    return false;
  };

  let i = start;
  let afterDelim = true;
  while (i < close) {
    const c = text.charCodeAt(i);
    if (isStepSpaceCode(c)) {
      i++;
    } else if (c === 0x2f /* / */ && i + 1 < close && text.charCodeAt(i + 1) === 0x2a /* * */) {
      const end = skipCommentToClose(i);
      if (end === -1) {
        i++;
        break;
      }
      i = end;
    } else if (c === 0x27 /* ' */) {
      if (afterDelim) {
        const end = stepStringLiteralEnd(text, i);
        if (end >= 0 && end <= close && literalClosedCleanly(text, end) === 1) {
          i = end;
          let wrap = end;
          while (wrap < close && (text.charCodeAt(wrap) === 0x0a || text.charCodeAt(wrap) === 0x0d)) wrap++;
          afterDelim = wrap > end && wrap < close && text.charCodeAt(wrap) === 0x27;
          continue;
        }
      }
      i++;
      break;
    } else if (c === 0x3b /* ; */) {
      if (hasRecordBoundaryAt(i + 1)) return true;
      afterDelim = false;
      i++;
    } else {
      afterDelim = c === 0x2c /* , */ || c === 0x28 /* ( */;
      i++;
    }
  }
  while (i < close) {
    if (text.charCodeAt(i) === 0x3b /* ; */ && hasRecordBoundaryAt(i + 1)) return true;
    i++;
  }
  return false;
}
