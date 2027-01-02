/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ScannedEntityColumns } from './entity-refs-from-index.js';
import { CompactEntityIndex } from './compact-entity-index.js';
import { widenTypeIndices, type TypeIndexArray } from './compact-entity-index-columns.js';
import { yieldToEventLoop } from '@ifc-lite/data';

/** `rows` (all without it) by ascending id and, for equal ids, file order; a scan's columns are in file order.
 * Returns `rows` itself when they already are. A plain array, because its sort is quick on almost sorted ids. */
export function rowsInIdOrder(ids: Uint32Array, rows?: number[]): number[] | undefined {
  const count = rows ? rows.length : ids.length;
  for (let i = 1; i < count; i++) {
    if (rows ? ids[rows[i]] < ids[rows[i - 1]] : ids[i] < ids[i - 1]) {
      return (rows ? rows.slice() : Array.from({ length: count }, (_, row) => row)).sort((a, b) => ids[a] - ids[b] || a - b);
    }
  }
  return rows;
}

/** Select a stable subsequence without materializing EntityRefs (#3985).
 * The input is validated by its scan; `rows` gives the order if the input is not sorted by id.
 */
export async function selectEntityColumns(
  columns: ScannedEntityColumns,
  count: number,
  includeType?: (type: string) => boolean,
  rows?: ArrayLike<number>,
  chunkSize = 8192,
  budgetMs = 50,
): Promise<CompactEntityIndex> {
  const ids = new Uint32Array(count);
  const starts = new Uint32Array(count);
  const lengths = new Uint32Array(count);
  let types: TypeIndexArray = new Uint16Array(count);
  const typeStrings: string[] = [];
  const remap = new Map<number, number>();
  const includedTypes = includeType ? columns.typeStrings.map(includeType) : undefined;
  const inputCount = rows ? rows.length : columns.expressIds.length;
  let chunkStart = performance.now();
  let out = 0;
  for (let at = 0; at < inputCount; at++) {
    if (at % chunkSize === 0 && performance.now() - chunkStart >= budgetMs) {
      await yieldToEventLoop();
      chunkStart = performance.now();
    }
    const row = rows ? rows[at] : at;
    const sourceType = columns.typeIndices[row];
    if (includedTypes && !includedTypes[sourceType]) continue;
    let type = remap.get(sourceType);
    if (type === undefined) {
      type = typeStrings.length;
      typeStrings.push(columns.typeStrings[sourceType]);
      remap.set(sourceType, type);
    }
    ids[out] = columns.expressIds[row];
    starts[out] = columns.byteOffsets[row];
    lengths[out] = columns.byteLengths[row];
    types = widenTypeIndices(types, out, type);
    types[out] = type;
    out++;
  }
  return new CompactEntityIndex(ids, starts, lengths, types, typeStrings);
}
