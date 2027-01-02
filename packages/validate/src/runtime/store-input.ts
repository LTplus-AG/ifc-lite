/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isStepPageQuoteOperand, OPEN_FILE_REASONS, sourceAmbiguity } from '@ifc-lite/encoding';
import type { StepRecordSource } from './model.js';

export interface DataStoreInputIssue {
  /** `'open'` skips evaluation (ambiguity, missing DATA, dropped source); `'truncated'` keeps syntax findings while marking the report not-evaluated. */
  kind: 'open' | 'truncated';
  reason: string;
}

interface StepTextEnvelope {
  data: boolean;
  footer: boolean;
  dataContent: boolean;
}

const isSpace = (c: number): boolean =>
  c === 32 || c === 9 || c === 10 || c === 13 || c === 11 || c === 12;

const isSectionChar = (c: number): boolean =>
  (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 95 || c === 45;

function* stepSourceChunks(source: StepRecordSource['source']): Generator<string> {
  if (!source.slice || source.byteLength === undefined) {
    yield source.decodeUtf8(0, source.byteLength ?? Infinity);
    return;
  }
  const chunkSize = 1 << 20;
  let start = 0;
  while (start < source.byteLength) {
    let end = Math.min(start + chunkSize, source.byteLength);
    for (const byte of source.slice(end, Math.min(end + 3, source.byteLength))) {
      if ((byte & 0xc0) !== 0x80) break;
      end++;
    }
    yield source.decodeUtf8(start, end);
    start = end;
  }
}

function inspectStepTextEnvelope(chunks: Iterable<string>): StepTextEnvelope {
  type ScanMode = 'code' | 'slash' | 'comment' | 'comment_star' | 'string' | 'string_quote';
  const scan: { mode: ScanMode } = { mode: 'code' };
  let carried = '';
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

  const processCode = (c: number): boolean => {
    if (sawFooter) {
      if (isSpace(c)) return true;
      if (c === 47) { scan.mode = 'slash'; return true; }
      return false;
    }
    if (dataParamsDepth > 0) {
      if (c === 39) { scan.mode = 'string'; return true; }
      if (c === 47) { scan.mode = 'slash'; return true; }
      if (c === 40) { dataParamsDepth++; return true; }
      if (c === 41 && --dataParamsDepth === 0) pending = 'DATA_DONE';
      return true;
    }
    if (c === 47) {
      if (wordOpen) sealWord();
      scan.mode = 'slash';
      return true;
    }
    if (wordOpen) {
      if (isSectionChar(c)) {
        if (wordBuf.length < 20) wordBuf += String.fromCharCode(c);
        else { cancelPending(); lastSyntax = c; }
        return true;
      }
      sealWord();
    }
    if (pending !== '') {
      if (isSpace(c)) return true;
      if (c === 59) {
        if (pending === 'HEADER') { if (inData) dataContent = true; header = true; }
        else if (pending === 'ENDSEC') { if (header) { header = false; headerEnded = true; } inData = false; }
        else if (pending === 'DATA' || pending === 'DATA_DONE') { if (inData) dataContent = true; data = true; inData = true; }
        else if (pending === 'END-ISO-10303-21') sawFooter = true;
        pending = '';
        lastSyntax = 59;
        return true;
      }
      if (c === 40 && pending === 'DATA') { pending = 'DATA_PARAMS'; dataParamsDepth = 1; return true; }
      cancelPending();
    }
    if (c === 39) { if (inData) dataContent = true; scan.mode = 'string'; return true; }
    if (isSpace(c)) return true;
    if (c === 40) { depth++; lastSyntax = 40; if (inData) dataContent = true; return true; }
    if (c === 41) { depth--; lastSyntax = 41; if (inData) dataContent = true; return true; }
    if (c === 59) { if (!data) depth = 0; lastSyntax = 59; if (inData) dataContent = true; return true; }
    if (depth === 0 && lastSyntax === 59 && (c === 72 || c === 69 || c === 68 || c === 100)) {
      wordBuf = String.fromCharCode(c);
      wordOpen = true;
      return true;
    }
    lastSyntax = c;
    if (inData) dataContent = true;
    return true;
  };

  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i++) {
      const c = chunk.charCodeAt(i);
      if (scan.mode === 'comment') {
        if (c === 42) scan.mode = 'comment_star';
        continue;
      }
      if (scan.mode === 'comment_star') {
        if (c === 47) scan.mode = 'code';
        else if (c !== 42) scan.mode = 'comment';
        continue;
      }
      if (scan.mode === 'string') {
        if (c === 39) {
          const operand = i < 3
            ? isStepPageQuoteOperand(carried + chunk.slice(0, i), carried.length + i)
            : isStepPageQuoteOperand(chunk, i);
          if (!operand) scan.mode = 'string_quote';
        }
        continue;
      }
      if (scan.mode === 'string_quote') {
        if (c === 39) { scan.mode = 'string'; continue; }
        // In a damaged HEADER, an unescaped apostrophe is followed by ordinary text, not a delimiter.
        if (!data && !isSpace(c) && c !== 44 && c !== 41 && c !== 59 && c !== 47 && c !== 123 && c !== 125) {
          scan.mode = 'string';
          continue;
        }
        scan.mode = 'code';
        if (dataParamsDepth === 0) lastSyntax = 39;
        if (!processCode(c)) return { data, footer: false, dataContent };
        continue;
      }
      if (scan.mode === 'slash') {
        if (c === 42) { scan.mode = 'comment'; continue; }
        scan.mode = 'code';
        if (sawFooter) return { data, footer: false, dataContent };
        if (dataParamsDepth === 0) { cancelPending(); lastSyntax = 47; if (inData) dataContent = true; }
        if (!processCode(c)) return { data, footer: false, dataContent };
        continue;
      }
      if (!processCode(c)) return { data, footer: false, dataContent };
    }
    carried = (carried + chunk.slice(-3)).slice(-3);
  }

  if (scan.mode === 'comment' || scan.mode === 'comment_star' || scan.mode === 'string') {
    return { data, footer: false, dataContent };
  }
  if (scan.mode === 'slash') {
    if (sawFooter) return { data, footer: false, dataContent };
    if (inData && dataParamsDepth === 0) dataContent = true;
  }
  return { data, footer: sawFooter, dataContent };
}

function hasAnyEntity(store: StepRecordSource): boolean {
  if (typeof store.entityCount === 'number') return store.entityCount > 0;
  // @raw-entity-enumeration-ok STEP input gate checks whether the physical parsed store carries any indexed entities when entityCount is omitted.
  return !store.entityIndex.byId.keys()[Symbol.iterator]().next().done;
}

/**
 * Full Q411 input readability gate shared by `validateDataStore` and `Model.fromDataStore`.
 * Leaves partial-read `scanWarnings` gentle while refusing unreadable STEP stores.
 */
export function inspectDataStoreInput(store: StepRecordSource): DataStoreInputIssue | undefined {
  if (store.sourceKind === 'step' && store.source.byteLength === 0 && hasAnyEntity(store)) {
    return { kind: 'open', reason: 'The model has no retained STEP source bytes to check.' };
  }
  const ambiguity = store.sourceKind === 'tabular'
    ? undefined
    : sourceAmbiguity(store.source, store.sourceKind === 'step' ? { step: true } : undefined);
  if (ambiguity) {
    return { kind: 'open', reason: OPEN_FILE_REASONS[ambiguity] };
  }
  if (store.sourceKind === 'step' && store.source.byteLength !== 0) {
    const envelope = inspectStepTextEnvelope(stepSourceChunks(store.source));
    if (!envelope.footer) {
      return {
        kind: 'truncated',
        reason: 'The model is truncated: it has no END-ISO-10303-21; terminator, so any check would describe only the part that arrived.',
      };
    }
    if (!envelope.data) {
      return { kind: 'open', reason: 'The model has no DATA section, so it contains no IFC entities.' };
    }
    if (!hasAnyEntity(store) && envelope.dataContent) {
      return {
        kind: 'open',
        reason: 'The model has no record the parser can read in its DATA section, so it contains no IFC entities.',
      };
    }
  }
  return undefined;
}
