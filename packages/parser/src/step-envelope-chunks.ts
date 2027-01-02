/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isSpaceByte } from './step-lexing.js';
import { readHeader } from './step-header-quotes.js';
import {
  findDamagedHeaderDataOffset,
  inspectStepEnvelope,
  isWordNeighbor,
  type StepEnvelope,
  type StepEnvelopeSource,
} from './step-envelope.js';

const STREAM_BLOCK_BYTES = 256 * 1024;
/** Match `HEADER_LIMIT` in `step-header-quotes.ts`. */
const HEADER_WINDOW_BYTES = 1 << 20;

const isSectionChar = (b: number): boolean =>
  isWordNeighbor(b) || b === 45;

type StreamLexMode = 'code' | 'slash' | 'comment' | 'comment_star' | 'string' | 'string_quote';

export interface StepEnvelopeChunkInit {
  headerEnded?: boolean;
  data?: boolean;
  inData?: boolean;
}

/**
 * Inspect a STEP envelope over arbitrary byte chunks in O(1) memory,
 * without materializing a compressed or streamed source into one buffer.
 */
export function inspectStepEnvelopeChunks(
  chunks: Iterable<Uint8Array>,
  init?: StepEnvelopeChunkInit,
): StepEnvelope {
  const lex: { mode: StreamLexMode } = { mode: 'code' };
  let pageEsc = 0;
  let depth = 0;
  let header = false;
  let headerEnded = init?.headerEnded ?? false;
  let data = init?.data ?? false;
  let inData = init?.inData ?? false;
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

function concatChunks(chunks: readonly Uint8Array[], totalLen: number): Uint8Array {
  if (chunks.length === 1) return chunks[0];
  const out = new Uint8Array(totalLen);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

/**
 * Inspect a STEP source without materializing a compressed or chunked source.
 * Uses the fast contiguous scanner for `Uint8Array` and resident sources, and
 * streams bounded blocks for compressed or chunked sources while preserving
 * damaged-header quote recovery (`step-header-quotes.ts`).
 */
export function inspectStepEnvelopeSource(source: Uint8Array | StepEnvelopeSource): StepEnvelope | undefined {
  if (source instanceof Uint8Array) return inspectStepEnvelope(source);
  const size = source.byteLength;
  if (source.isResident === true && typeof source.slice === 'function' && typeof size === 'number' && size > 0) {
    const raw = source.slice(0, size);
    if (raw.byteLength < size) return { data: false, footer: false, dataContent: false };
    return inspectStepEnvelope(raw);
  }
  if (typeof source.slice !== 'function' && typeof source.decodeUtf8 !== 'function') return undefined;
  const total = size ?? Infinity;
  if (total <= 0) return undefined;

  const encoder = new TextEncoder();
  let shortRead = false;
  const readBlocks = function* (): Generator<Uint8Array> {
    for (let start = 0; start < total;) {
      const end = Math.min(start + STREAM_BLOCK_BYTES, total);
      if (end <= start) return;
      const bytes = source.slice ? source.slice(start, end) : encoder.encode(source.decodeUtf8!(start, end));
      if (!bytes.length) {
        if (Number.isFinite(total)) shortRead = true;
        return;
      }
      yield bytes;
      start += source.slice ? bytes.length : end - start;
    }
  };

  const iter = readBlocks();
  const headChunks: Uint8Array[] = [];
  let headBytes = 0;
  let reachedEof = false;
  let nextCheckAt = STREAM_BLOCK_BYTES;
  let headerState: 'clean' | 'damaged' | 'open' = 'open';
  let dataOffset = -1;
  let headBuf: Uint8Array | undefined;

  while (headBytes < HEADER_WINDOW_BYTES) {
    const step = iter.next();
    if (step.done) {
      reachedEof = true;
      break;
    }
    headChunks.push(step.value);
    headBytes += step.value.length;
    if (headBytes >= nextCheckAt || headBytes >= HEADER_WINDOW_BYTES) {
      headBuf = concatChunks(headChunks, headBytes);
      if (headerState !== 'damaged') headerState = readHeader(headBuf);
      if (headerState === 'clean') break;
      if (headerState === 'damaged') {
        dataOffset = findDamagedHeaderDataOffset(headBuf);
        if (dataOffset >= 0) break;
      }
      nextCheckAt += STREAM_BLOCK_BYTES;
    }
  }

  if (shortRead) return { data: false, footer: false, dataContent: false };
  if (headBytes === 0) return undefined;
  if (!headBuf || headBuf.length !== headBytes) {
    headBuf = concatChunks(headChunks, headBytes);
    if (headerState !== 'damaged') headerState = readHeader(headBuf);
  }

  if (headerState === 'damaged') {
    if (reachedEof) return inspectStepEnvelope(headBuf);
    if (dataOffset < 0) dataOffset = findDamagedHeaderDataOffset(headBuf);
    if (dataOffset >= 0) {
      const tail = function* () {
        if (dataOffset < headBuf.length) yield headBuf.subarray(dataOffset);
        yield* iter;
      };
      const env = inspectStepEnvelopeChunks(tail(), { headerEnded: true, data: true, inData: true });
      return shortRead ? { ...env, footer: false } : env;
    }
  }

  const all = function* () {
    for (const chunk of headChunks) yield chunk;
    if (!reachedEof) yield* iter;
  };
  const env = inspectStepEnvelopeChunks(all());
  return shortRead ? { ...env, footer: false } : env;
}
