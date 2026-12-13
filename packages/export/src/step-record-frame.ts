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
 * core's `skip_step_trivia` / `is_step_space` (`skipTrivia` / `isSpaceByte` in
 * `@ifc-lite/parser`'s `step-lexing.ts`): ASCII whitespace only, and an
 * unterminated comment ends the scan with nothing found.
 *
 * Scan forward so comment delimiters in strings and apparent openers inside
 * comments cannot obscure the real closing parenthesis (#13370).
 */
import { stepStringLiteralEnd } from '@ifc-lite/encoding';
import { skipStepTrivia } from './step-slot-grammar.js';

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
  let i = skipStepTrivia(text, 0);
  if (i === -1 || text[i] !== '#') return false;
  i++;
  const digits = i;
  while (i < text.length && text[i] >= '0' && text[i] <= '9') i++;
  if (i === digits) return false;
  const eq = skipStepTrivia(text, i);
  return eq !== -1 && text[eq] === '=';
}

function isKeywordChar(c: string | undefined): boolean {
  return c !== undefined && /[A-Za-z0-9_]/.test(c);
}

function keywordRange(text: string): Omit<StepRecordHead, 'open'> | null {
  let i = skipStepTrivia(text, 0);
  if (i === -1 || text[i] !== '#') return null;
  i++;
  const digits = i;
  while (i < text.length && text[i] >= '0' && text[i] <= '9') i++;
  if (i === digits) return null;
  const eq = skipStepTrivia(text, i);
  if (eq === -1 || text[eq] !== '=') return null;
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

/** Find a closing parenthesis followed only by trivia, the terminator and trivia. */
export function stepRecordFrame(text: string, { allowMissingSemicolon = false } = {}): StepRecordFrame | null {
  const head = stepRecordHead(text);
  if (head === null) return null;
  let i = head.open + 1;
  while (i < text.length) {
    if (text[i] === "'") {
      // Leave malformed apostrophes to the slot reader for diagnostics (#7682).
      const end = stepStringLiteralEnd(text, i);
      i = end < 0 ? i + 1 : end;
    } else if (text.startsWith('/*', i)) {
      i = skipStepTrivia(text, i);
      if (i < 0) return null;
    } else if (text[i] === ')') {
      const close = i;
      const semi = skipStepTrivia(text, i + 1);
      if (semi < 0) return null;
      if (semi === text.length) return allowMissingSemicolon ? { head, close, semi } : null;
      if (text[semi] === ';') return skipStepTrivia(text, semi + 1) === text.length ? { head, close, semi } : null;
      i = semi;
    } else if (text[i] === ';') {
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
