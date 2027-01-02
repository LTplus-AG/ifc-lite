/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The whole-file record scan as number columns, through
 * `IfcAPI.scanEntityIndexShard`, instead of one JavaScript object per record.
 *
 * It answers only when the columns hold exactly what the record scans
 * (`scanEntitiesFastBytes`, `StepTokenizer.scanEntitiesFast`) would return, in
 * the same file order and with nothing to report. In every other case it
 * returns null and the caller's own scan runs, with its own counts and
 * messages. What the Rust and the TypeScript scan read differently without a
 * report is refused here: a damaged header, a record that is not
 * `#id=KEYWORD(`, a trailing comment before `;`, and a `'` or `#` between
 * records.
 *
 * The file goes to wasm in blocks, so the engine's memory, which never shrinks,
 * does not grow by the size of the file.
 */

import type { ScannedEntityColumns } from './entity-refs-from-index.js';
import { readHeader } from './step-header-quotes.js';
import { isKeywordLeadByte, isSpaceByte, skipGap } from './step-lexing.js';
import { StepTokenizer } from './tokenizer.js';

/** What `scanEntityIndexShard` returns; offsets count from the start of the block. */
interface BlockColumns {
  ids: Uint32Array;
  starts: Uint32Array;
  lengths: Uint32Array;
  typeIndices: Uint16Array;
  typeStrings: string[];
  /** Start of the first record at or after the range end, -1 without one. */
  handoff: number;
  oversizedIdStarts: Uint32Array;
  malformedStarts: Uint32Array;
}

interface ScannedBlock {
  block: BlockColumns;
  sliceLength: number;
}

/** The method is looked up on the caller's `wasmApi`; an engine without it keeps the record scan. */
interface ColumnScanApi {
  scanEntityIndexShard?: (data: Uint8Array, rangeStart: number, rangeEnd: number, withTypes: boolean) => unknown;
}

const BLOCK_BYTES = 16 << 20;
/** Read past a block's end for the record that crosses it; grown 16x while that record does not end. */
const MARGIN_BYTES = 1 << 18;
const MAX_MARGIN_BYTES = 1 << 26;

const KEYWORD = /^[A-Za-z][A-Za-z0-9_]*$/;
const QUOTE = 0x27;
const HASH = 0x23;
const EQUALS = 0x3d;
const LPAREN = 0x28;
const RPAREN = 0x29;

export function scanColumnsWithWasm(
  api: object | undefined, bytes: Uint8Array, blockBytes = BLOCK_BYTES, marginBytes = MARGIN_BYTES,
): ScannedEntityColumns | null {
  const scanApi: ColumnScanApi | undefined = api;
  if (typeof scanApi?.scanEntityIndexShard !== 'function' || readHeader(bytes) === 'damaged') return null;
  const blocks: BlockColumns[] = [];
  const typeStrings: string[] = [];
  const typeOf = new Map<string, number>();
  let rows = 0;
  let recordEnd = 0;
  try {
    for (let at = 0; at >= 0 && at < bytes.length;) {
      const base = Math.max(0, at - 1); // one byte before a later block, so the scan does not look for a header there
      const to = Math.min(bytes.length, at + blockBytes);
      const scanned = scanBlock(scanApi, bytes, base, at, to, marginBytes);
      if (!scanned || (rows === 0 && !firstRecordAgrees(bytes, scanned.block))) return null;
      const { block, sliceLength } = scanned;
      const end = acceptRecords(bytes, base, recordEnd, rows === 0, block);
      if (end < 0) return null;
      recordEnd = end;
      let nextAt = -1;
      if (block.handoff !== -1) {
        if (!Number.isSafeInteger(block.handoff) || block.handoff < to - base || block.handoff >= sliceLength) {
          return null;
        }
        nextAt = base + block.handoff;
        if (nextAt <= at || nextAt < recordEnd || nextAt >= bytes.length || bytes[nextAt] !== HASH) return null;
      }
      // Two spellings of one keyword are one type, named in upper case.
      const types = block.typeStrings.map((name) => {
        const upper = name.toUpperCase();
        let index = typeOf.get(upper);
        if (index === undefined) typeOf.set(upper, index = typeStrings.push(upper) - 1);
        return index;
      });
      if (typeStrings.length > 0x10000) return null;
      for (let i = 0; i < block.ids.length; i++) {
        block.starts[i] += base;
        block.typeIndices[i] = types[block.typeIndices[i]];
      }
      blocks.push(block);
      rows += block.ids.length;
      at = nextAt;
    }
  } catch (error) {
    console.warn('[IfcParser] WASM column scan failed, falling back to the record scan:', error);
    return null;
  }
  if (rows === 0 || holdsQuoteOrHash(bytes, recordEnd, bytes.length)) return null;
  return joinBlocks(blocks, rows, typeStrings);
}

/** Scan `[from, to)`, with more bytes behind it until the record that crosses `to` is whole; null if refused. */
function scanBlock(
  api: ColumnScanApi, bytes: Uint8Array, base: number, from: number, to: number, marginBytes: number,
): ScannedBlock | null {
  const rangeStart = from - base;
  const rangeEnd = to - base;
  for (let margin = marginBytes; ; margin = Math.min(margin * 16, MAX_MARGIN_BYTES)) {
    const readTo = Math.min(bytes.length, to + margin);
    const sliceLength = readTo - base;
    const block = api.scanEntityIndexShard!(bytes.subarray(base, readTo), rangeStart, rangeEnd, true);
    if (!isBlockColumns(block) || block.oversizedIdStarts.length > 0) return null;
    if (block.handoff !== -1 && (block.handoff < rangeEnd || block.handoff >= sliceLength)) return null;
    // A record cut by the end of these bytes is reported as malformed, or there is no next record at all.
    if (block.malformedStarts.length === 0 && (block.handoff >= 0 || readTo === bytes.length)) {
      return { block, sliceLength };
    }
    if (readTo === bytes.length || margin >= MAX_MARGIN_BYTES) return null;
  }
}

/** Whether the tokenizer, which reads the header by its own rule, finds the same first record and reports nothing. */
function firstRecordAgrees(bytes: Uint8Array, block: BlockColumns): boolean {
  if (block.ids.length === 0) return false;
  const tokenizer = new StepTokenizer(bytes.subarray(0, block.starts[0] + block.lengths[0]));
  const found = [...tokenizer.scanEntitiesFast()];
  return found.length === 1 && found[0].expressId === block.ids[0] && found[0].offset === block.starts[0]
    && found[0].length === block.lengths[0] && tokenizer.oversizedIdCount + tokenizer.malformedRecordCount === 0;
}

/** Check each record's head, tail, and what stands before it. Returns the end of the last record, or -1. */
function acceptRecords(bytes: Uint8Array, base: number, recordEnd: number, first: boolean, block: BlockColumns): number {
  const { starts, lengths, typeIndices, typeStrings } = block;
  // UNKNOWN is the scanner's name for a keyword that is not UTF-8.
  if (!typeStrings.every((name) => typeof name === 'string' && KEYWORD.test(name) && name !== 'UNKNOWN')) return -1;
  const nameLengths = typeStrings.map((name) => name.length);
  let end = recordEnd;
  for (let i = 0; i < starts.length; i++) {
    const start = base + starts[i];
    if (start < end) return -1;
    if (!(first && i === 0) && holdsQuoteOrHash(bytes, end, start)) return -1;
    end = start + lengths[i];
    if (lengths[i] < 2 || end > bytes.length) return -1;
    let p = start + 1;
    while (p < end && bytes[p] >= 0x30 && bytes[p] <= 0x39) p++;
    const nameLength = nameLengths[typeIndices[i]];
    if (nameLength === undefined) return -1;
    if (p + 1 + nameLength < end && bytes[p] === EQUALS && isKeywordLeadByte(bytes[p + 1]) && bytes[p + 1 + nameLength] === LPAREN) {
      p += 1 + nameLength;
    } else {
      p = skipGap(bytes, p, end); // white space or comments in the head: the scanner has found its `=`
      if (p < 0 || p >= end || bytes[p] !== EQUALS) return -1;
      p = skipGap(bytes, p + 1, end);
      if (p < 0 || p + nameLength >= end || !isKeywordLeadByte(bytes[p])) return -1;
      p = skipGap(bytes, p + nameLength, end);
      if (p < 0 || p >= end || bytes[p] !== LPAREN) return -1;
    }
    let q = end - 2;
    if (bytes[q] !== RPAREN) {
      while (q > p && isSpaceByte(bytes[q])) q--;
      if (bytes[q] !== RPAREN) return -1;
    }
    if (q <= p) return -1;
  }
  return end;
}

function holdsQuoteOrHash(bytes: Uint8Array, from: number, to: number): boolean {
  for (let p = from; p < to; p++) if (bytes[p] === QUOTE || bytes[p] === HASH) return true;
  return false;
}

function joinBlocks(blocks: BlockColumns[], rows: number, typeStrings: string[]): ScannedEntityColumns {
  const columns = {
    expressIds: new Uint32Array(rows), byteOffsets: new Uint32Array(rows),
    byteLengths: new Uint32Array(rows), typeIndices: new Uint16Array(rows), typeStrings,
  };
  let row = 0;
  for (const block of blocks) {
    columns.expressIds.set(block.ids, row);
    columns.byteOffsets.set(block.starts, row);
    columns.byteLengths.set(block.lengths, row);
    columns.typeIndices.set(block.typeIndices, row);
    row += block.ids.length;
  }
  return columns;
}

/** An engine that does not report refused or malformed records, or names no types, cannot be checked. */
function isBlockColumns(value: unknown): value is BlockColumns {
  if (typeof value !== 'object' || value === null) return false;
  const block = value as Partial<Record<keyof BlockColumns, unknown>>;
  const { ids, starts, lengths, typeIndices } = block;
  return ids instanceof Uint32Array && starts instanceof Uint32Array && lengths instanceof Uint32Array
    && typeIndices instanceof Uint16Array && Array.isArray(block.typeStrings)
    && typeof block.handoff === 'number' && Number.isSafeInteger(block.handoff)
    && block.oversizedIdStarts instanceof Uint32Array && block.malformedStarts instanceof Uint32Array
    && starts.length === ids.length && lengths.length === ids.length && typeIndices.length === ids.length;
}
