/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Where one STEP record ends, and whether a given `;` is its own (#4179).
 * Also where its argument list opens (`findArgumentListOpen`, #13685).
 *
 * The TypeScript half of the rule argued in `close_step_record` in
 * rust/core/src/parser/lexical.rs. Rust is the source of truth
 * per AGENTS.md; read the two rules, the general property they approximate,
 * and why a refusal recovers rather than stops, THERE, and change the halves
 * together. `StepTokenizer.scanEntitiesFast` (tokenizer.ts) calls into here;
 * `WORKER_CODE` (scan-worker-source.ts) hand-duplicates it because a Blob
 * worker cannot import at runtime.
 */

import { isKeywordByte, isKeywordLeadByte, opensComment, skipComment, skipGap, skipStringLiteral, skipTrivia } from './step-lexing.js';

const QUOTE = 0x27; // '\''
const LPAREN = 0x28; // '('
const RPAREN = 0x29; // ')'
const EQUALS = 0x3D; // '='
const COMMA = 0x2C; // ','
const SEMICOLON = 0x3B; // ';'
const HASH = 0x23; // '#'
const SLASH = 0x2F; // '/'
const LF = 0x0A;
const CR = 0x0D;

// What a quote that would close a string is (#7541). The rule, and why the
// resume below is not the record's own ')', are argued in
// rust/core/src/parser/record_strings.rs; change the halves together.
export const QUOTE_CLOSES = 1;
export const QUOTE_STRAY = 0; // an unescaped apostrophe: not ',' or ')' after it
const QUOTE_UNREADABLE = -1; // a comment after it never closes

// A string is a parameter, so after trivia its closing quote is followed by
// ',' or ')'. A quote after nothing but line breaks is a '' a writer wrapped
// (10303-21 clause 5.6): it closes here and the next quote reopens the string.
// Call after the PAGE operand (#7540) and doubled-quote tests.
export function stringParameterEnd(buf: Uint8Array, quote: number, len: number): number {
  const after = quote + 1;
  if (buf[after] === COMMA || buf[after] === RPAREN) return QUOTE_CLOSES;
  let wrap = after;
  while (wrap < len && (buf[wrap] === LF || buf[wrap] === CR)) wrap++;
  if (wrap > after && buf[wrap] === QUOTE) return QUOTE_CLOSES;
  const t = skipTrivia(buf, after, len);
  if (t.stop) return QUOTE_UNREADABLE;
  return buf[t.next] === COMMA || buf[t.next] === RPAREN ? QUOTE_CLOSES : QUOTE_STRAY;
}

// Whether '#<digits> [spaces] =' starts at q.
export function declarationAt(buf: Uint8Array, q: number, len: number): boolean {
  if (buf[q] !== HASH) return false;
  let d = q + 1;
  while (d < len && buf[d] >= 0x30 && buf[d] <= 0x39) d++;
  if (d === q + 1) return false;
  while (d < len && (buf[d] === 0x20 || buf[d] === 0x09)) d++;
  return buf[d] === EQUALS;
}

// The next '#<digits> =' after `from` that begins a line or follows a ';'
// (spaces and tabs before it, line breaks after the ';'), or `len`, and the
// LFs crossed. Forward only, so a file of refusals costs its length.
export function resyncAtRecordStart(
  buf: Uint8Array,
  from: number,
  len: number,
): { next: number; lines: number } {
  let p = from;
  let lines = 0;
  while (p < len) {
    const b = buf[p++];
    if (b === LF) lines++;
    else if (b !== CR && b !== SEMICOLON) continue;
    let q = p;
    while (q < len && (buf[q] === 0x20 || buf[q] === 0x09 || (b === SEMICOLON && (buf[q] === LF || buf[q] === CR)))) q++;
    if (declarationAt(buf, q, len)) {
      for (let i = p; i < q; i++) if (buf[i] === LF) lines++;
      return { next: q, lines };
    }
  }
  return { next: len, lines };
}


// Byte length of the record starting at `startOffset` whose argument list
// opens at `pos`: up to and including the ')' balancing that '('.
//
// A failure is CLASSIFIED, because the two kinds call for opposite answers
// from a scan that wants to recover (#4179). UNBALANCED_RECORD: every literal
// and comment closed, so bytes after this record are readable and a caller may
// resume there. UNREADABLE_RECORD: one never closed, so everything to end of
// input is inside it and nothing can be resumed.
//
// A string literal is jumped over by skipStringLiteral rather than counted, so
// the '(' in 'Storey (Level 1)' is text and not depth, and STEP's doubled-quote
// escape ('') stays inside the literal instead of closing it. Sharing that
// helper keeps the escape rule in one place: an open-coded `inString` flag here
// would be a second copy, free to drift from the one every other scanner uses.
//
// A comment is jumped over for the same reason, in the same order: the literal
// test comes first, so a '/*' inside a value is text; the comment is then taken
// whole, so a '(' or a quote inside it is text. Without that, the comment in
// `#1=IFCWALL('a', /* see IFCWALL( */ $);` opened a depth that never closed.
//
// The walk STOPS at the next top-level '=' and answers UNBALANCED_RECORD
// (#4573; "Why the scan stops at the next `=`" in lexical.rs). 10303-21 has
// '=' only in `entity_instance_name '=' record`, so a ')' past one closes a
// LATER record's list, never this one's: `#1=IFCA(2 #2=IFCWALL($));`
// balanced at #2's ')' and the recovery resumed past #2, dropping it with
// nothing reported. The same stop is what bounds the walk. Without it a record
// with no ')' of its own read to end of input, the caller resumed one byte
// past its '#', and the next declaration repeated the whole walk: a file of
// `#1=A(2;` repeated measured 2.5s at 10 000 records and 10s at 20 000, 4x
// per doubling, in this scan and the Blob worker's copy alike. Stopping at
// the '=' makes each refusal cost its own record's bytes, so a file of refused
// records costs its length. A byte-window cap is not monotone (work is
// records x window, and the adversary shrinks the record), and a suffix memo
// of "no terminator from here on" is disarmed by the `ENDSEC;` every real
// file ends with; neither substitutes for the grammar rule.
export const UNBALANCED_RECORD = -1;
export const UNREADABLE_RECORD = -2;
export function findEntityLength(buf: Uint8Array, pos: number, startOffset: number): number {
  const len = buf.length;
  let depth = 0;

  while (pos < len) {
    const char = buf[pos];

    if (char === QUOTE) {
      // Returns `-1` on an unterminated literal (see skipStringLiteral's own
      // doc): nothing after it is readable. An unescaped apostrophe leaves
      // the bytes after it readable but read inverted, so no ')' found from
      // there is this record's (#7541).
      const next = skipStringLiteral(buf, pos, len);
      if (next < 0) return UNREADABLE_RECORD;
      const end = stringParameterEnd(buf, next - 1, len);
      if (end !== QUOTE_CLOSES) return end === QUOTE_STRAY ? UNBALANCED_RECORD : UNREADABLE_RECORD;
      pos = next;
    } else if (opensComment(buf, pos, len)) {
      const end = skipComment(buf, pos, len);
      // Unterminated: the rest of the input is inside the comment.
      if (end < 0) return UNREADABLE_RECORD;
      pos = end;
    } else if (char === EQUALS) {
      // The NEXT declaration's: this record's own ')' cannot lie past it.
      return UNBALANCED_RECORD;
    } else if (char === LPAREN) {
      depth++;
      pos++;
    } else if (char === RPAREN) {
      // A ')' before any '(' closes nothing, but the bytes after it are
      // readable: the answer the Rust and worker copies already give.
      if (depth === 0) return UNBALANCED_RECORD;
      depth--;
      pos++;
      if (depth === 0) return pos - startOffset;
    } else {
      pos++;
    }
  }

  return UNBALANCED_RECORD; // ran out of input with the '(' still open
}

/**
 * Offset just past the `)` balancing the record's own `(`, or one of
 * `UNBALANCED_RECORD` / `UNREADABLE_RECORD`.
 *
 * The byte a scan resumes at after dropping a record it refused, and the two
 * failures a caller must tell apart to know whether it may resume at all.
 */
export function recordCloseOffset(
  buf: Uint8Array,
  parenPos: number,
  startOffset: number,
): number {
  const length = findEntityLength(buf, parenPos, startOffset);
  return length > 0 ? startOffset + length : length;
}

/**
 * Whether the `;` at `semi` terminates the record that closes at `close` (from
 * `recordCloseOffset`).
 *
 * Only for the case a caller's backwards whitespace walk could not settle: on
 * a record with a trailing comment before its `;` the walk lands on the last
 * byte of the comment close, and it cannot see through a comment (searching
 * back for the opener would find one written inside a string literal).
 * Skipping the trivia after
 * the closing `)` answers it exactly, for any run of comments, and runs only
 * here -- never on a record whose `)` sits directly before its `;`.
 *
 * Takes `close` rather than recomputing it so the caller, which needs the same
 * offset to resume from when this returns false, balances the record once.
 */
export function semicolonClosesRecord(
  buf: Uint8Array,
  close: number,
  semi: number,
): boolean {
  if (close <= 0) return false;
  const after = skipTrivia(buf, close, buf.length);
  return !after.stop && after.next === semi;
}

/**
 * The `(` opening the argument list of the `#id = TYPE (` record in
 * `[start, end)`, or -1 when there is none.
 *
 * Comments are trivia wherever whitespace may go, so the first `(` byte is
 * not always the opener: in `#8 /* ( *\/ = IFCWALL(` it is inside a comment,
 * and every attribute read from it lands on the wrong slot (#13685). A head
 * holds no string literal, so only a `/` before the first `(` can hide one.
 * Nearly every record has none, and for those the first `(` is the answer.
 * This runs per record in the bulk scan, so they keep one tight loop and only
 * a head with a `/` is read token by token.
 */
export function findArgumentListOpen(buffer: Uint8Array, start: number, end: number): number {
  let pos = start;
  let b = 0;
  while (pos < end && (b = buffer[pos]) !== LPAREN && b !== SLASH) pos++;
  if (pos >= end) return -1;
  return b === LPAREN ? pos : readArgumentListOpen(buffer, start, end);
}

/** {@link findArgumentListOpen} for a head that may hold a comment. An unterminated one gives -1. */
function readArgumentListOpen(buffer: Uint8Array, start: number, end: number): number {
  let pos = skipGap(buffer, start, end);
  if (pos < 0 || pos >= end || buffer[pos] !== HASH) return -1;
  pos++;
  const digitStart = pos;
  while (pos < end && buffer[pos] >= 0x30 && buffer[pos] <= 0x39) pos++;
  if (pos === digitStart) return -1;
  pos = skipGap(buffer, pos, end);
  if (pos < 0 || pos >= end || buffer[pos] !== EQUALS) return -1;
  pos = skipGap(buffer, pos + 1, end);
  if (pos < 0 || pos >= end || !isKeywordLeadByte(buffer[pos])) return -1;
  pos++;
  while (pos < end && isKeywordByte(buffer[pos])) pos++;
  pos = skipGap(buffer, pos, end);
  return pos >= 0 && pos < end && buffer[pos] === LPAREN ? pos : -1;
}
