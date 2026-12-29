/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { EntityBlock, EntityBlockIndex } from './entity-block-index.js';
import { findStepRecordsInBlock, type DecodedStepRecord } from './step-record-decode.js';
import type { BudgetedRecordBatchResult } from './unbounded-hydration-extract.js';

export interface UnboundedFileReader {
  readonly size: number;
  slice(start?: number, end?: number): { arrayBuffer(): Promise<ArrayBuffer> };
}

/** A record with its place in the file. */
export type LocatedStepRecord = DecodedStepRecord & { byteOffset: number };

export interface LocatedRecordBatchResult extends BudgetedRecordBatchResult {
  records: Map<number, LocatedStepRecord>;
  /** The ids that can stand in a place that was not read. `truncated` says that there are some. */
  unread: Set<number>;
}

/** What one call may cost in a file where the ids say little about the place of a record. */
export interface FetchLimits { probes: number; readBytes: number }
/** For a single record. The mesher allows a tile as much. */
export const RECORD_LIMITS: FetchLimits = { probes: 262_144, readBytes: 64 * 1024 * 1024 };
/** For many records: a block of 256 KiB for each of about a thousand. */
const BATCH_LIMITS: FetchLimits = { probes: 262_144, readBytes: 256 * 1024 * 1024 };

const MAX_JOINED_READ_BYTES = 2 * 1024 * 1024;
const MAX_GAP_BYTES = 64 * 1024;
/** Read of one block at most, as for the mesher. A longer one holds a single long record or a long comment. */
export const MAX_BLOCK_READ_BYTES = 4 * 1024 * 1024;

/** A record could not be looked for in every place where it can stand. That does not mean that the file lacks it. */
export class UnreadRecordError extends Error {
  constructor(readonly expressId: number) {
    super(`#${expressId} could not be looked for in the whole file`);
    this.name = 'UnreadRecordError';
  }
}

/** Neighbouring blocks in one read. A block that is too long comes alone. */
function* joinedReads(blocks: readonly EntityBlock[]): Generator<{ start: number; end: number; tooLong?: EntityBlock }> {
  let read: { start: number; end: number } | undefined;
  for (const block of blocks) {
    const { start } = block, end = start + block.byteLength;
    if (read && start <= read.end + MAX_GAP_BYTES && end - read.start <= MAX_JOINED_READ_BYTES) {
      read.end = Math.max(read.end, end);
      continue;
    }
    if (read) yield read;
    read = { start, end };
    if (block.byteLength > MAX_BLOCK_READ_BYTES) {
      yield { start, end: start + MAX_BLOCK_READ_BYTES, tooLong: block };
      read = undefined;
    }
  }
  if (read) yield read;
}

/** A scout read can finish after duplicate replay replaced its index (#14979).
 * Retry once on that transition only. A closed session is never ready. */
export function readAcrossReplay<T>(store: { isIndexReady(): boolean }, read: () => Promise<T>): Promise<T> {
  if (store.isIndexReady()) return read();
  return read().then(
    result => store.isIndexReady() ? read() : result,
    (error: unknown) => {
      if (error instanceof UnreadRecordError && store.isIndexReady()) return read();
      throw error;
    },
  );
}

export async function readSingleRecord(
  file: UnboundedFileReader, blocks: EntityBlockIndex, uid: number, signal?: AbortSignal,
): Promise<LocatedStepRecord | null> {
  const { records, truncated } = await fetchStepRecords(file, blocks, [uid], Infinity, signal, RECORD_LIMITS);
  const record = records.get(uid);
  if (!record && truncated) throw new UnreadRecordError(uid);
  return record ?? null;
}

/** Take the ids out of the sorted `ids` that `block` can hold. */
function takeIdsOf({ minId, maxId }: EntityBlock, ids: number[]): number[] {
  let lo = 0, hi = ids.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (ids[mid]! < minId) lo = mid + 1;
    else hi = mid;
  }
  let to = lo;
  while (to < ids.length && ids[to]! <= maxId) to++;
  return to > lo ? ids.splice(lo, to - lo) : [];
}

/**
 * Batch fetch capped by cumulative decoded UTF-16 byte budget, and by `limits`. Reads in the order of the file: of two
 * records with one number the first counts, as for the mesher. A record that can stand in a place that was not read is
 * left out and named in `unread`. An aborted `signal` stops it before the next read.
 */
export async function fetchStepRecords(
  file: UnboundedFileReader,
  blocks: EntityBlockIndex,
  ids: readonly number[],
  maxBytes: number,
  signal?: AbortSignal,
  limits = BATCH_LIMITS,
): Promise<LocatedRecordBatchResult> {
  signal?.throwIfAborted();
  const records = new Map<number, LocatedStepRecord>();
  const remaining = new Set<number>();
  for (const v of ids) { const uid = v >>> 0; if (uid > 0) remaining.add(uid); }
  const unread = new Set<number>();
  if (remaining.size === 0) return { records, usedBytes: 0, truncated: false, unread };
  const candidates = blocks.blocksInFileOrder(Uint32Array.from(remaining).sort(), limits.probes);
  if (!candidates) return { records, usedBytes: 0, truncated: true, unread: remaining };
  let usedBytes = 0, readBytes = 0;
  /** Reading ends before `from`. */
  const stopAt = (from: number) => {
    const left = [...remaining].sort((a, b) => a - b);
    for (const block of candidates) if (block.start >= from) for (const id of takeIdsOf(block, left)) unread.add(id);
  };
  for (const { start, end, tooLong } of joinedReads(candidates)) {
    signal?.throwIfAborted();
    if (remaining.size === 0) break;
    readBytes += end - start;
    if (usedBytes >= maxBytes || readBytes > limits.readBytes) { stopAt(start); break; }
    const bytes = new Uint8Array(await file.slice(start, end).arrayBuffer());
    signal?.throwIfAborted();
    let full = false;
    for (const [id, rec] of findStepRecordsInBlock(bytes, remaining)) {
      const recBytes = rec.body.length * 2 + 128;
      if (usedBytes + recBytes > maxBytes) { full = true; break; }
      records.set(id, { ...rec, byteOffset: start + rec.localOffset });
      remaining.delete(id);
      usedBytes += recBytes;
    }
    if (full) { stopAt(start); break; }
    if (!tooLong) continue;
    // Its end is not read. A record found further on might not be the first.
    for (const id of remaining) {
      if (id < tooLong.minId || id > tooLong.maxId) continue;
      remaining.delete(id);
      unread.add(id);
    }
  }
  return { records, usedBytes, truncated: unread.size > 0, unread };
}

/** Every record of `ids`, however many: budgeted batches, one after the other. Rejects when one could not be looked for in the whole file. */
export async function fetchAllStepRecords(
  ids: readonly number[], fetchBatch: (ids: readonly number[]) => Promise<LocatedRecordBatchResult>,
): Promise<Map<number, LocatedStepRecord>> {
  const all = new Map<number, LocatedStepRecord>();
  for (let rest = ids; ;) {
    const { records, unread } = await fetchBatch(rest);
    for (const [id, record] of records) all.set(id, record);
    const [missing] = unread;
    if (missing === undefined) return all;
    if (records.size === 0) throw new UnreadRecordError(missing);
    rest = rest.filter((id) => !all.has(id >>> 0));
  }
}
