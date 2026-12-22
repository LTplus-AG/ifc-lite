/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Byte lexing for the unbounded STEP reader: where a string, a record and the
 * HEADER end. `UnboundedStreamScanner` indexes the records this reads, so both
 * judge a quote alike: a string is a parameter, and a quote with anything but
 * `,` or `)` after it closes none. It is an apostrophe that is not doubled.
 * The Rust half is argued in rust/wasm-bindings/src/api/unbounded_scan/after_quote.rs.
 */

/** ASCII whitespace per ISO 10303-21. */
export function isStepSpaceCode(ch: number): boolean {
  return ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 11 || ch === 12;
}

/** Past the comment that opens at `pos`, or the end of the slice. */
function pastComment(bytes: Uint8Array, pos: number): number {
  const len = bytes.length;
  let i = pos + 2;
  while (i + 1 < len && !(bytes[i] === 42 && bytes[i + 1] === 47)) i++;
  return i + 1 < len ? i + 2 : len;
}

export function skipStepTriviaBytes(bytes: Uint8Array, pos: number): number {
  let i = pos;
  const len = bytes.length;
  while (i < len) {
    const ch = bytes[i]!;
    if (isStepSpaceCode(ch)) i++;
    else if (ch === 47 && i + 1 < len && bytes[i + 1] === 42) i = pastComment(bytes, i);
    else break;
  }
  return i;
}

// Copy at most three bytes so continuation state never pins a read window.
export function pageTail(bytes: Uint8Array, prior?: Uint8Array): Uint8Array {
  if (!prior || bytes.length >= 3) return Uint8Array.from(bytes.subarray(-3));
  return Uint8Array.of(...prior.subarray(bytes.length - 3), ...bytes);
}

// Byte equivalent of isStepPageQuoteOperand. PAGE consumes its operand before
// doubled-quote handling, so the last apostrophe in '5\S\'' closes the string.
export function isPageOperand(bytes: Uint8Array, pos: number, prior?: Uint8Array): boolean {
  if (pos < 3 && prior) {
    bytes = pageTail(bytes.subarray(0, pos), prior);
    pos = bytes.length;
  }
  return pos >= 3 && bytes[pos - 3] === 92 && bytes[pos - 2] === 83 && bytes[pos - 1] === 92;
}

/**
 * Whether the quote at `quote` closes a string: -1 when it does, else where the
 * text after it goes on, past any comments. A quote after line breaks only is
 * the second half of a `''` that a writer wrapped. A slice that ends first
 * leaves the string closed.
 */
export function strayQuoteEnd(bytes: Uint8Array, quote: number): number {
  let i = quote + 1;
  if (bytes[i] === 44 || bytes[i] === 41) return -1;
  while (bytes[i] === 10 || bytes[i] === 13) i++;
  if (i > quote + 1 && bytes[i] === 39) return -1;
  const next = skipStepTriviaBytes(bytes, quote + 1);
  if (next >= bytes.length || bytes[next] === 44 || bytes[next] === 41) return -1;
  // Back over the white space, so that a line break in it still begins a line.
  let end = next;
  while (end > quote + 1 && isStepSpaceCode(bytes[end - 1]!)) end--;
  return end;
}

export type RecordEnd =
  /** `at` is the `;`. */
  | { kind: 'end'; at: number }
  /** A quote in it closes no string. Its text goes on at `at`. */
  | { kind: 'stray'; at: number }
  /** The slice ends inside it. */
  | { kind: 'cut'; inQuote: boolean; inComment: boolean };

/** Where the record ends whose text goes on at `start`, outside strings and comments. */
export function findRecordEnd(bytes: Uint8Array, start: number): RecordEnd {
  let inQuote = false;
  let inComment = false;
  const len = bytes.length;
  for (let i = start; i < len; i++) {
    const ch = bytes[i]!;
    if (inComment) {
      if (ch === 42 && bytes[i + 1] === 47) { inComment = false; i++; }
      continue;
    }
    if (inQuote) {
      if (ch === 39 && !isPageOperand(bytes, i)) {
        if (bytes[i + 1] === 39) { i++; continue; }
        const at = strayQuoteEnd(bytes, i);
        if (at >= 0) return { kind: 'stray', at };
        inQuote = false;
      }
      continue;
    }
    if (ch === 47 && bytes[i + 1] === 42) { inComment = true; i++; continue; }
    if (ch === 39) { inQuote = true; continue; }
    if (ch === 59 /* ; */) return { kind: 'end', at: i };
  }
  return { kind: 'cut', inQuote, inComment };
}

/** The next `#id =` from `from` on that begins a line or follows a `;`, or the end. */
export function nextDeclaration(bytes: Uint8Array, from: number): number {
  const len = bytes.length;
  let atStart = false;
  for (let i = from; i < len; i++) {
    const ch = bytes[i]!;
    if (ch === 59 || ch === 10 || ch === 13) { atStart = true; continue; }
    if (atStart && ch === 35 /* # */) {
      let p = i + 1;
      while (bytes[p]! >= 48 && bytes[p]! <= 57) p++;
      const digits = p > i + 1;
      while (digits && (bytes[p] === 32 || bytes[p] === 9 || (bytes[p] === 47 && bytes[p + 1] === 42))) {
        p = bytes[p] === 47 ? skipStepTriviaBytes(bytes, p) : p + 1;
      }
      if (digits && bytes[p] === 61 /* = */) return i;
      i = p - 1;
    }
    if (ch !== 32 && ch !== 9) atStart = false;
  }
  return len;
}

/** Past the upper-case `word` when it stands at `pos` in either case, or -1. */
export function pastWord(bytes: Uint8Array, pos: number, word: string): number {
  for (let k = 0; k < word.length; k++) {
    if (((bytes[pos + k] ?? 0) & 0xdf) !== word.charCodeAt(k)) return -1;
  }
  return pos + word.length;
}

/**
 * Past white space, and past comments that hold no quote and no line break.
 * Any other may be text of the string that is being read.
 */
function pastLineComments(bytes: Uint8Array, pos: number): number {
  const len = bytes.length;
  for (let i = pos; ;) {
    while (i < len && isStepSpaceCode(bytes[i]!)) i++;
    if (bytes[i] !== 47 || bytes[i + 1] !== 42) return i;
    let end = i + 2;
    while (end < len && bytes[end] !== 39 && bytes[end] !== 10 && bytes[end] !== 13
      && !(bytes[end] === 42 && bytes[end + 1] === 47)) end++;
    if (bytes[end] !== 42) return i;
    i = end + 2;
  }
}

/** Whether the trivia from `from` up to `to` holds a line break outside its comments. */
function breaksLine(bytes: Uint8Array, from: number, to: number): boolean {
  for (let i = from; i < to; i = bytes[i] === 47 ? pastComment(bytes, i) : i + 1) {
    if (bytes[i] === 10 || bytes[i] === 13) return true;
  }
  return false;
}

/**
 * Past the `;` of the HEADER statement at `start`, or -1 when the slice ends
 * first. A string that does not close runs on, at most to the line `ENDSEC;`
 * with `DATA` after it. The statement then ends at that `DATA`.
 */
export function nextHeaderStatement(bytes: Uint8Array, start: number): number {
  const len = bytes.length;
  let depth = 0;
  let inQuote = false;
  for (let i = start; i < len;) {
    const ch = bytes[i]!;
    if (!inQuote) {
      if (ch === 59 /* ; */) return i + 1;
      if (ch === 47 && bytes[i + 1] === 42) { i = skipStepTriviaBytes(bytes, i); continue; }
      if (ch === 39) inQuote = true;
      else if (ch === 40) depth++;
      else if (ch === 41) depth--;
      i++;
      continue;
    }
    if (ch === 39 && !isPageOperand(bytes, i)) {
      if (bytes[i + 1] === 39) { i += 2; continue; }
      // Outside parentheses a string is no parameter: `<name>='text';`.
      const at = depth > 0 ? strayQuoteEnd(bytes, i) : -1;
      inQuote = at >= 0;
      const lineStart = inQuote && breaksLine(bytes, i + 1, at);
      i = inQuote ? at : i + 1;
      if (!lineStart) continue;
    } else {
      i++;
      if (ch !== 10 && ch !== 13) continue;
    }
    i = pastLineComments(bytes, i);
    for (let p = pastWord(bytes, i, 'ENDSEC'); p >= 0; p = pastWord(bytes, i, 'ENDSEC')) {
      i = skipStepTriviaBytes(bytes, p);
      if (bytes[i] !== 59) break;
      i = skipStepTriviaBytes(bytes, i + 1);
      const past = pastWord(bytes, i, 'DATA');
      if (past < 0) continue;
      const data = i;
      i = skipStepTriviaBytes(bytes, past);
      if (bytes[i] === 59 || bytes[i] === 40) return data;
    }
  }
  return -1;
}
