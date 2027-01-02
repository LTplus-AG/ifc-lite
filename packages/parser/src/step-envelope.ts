/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isKeywordLeadByte, isSpaceByte, skipComment, skipStringLiteral, skipTrivia } from './step-lexing.js';
import { headerScan, skipOutsideRecord } from './step-header-quotes.js';

export interface StepEnvelope {
  data: boolean;
  footer: boolean;
  dataContent: boolean;
}

export interface StepEnvelopeSource {
  readonly byteLength?: number;
  readonly isResident?: boolean;
  slice?(start: number, end: number): Uint8Array;
  decodeUtf8?(start: number, end: number): string;
}

const isWordNeighbor = (b: number): boolean =>
  isKeywordLeadByte(b) || (b >= 48 && b <= 57) || b === 95;

/**
 * Check section markers in their lexical context without decoding the whole file.
 * `dataContent`: the DATA section holds something other than whitespace and comments.
 */
export function inspectStepEnvelope(bytes: Uint8Array): StepEnvelope {
  const len = bytes.length;
  let depth = 0;
  let header = false;
  let headerEnded = false;
  let data = false;
  let inData = false;
  let dataContent = false;
  let lastSyntax = 59;
  const strings = headerScan();
  const keyword = (at: number, word: string): number => {
    if (at > 0 && isWordNeighbor(bytes[at - 1])) return -1;
    for (let j = 0; j < word.length; j++) if (bytes[at + j] !== word.charCodeAt(j)) return -1;
    const after = skipTrivia(bytes, at + word.length, len);
    return !after.stop && bytes[after.next] === 59 ? after.next + 1 : -1;
  };
  const dataSectionEnd = (at: number): number => {
    if (at > 0 && isWordNeighbor(bytes[at - 1])) return -1;
    const word = 'DATA';
    if (at + word.length > len) return -1;
    for (let j = 0; j < word.length; j++) {
      const b = bytes[at + j];
      if ((b >= 97 && b <= 122 ? b - 32 : b) !== word.charCodeAt(j)) return -1;
    }
    const after = skipTrivia(bytes, at + word.length, len);
    if (after.stop) return -1;
    if (bytes[after.next] === 59) return after.next + 1;
    if (bytes[after.next] !== 40) return -1;
    // STEP Part 21 Edition 3 parameterized DATA section: DATA('name',('SCHEMA'));
    let p = after.next + 1;
    let paramDepth = 1;
    while (p < len && paramDepth > 0) {
      const b = bytes[p];
      if (b === 39) {
        const next = skipStringLiteral(bytes, p, len);
        if (next < 0) return -1;
        p = next;
      } else if (b === 47 && p + 1 < len && bytes[p + 1] === 42) {
        const next = skipComment(bytes, p, len);
        if (next < 0) return -1;
        p = next;
      } else if (b === 40) {
        paramDepth++;
        p++;
      } else if (b === 41) {
        paramDepth--;
        p++;
      } else {
        p++;
      }
    }
    if (paramDepth !== 0) return -1;
    const semi = skipTrivia(bytes, p, len);
    return !semi.stop && bytes[semi.next] === 59 ? semi.next + 1 : -1;
  };
  for (let i = 0; i < len;) {
    const byte = bytes[i];
    if (byte === 39 || (byte === 47 && i + 1 < len && bytes[i + 1] === 42)) {
      if (data) {
        // Past DATA;, header-quote recovery is over (`strings.over = true`) and
        // `inspectStepEnvelope` does not use line counts, so skip directly.
        if (byte === 39) {
          if (inData) dataContent = true;
          const next = skipStringLiteral(bytes, i, len);
          if (next < 0) return { data, footer: false, dataContent };
          lastSyntax = 39;
          i = next;
        } else {
          const next = skipComment(bytes, i, len);
          if (next < 0) return { data, footer: false, dataContent };
          i = next;
        }
        continue;
      }
      const skip = skipOutsideRecord(bytes, i, len, strings);
      if (byte === 39 && inData) dataContent = true; // a quote is content, even one left unterminated
      if (skip.stop) return { data, footer: false, dataContent };
      if (skip.unclosed) { depth = 0; lastSyntax = 59; } // at a line break or a `;`
      else if (byte === 39) lastSyntax = 39;
      i = skip.next;
      continue;
    }
    if (byte === 40) {
      depth++;
      lastSyntax = 40;
      if (inData) dataContent = true;
      i++;
      // Inside balanced parentheses after DATA already has non-trivia content,
      // only `(`, `)`, `'`, or `/*` can affect depth or lexical termination.
      if (data && dataContent && depth > 0) {
        while (i < len && depth > 0) {
          const b = bytes[i];
          if (b > 47 || b < 39) { i++; continue; }
          if (b === 40) { depth++; i++; continue; }
          if (b === 41) { depth--; i++; continue; }
          if (b === 39) {
            const next = skipStringLiteral(bytes, i, len);
            if (next < 0) return { data, footer: false, dataContent };
            i = next;
            continue;
          }
          if (b === 47 && i + 1 < len && bytes[i + 1] === 42) {
            const next = skipComment(bytes, i, len);
            if (next < 0) return { data, footer: false, dataContent };
            i = next;
            continue;
          }
          i++;
        }
        if (depth === 0) lastSyntax = 41;
      }
      continue;
    }
    if (byte === 41) {
      depth--;
      lastSyntax = 41;
      if (inData) dataContent = true;
      i++;
      continue;
    }
    if (byte === 59 && !data) depth = 0; // a header statement with a parenthesis missing
    if (depth === 0 && lastSyntax === 59) {
      let end: number;
      if (byte === 72 && (end = keyword(i, 'HEADER')) >= 0) { if (inData) dataContent = true; header = true; lastSyntax = 59; i = end; continue; }
      if (byte === 69 && (end = keyword(i, 'ENDSEC')) >= 0) {
        if (header) { header = false; headerEnded = true; }
        inData = false;
        lastSyntax = 59; i = end;
        continue;
      }
      if ((byte === 68 || byte === 100) && headerEnded && !header && (end = dataSectionEnd(i)) >= 0) {
        if (inData) dataContent = true; // a second section opener inside DATA is content, not an empty section
        data = true; inData = true; lastSyntax = 59; i = end; continue;
      }
      if (byte === 69 && (end = keyword(i, 'END-ISO-10303-21')) >= 0) {
        const tail = skipTrivia(bytes, end, len);
        return { data, footer: !tail.stop && tail.next === len, dataContent };
      }
    }
    if (!isSpaceByte(byte)) {
      lastSyntax = byte;
      if (inData) dataContent = true;
      i++;
      // Between `#id=TYPE` and `(` (or `;`) after DATA has content, keywords
      // cannot fire while `lastSyntax !== 59`, so skip ordinary bytes tightly.
      if (data && dataContent && depth === 0 && lastSyntax !== 59) {
        while (i < len) {
          const b = bytes[i];
          if (b === 40 || b === 59 || b === 39 || b === 41 || b === 47) break;
          i++;
        }
      }
      continue;
    }
    i++;
  }
  return { data, footer: false, dataContent };
}

const STREAM_BLOCK_BYTES = 256 * 1024;

const isSectionChar = (b: number): boolean =>
  isWordNeighbor(b) || b === 45;

type StreamLexMode = 'code' | 'slash' | 'comment' | 'comment_star' | 'string' | 'string_quote';

/**
 * Inspect a STEP envelope over arbitrary byte chunks in O(1) memory,
 * without materializing a compressed or streamed source into one buffer.
 */
export function inspectStepEnvelopeChunks(chunks: Iterable<Uint8Array>): StepEnvelope {
  const lex: { mode: StreamLexMode } = { mode: 'code' };
  let pageEsc = 0;
  let depth = 0;
  let header = false;
  let headerEnded = false;
  let data = false;
  let inData = false;
  let dataContent = false;
  let lastSyntax = 59;
  let sawFooter = false;
  let wordBuf = '';
  let wordOpen = false;
  let pending: '' | 'HEADER' | 'ENDSEC' | 'DATA' | 'DATA_PARAMS' | 'DATA_DONE' | 'END-ISO-10303-21' = '';
  let dataParamsDepth = 0;

  const sealWord = () => {
    if (!wordOpen) return;
    wordOpen = false;
    const upper = wordBuf.toUpperCase();
    if (wordBuf === 'HEADER') pending = 'HEADER';
    else if (wordBuf === 'ENDSEC') pending = 'ENDSEC';
    else if (wordBuf === 'END-ISO-10303-21') pending = 'END-ISO-10303-21';
    else if (upper === 'DATA' && headerEnded && !header) pending = 'DATA';
    else {
      if (inData) dataContent = true;
      lastSyntax = wordBuf.charCodeAt(wordBuf.length - 1);
    }
    wordBuf = '';
  };

  const cancelPending = () => {
    if (wordOpen) {
      if (inData) dataContent = true;
      lastSyntax = wordBuf.charCodeAt(wordBuf.length - 1);
      wordBuf = '';
      wordOpen = false;
    }
    if (pending !== '') {
      if (inData) dataContent = true;
      lastSyntax = pending === 'DATA_DONE' ? 41 : 65;
      pending = '';
    }
  };

  const processCodeByte = (byte: number): boolean => {
    if (sawFooter) {
      if (isSpaceByte(byte)) return true;
      if (byte === 47) { lex.mode = 'slash'; return true; }
      return false;
    }
    if (dataParamsDepth > 0) {
      if (byte === 39) { lex.mode = 'string'; pageEsc = 0; return true; }
      if (byte === 47) { lex.mode = 'slash'; return true; }
      if (byte === 40) { dataParamsDepth++; return true; }
      if (byte === 41) {
        dataParamsDepth--;
        if (dataParamsDepth === 0) pending = 'DATA_DONE';
      }
      return true;
    }
    if (byte === 47) {
      if (wordOpen) sealWord();
      lex.mode = 'slash';
      return true;
    }
    if (wordOpen) {
      if (isSectionChar(byte)) {
        if (wordBuf.length < 20) wordBuf += String.fromCharCode(byte);
        else { cancelPending(); lastSyntax = byte; }
        return true;
      }
      sealWord();
    }
    if (pending !== '') {
      if (isSpaceByte(byte)) return true;
      if (byte === 59) {
        if (pending === 'HEADER') { if (inData) dataContent = true; header = true; }
        else if (pending === 'ENDSEC') { if (header) { header = false; headerEnded = true; } inData = false; }
        else if (pending === 'DATA' || pending === 'DATA_DONE') { if (inData) dataContent = true; data = true; inData = true; }
        else if (pending === 'END-ISO-10303-21') { sawFooter = true; }
        pending = '';
        lastSyntax = 59;
        return true;
      }
      if (byte === 40 && pending === 'DATA') {
        pending = 'DATA_PARAMS';
        dataParamsDepth = 1;
        return true;
      }
      cancelPending();
    }
    if (byte === 39) {
      if (inData) dataContent = true;
      lex.mode = 'string';
      pageEsc = 0;
      return true;
    }
    if (isSpaceByte(byte)) return true;
    if (byte === 40) { depth++; lastSyntax = 40; if (inData) dataContent = true; return true; }
    if (byte === 41) { depth--; lastSyntax = 41; if (inData) dataContent = true; return true; }
    if (byte === 59) { if (!data) depth = 0; lastSyntax = 59; if (inData) dataContent = true; return true; }
    if (depth === 0 && lastSyntax === 59 && (byte === 72 || byte === 69 || byte === 68 || byte === 100)) {
      wordBuf = String.fromCharCode(byte);
      wordOpen = true;
      return true;
    }
    lastSyntax = byte;
    if (inData) dataContent = true;
    return true;
  };

  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i++) {
      const byte = chunk[i];
      if (lex.mode === 'comment') {
        if (byte === 42) lex.mode = 'comment_star';
        continue;
      }
      if (lex.mode === 'comment_star') {
        if (byte === 47) lex.mode = 'code';
        else if (byte !== 42) lex.mode = 'comment';
        continue;
      }
      if (lex.mode === 'string') {
        if (byte === 39) {
          if (pageEsc === 3) { pageEsc = 0; continue; }
          lex.mode = 'string_quote';
          continue;
        }
        if (byte === 0x5c) pageEsc = pageEsc === 2 ? 3 : 1;
        else pageEsc = byte === 0x53 && (pageEsc === 1 || pageEsc === 3) ? 2 : 0;
        continue;
      }
      if (lex.mode === 'string_quote') {
        if (byte === 39) { lex.mode = 'string'; pageEsc = 0; continue; }
        lex.mode = 'code';
        if (dataParamsDepth === 0) lastSyntax = 39;
        if (!processCodeByte(byte)) return { data, footer: false, dataContent };
        continue;
      }
      if (lex.mode === 'slash') {
        if (byte === 42) { lex.mode = 'comment'; continue; }
        lex.mode = 'code';
        if (sawFooter) return { data, footer: false, dataContent };
        if (dataParamsDepth === 0) {
          cancelPending();
          lastSyntax = 47;
          if (inData) dataContent = true;
        }
        if (!processCodeByte(byte)) return { data, footer: false, dataContent };
        continue;
      }
      if (!processCodeByte(byte)) return { data, footer: false, dataContent };
    }
  }

  if (lex.mode === 'comment' || lex.mode === 'comment_star' || lex.mode === 'string') {
    return { data, footer: false, dataContent };
  }
  if (lex.mode === 'slash') {
    if (sawFooter) return { data, footer: false, dataContent };
    if (inData && dataParamsDepth === 0) dataContent = true;
  }
  return { data, footer: sawFooter, dataContent };
}

/**
 * Inspect a STEP source without materializing a compressed or chunked source.
 * Uses the fast contiguous scanner for `Uint8Array` and resident sources, and
 * streams bounded blocks for compressed or chunked sources.
 */
export function inspectStepEnvelopeSource(source: Uint8Array | StepEnvelopeSource): StepEnvelope | undefined {
  if (source instanceof Uint8Array) return inspectStepEnvelope(source);
  const size = source.byteLength;
  if (source.isResident === true && typeof source.slice === 'function' && typeof size === 'number' && size > 0) {
    return inspectStepEnvelope(source.slice(0, size));
  }
  if (typeof source.slice !== 'function' && typeof source.decodeUtf8 !== 'function') return undefined;
  const total = size ?? Infinity;
  if (total <= 0) return undefined;
  const blocks = function* () {
    const encoder = new TextEncoder();
    for (let start = 0; start < total;) {
      const end = Math.min(start + STREAM_BLOCK_BYTES, total);
      if (end <= start) return;
      const bytes = source.slice ? source.slice(start, end) : encoder.encode(source.decodeUtf8!(start, end));
      if (!bytes.length) return;
      yield bytes;
      start += source.slice ? bytes.length : end - start;
    }
  };
  return inspectStepEnvelopeChunks(blocks());
}
