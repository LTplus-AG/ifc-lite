/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isKeywordLeadByte, isSpaceByte, skipComment, skipStringLiteral, skipTrivia } from './step-lexing.js';
import { headerScan, readHeader, skipOutsideRecord } from './step-header-quotes.js';
import type { IfcSourceBytes } from './source-bytes-contract.js';

export interface StepEnvelope {
  data: boolean;
  footer: boolean;
  dataContent: boolean;
}

const ENVELOPE_CHUNK_BYTES = 64 * 1024;
const ENVELOPE_OVERLAP_BYTES = 24;
const ENVELOPE_HEADER_WINDOW = 1 << 20;

const isIdentByte = (b: number): boolean =>
  isKeywordLeadByte(b) || (b >= 48 && b <= 57) || b === 95;

function matchesWordAt(buf: Uint8Array, at: number, word: string): boolean {
  if (at + word.length > buf.length) return false;
  for (let j = 0; j < word.length; j++) if (buf[at + j] !== word.charCodeAt(j)) return false;
  return true;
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
  const keyword = (at: number, word: string): number => {
    if (at > 0 && (isKeywordLeadByte(bytes[at - 1]) || (bytes[at - 1] >= 48 && bytes[at - 1] <= 57) || bytes[at - 1] === 95)) return -1;
    for (let j = 0; j < word.length; j++) if (bytes[at + j] !== word.charCodeAt(j)) return -1;
    const after = skipTrivia(bytes, at + word.length, len);
    return !after.stop && bytes[after.next] === 59 ? after.next + 1 : -1;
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
      if (byte === 68 && headerEnded && !header && (end = keyword(i, 'DATA')) >= 0) {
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

/**
 * Bounded-read equivalent of {@link inspectStepEnvelope} for an {@link IfcSourceBytes}.
 * Resident sources inspect their existing view; non-resident sources stream in
 * fixed chunks without materializing the whole file.
 */
export function inspectStepEnvelopeSource(
  source: IfcSourceBytes,
  chunkSize = ENVELOPE_CHUNK_BYTES,
): StepEnvelope {
  if (source.isResident) return inspectStepEnvelope(source.materialize());
  const len = source.byteLength;
  if (len <= chunkSize) return inspectStepEnvelope(source.slice(0, len));

  const step = Math.max(chunkSize, 64);
  let depth = 0;
  let header = false;
  let headerEnded = false;
  let data = false;
  let inData = false;
  let dataContent = false;
  let lastSyntax = 59;
  let prevByte = -1;
  let mode: 'normal' | 'comment' | 'string' = 'normal';
  let commentStar = false;
  let quotePending = false;
  let s3 = -1;
  let s2 = -1;
  let s1 = -1;
  let pendingKeyword: 'HEADER' | 'ENDSEC' | 'DATA' | 'END-ISO-10303-21' | null = null;
  let afterFooter = false;
  const strings = headerScan();
  let headerWindow: Uint8Array | null = null;

  let offset = 0;
  let carry = new Uint8Array(0);
  while (offset < len || carry.length > 0) {
    const bufStart = offset - carry.length;
    const readEnd = Math.min(len, offset + step);
    const raw = offset < len ? source.slice(offset, readEnd) : new Uint8Array(0);
    let buf: Uint8Array;
    if (carry.length === 0) buf = raw;
    else if (raw.length === 0) buf = carry;
    else {
      buf = new Uint8Array(carry.length + raw.length);
      buf.set(carry, 0);
      buf.set(raw, carry.length);
    }
    offset = readEnd;
    carry = new Uint8Array(0);
    const isLast = offset >= len;
    const limit = isLast ? buf.length : Math.max(0, buf.length - ENVELOPE_OVERLAP_BYTES);

    for (let i = 0; i < buf.length;) {
      if (mode === 'comment') {
        let closed = false;
        while (i < buf.length) {
          const b = buf[i++];
          if (commentStar && b === 47) {
            commentStar = false;
            mode = 'normal';
            prevByte = 47;
            closed = true;
            break;
          }
          commentStar = b === 42;
        }
        if (!closed) {
          if (isLast) return { data, footer: false, dataContent };
          break;
        }
        continue;
      }

      if (mode === 'string') {
        let closed = false;
        while (i < buf.length) {
          const b = buf[i];
          if (quotePending) {
            quotePending = false;
            if (b === 39) {
              s3 = s1; s2 = 39; s1 = 39;
              i++;
              continue;
            }
            mode = 'normal';
            lastSyntax = 39;
            prevByte = 39;
            closed = true;
            break;
          }
          i++;
          if (b === 39) {
            if (s3 === 0x5c && s2 === 0x53 && s1 === 0x5c) {
              s3 = s2; s2 = s1; s1 = 39;
              continue;
            }
            if (i < buf.length) {
              if (buf[i] === 39) {
                s3 = s1; s2 = 39; s1 = 39;
                i++;
                continue;
              }
              mode = 'normal';
              lastSyntax = 39;
              prevByte = 39;
              closed = true;
              break;
            }
            if (isLast) {
              mode = 'normal';
              lastSyntax = 39;
              prevByte = 39;
              closed = true;
              break;
            }
            quotePending = true;
            break;
          }
          s3 = s2; s2 = s1; s1 = b;
        }
        if (!closed) {
          if (isLast) return { data, footer: false, dataContent };
          break;
        }
        continue;
      }

      if (!isLast && i >= limit) {
        carry = buf.subarray(i);
        break;
      }

      const byte = buf[i];
      if (afterFooter) {
        if (isSpaceByte(byte)) { prevByte = byte; i++; continue; }
        if (byte === 47 && i + 1 < buf.length && buf[i + 1] === 42) {
          mode = 'comment'; commentStar = false; i += 2; continue;
        }
        return { data, footer: false, dataContent };
      }

      if (pendingKeyword !== null) {
        if (isSpaceByte(byte)) { prevByte = byte; i++; continue; }
        if (byte === 47 && i + 1 < buf.length && buf[i + 1] === 42) {
          mode = 'comment'; commentStar = false; i += 2; continue;
        }
        if (byte === 59) {
          const kw = pendingKeyword;
          pendingKeyword = null;
          prevByte = 59;
          i++;
          if (kw === 'HEADER') { if (inData) dataContent = true; header = true; lastSyntax = 59; }
          else if (kw === 'ENDSEC') { if (header) { header = false; headerEnded = true; } inData = false; lastSyntax = 59; }
          else if (kw === 'DATA') { if (inData) dataContent = true; data = true; inData = true; lastSyntax = 59; }
          else afterFooter = true;
          continue;
        }
        if (inData) dataContent = true;
        lastSyntax = pendingKeyword.charCodeAt(pendingKeyword.length - 1);
        pendingKeyword = null;
      }

      if (byte === 47 && i + 1 < buf.length && buf[i + 1] === 42) {
        mode = 'comment'; commentStar = false; i += 2; continue;
      }
      if (byte === 39) {
        if (inData) dataContent = true;
        if (!data && !strings.over) {
          if (!strings.read) {
            strings.read = true;
            const firstStatus = bufStart === 0 ? readHeader(buf) : 'open';
            if (firstStatus === 'clean') {
              strings.over = true;
            } else if (firstStatus === 'open') {
              headerWindow = source.slice(0, Math.min(len, ENVELOPE_HEADER_WINDOW));
              strings.over = readHeader(headerWindow) === 'clean';
            }
          }
          if (!strings.over) {
            const filePos = bufStart + i;
            headerWindow ??= source.slice(0, Math.min(len, ENVELOPE_HEADER_WINDOW));
            if (filePos < headerWindow.length) {
              const skip = skipOutsideRecord(headerWindow, filePos, headerWindow.length, strings);
              if (skip.stop) return { data, footer: false, dataContent };
              if (skip.unclosed) { depth = 0; lastSyntax = 59; }
              else lastSyntax = 39;
              prevByte = skip.next > 0 ? headerWindow[skip.next - 1]! : -1;
              if (skip.next <= bufStart + buf.length) {
                i = skip.next - bufStart;
              } else {
                offset = skip.next;
                carry = new Uint8Array(0);
                break;
              }
              continue;
            }
          }
        }
        mode = 'string'; quotePending = false; s3 = -1; s2 = -1; s1 = -1; i++; continue;
      }
      if (byte === 40) { depth++; lastSyntax = 40; if (inData) dataContent = true; prevByte = 40; i++; continue; }
      if (byte === 41) { depth--; lastSyntax = 41; if (inData) dataContent = true; prevByte = 41; i++; continue; }
      if (byte === 59 && !data) depth = 0;
      if (depth === 0 && lastSyntax === 59 && !(prevByte >= 0 && isIdentByte(prevByte))) {
        if (byte === 72 && matchesWordAt(buf, i, 'HEADER')) { pendingKeyword = 'HEADER'; prevByte = 82; i += 6; continue; }
        if (byte === 69 && matchesWordAt(buf, i, 'ENDSEC')) { pendingKeyword = 'ENDSEC'; prevByte = 67; i += 6; continue; }
        if (byte === 68 && headerEnded && !header && matchesWordAt(buf, i, 'DATA')) { pendingKeyword = 'DATA'; prevByte = 65; i += 4; continue; }
        if (byte === 69 && matchesWordAt(buf, i, 'END-ISO-10303-21')) { pendingKeyword = 'END-ISO-10303-21'; prevByte = 49; i += 16; continue; }
      }
      if (!isSpaceByte(byte)) { lastSyntax = byte; if (inData) dataContent = true; }
      prevByte = byte;
      i++;
    }
  }

  if (mode !== 'normal') return { data, footer: false, dataContent };
  if (pendingKeyword !== null && inData) dataContent = true;
  return { data, footer: afterFooter, dataContent };
}
