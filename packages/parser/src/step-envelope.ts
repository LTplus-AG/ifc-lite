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

export const isWordNeighbor = (b: number): boolean =>
  isKeywordLeadByte(b) || (b >= 48 && b <= 57) || b === 95;

function matchEnvelopeKeyword(bytes: Uint8Array, len: number, at: number, word: string): number {
  if (at > 0 && isWordNeighbor(bytes[at - 1])) return -1;
  for (let j = 0; j < word.length; j++) if (bytes[at + j] !== word.charCodeAt(j)) return -1;
  const after = skipTrivia(bytes, at + word.length, len);
  return !after.stop && bytes[after.next] === 59 ? after.next + 1 : -1;
}

function matchDataSectionEnd(bytes: Uint8Array, len: number, at: number): number {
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
}

/**
 * Walk a damaged HEADER window with quote recovery (`skipOutsideRecord`) and
 * return the byte offset immediately after `DATA;` / `DATA(...);`, or -1 if
 * no DATA section opens within `bytes`.
 */
export function findDamagedHeaderDataOffset(bytes: Uint8Array): number {
  const len = bytes.length;
  let depth = 0;
  let header = false;
  let headerEnded = false;
  let lastSyntax = 59;
  const strings = headerScan();
  for (let i = 0; i < len;) {
    const byte = bytes[i];
    if (byte === 39 || (byte === 47 && i + 1 < len && bytes[i + 1] === 42)) {
      const skip = skipOutsideRecord(bytes, i, len, strings);
      if (skip.stop) return -1;
      if (skip.unclosed) { depth = 0; lastSyntax = 59; }
      else if (byte === 39) lastSyntax = 39;
      i = skip.next;
      continue;
    }
    if (byte === 40) { depth++; lastSyntax = 40; i++; continue; }
    if (byte === 41) { depth--; lastSyntax = 41; i++; continue; }
    if (byte === 59) depth = 0;
    if (depth === 0 && lastSyntax === 59) {
      let end: number;
      if (byte === 72 && (end = matchEnvelopeKeyword(bytes, len, i, 'HEADER')) >= 0) { header = true; lastSyntax = 59; i = end; continue; }
      if (byte === 69 && (end = matchEnvelopeKeyword(bytes, len, i, 'ENDSEC')) >= 0) {
        if (header) { header = false; headerEnded = true; }
        lastSyntax = 59; i = end; continue;
      }
      if ((byte === 68 || byte === 100) && headerEnded && !header && (end = matchDataSectionEnd(bytes, len, i)) >= 0) {
        return end;
      }
    }
    if (!isSpaceByte(byte)) lastSyntax = byte;
    i++;
  }
  return -1;
}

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
      if (byte === 72 && (end = matchEnvelopeKeyword(bytes, len, i, 'HEADER')) >= 0) { if (inData) dataContent = true; header = true; lastSyntax = 59; i = end; continue; }
      if (byte === 69 && (end = matchEnvelopeKeyword(bytes, len, i, 'ENDSEC')) >= 0) {
        if (header) { header = false; headerEnded = true; }
        inData = false;
        lastSyntax = 59; i = end;
        continue;
      }
      if ((byte === 68 || byte === 100) && headerEnded && !header && (end = matchDataSectionEnd(bytes, len, i)) >= 0) {
        if (inData) dataContent = true; // a second section opener inside DATA is content, not an empty section
        data = true; inData = true; lastSyntax = 59; i = end; continue;
      }
      if (byte === 69 && (end = matchEnvelopeKeyword(bytes, len, i, 'END-ISO-10303-21')) >= 0) {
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

export { inspectStepEnvelopeChunks, inspectStepEnvelopeSource } from './step-envelope-chunks.js';
