/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { countNewlines, isPageQuoteOperand, isSpaceByte, opensComment, skipComment, skipLexical, skipTrivia, type Skip } from './step-lexing.js';
import { declarationAt, QUOTE_STRAY, stringParameterEnd } from './step-record-boundary.js';

const QUOTE = 0x27; // '\''
const SEMICOLON = 0x3B; // ';'
const LPAREN = 0x28; // '('
const LF = 0x0A;
const CR = 0x0D;

export interface HeaderSkip extends Skip {
  /** Set for a header string that never closed: `next` is the line break or the `;` it ends at. */
  unclosed?: true;
}

/** What one scan knows about the HEADER it walks. */
export interface HeaderScan {
  /** Set by the scan where the header ends, at the first `#id=`. */
  over: boolean;
  /** A quote before this offset was read as text of a string, and is text. */
  textTo: number;
  /** Past the comments behind the quote at `textTo`: a string from there goes on here. */
  goOn: number;
}

export const headerScan = (): HeaderScan => ({ over: false, textTo: 0, goOn: 0 });

/**
 * Skip a string or a comment outside a record; the caller has tested
 * `opensLiteralOrComment`. HEADER records carry no `#`, so a scan for records
 * walks them byte by byte, up to the first `#id=`.
 *
 * In `FILE_NAME('Bob's.ifc')` the second quote is an apostrophe that is not
 * doubled. Skipping only to it left the scan's idea of "inside a string"
 * inverted for the rest of the file, which dropped records with nothing
 * reported. So a header string closes only as a parameter does (#7541), and
 * any other quote is text of it.
 *
 * Read on like that, a string can run into DATA. It ends at the line `ENDSEC;`
 * with `DATA` after it, and, once a quote in it proved to be text, also at
 * these:
 * - `;ENDSEC;DATA` within a line, at its first `;`, also with a comment in it.
 *   The quote is then often a closing one, as an edition 3 anchor
 *   (`<name>='text';`) is no parameter.
 * - A line that begins with `#id=`, at the first line break behind the last
 *   quote, so that a comment around that line is one.
 *
 * Nothing is dropped, so nothing is reported.
 *
 * `UnboundedStreamScanner` reads a header string the same way (`section.rs`).
 * The scan worker holds a copy as `skipHeaderQuoteAt` (scan-worker-lexing.ts).
 */
export function skipOutsideRecord(buf: Uint8Array, pos: number, len: number, header: HeaderScan): HeaderSkip {
  if (header.over || buf[pos] !== QUOTE) return skipLexical(buf, pos, len);
  if (pos < header.textTo) return { next: pos + 1, lines: 0, stop: false };
  const to = (next: number): Skip => ({ next, lines: countNewlines(buf, pos, next), stop: false });
  let stray = -1; // the last quote in it that proved to be text
  let broken = -1; // the first line break behind its last quote
  let ending = -1; // where it ends if it does not close
  let p = pos === header.textTo && header.goOn > pos ? header.goOn : pos + 1;
  let goOn = 0;
  while (p < len && (stray < 0 || ending < 0)) {
    const b = buf[p];
    if (b === QUOTE) {
      broken = -1;
      if (isPageQuoteOperand(buf, p)) { p++; continue; }
      if (buf[p + 1] === QUOTE) { p += 2; continue; }
      if (stringParameterEnd(buf, p, len) !== QUOTE_STRAY) return to(p + 1);
      stray = p;
      p = goOn = pastComments(buf, p + 1, len);
      continue;
    }
    if (b === SEMICOLON && ending < 0 && dataFollows(buf, p + 1, len)) ending = p;
    if (b !== LF && b !== CR) { p++; continue; }
    const lineBreak = p;
    if (broken < 0) broken = p;
    while (p < len && isSpaceByte(buf[p])) p++;
    for (;;) {
      if (ending < 0 && declarationAt(buf, p, len)) ending = broken;
      let end = pastWord(buf, p, 'ENDSEC');
      if (end < 0) break;
      p = skipTrivia(buf, end, len).next;
      if (buf[p] !== SEMICOLON) break;
      p = skipTrivia(buf, p + 1, len).next;
      end = pastWord(buf, p, 'DATA');
      if (end < 0) continue;
      p = skipTrivia(buf, end, len).next;
      if (buf[p] === SEMICOLON || buf[p] === LPAREN) return { ...to(lineBreak), unclosed: true };
    }
  }
  if (ending < 0) return { ...to(len), stop: true };
  header.textTo = stray < 0 ? len : stray;
  header.goOn = goOn;
  return { ...to(ending), unclosed: true };
}

/**
 * Whether `ENDSEC;DATA` stands at `from`, with white space and comments between
 * its parts. A comment with a quote or a `;` in it is not passed.
 */
function dataFollows(buf: Uint8Array, from: number, len: number): boolean {
  const pastSpace = (p: number): number => {
    for (;;) {
      while (p < len && isSpaceByte(buf[p])) p++;
      if (!opensComment(buf, p, len)) return p;
      let q = p + 2;
      while (q < len && buf[q] !== QUOTE && buf[q] !== SEMICOLON && !(buf[q] === 0x2A && buf[q + 1] === 0x2F)) q++;
      if (buf[q] !== 0x2A) return p;
      p = q + 2;
    }
  };
  let p = pastWord(buf, pastSpace(from), 'ENDSEC');
  if (p < 0 || buf[p = pastSpace(p)] !== SEMICOLON) return false;
  p = pastWord(buf, pastSpace(p + 1), 'DATA');
  return p >= 0 && (buf[p = pastSpace(p)] === SEMICOLON || buf[p] === LPAREN);
}

/** Past the comments that directly follow `from`, or `from`. */
function pastComments(buf: Uint8Array, from: number, len: number): number {
  for (let p = from; ;) {
    while (p < len && isSpaceByte(buf[p])) p++;
    const end = opensComment(buf, p, len) ? skipComment(buf, p, len) : -1;
    if (end < 0) return from;
    from = p = end;
  }
}

/** Past the upper-case `word` when it stands at `p` in either case, or -1. */
function pastWord(buf: Uint8Array, p: number, word: string): number {
  for (let k = 0; k < word.length; k++) if ((buf[p + k] & 0xDF) !== word.charCodeAt(k)) return -1;
  return p + word.length;
}
