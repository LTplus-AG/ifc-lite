/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Where a `#id=TYPE(args);` record's parts sit in its text: the one reader
 * every STEP writer in this package frames a record with before it edits one
 * (#7682, EXPORT-STEP-1).
 *
 * ISO 10303-21 allows trivia (whitespace, including vertical tab and form
 * feed, and `/* ... *​/` comments) wherever whitespace may go, so
 * `#5=IFCWALL(...) ;` and `#5=IFCWALL(...) /* c *​/;` are records like any
 * other. The writers used to find the frame each their own way, and the ones
 * that looked for a literal `');'` read those records as no record at all:
 * every named, positional and retype edit on them was dropped and nothing
 * reported it.
 *
 * This is the matched half of `rust/export/src/step_record_frame.rs`; the two
 * are changed together and pinned by the shared parity vectors in
 * `rust/export/tests/fixtures/step_record_frame_vectors.json`. Trivia follows
 * core's `skip_step_trivia` / `is_step_space` (`skipStepTrivia` in
 * `./step-slot-grammar.ts`): ASCII whitespace only, and an
 * unterminated comment ends the scan with nothing found.
 *
 * A forward scan finds the frame; a malformed string falls back to a backward
 * anchor (see `backwardFrame`).
 */
import { stepStringLiteralEnd } from '@ifc-lite/encoding';
import { isStepSpaceCode, skipStepTrivia } from './step-slot-grammar.js';

/** `#id=TYPE(`: everything a record's head says, as string offsets. */
export interface StepRecordHead {
  /** The `=` after the instance name. */
  readonly eq: number;
  /** The type keyword, `typeStart..typeEnd`. */
  readonly typeStart: number;
  readonly typeEnd: number;
  /** The `(` that opens the argument list. */
  readonly open: number;
}

/** A whole record: its head, the `)` closing the argument list, and the `;` (or text length if allowed to be missing). */
export interface StepRecordFrame {
  readonly head: StepRecordHead;
  readonly close: number;
  readonly semi: number;
}

/**
 * `#digits TRIVIA =`: the line declares an entity instance, whatever follows
 * the `=`. Trivia, comments included, sits before the `=` as core's scanner
 * reads it: `#48/* c *​/=(IFCA(..)IFCB(..));` is a record. A scanner indexes records {@link stepRecordHead} does not read (a
 * complex instance `#N=(IFCA(..)IFCB(..));`, a non-ASCII character after the
 * `=` or before the `(`), so a line that opens like this and has no frame is an
 * UNREADABLE record, never "no record": an edit queued for it is reported, not
 * passed over (#7682 review).
 */
export function opensStepRecord(text: string): boolean {
  return recordEq(text) !== -1;
}

/** The `=` of a `#digits TRIVIA =` opening at `from`, or -1. */
function recordEq(text: string, from = 0): number {
  let i = skipStepTrivia(text, from);
  if (i === -1 || text[i] !== '#') return -1;
  i++;
  const digits = i;
  while (i < text.length && text[i] >= '0' && text[i] <= '9') i++;
  if (i === digits) return -1;
  const eq = skipStepTrivia(text, i);
  return eq !== -1 && text[eq] === '=' ? eq : -1;
}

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
 * Whether `text[start..close]` contains `;` + trivia + `#digits` + trivia + `=` +
 * trivia + record head (`TYPE (` or complex `(`). Clean literals and comments
 * are skipped only until the first unclosed comment, unclean literal, or
 * apostrophe not following `,` or `(` (modulo trivia, or a wrapped literal
 * continuation); from that point onward the scan switches to raw and treats
 * every boundary as real.
 */
function hasEmbeddedRecordBoundary(text: string, start: number, close: number): boolean {
  let cacheFrom = close;
  let cacheCloser = -1;

  const skipCommentToClose = (from: number): number => {
    const search = from + 2;
    let end: number;
    if (search >= cacheFrom && (cacheCloser === -1 || search <= cacheCloser)) {
      end = cacheCloser;
    } else {
      const hit = text.indexOf('*/', search);
      end = hit !== -1 && hit + 2 <= close ? hit : -1;
      cacheFrom = search;
      cacheCloser = end;
    }
    return end === -1 ? -1 : end + 2;
  };

  const skipTriviaToClose = (from: number): number => {
    let p = from;
    for (;;) {
      while (p < close && isStepSpaceCode(text.charCodeAt(p))) p++;
      if (p + 1 >= close || text.charCodeAt(p) !== 0x2f /* / */ || text.charCodeAt(p + 1) !== 0x2a /* * */) {
        return p;
      }
      const next = skipCommentToClose(p);
      if (next === -1) return -1;
      p = next;
    }
  };

  const hasRecordBoundaryAt = (from: number): boolean => {
    let p = skipTriviaToClose(from);
    if (p === -1 || p >= close || text.charCodeAt(p) !== 0x23 /* # */) return false;
    p++;
    const digits = p;
    while (p < close && isDigitCode(text.charCodeAt(p))) p++;
    if (p === digits) return false;
    const eq = skipTriviaToClose(p);
    if (eq === -1 || eq >= close || text.charCodeAt(eq) !== 0x3d /* = */) return false;
    const afterEq = skipTriviaToClose(eq + 1);
    if (afterEq === -1 || afterEq >= close) return false;
    const lead = text.charCodeAt(afterEq);
    if (lead === 0x28 /* ( */) return true;
    if (!isTypeLeadCode(lead)) return false;
    let kw = afterEq + 1;
    while (
      kw < close
      && isTypeTokenCode(text.charCodeAt(kw))
      && !(text.charCodeAt(kw) === 0x2f && kw + 1 < close && text.charCodeAt(kw + 1) === 0x2a)
    ) kw++;
    const open = skipTriviaToClose(kw);
    return open !== -1 && open < close && text.charCodeAt(open) === 0x28 /* ( */;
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

function isKeywordChar(c: string | undefined): boolean {
  return c !== undefined && /[A-Za-z0-9_]/.test(c);
}

function keywordRange(text: string): Omit<StepRecordHead, 'open'> | null {
  const eq = recordEq(text);
  if (eq === -1) return null;
  const typeStart = skipStepTrivia(text, eq + 1);
  if (typeStart === -1) return null;
  let typeEnd = typeStart;
  while (isKeywordChar(text[typeEnd])) typeEnd++;
  if (typeEnd === typeStart) return null;
  return { eq, typeStart, typeEnd };
}

/** Identify a retained operation even if junk before the opening parenthesis makes its slots unreadable. */
export function stepRecordKeyword(text: string): string | null {
  const range = keywordRange(text);
  return range === null ? null : text.slice(range.typeStart, range.typeEnd).toUpperCase();
}

/**
 * The record's head, or null when `text` does not open as
 * `#digits = KEYWORD (`, trivia allowed around the `=` and before the `(`.
 */
export function stepRecordHead(text: string): StepRecordHead | null {
  const range = keywordRange(text);
  if (range === null) return null;
  const { eq, typeStart, typeEnd } = range;
  const open = skipStepTrivia(text, typeEnd);
  if (open === -1 || text[open] !== '(') return null;
  return { eq, typeStart, typeEnd, open };
}

/** The entity id of a record head (`#digits TRIVIA = KEYWORD (`), or null when `text` does not open as one. */
export function stepRecordId(text: string): number | null {
  const head = stepRecordHead(text);
  if (head === null) return null;
  const start = skipStepTrivia(text, 0) + 1;
  let end = start;
  while (end < head.eq && text[end] >= '0' && text[end] <= '9') end++;
  return Number(text.slice(start, end));
}

/** The upper-cased type keyword of a record head (`#digits TRIVIA = KEYWORD (`), or null when `text` does not open as one. */
export function stepRecordType(text: string): string | null {
  const head = stepRecordHead(text);
  return head === null ? null : text.slice(head.typeStart, head.typeEnd).toUpperCase();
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

/** Which comment opener a backward trivia walk pairs with a closer. */
type Opener = 'nearest' | 'first';

/** Where a trailing comment ending just before `end` (with `*​/`) starts. */
function commentStart(text: string, end: number, opener: Opener): number {
  if (end < 2) return -1;
  if (opener === 'nearest') return text.lastIndexOf('/*', end - 2);
  const prev = text.lastIndexOf('*/', end - 2);
  const floor = prev === -1 ? 0 : prev + 2;
  const hit = text.indexOf('/*', floor);
  return hit !== -1 && hit + 2 <= end ? hit : -1;
}

/** Walk back over trivia ending just before `k`. */
function triviaBack(text: string, k: number, opener: Opener): number {
  for (;;) {
    while (k > 0 && isStepSpaceCode(text.charCodeAt(k - 1))) k--;
    if (k < 4 || text[k - 2] !== '*' || text[k - 1] !== '/') return k;
    const start = commentStart(text, k - 2, opener);
    if (start === -1) return k;
    k = start;
  }
}

function frameBack(text: string, head: StepRecordHead, opener: Opener, allowMissingSemicolon: boolean): StepRecordFrame | null {
  let semi = triviaBack(text, text.length, opener) - 1;
  if (semi < 0 || text[semi] !== ';') {
    if (!allowMissingSemicolon) return null;
    semi = text.length;
  }
  const close = triviaBack(text, semi, opener) - 1;
  if (close <= head.open || text[close] !== ')') return null;
  const verified = skipStepTrivia(text, close + 1) === semi
    && (semi === text.length || skipStepTrivia(text, semi + 1) === text.length);
  if (!verified || hasEmbeddedRecordBoundary(text, head.open + 1, close)) return null;
  return { head, close, semi };
}

/**
 * The frame anchored from the end of `text`, for a string literal that cannot
 * be paired cleanly at a parameter boundary (an undoubled apostrophe) and
 * defeats the forward scan: malformed strings containing `;` keep their frame
 * for diagnostics and member-id readers (#7682, #13370). Checked against
 * `skipStepTrivia`.
 */
function backwardFrame(text: string, head: StepRecordHead, allowMissingSemicolon: boolean): StepRecordFrame | null {
  return frameBack(text, head, 'nearest', allowMissingSemicolon)
    ?? frameBack(text, head, 'first', allowMissingSemicolon);
}

/** Find a closing parenthesis followed only by trivia, the terminator and trivia. */
export function stepRecordFrame(text: string, { allowMissingSemicolon = false } = {}): StepRecordFrame | null {
  const head = stepRecordHead(text);
  if (head === null) return null;
  let i = head.open + 1;
  while (i < text.length) {
    const c = text.charCodeAt(i);
    if (c === 0x27 /* ' */) {
      // Leave malformed apostrophes to the slot reader for diagnostics (#7682).
      const end = stepStringLiteralEnd(text, i);
      if (end < 0) return backwardFrame(text, head, allowMissingSemicolon);
      const closed = literalClosedCleanly(text, end);
      if (closed < 0) return null;
      if (closed === 0) return backwardFrame(text, head, allowMissingSemicolon);
      i = end;
    } else if (c === 0x2f /* / */ && text.charCodeAt(i + 1) === 0x2a /* * */) {
      i = skipStepTrivia(text, i);
      if (i < 0) return null;
    } else if (c === 0x29 /* ) */) {
      const close = i;
      const semi = skipStepTrivia(text, i + 1);
      if (semi < 0) return null;
      if (semi === text.length) return allowMissingSemicolon ? { head, close, semi } : null;
      if (text[semi] === ';') {
        return skipStepTrivia(text, semi + 1) === text.length ? { head, close, semi } : null;
      }
      i = semi;
    } else if (c === 0x3b /* ; */) {
      return null;
    } else i++;
  }
  return null;
}

/** The text between the argument list's parentheses. */
export function frameArgs(text: string, frame: StepRecordFrame): string {
  return text.slice(frame.head.open + 1, frame.close);
}

/** `text` with its argument list replaced, every other character kept. */
export function withFrameArgs(text: string, frame: StepRecordFrame, args: string): string {
  return `${text.slice(0, frame.head.open + 1)}${args}${text.slice(frame.close)}`;
}
