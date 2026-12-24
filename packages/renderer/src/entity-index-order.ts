/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The order the elements of one merged batch are drawn in (#14934).
 *
 * Inside one draw call the triangles come in index order, and that decides how
 * see-through elements blend and which of two surfaces at one depth is seen. A
 * batch's meshes are in the order they arrived from the parallel workers, so
 * its indices are written by entity id instead.
 *
 * Only the indices are. The vertices, the batch's `expressIds` and its bucket's
 * `meshData` stay as they arrived and keep pairing by position, which moving,
 * colouring, picking and a stored scene rely on. It also leaves a finalize free
 * to copy the vertices of its fragments whole (`scene-stream-assembly.ts`).
 */

import type { MeshData } from '@ifc-lite/geometry';

export type OrderedMesh = Pick<MeshData, 'expressId' | 'modelIndex' | 'positions' | 'indices' | 'origin'> & { readonly normals?: MeshData['normals'] };

function compareArrays(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length) return a.length - b.length;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! < b[i]! ? -1 : 1;
  return 0;
}

/** Two meshes of one entity: by what they hold. 0 only for two that draw the same. */
function compareContents(a: OrderedMesh, b: OrderedMesh): number {
  return (a.modelIndex ?? 0) - (b.modelIndex ?? 0)
    || a.indices.length - b.indices.length || a.positions.length - b.positions.length
    || compareArrays(a.origin ?? [0, 0, 0], b.origin ?? [0, 0, 0])
    || compareArrays(a.positions, b.positions) || compareArrays(a.normals ?? [], b.normals ?? []) || compareArrays(a.indices, b.indices);
}

const compareMeshes = (a: OrderedMesh, b: OrderedMesh): number => a.expressId - b.expressId || compareContents(a, b);

/** The places in `meshes` in the order to draw them, or null when they are in that order already. */
export function entityIndexOrder(meshes: readonly OrderedMesh[]): Uint32Array | null {
  let at = 1;
  while (at < meshes.length && compareMeshes(meshes[at - 1]!, meshes[at]!) <= 0) at++;
  if (at >= meshes.length) return null;
  const count = meshes.length;
  let largest = 0;
  for (let i = 0; i < count; i++) largest = Math.max(largest, Math.abs(meshes[i]!.expressId));
  // Whole numbers in a typed array sort several times faster than objects through a comparator. Id times count is
  // only exact up to 2^53 (ids near 2^32 with over two million meshes pass it); a rounded one would name a wrong place.
  if (!Number.isSafeInteger(largest * count + count)) {
    return Uint32Array.from(meshes.keys()).sort((a, b) => compareMeshes(meshes[a]!, meshes[b]!) || a - b);
  }
  // The runs of one entity are settled after.
  const keys = new Float64Array(count);
  for (let i = 0; i < count; i++) keys[i] = meshes[i]!.expressId * count + i;
  keys.sort();
  const order = new Uint32Array(count);
  for (let i = 0; i < count; i++) order[i] = ((keys[i]! % count) + count) % count; // an id can be negative
  for (let from = 0; from < count;) {
    const id = meshes[order[from]!]!.expressId;
    let to = from + 1;
    while (to < count && meshes[order[to]!]!.expressId === id) to++;
    if (to - from > 1) order.set([...order.subarray(from, to)].sort((a, b) => compareContents(meshes[a]!, meshes[b]!) || a - b), from);
    from = to;
  }
  return order;
}

/** The merged indices of `meshes`, whose vertices are written one after the other: in `order`, or as they stand when null. */
export function mergedIndices(meshes: readonly Pick<MeshData, 'positions' | 'indices'>[], indexCount: number, order: Uint32Array | null): Uint32Array {
  const out = new Uint32Array(indexCount), bases = new Uint32Array(meshes.length);
  for (let m = 1; m < meshes.length; m++) bases[m] = bases[m - 1]! + meshes[m - 1]!.positions.length / 3;
  for (let n = 0, at = 0; n < meshes.length; n++) {
    const m = order ? order[n]! : n, source = meshes[m]!.indices, base = bases[m]!, length = source.length;
    for (let i = 0; i < length; i++) out[at + i] = source[i]! + base;
    at += length;
  }
  return out;
}
