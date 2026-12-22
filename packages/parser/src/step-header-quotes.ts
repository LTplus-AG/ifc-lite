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
  /** Set for a header string that never closed: `next` is the line break it ends at. */
  unclosed?: true;
}

/**
 * Skip a string or a comment outside a record; the caller has tested
 * `opensLiteralOrComment`. HEADER records carry no `#`, so a scan for records
 * walks them byte by byte, `inHeader` up to the first `#id=`.
 *
 * In `FILE_NAME('Bob's.ifc')` the second quote is an apostrophe that is not
 * doubled. Skipping only to it left the scan's idea of "inside a string"
 * inverted for the rest of the file, which dropped records with nothing
 * reported. So a header string closes only as a parameter does (#7541), and
 * any other quote is text of it.
 *
 * Read on like that, a string can run into DATA. It ends at the line `ENDSEC;`
 * with `DATA` after it, and, once a quote in it proved to be text, before a line
 * that begins with `#id=`: at the first line break behind the last quote, so
 * that a comment around that line is one. Nothing is dropped, so nothing is
 * reported.
 *
 * `UnboundedStreamScanner` reads a header string the same way (`section.rs`).
 * The scan worker holds a copy as `skipHeaderQuoteAt` (scan-worker-lexing.ts).
 */
export function skipOutsideRecord(buf: Uint8Array, pos: number, len: number, inHeader: boolean): HeaderSkip {
  if (!inHeader || buf[pos] !== QUOTE) return skipLexical(buf, pos, len);
  const to = (next: number): Skip => ({ next, lines: countNewlines(buf, pos, next), stop: false });
  let stray = false; // a quote in it proved to be text
  let broken = -1; // the first line break behind its last quote
  let declared = -1; // that line break for the first line that begins with `#id=`
  let p = pos + 1;
  while (p < len) {
    if (stray && declared >= 0) return { ...to(declared), unclosed: true };
    const b = buf[p];
    if (b === QUOTE) {
      broken = -1;
      if (isPageQuoteOperand(buf, p)) { p++; continue; }
      if (buf[p + 1] === QUOTE) { p += 2; continue; }
      if (stringParameterEnd(buf, p, len) !== QUOTE_STRAY) return to(p + 1);
      stray = true;
      p = pastComments(buf, p + 1, len);
      continue;
    }
    if (b !== LF && b !== CR) { p++; continue; }
    const lineBreak = p;
    if (broken < 0) broken = p;
    while (p < len && isSpaceByte(buf[p])) p++;
    for (;;) {
      if (declared < 0 && declarationAt(buf, p, len)) declared = broken;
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
  if (declared >= 0) return { ...to(declared), unclosed: true };
  return { ...to(len), stop: true };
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
