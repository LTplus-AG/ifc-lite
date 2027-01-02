/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isKeywordLeadByte, isSpaceByte } from './step-lexing.js';
import { headerScan, type HeaderScan } from './step-header-quotes.js';
import { QUOTE_CLOSES, QUOTE_STRAY } from './step-record-boundary.js';
import type { IfcSourceBytes } from './source-bytes-contract.js';
import { inspectStepEnvelope, type StepEnvelope } from './step-envelope.js';

const ENVELOPE_CHUNK_BYTES = 64 * 1024;
const QUOTE = 0x27; // '\''
const LPAREN = 0x28; // '('
const RPAREN = 0x29; // ')'
const STAR = 0x2a; // '*'
const COMMA = 0x2c; // ','
const SLASH = 0x2f; // '/'
const SEMICOLON = 0x3b; // ';'
const EQUALS = 0x3d; // '='
const HASH = 0x23; // '#'
const LF = 0x0a;
const CR = 0x0d;
const QUOTE_UNREADABLE = -1;

/**
 * Single-window paged byte reader over an {@link IfcSourceBytes}.
 * Every `source.slice` request is strictly bounded to `<= step` bytes and includes
 * a 4-byte lookbehind margin so backward peeks (`\S\'`, keyword boundary) stay in
 * the active window without extra reloads.
 */
class PagedSource {
  readonly length: number;
  private buf: Uint8Array = new Uint8Array(0);
  private start = 0;
  private end = 0;

  constructor(private readonly source: IfcSourceBytes, private readonly step: number) {
    this.length = source.byteLength;
  }

  at(pos: number): number {
    if (pos < 0 || pos >= this.length) return -1;
    if (pos < this.start || pos >= this.end) {
      const sliceStart = Math.max(0, pos - 4);
      const sliceEnd = Math.min(this.length, sliceStart + this.step);
      this.buf = this.source.slice(sliceStart, sliceEnd);
      this.start = sliceStart;
      this.end = sliceStart + this.buf.length;
      if (pos < this.start || pos >= this.end) return -1;
    }
    return this.buf[pos - this.start];
  }
}

const isPageQuoteOperand = (r: PagedSource, pos: number): boolean =>
  pos >= 3 && r.at(pos - 1) === 0x5c && r.at(pos - 2) === 0x53 && r.at(pos - 3) === 0x5c;

const opensComment = (r: PagedSource, pos: number): boolean =>
  r.at(pos) === SLASH && pos + 1 < r.length && r.at(pos + 1) === STAR;

function skipComment(r: PagedSource, pos: number): number {
  const len = r.length;
  let p = pos + 2;
  while (p + 1 < len) {
    if (r.at(p) === STAR && r.at(p + 1) === SLASH) return p + 2;
    p++;
  }
  return -1;
}

function skipStringLiteral(r: PagedSource, pos: number): number {
  const len = r.length;
  let p = pos + 1;
  while (p < len) {
    if (r.at(p) === QUOTE) {
      if (isPageQuoteOperand(r, p)) { p++; continue; }
      if (p + 1 < len && r.at(p + 1) === QUOTE) { p += 2; continue; }
      return p + 1;
    }
    p++;
  }
  return -1;
}

function skipGap(r: PagedSource, pos: number): number {
  const len = r.length;
  for (;;) {
    while (pos < len && isSpaceByte(r.at(pos))) pos++;
    if (pos >= len || !opensComment(r, pos)) return pos;
    pos = skipComment(r, pos);
    if (pos < 0) return -1;
  }
}

function skipTriviaNext(r: PagedSource, pos: number): number {
  const next = skipGap(r, pos);
  return next < 0 ? r.length : next;
}

function pastWord(r: PagedSource, pos: number, word: string): number {
  for (let k = 0; k < word.length; k++) {
    const b = r.at(pos + k);
    if (b < 0 || (b & 0xdf) !== word.charCodeAt(k)) return -1;
  }
  return pos + word.length;
}

function stringParameterEnd(r: PagedSource, quote: number): number {
  const len = r.length;
  const after = quote + 1;
  const first = r.at(after);
  if (first === COMMA || first === RPAREN) return QUOTE_CLOSES;
  let wrap = after;
  while (wrap < len && (r.at(wrap) === LF || r.at(wrap) === CR)) wrap++;
  if (wrap > after && r.at(wrap) === QUOTE) return QUOTE_CLOSES;
  const next = skipGap(r, after);
  if (next < 0) return QUOTE_UNREADABLE;
  const b = r.at(next);
  return b === COMMA || b === RPAREN ? QUOTE_CLOSES : QUOTE_STRAY;
}

function declarationAt(r: PagedSource, q: number): boolean {
  const len = r.length;
  if (r.at(q) !== HASH) return false;
  let d = q + 1;
  while (d < len && r.at(d) >= 0x30 && r.at(d) <= 0x39) d++;
  if (d === q + 1) return false;
  while (d < len && (r.at(d) === 0x20 || r.at(d) === 0x09)) d++;
  return r.at(d) === EQUALS;
}

/** Paged mirror of `dataFollows` in `step-header-quotes.ts`. */
function dataFollows(r: PagedSource, from: number): boolean {
  const len = r.length;
  const pastSpace = (p: number): number => {
    for (;;) {
      while (p < len && isSpaceByte(r.at(p))) p++;
      if (!opensComment(r, p)) return p;
      let q = p + 2;
      while (q < len && r.at(q) !== SEMICOLON && !(r.at(q) === STAR && r.at(q + 1) === SLASH)) q++;
      if (q >= len || r.at(q) !== STAR) return p;
      p = q + 2;
    }
  };
  let p = pastWord(r, pastSpace(from), 'ENDSEC');
  if (p < 0 || r.at(p = pastSpace(p)) !== SEMICOLON) return false;
  p = pastWord(r, pastSpace(p + 1), 'DATA');
  if (p < 0) return false;
  const after = r.at(pastSpace(p));
  return after === SEMICOLON || after === LPAREN;
}

/** Paged mirror of `pastComments` in `step-header-quotes.ts`. */
function pastComments(r: PagedSource, from: number): number {
  const len = r.length;
  for (let p = from; ;) {
    while (p < len && isSpaceByte(r.at(p))) p++;
    const end = opensComment(r, p) ? skipComment(r, p) : -1;
    if (end < 0) return from;
    from = p = end;
  }
}

/**
 * Paged mirror of `readHeader` in `step-header-quotes.ts` without its 1 MiB
 * cap, so valid >1 MiB quoted headers validate cleanly in O(step) memory.
 */
function readHeaderPaged(r: PagedSource): 'clean' | 'damaged' | 'open' {
  const len = r.length;
  let depth = 0;
  let ended = false;
  let starts = true;
  for (let p = skipGap(r, 0); p >= 0 && p < len; p = skipGap(r, p)) {
    if (starts) {
      let q = pastWord(r, p, 'ENDSEC');
      if (q >= 0 && (q = skipGap(r, q)) >= 0 && r.at(q) === SEMICOLON) { ended = true; p = q + 1; continue; }
      q = ended ? pastWord(r, p, 'DATA') : -1;
      if (q >= 0 && (q = skipGap(r, q)) >= 0 && (r.at(q) === SEMICOLON || r.at(q) === LPAREN)) return 'clean';
      starts = ended = false;
    }
    const b = r.at(p);
    if (b === QUOTE) {
      p = skipStringLiteral(r, p);
      if (p < 0) return 'damaged';
      let closes: boolean;
      if (depth > 0) {
        closes = stringParameterEnd(r, p - 1) === QUOTE_CLOSES;
      } else {
        const after = skipGap(r, p);
        const ab = after >= 0 ? r.at(after) : -1;
        closes = ab === SEMICOLON || ab === 0x7b || ab === 0x7d;
      }
      if (!closes) return 'damaged';
      continue;
    }
    if (declarationAt(r, p)) {
      let eq = p + 1;
      while (eq < len && r.at(eq) !== EQUALS) eq++;
      const afterEq = skipGap(r, eq + 1);
      if (afterEq < 0 || r.at(afterEq) !== 0x3c) return 'open';
    }
    if (b === LPAREN) depth++;
    if ((b === RPAREN && --depth < 0) || (b === SEMICOLON && depth > 0)) return 'damaged';
    starts = b === SEMICOLON;
    p++;
  }
  return 'open';
}

/** Paged mirror of `skipOutsideRecord` in `step-header-quotes.ts`. */
function skipOutsideRecordPaged(
  r: PagedSource,
  pos: number,
  header: HeaderScan,
): { next: number; stop: boolean; unclosed?: true } {
  const len = r.length;
  if (!header.over && !header.read && r.at(pos) === QUOTE) {
    header.read = true;
    header.over = readHeaderPaged(r) === 'clean';
  }
  if (header.over || r.at(pos) !== QUOTE) {
    const next = r.at(pos) === QUOTE ? skipStringLiteral(r, pos) : skipComment(r, pos);
    return next < 0 ? { next: len, stop: true } : { next, stop: false };
  }
  if (pos < header.textTo) return { next: pos + 1, stop: false };
  let stray = -1;
  let broken = -1;
  let ending = -1;
  let p = pos === header.textTo && header.goOn > pos ? header.goOn : pos + 1;
  let goOn = 0;
  while (p < len && (stray < 0 || ending < 0)) {
    const b = r.at(p);
    if (b === QUOTE) {
      broken = -1;
      if (isPageQuoteOperand(r, p)) { p++; continue; }
      if (r.at(p + 1) === QUOTE) { p += 2; continue; }
      if (stringParameterEnd(r, p) !== QUOTE_STRAY) return { next: p + 1, stop: false };
      stray = p;
      p = goOn = pastComments(r, p + 1);
      continue;
    }
    if (b === SEMICOLON && ending < 0 && dataFollows(r, p + 1)) ending = p;
    if (b !== LF && b !== CR) { p++; continue; }
    const lineBreak = p;
    if (broken < 0) broken = p;
    while (p < len && isSpaceByte(r.at(p))) p++;
    for (;;) {
      if (ending < 0 && declarationAt(r, p)) ending = broken;
      let end = pastWord(r, p, 'ENDSEC');
      if (end < 0) break;
      p = skipTriviaNext(r, end);
      if (r.at(p) !== SEMICOLON) break;
      p = skipTriviaNext(r, p + 1);
      end = pastWord(r, p, 'DATA');
      if (end < 0) continue;
      p = skipTriviaNext(r, end);
      if (r.at(p) === SEMICOLON || r.at(p) === LPAREN) return { next: lineBreak, stop: false, unclosed: true };
    }
  }
  if (ending < 0) return { next: len, stop: true };
  header.textTo = stray < 0 ? len : stray;
  header.goOn = goOn;
  return { next: ending, stop: false, unclosed: true };
}

/** Paged mirror of `inspectStepEnvelope` in `step-envelope.ts`. */
function inspectStepEnvelopePaged(r: PagedSource): StepEnvelope {
  const len = r.length;
  let depth = 0;
  let header = false;
  let headerEnded = false;
  let data = false;
  let inData = false;
  let dataContent = false;
  let lastSyntax = SEMICOLON;
  const strings = headerScan();
  const keyword = (at: number, word: string): number => {
    if (at > 0) {
      const prev = r.at(at - 1);
      if (isKeywordLeadByte(prev) || (prev >= 48 && prev <= 57) || prev === 95) return -1;
    }
    for (let j = 0; j < word.length; j++) if (r.at(at + j) !== word.charCodeAt(j)) return -1;
    const after = skipGap(r, at + word.length);
    return after >= 0 && r.at(after) === SEMICOLON ? after + 1 : -1;
  };
  const dataSectionEnd = (at: number): number => {
    if (at > 0) {
      const prev = r.at(at - 1);
      if (isKeywordLeadByte(prev) || (prev >= 48 && prev <= 57) || prev === 95) return -1;
    }
    const word = 'DATA';
    if (at + word.length > len) return -1;
    for (let j = 0; j < word.length; j++) {
      const b = r.at(at + j);
      if ((b >= 97 && b <= 122 ? b - 32 : b) !== word.charCodeAt(j)) return -1;
    }
    const after = skipGap(r, at + word.length);
    if (after < 0) return -1;
    if (r.at(after) === SEMICOLON) return after + 1;
    if (r.at(after) !== LPAREN) return -1;
    // STEP Part 21 Edition 3 parameterized DATA section: DATA('name',('SCHEMA'));
    let p = after + 1;
    let paramDepth = 1;
    while (p < len && paramDepth > 0) {
      const b = r.at(p);
      if (b === QUOTE) { const next = skipStringLiteral(r, p); if (next < 0) return -1; p = next; }
      else if (opensComment(r, p)) { const next = skipComment(r, p); if (next < 0) return -1; p = next; }
      else if (b === LPAREN) { paramDepth++; p++; }
      else if (b === RPAREN) { paramDepth--; p++; }
      else p++;
    }
    if (paramDepth !== 0) return -1;
    const semi = skipGap(r, p);
    return semi >= 0 && r.at(semi) === SEMICOLON ? semi + 1 : -1;
  };
  for (let i = 0; i < len;) {
    const byte = r.at(i);
    if (byte < 0) break;
    if (byte === QUOTE || (byte === SLASH && i + 1 < len && r.at(i + 1) === STAR)) {
      if (data) {
        if (byte === QUOTE) {
          if (inData) dataContent = true;
          const next = skipStringLiteral(r, i);
          if (next < 0) return { data, footer: false, dataContent };
          lastSyntax = QUOTE;
          i = next;
        } else {
          const next = skipComment(r, i);
          if (next < 0) return { data, footer: false, dataContent };
          i = next;
        }
        continue;
      }
      const skip = skipOutsideRecordPaged(r, i, strings);
      if (byte === QUOTE && inData) dataContent = true;
      if (skip.stop) return { data, footer: false, dataContent };
      if (skip.unclosed) { depth = 0; lastSyntax = SEMICOLON; }
      else if (byte === QUOTE) lastSyntax = QUOTE;
      i = skip.next;
      continue;
    }
    if (byte === LPAREN) { depth++; lastSyntax = LPAREN; if (inData) dataContent = true; i++; continue; }
    if (byte === RPAREN) { depth--; lastSyntax = RPAREN; if (inData) dataContent = true; i++; continue; }
    if (byte === SEMICOLON && !data) depth = 0;
    if (depth === 0 && lastSyntax === SEMICOLON) {
      let end: number;
      if (byte === 72 && (end = keyword(i, 'HEADER')) >= 0) { if (inData) dataContent = true; header = true; lastSyntax = SEMICOLON; i = end; continue; }
      if (byte === 69 && (end = keyword(i, 'ENDSEC')) >= 0) {
        if (header) { header = false; headerEnded = true; }
        inData = false;
        lastSyntax = SEMICOLON; i = end;
        continue;
      }
      if ((byte === 68 || byte === 100) && headerEnded && !header && (end = dataSectionEnd(i)) >= 0) {
        if (inData) dataContent = true;
        data = true; inData = true; lastSyntax = SEMICOLON; i = end; continue;
      }
      if (byte === 69 && (end = keyword(i, 'END-ISO-10303-21')) >= 0) {
        const tail = skipGap(r, end);
        return { data, footer: tail >= 0 && tail === len, dataContent };
      }
    }
    if (!isSpaceByte(byte)) { lastSyntax = byte; if (inData) dataContent = true; }
    i++;
  }
  return { data, footer: false, dataContent };
}

/**
 * Bounded-read equivalent of {@link inspectStepEnvelope} for an {@link IfcSourceBytes}.
 * Resident sources inspect their existing view; non-resident sources stream in
 * fixed chunks (`<= chunkSize` per slice) without materializing the whole file.
 */
export function inspectStepEnvelopeSource(
  source: IfcSourceBytes,
  chunkSize = ENVELOPE_CHUNK_BYTES,
): StepEnvelope {
  if (source.isResident) return inspectStepEnvelope(source.materialize());
  const step = Math.max(chunkSize, 64);
  if (source.byteLength <= step) return inspectStepEnvelope(source.slice(0, source.byteLength));
  return inspectStepEnvelopePaged(new PagedSource(source, step));
}
