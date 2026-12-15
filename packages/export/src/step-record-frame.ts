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
import { hasEmbeddedRecordBoundary, literalClosedCleanly } from './step-record-boundary.js';

export { literalClosedCleanly };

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

/**
 * The `(` that opens a record's argument list: the first `(` outside a
 * comment, or -1 (#13707). A head holds no string literal, so only a comment
 * can hide a `(` before the real one. That is how core's `StepRecord::parse`
 * finds it; unlike that reader, this one does not refuse a complex instance.
 * Native `indexOf` scans measured faster than a character loop; the `/`
 * search stays inside the head, so a long record is not read to its end.
 */
export function stepArgumentListOpen(text: string): number {
  let from = 0;
  for (;;) {
    const open = text.indexOf('(', from);
    if (open === -1 || text.lastIndexOf('/', open) < from) return open;
    const slash = text.indexOf('/', from);
    const next = skipStepTrivia(text, slash);
    if (next === -1) return -1;
    from = next === slash ? slash + 1 : next;
  }
}

/**
 * {@link stepArgumentListOpen} over one record's bytes, without decoding them
 * (a record view may sit on a SharedArrayBuffer, which a browser's
 * `TextDecoder` refuses). A comment ends at its first closing star-slash, as in
 * `skipStepTrivia`.
 */
export function stepArgumentListOpenInBytes(record: Uint8Array): number {
  const n = record.length;
  for (let i = 0; i < n; i++) {
    if (record[i] === 0x28 /* ( */) return i;
    if (record[i] === 0x2f /* / */ && record[i + 1] === 0x2a /* * */) {
      i += 2;
      while (i + 1 < n && !(record[i] === 0x2a && record[i + 1] === 0x2f)) i++;
      if (i + 1 >= n) return -1; // unterminated: no argument list to find
      i++; // the closing `/`; the loop steps past it
    }
  }
  return -1;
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
