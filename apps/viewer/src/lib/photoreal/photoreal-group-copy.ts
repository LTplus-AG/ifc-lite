/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { MeshData } from '@ifc-lite/geometry';
import type { SceneInstancedPiece } from '@ifc-lite/renderer';
import { copyInstancedPiece } from './photoreal-instanced-copy.js';
import type { PhotorealGroup } from './photoreal-scene.js';

export function* copyPhotorealGroup(
  chunk: { vertices: number; indices: number; pieces: readonly (MeshData | SceneInstancedPiece)[]; material: PhotorealGroup['material'] },
  id: string,
  anchor: readonly [number, number, number],
  copyWordsPerStep: number,
  workPerStep: number,
  pieceWork: number,
  precise: boolean,
): Generator<void, Omit<PhotorealGroup, 'positions'> & { positions: Float32Array | Float64Array }> {
  let gx0 = Infinity, gy0 = Infinity, gz0 = Infinity;
  let gx1 = -Infinity, gy1 = -Infinity, gz1 = -Infinity;
  const vertexWords = chunk.vertices * 3;
  const vertexBytes = vertexWords * Float32Array.BYTES_PER_ELEMENT;
  // One backing allocation per group, transferred with all three views.
  const positionBytes = precise ? vertexWords * Float64Array.BYTES_PER_ELEMENT : vertexBytes;
  const buffer = new ArrayBuffer(positionBytes + vertexBytes + chunk.indices * Uint32Array.BYTES_PER_ELEMENT);
  const positions = precise ? new Float64Array(buffer, 0, vertexWords) : new Float32Array(buffer, 0, vertexWords);
  const normals = new Float32Array(buffer, positionBytes, vertexWords);
  const indices = new Uint32Array(buffer, positionBytes + vertexBytes, chunk.indices);
  let work = 0;
  let v = 0;
  let i = 0;
  for (const md of chunk.pieces) {
    // f64 subtraction before the f32 store: origin and anchor may be km-scale.
    const dx = (md.origin?.[0] ?? 0) - anchor[0];
    const dy = (md.origin?.[1] ?? 0) - anchor[1];
    const dz = (md.origin?.[2] ?? 0) - anchor[2];
    const src = md.positions;
    if ('linear' in md) {
      const b: [number, number, number, number, number, number] = [gx0, gy0, gz0, gx1, gy1, gz1];
      yield* copyInstancedPiece(md, positions, normals, v * 3, dx, dy, dz, b, copyWordsPerStep);
      [gx0, gy0, gz0, gx1, gy1, gz1] = b;
    } else {
      for (let start = 0; start < src.length; start += copyWordsPerStep) {
        const end = Math.min(start + copyWordsPerStep, src.length);
        for (let k = start; k < end; k += 3) {
          const x = src[k] + dx, y = src[k + 1] + dy, z = src[k + 2] + dz;
          positions[v * 3 + k] = x; positions[v * 3 + k + 1] = y; positions[v * 3 + k + 2] = z;
          if (x < gx0) gx0 = x; if (x > gx1) gx1 = x;
          if (y < gy0) gy0 = y; if (y > gy1) gy1 = y;
          if (z < gz0) gz0 = z; if (z > gz1) gz1 = z;
        }
        normals.set(md.normals.subarray(start, end), v * 3 + start);
        if (end < src.length) yield;
      }
    }
    const base = v;
    const idx = md.indices;
    for (let start = 0; start < idx.length; start += copyWordsPerStep) {
      const end = Math.min(start + copyWordsPerStep, idx.length);
      for (let k = start; k < end; k++) indices[i + k] = idx[k] + base;
      if (end < idx.length) yield;
    }
    v += src.length / 3;
    i += idx.length;
    work += pieceWork + src.length + idx.length;
    if (work >= workPerStep) { work = 0; yield; }
  }
  const groupBounds: PhotorealGroup['bounds'] = gx0 <= gx1 ? { min: [gx0, gy0, gz0], max: [gx1, gy1, gz1] } : null;
  return { id, triangles: indices.length / 3, bounds: groupBounds, material: chunk.material, positions, normals, indices };
}
