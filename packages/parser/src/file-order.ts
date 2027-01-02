/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * File-position ordering helpers (#16096).
 *
 * Pre-scanned entity indexes (`CompactEntityIndex`, `LazyByTypeMap`, OPFS CSR)
 * store columns sorted by ascending `expressId` for binary search. When a STEP
 * file writes records with non-ascending expressIds, readers that pick "the
 * first record in the file" (projects, units, map conversions, relationships)
 * must order by `byteOffset`, matching the JS scan and Rust core.
 *
 * All fast paths (0/1 elements, or already-monotonic byte offsets — 99%+ of
 * real files) perform zero heap allocations and zero sorting.
 */

import type { ScannedEntityColumns } from './entity-refs-from-index.js';
import type { EntityRef } from './types.js';

export interface ByteOffsetLookup {
  get(expressId: number): { byteOffset: number } | undefined;
  getByteRange?(expressId: number): { byteOffset: number } | undefined;
}

/** Source byte offset of `expressId`, or `Infinity` when absent (e.g. overlay-created records). */
export function byteOffsetOf(byId: ByteOffsetLookup | undefined, expressId: number): number {
  if (!byId) return Infinity;
  const range = byId.getByteRange ? byId.getByteRange(expressId) : byId.get(expressId);
  return range ? range.byteOffset : Infinity;
}

/** The id in `ids` with the smallest `byteOffset` (ties keep the earlier entry). */
export function firstIdByByteOffset(
  ids: readonly number[] | undefined,
  byId: ByteOffsetLookup | undefined,
): number | undefined {
  if (!ids || ids.length === 0) return undefined;
  if (ids.length === 1 || !byId) return ids[0];
  let bestId = ids[0];
  let bestOffset = byteOffsetOf(byId, bestId);
  for (let i = 1; i < ids.length; i++) {
    const id = ids[i];
    const offset = byteOffsetOf(byId, id);
    if (offset < bestOffset) {
      bestOffset = offset;
      bestId = id;
    }
  }
  return bestId;
}

/** Return `ids` ordered by ascending `byteOffset` (ties preserve input order); reuses `ids` when already ordered. */
export function orderIdsByByteOffset(
  ids: readonly number[],
  byId: ByteOffsetLookup | undefined,
): number[] {
  if (ids.length <= 1 || !byId) return ids as number[];
  let prev = byteOffsetOf(byId, ids[0]);
  let monotonic = true;
  for (let i = 1; i < ids.length; i++) {
    const off = byteOffsetOf(byId, ids[i]);
    if (off < prev) {
      monotonic = false;
      break;
    }
    prev = off;
  }
  if (monotonic) return ids as number[];
  return ids
    .map((id, index) => ({ id, offset: byteOffsetOf(byId, id), index }))
    .sort((a, b) => a.offset - b.offset || a.index - b.index)
    .map((entry) => entry.id);
}

/** True when `values` is non-decreasing. */
export function isMonotonicU32(values: Uint32Array): boolean {
  for (let i = 1; i < values.length; i++) {
    if (values[i] < values[i - 1]) return false;
  }
  return true;
}

/** Row permutation sorting `offsets` ascending (ties keep row index), or `undefined` when already monotonic. */
export function rowOrderByByteOffsets(offsets: Uint32Array): Uint32Array | undefined {
  if (offsets.length <= 1 || isMonotonicU32(offsets)) return undefined;
  const order = new Uint32Array(offsets.length);
  for (let i = 0; i < offsets.length; i++) order[i] = i;
  order.sort((a, b) => offsets[a] - offsets[b] || a - b);
  return order;
}

/** Row permutation sorting columnar/ref inputs by `byteOffset`, or `undefined` when already monotonic. */
export function rowOrderByByteOffsetInput(input: EntityRef[] | ScannedEntityColumns): Uint32Array | undefined {
  if (!Array.isArray(input)) return rowOrderByByteOffsets(input.byteOffsets);
  if (input.length <= 1) return undefined;
  let monotonic = true;
  for (let i = 1; i < input.length; i++) {
    if (input[i].byteOffset < input[i - 1].byteOffset) {
      monotonic = false;
      break;
    }
  }
  if (monotonic) return undefined;
  const order = new Uint32Array(input.length);
  for (let i = 0; i < input.length; i++) order[i] = i;
  order.sort((a, b) => input[a].byteOffset - input[b].byteOffset || a - b);
  return order;
}

/** Collect matching rows for one type group in ascending `byteOffset` order (called only on out-of-order buckets). */
export function sortIdsByRowOffsets(
  expressIds: Uint32Array,
  byteOffsets: Uint32Array,
  typeIndices: Uint16Array | Uint32Array,
  target: number,
  targets: ReadonlySet<number> | null,
): number[] {
  const rows: number[] = [];
  for (let i = 0; i < expressIds.length; i++) {
    const ti = typeIndices[i];
    if (targets ? targets.has(ti) : ti === target) rows.push(i);
  }
  rows.sort((a, b) => byteOffsets[a] - byteOffsets[b] || a - b);
  const out = new Array<number>(rows.length);
  for (let i = 0; i < rows.length; i++) out[i] = expressIds[rows[i]];
  return out;
}
