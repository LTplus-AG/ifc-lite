/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import type { BatchedMesh } from './types.js';

// Keep native indexOf/splice for small edits. A live iterator can observe
// membership between yields, so only batch the scene's plain arrays.
const MIN_BULK = 8;
export function bulkRetirement(meshes: Iterable<MeshData>): boolean {
  return Array.isArray(meshes) && meshes.length >= MIN_BULK && meshes[Symbol.iterator] === Array.prototype.values;
}

export function retireEntry(batch: BatchedMesh, id: number): void {
  const at = batch.expressIds.indexOf(id);
  if (at < 0) return;
  batch.expressIds.splice(at, 1);
  batch.modelIndices?.splice(at, 1);
  batch.entryRevision!++;
}

/** Remove the first N entries of each departing ID, exactly as repeated
 * indexOf would. Preserve order and the identity of both parallel arrays. */
export function retireEntries(batch: BatchedMesh, leaving: readonly MeshData[]): void {
  const { expressIds, modelIndices } = batch;
  // Splicing outside a shorter model array leaves its length unchanged.
  if (leaving.length < MIN_BULK || (modelIndices && modelIndices.length !== expressIds.length)) {
    for (const mesh of leaving) retireEntry(batch, mesh.expressId);
    return;
  }
  const counts = new Map<number, number>();
  for (const { expressId } of leaving) {
    // indexOf never matches NaN, even to another NaN.
    if (!Number.isNaN(expressId)) counts.set(expressId, (counts.get(expressId) ?? 0) + 1);
  }
  let write = 0;
  for (let read = 0; read < expressIds.length; read++) {
    const id = expressIds[read];
    const remaining = counts.get(id);
    if (remaining) {
      counts.set(id, remaining - 1);
      batch.entryRevision!++;
      continue;
    }
    if (write !== read) {
      expressIds[write] = id;
      if (modelIndices) {
        // Match splice: a hole stays absent, even over a populated slot.
        if (read in modelIndices) modelIndices[write] = modelIndices[read];
        else delete modelIndices[write];
      }
    }
    write++;
  }
  expressIds.length = write;
  if (modelIndices) modelIndices.length = write;
}
