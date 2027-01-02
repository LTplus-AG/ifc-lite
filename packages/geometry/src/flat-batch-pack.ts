/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Packed vertex streams for a geometry worker's flat batch.
 *
 * A worker batch carries ~400 meshes. Sent as they are, every mesh brings
 * three typed arrays, each on its own transferred ArrayBuffer, and the main
 * thread deserializes ~1,200 views and buffers per batch inside the pool's
 * `onmessage`. Traced on Holter cold, that is ~290 ms of main-thread time
 * per load, on the critical path. Here the worker copies the positions,
 * normals and indices of a batch into ONE buffer each, and the main thread
 * gives every mesh `subarray` views of them. Every other field travels on the
 * mesh object exactly as before, so the `MeshData` the pool hands on is the
 * same object shape with the same values.
 *
 * A mesh is packed only when nothing else references its arrays the packing
 * would break. `appearanceSource` must be the worker's identity fence (both
 * index references the mesh's own `indices`, no corner map). It is rebuilt
 * on the views. Anything else (`entityIds`, a corner map, a foreign
 * `appearanceSource`) keeps the mesh on the object path, in its place in the
 * batch.
 */

import type { MeshData } from './types.js';
import { ownedWasmBuffer } from './wasm-owned-buffer.js';

export interface PackedFlatVertices {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  /** Per mesh, three running ends (positions, normals, indices); mesh k reads [ends[3k-3], ends[3k]) (0 for k = 0). */
  ends: Uint32Array;
  /** 1 = mesh k's arrays are in the streams; 0 = mesh k travelled whole. */
  packed: Uint8Array;
  /** 1 = rebuild mesh k's canonical `appearanceSource` fence on its index view. */
  fence: Uint8Array;
}

/**
 * A batch mesh as the worker posts it. A packed mesh's three arrays (and a
 * fence `appearanceSource`) travel in the streams, so the object carries none
 * until `unpackFlatBatch` gives them back on the main thread.
 */
export type PackedMesh = Omit<MeshData, 'positions' | 'normals' | 'indices'> & {
  positions?: Float32Array;
  normals?: Float32Array;
  indices?: Uint32Array;
};

/** Whether a mesh's arrays can move into the packed streams without breaking a reference. */
function packable(mesh: MeshData): boolean {
  if (mesh.entityIds) return false;
  const a = mesh.appearanceSource;
  if (!a) return true;
  return a.kind === 'canonical-item' && a.indices === mesh.indices && a.sourceIndices === mesh.indices && a.cornerIndices === undefined;
}

function queueOwnedBuffer(view: ArrayBufferView, queued: Set<ArrayBuffer>, transfers: ArrayBuffer[]): void {
  const buffer = ownedWasmBuffer(view);
  if (queued.has(buffer)) return;
  queued.add(buffer);
  transfers.push(buffer);
}

/**
 * Worker side. On entry `transfers` holds textures and side channels only.
 * Append the buffers of whole meshes and the packed streams. Clear packed
 * arrays and fences in place, preserving key order for the receiver.
 */
export function packFlatBatch(
  meshes: MeshData[],
  transfers: ArrayBuffer[],
): { meshes: PackedMesh[]; flatVertices?: PackedFlatVertices } {
  const n = meshes.length;
  if (n === 0) return { meshes };
  const packed = new Uint8Array(n);
  let queued: Set<ArrayBuffer> | undefined;
  let p = 0, q = 0, r = 0, count = 0;
  for (let k = 0; k < n; k++) {
    const m = meshes[k];
    if (!packable(m)) {
      // Multiple views can share a buffer. Only batches with whole meshes
      // need a set, and packed-only buffers never enter it.
      queued ??= new Set(transfers);
      queueOwnedBuffer(m.positions, queued, transfers);
      queueOwnedBuffer(m.normals, queued, transfers);
      queueOwnedBuffer(m.indices, queued, transfers);
      continue;
    }
    packed[k] = 1; count++;
    p += m.positions.length; q += m.normals.length; r += m.indices.length;
  }
  if (count === 0) return { meshes };
  const positions = new Float32Array(p), normals = new Float32Array(q), indices = new Uint32Array(r);
  const ends = new Uint32Array(3 * n), fence = new Uint8Array(n);
  p = 0; q = 0; r = 0;
  for (let k = 0; k < n; k++) {
    const m = meshes[k];
    if (packed[k]) {
      positions.set(m.positions, p); normals.set(m.normals, q); indices.set(m.indices, r);
      p += m.positions.length; q += m.normals.length; r += m.indices.length;
      // Cleared in place, not rebuilt without them: the keys keep their order, so the
      // main thread refills the same object shape. The input array is consumed: its
      // packed meshes are PackedMesh from here, as the return type says.
      const hole: PackedMesh = m;
      hole.positions = undefined; hole.normals = undefined; hole.indices = undefined;
      if (m.appearanceSource) { fence[k] = 1; hole.appearanceSource = undefined; }
    }
    ends[3 * k] = p; ends[3 * k + 1] = q; ends[3 * k + 2] = r;
  }
  transfers.push(positions.buffer, normals.buffer, indices.buffer, ends.buffer, packed.buffer, fence.buffer);
  return { meshes, flatVertices: { positions, normals, indices, ends, packed, fence } };
}

/** Main side. Gives the packed meshes their views back (in place) and returns the batch's meshes. */
export function unpackFlatBatch(meshes: MeshData[], flat: PackedFlatVertices | undefined): MeshData[] {
  if (!flat) return meshes;
  const { ends, packed, fence } = flat;
  let p = 0, q = 0, r = 0;
  for (let k = 0; k < meshes.length; k++) {
    const pe = ends[3 * k], qe = ends[3 * k + 1], re = ends[3 * k + 2];
    if (packed[k]) {
      const m = meshes[k];
      const indices = flat.indices.subarray(r, re);
      m.positions = flat.positions.subarray(p, pe);
      m.normals = flat.normals.subarray(q, qe);
      m.indices = indices;
      if (fence[k]) m.appearanceSource = { kind: 'canonical-item', indices, sourceIndices: indices };
    }
    p = pe; q = qe; r = re;
  }
  return meshes;
}
