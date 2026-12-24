/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { EntityBlockIndex } from './entity-block-index.js';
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
}

export const MAX_BLOCK_READ_BYTES = 2 * 1024 * 1024;

/** Coalesced batch fetch capped by cumulative decoded UTF-16 byte budget. An aborted `signal` stops it before the next read. */
export async function fetchStepRecords(
  file: UnboundedFileReader,
  blocks: EntityBlockIndex,
  ids: readonly number[],
  maxBytes: number,
  signal?: AbortSignal,
): Promise<LocatedRecordBatchResult> {
  const records = new Map<number, LocatedStepRecord>();
  if (ids.length === 0) return { records, usedBytes: 0, truncated: false };
  const remaining = new Set<number>();
  for (const v of ids) { const uid = v >>> 0; if (uid > 0) remaining.add(uid); }
  if (remaining.size === 0) return { records, usedBytes: 0, truncated: false };
  const sorted = Uint32Array.from(remaining).sort((a, b) => a - b);
  const spans = blocks.coalesceSpansForSortedIds(sorted);
  let usedBytes = 0;
  let truncated = false;
  for (const sp of spans) {
    signal?.throwIfAborted();
    if (remaining.size === 0 || truncated) break;
    if (sp.byteLength <= 0 || sp.byteLength > MAX_BLOCK_READ_BYTES) { truncated = true; continue; }
    if (usedBytes >= maxBytes) { truncated = true; break; }
    const bytes = new Uint8Array(await file.slice(sp.start, sp.start + sp.byteLength).arrayBuffer());
    for (const [id, rec] of findStepRecordsInBlock(bytes, remaining)) {
      const recBytes = rec.body.length * 2 + 128;
      if (usedBytes + recBytes > maxBytes) { truncated = true; break; }
      records.set(id, { ...rec, byteOffset: sp.start + rec.localOffset });
      remaining.delete(id);
      usedBytes += recBytes;
    }
  }
  return { records, usedBytes, truncated };
}
