/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isKeywordLeadByte, isSpaceByte } from './step-lexing.js';
import type { IfcSourceBytes } from './source-bytes-contract.js';
import { inspectStepEnvelope, type StepEnvelope } from './step-envelope.js';

const ENVELOPE_CHUNK_BYTES = 64 * 1024;
const ENVELOPE_OVERLAP_BYTES = 24;

const isIdentByte = (b: number): boolean =>
  isKeywordLeadByte(b) || (b >= 48 && b <= 57) || b === 95;
const isParamClose = (b: number): boolean => b === 44 || b === 41;
const isHeaderAnchorClose = (b: number): boolean => b === 59 || b === 123 || b === 125;
const opensCommentAt = (buf: Uint8Array, i: number): boolean =>
  buf[i] === 47 && i + 1 < buf.length && buf[i + 1] === 42;

function matchesWordAt(buf: Uint8Array, at: number, word: string): boolean {
  if (at + word.length > buf.length) return false;
  for (let j = 0; j < word.length; j++) if (buf[at + j] !== word.charCodeAt(j)) return false;
  return true;
}

function matchesWordCIAt(buf: Uint8Array, at: number, word: string): boolean {
  if (at + word.length > buf.length) return false;
  for (let j = 0; j < word.length; j++) if ((buf[at + j] & 0xdf) !== word.charCodeAt(j)) return false;
  return true;
}

type EnvelopeKeyword = 'HEADER' | 'ENDSEC' | 'DATA' | 'END-ISO-10303-21';
type QuoteCheck = 'none' | 'start' | 'nl' | 'trivia';
type LenientCheck = 'none' | 'start' | 'nl' | 'trivia' | 'comment';
type EndsecWatchBase = 'afterSep' | 'needEndsecSemi' | 'needData' | 'needDataSemi';
type EndsecWatch = 'none' | EndsecWatchBase | 'comment';
type EndsecOrigin = 'semi' | 'nl' | 'semiNl';

/**
 * Stream a non-resident source in strictly bounded `<= step` slices.
 *
 * Pass 1 (`lenientHeader === false`) validates header string/paren balance on
 * the fly so any clean header — including a >1 MiB quoted header — finishes in
 * one pass with O(step) memory and zero false truncation. If header damage is
 * seen before `DATA;`, Pass 1 aborts and returns `null` so Pass 2 recovers
 * through stray apostrophes or unclosed header strings in bounded chunks too.
 */
function scanEnvelopeSource(
  source: IfcSourceBytes,
  step: number,
  lenientHeader: boolean,
): StepEnvelope | null {
  const len = source.byteLength;
  let depth = 0, header = false, headerEnded = false, data = false, inData = false, dataContent = false;
  let lastSyntax = 59, prevByte = -1;
  let mode: 'normal' | 'comment' | 'string' | 'lenientString' = 'normal';
  let commentStar = false, quotePending = false;
  let s3 = -1, s2 = -1, s1 = -1;
  let pendingKeyword: EnvelopeKeyword | null = null;
  let afterFooter = false;

  let sawHeaderQuote = false, headerDirty = false;
  let quoteCheck: QuoteCheck = 'none', quoteCheckDepth = 0;

  let lenientCheck: LenientCheck = 'none', lenientCheckSawNl = false, lenientCommentStar = false;
  let endsecWatch: EndsecWatch = 'none', endsecReturn: EndsecWatchBase = 'afterSep';
  let endsecOrigin: EndsecOrigin = 'nl', endsecSawNl = false, endsecCommentStar = false;
  let endsecUpper = false, dataUpper = false;

  let offset = 0;
  let carry: Uint8Array = new Uint8Array(0);
  while (offset < len || carry.length > 0) {
    const readEnd = Math.min(len, offset + step);
    const raw: Uint8Array = offset < len ? source.slice(offset, readEnd) : new Uint8Array(0);
    let buf: Uint8Array;
    if (carry.length === 0) buf = raw;
    else if (raw.length === 0) buf = carry;
    else {
      const merged = new Uint8Array(carry.length + raw.length);
      merged.set(carry, 0);
      merged.set(raw, carry.length);
      buf = merged;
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
            commentStar = false; mode = 'normal'; prevByte = 47; closed = true; break;
          }
          commentStar = b === 42;
        }
        if (!closed) { if (isLast) return { data, footer: false, dataContent }; break; }
        continue;
      }

      if (mode === 'string') {
        let closed = false;
        while (i < buf.length) {
          const b = buf[i];
          if (quotePending) {
            quotePending = false;
            if (b === 39) { s3 = s1; s2 = 39; s1 = 39; i++; continue; }
            mode = 'normal'; lastSyntax = 39; prevByte = 39;
            if (!lenientHeader && !data) { quoteCheck = 'start'; quoteCheckDepth = depth; }
            closed = true; break;
          }
          i++;
          if (b === 39) {
            if (s3 === 0x5c && s2 === 0x53 && s1 === 0x5c) { s3 = s2; s2 = s1; s1 = 39; continue; }
            if (i < buf.length) {
              if (buf[i] === 39) { s3 = s1; s2 = 39; s1 = 39; i++; continue; }
              mode = 'normal'; lastSyntax = 39; prevByte = 39;
              if (!lenientHeader && !data) { quoteCheck = 'start'; quoteCheckDepth = depth; }
              closed = true; break;
            }
            if (isLast) { mode = 'normal'; lastSyntax = 39; prevByte = 39; closed = true; break; }
            quotePending = true; break;
          }
          s3 = s2; s2 = s1; s1 = b;
        }
        if (!closed) {
          if (isLast) return !lenientHeader && !data ? null : { data, footer: false, dataContent };
          break;
        }
        continue;
      }

      if (!isLast && i >= limit) { carry = buf.subarray(i); break; }

      const byte = buf[i];
      if (mode === 'lenientString') {
        if (lenientCheck === 'comment') {
          if (lenientCommentStar && byte === 47) { lenientCommentStar = false; lenientCheck = 'trivia'; }
          else lenientCommentStar = byte === 42;
          i++; continue;
        }
        if (lenientCheck !== 'none') {
          if (isParamClose(byte) || (lenientCheck === 'nl' && byte === 39)) {
            mode = 'normal'; lenientCheck = 'none'; endsecWatch = 'none'; lastSyntax = 39; prevByte = 39; continue;
          }
          if (byte === 10 || byte === 13) {
            if (lenientCheck === 'start') lenientCheck = 'nl';
            lenientCheckSawNl = true; i++; continue;
          }
          if (isSpaceByte(byte)) {
            if (lenientCheck === 'start' || lenientCheck === 'nl') lenientCheck = 'trivia';
            i++; continue;
          }
          if (opensCommentAt(buf, i)) {
            lenientCheck = 'comment'; lenientCheckSawNl = false; lenientCommentStar = false; i += 2; continue;
          }
          lenientCheck = 'none'; s3 = -1; s2 = -1; s1 = -1;
          if (lenientCheckSawNl) { endsecWatch = 'afterSep'; endsecOrigin = 'nl'; endsecSawNl = false; }
          continue;
        }

        if (endsecWatch === 'comment') {
          if (endsecOrigin === 'semi' && byte === 59) {
            endsecWatch = 'afterSep'; endsecOrigin = 'semi'; endsecSawNl = false; endsecCommentStar = false;
          } else if (endsecCommentStar && byte === 47) {
            endsecWatch = endsecReturn; endsecCommentStar = false;
          } else {
            endsecCommentStar = byte === 42;
          }
          i++; continue;
        }
        if (endsecWatch !== 'none') {
          if (isSpaceByte(byte)) {
            if (byte === 10 || byte === 13) {
              if (endsecWatch === 'afterSep') {
                if (endsecOrigin === 'semi') endsecOrigin = 'semiNl';
              } else {
                endsecSawNl = true;
              }
            }
            i++; continue;
          }
          if (opensCommentAt(buf, i) && (endsecWatch !== 'afterSep' || endsecOrigin !== 'nl')) {
            if (endsecWatch === 'afterSep') endsecOrigin = 'semi';
            endsecReturn = endsecWatch; endsecWatch = 'comment'; endsecSawNl = false; endsecCommentStar = false;
            i += 2; continue;
          }
          if (endsecWatch === 'afterSep' && matchesWordCIAt(buf, i, 'ENDSEC')) {
            endsecUpper = matchesWordAt(buf, i, 'ENDSEC');
            endsecWatch = 'needEndsecSemi'; endsecSawNl = false; i += 6; continue;
          }
          if (endsecWatch === 'needEndsecSemi' && byte === 59) {
            endsecWatch = 'needData'; endsecSawNl = false; i++; continue;
          }
          if (endsecWatch === 'needData') {
            if (matchesWordCIAt(buf, i, 'DATA')) {
              dataUpper = matchesWordAt(buf, i, 'DATA');
              endsecWatch = 'needDataSemi'; endsecSawNl = false; i += 4; continue;
            }
            if (matchesWordCIAt(buf, i, 'ENDSEC')) {
              const upper = matchesWordAt(buf, i, 'ENDSEC');
              endsecUpper = endsecOrigin === 'semi' ? upper : (endsecUpper || upper);
              endsecWatch = 'needEndsecSemi'; endsecSawNl = false; i += 6; continue;
            }
          }
          if (endsecWatch === 'needDataSemi' && (byte === 59 || byte === 40)) {
            mode = 'normal'; endsecWatch = 'none'; lenientCheck = 'none';
            // Match `inspectStepEnvelope` resuming right before `ENDSEC;DATA;` / `ENDSEC;DATA(`:
            // `ENDSEC;` closes an open `HEADER;` (never synthesising one), and `DATA;` only
            // opens the DATA section when `HEADER;` was actually opened and closed.
            if (endsecUpper && header) { header = false; headerEnded = true; }
            inData = false;
            if (dataUpper && byte === 59 && headerEnded && !header) {
              data = true; inData = true;
            }
            depth = byte === 40 ? 1 : 0; lastSyntax = byte; prevByte = byte;
            i++; continue;
          }
          if (endsecSawNl) {
            endsecWatch = 'afterSep'; endsecOrigin = 'nl'; endsecSawNl = false; continue;
          }
          endsecWatch = 'none';
        }

        if (byte === 39) {
          i++;
          if (s3 === 0x5c && s2 === 0x53 && s1 === 0x5c) { s3 = s2; s2 = s1; s1 = 39; continue; }
          if (i < buf.length && buf[i] === 39) { s3 = s1; s2 = 39; s1 = 39; i++; continue; }
          lenientCheck = 'start'; lenientCheckSawNl = false; continue;
        }
        if (byte === 10 || byte === 13) { endsecWatch = 'afterSep'; endsecOrigin = 'nl'; endsecSawNl = false; }
        else if (byte === 59) { endsecWatch = 'afterSep'; endsecOrigin = 'semi'; endsecSawNl = false; }
        s3 = s2; s2 = s1; s1 = byte; i++; continue;
      }

      if (quoteCheck !== 'none') {
        if (isSpaceByte(byte)) {
          if (quoteCheck === 'start') quoteCheck = quoteCheckDepth > 0 && (byte === 10 || byte === 13) ? 'nl' : 'trivia';
          else if (quoteCheck === 'nl' && byte !== 10 && byte !== 13) quoteCheck = 'trivia';
          prevByte = byte; i++; continue;
        }
        if (opensCommentAt(buf, i)) { quoteCheck = 'trivia'; mode = 'comment'; commentStar = false; i += 2; continue; }
        const valid = quoteCheckDepth > 0
          ? isParamClose(byte) || (quoteCheck === 'nl' && byte === 39)
          : isHeaderAnchorClose(byte);
        if (!valid) return null;
        quoteCheck = 'none';
      }

      if (afterFooter) {
        if (isSpaceByte(byte)) { prevByte = byte; i++; continue; }
        if (opensCommentAt(buf, i)) { mode = 'comment'; commentStar = false; i += 2; continue; }
        return { data, footer: false, dataContent };
      }

      if (pendingKeyword !== null) {
        if (isSpaceByte(byte)) { prevByte = byte; i++; continue; }
        if (opensCommentAt(buf, i)) { mode = 'comment'; commentStar = false; i += 2; continue; }
        if (byte === 59) {
          const kw = pendingKeyword; pendingKeyword = null; prevByte = 59; i++;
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

      if (opensCommentAt(buf, i)) { mode = 'comment'; commentStar = false; i += 2; continue; }
      if (byte === 39) {
        if (inData) dataContent = true;
        if (!data && !lenientHeader) {
          sawHeaderQuote = true;
          if (headerDirty) return null;
          mode = 'string';
        } else if (!data) {
          mode = 'lenientString'; lenientCheck = 'none'; lenientCheckSawNl = false; endsecWatch = 'none';
        } else {
          mode = 'string';
        }
        quotePending = false; s3 = -1; s2 = -1; s1 = -1; i++; continue;
      }
      if (byte === 40) { depth++; lastSyntax = 40; if (inData) dataContent = true; prevByte = 40; i++; continue; }
      if (byte === 41) {
        depth--;
        if (!lenientHeader && !data && depth < 0) { headerDirty = true; if (sawHeaderQuote) return null; }
        lastSyntax = 41; if (inData) dataContent = true; prevByte = 41; i++; continue;
      }
      if (byte === 59 && !data) {
        if (!lenientHeader && depth > 0) { headerDirty = true; if (sawHeaderQuote) return null; }
        depth = 0;
      }
      if (depth === 0 && lastSyntax === 59 && !(prevByte >= 0 && isIdentByte(prevByte))) {
        if (byte === 72 && matchesWordAt(buf, i, 'HEADER')) { pendingKeyword = 'HEADER'; prevByte = 82; i += 6; continue; }
        if (byte === 69 && matchesWordAt(buf, i, 'ENDSEC')) { pendingKeyword = 'ENDSEC'; prevByte = 67; i += 6; continue; }
        if (byte === 68 && headerEnded && !header && matchesWordAt(buf, i, 'DATA')) { pendingKeyword = 'DATA'; prevByte = 65; i += 4; continue; }
        if (byte === 69 && matchesWordAt(buf, i, 'END-ISO-10303-21')) { pendingKeyword = 'END-ISO-10303-21'; prevByte = 49; i += 16; continue; }
      }
      if (!isSpaceByte(byte)) { lastSyntax = byte; if (inData) dataContent = true; }
      prevByte = byte; i++;
    }
  }

  if (mode !== 'normal') return !lenientHeader && !data ? null : { data, footer: false, dataContent };
  if (!lenientHeader && !data && sawHeaderQuote) return null;
  if (pendingKeyword !== null && inData) dataContent = true;
  return { data, footer: afterFooter, dataContent };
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
  return scanEnvelopeSource(source, step, false)
    ?? scanEnvelopeSource(source, step, true)
    ?? { data: false, footer: false, dataContent: false };
}
