/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Typed-array allocation, sorting, and chunked packing helpers for
 * `CompactEntityIndexBuilder` and `buildCompactEntityIndex*`.
 */

import { yieldToEventLoop } from '@ifc-lite/data';
import { checkByteSpan } from './checked-byte-span.js';
import { checkedExpressId } from './express-id.js';
import { internType, widenTypeIndices, type CompactEntityIndexColumns, type TypeIndexArray } from './compact-entity-index-columns.js';
import type { EntityRef } from './types.js';

export interface GrownBuilderColumns {
  expressIds: Uint32Array;
  byteOffsets: Uint32Array;
  byteLengths: Uint32Array;
  typeIndices: TypeIndexArray;
  capacity: number;
}

/**
 * Grow parallel builder typed-array columns by 2x (minimum 1024 entries).
 */
export function growBuilderColumns(
  expressIds: Uint32Array,
  byteOffsets: Uint32Array,
  byteLengths: Uint32Array,
  typeIndices: TypeIndexArray,
  capacity: number,
): GrownBuilderColumns {
  const newCap = Math.max(capacity * 2, 1024);
  const copyU32 = (old: Uint32Array) => {
    const a = new Uint32Array(newCap);
    a.set(old);
    return a;
  };
  const copyTypes = (old: TypeIndexArray): TypeIndexArray => {
    const a = old instanceof Uint32Array ? new Uint32Array(newCap) : new Uint16Array(newCap);
    a.set(old);
    return a;
  };
  return {
    expressIds: copyU32(expressIds),
    byteOffsets: copyU32(byteOffsets),
    byteLengths: copyU32(byteLengths),
    typeIndices: copyTypes(typeIndices),
    capacity: newCap,
  };
}

/**
 * Finalize builder columns by sorting out-of-order entries stably (#7675) or slicing
 * already-sorted arrays down to `count`.
 */
export function sortAndCompactBuilderColumns(
  count: number,
  expressIds: Uint32Array,
  byteOffsets: Uint32Array,
  byteLengths: Uint32Array,
  typeIndices: TypeIndexArray,
  typeStrings: string[],
): CompactEntityIndexColumns {
  // Check if already sorted (true for 99%+ of IFC files)
  let isSorted = true;
  for (let i = 1; i < count; i++) {
    if (expressIds[i] < expressIds[i - 1]) {
      isSorted = false;
      break;
    }
  }

  if (!isSorted) {
    // Build index array, sort it, then reorder all parallel arrays
    const indices = new Uint32Array(count);
    for (let i = 0; i < count; i++) indices[i] = i;
    indices.sort((a, b) => expressIds[a] - expressIds[b] || a - b);

    const sortedIds = new Uint32Array(count);
    const sortedOffsets = new Uint32Array(count);
    const sortedLens = new Uint32Array(count);
    const sortedTypes = typeIndices instanceof Uint32Array ? new Uint32Array(count) : new Uint16Array(count);
    for (let i = 0; i < count; i++) {
      const j = indices[i];
      sortedIds[i] = expressIds[j];
      sortedOffsets[i] = byteOffsets[j];
      sortedLens[i] = byteLengths[j];
      sortedTypes[i] = typeIndices[j];
    }
    return {
      expressIds: sortedIds,
      byteOffsets: sortedOffsets,
      byteLengths: sortedLens,
      typeIndices: sortedTypes,
      typeStrings,
    };
  }

  // Use slice() to create right-sized copies, allowing the builder's
  // potentially over-allocated buffers to be GC'd.
  return {
    expressIds: expressIds.slice(0, count),
    byteOffsets: byteOffsets.slice(0, count),
    byteLengths: byteLengths.slice(0, count),
    typeIndices: typeIndices.slice(0, count),
    typeStrings,
  };
}

/**
 * Pack an array of `EntityRef` objects synchronously into sorted compact columns.
 */
export function packEntityRefsColumns(entityRefs: EntityRef[]): CompactEntityIndexColumns {
  const count = entityRefs.length;

  // Check if already sorted by expressId (true for 99%+ of IFC files since
  // entities appear sequentially as #1, #2, #3...). This avoids a ~3-5s
  // .slice() + .sort() on 14M objects.
  let isSorted = true;
  for (let i = 1; i < count; i++) {
    if (entityRefs[i].expressId < entityRefs[i - 1].expressId) {
      isSorted = false;
      break;
    }
  }

  const sorted = isSorted ? entityRefs : entityRefs.slice().sort((a, b) => a.expressId - b.expressId);

  // Deduplicate type strings
  const typeStringMap = new Map<string, number>();
  const typeStrings: string[] = [];

  // Allocate typed arrays
  const expressIds = new Uint32Array(count);
  const byteOffsets = new Uint32Array(count);
  const byteLengths = new Uint32Array(count);
  let typeIndices: TypeIndexArray = new Uint16Array(count);

  for (let i = 0; i < count; i++) {
    const ref = sorted[i];
    checkByteSpan(ref.byteOffset, ref.byteLength);
    expressIds[i] = checkedExpressId(ref.expressId);
    byteOffsets[i] = ref.byteOffset;
    byteLengths[i] = ref.byteLength;

    const typeIdx = internType(typeStrings, typeStringMap, ref.type);
    typeIndices = widenTypeIndices(typeIndices, i, typeIdx);
    typeIndices[i] = typeIdx;
  }

  return {
    expressIds,
    byteOffsets,
    byteLengths,
    typeIndices,
    typeStrings,
  };
}

/**
 * Pack `EntityRef` objects into sorted compact columns while yielding to the event loop
 * between bounded work slices.
 */
export async function packEntityRefsColumnsAsync(
  entityRefs: EntityRef[],
  chunkSize: number = 8192,
  // A worker-local time budget bounds event-loop handoffs under stream contention.
  budgetMs: number = 50,
): Promise<CompactEntityIndexColumns> {
  const count = entityRefs.length;
  let chunkStart = performance.now();

  let isSorted = true;
  for (let i = 1; i < count; i++) {
    if ((i % chunkSize) === 0 && performance.now() - chunkStart >= budgetMs) {
      await yieldToEventLoop();
      chunkStart = performance.now();
    }
    if (entityRefs[i].expressId < entityRefs[i - 1].expressId) {
      isSorted = false;
      break;
    }
  }

  const sorted = isSorted ? entityRefs : entityRefs.slice().sort((a, b) => a.expressId - b.expressId);

  const typeStringMap = new Map<string, number>();
  const typeStrings: string[] = [];

  const expressIds = new Uint32Array(count);
  const byteOffsets = new Uint32Array(count);
  const byteLengths = new Uint32Array(count);
  let typeIndices: TypeIndexArray = new Uint16Array(count);
  chunkStart = performance.now();

  for (let i = 0; i < count; i++) {
    if ((i % chunkSize) === 0 && performance.now() - chunkStart >= budgetMs) {
      await yieldToEventLoop();
      chunkStart = performance.now();
    }
    const ref = sorted[i];
    checkByteSpan(ref.byteOffset, ref.byteLength);
    expressIds[i] = checkedExpressId(ref.expressId);
    byteOffsets[i] = ref.byteOffset;
    byteLengths[i] = ref.byteLength;

    const typeIdx = internType(typeStrings, typeStringMap, ref.type);
    typeIndices = widenTypeIndices(typeIndices, i, typeIdx);
    typeIndices[i] = typeIdx;
  }

  return {
    expressIds,
    byteOffsets,
    byteLengths,
    typeIndices,
    typeStrings,
  };
}
