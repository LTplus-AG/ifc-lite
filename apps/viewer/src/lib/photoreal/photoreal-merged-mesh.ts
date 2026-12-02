/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import type { PhotorealVisibility } from './photoreal-scene.js';

/** Filter a colour-merged batch by triangle owner, as the raster visibility mask does. */
export function* visibleMergedMesh(mesh: MeshData, visibility: PhotorealVisibility): Generator<void, MeshData | null> {
  const { entityIds, indices } = mesh;
  const { hiddenIds, isolatedIds } = visibility;
  if (!entityIds?.length || (!hiddenIds?.size && !isolatedIds)) return mesh;
  const selected = (i: number) => {
    const id = entityIds[indices[i]] ?? mesh.expressId;
    return !hiddenIds?.has(id) && (!isolatedIds || isolatedIds.has(id));
  };

  let visible = 0;
  for (let i = 0; i < indices.length; i += 3) {
    if (selected(i)) visible += 3;
    if (i % 24_576 === 24_573) yield;
  }
  if (!visible) return null;
  if (visible === indices.length) return mesh;

  // Copy only referenced vertices so hidden geometry cannot affect the trace bounds.
  const remap = new Uint32Array(mesh.positions.length / 3);
  const positions = new Float32Array(Math.min(mesh.positions.length, visible * 3));
  const normals = new Float32Array(positions.length);
  const filtered = new Uint32Array(visible);
  let vertices = 0;
  let written = 0;
  for (let i = 0; i < indices.length; i += 3) {
    if (selected(i)) {
      for (let corner = i; corner < i + 3; corner++) {
        const v = indices[corner];
        if (!remap[v]) {
          const source = v * 3;
          const target = vertices * 3;
          for (let axis = 0; axis < 3; axis++) {
            positions[target + axis] = mesh.positions[source + axis];
            normals[target + axis] = mesh.normals[source + axis];
          }
          remap[v] = ++vertices;
        }
        filtered[written++] = remap[v] - 1;
      }
    }
    if (i % 24_576 === 24_573) yield;
  }
  return { ...mesh, positions: positions.subarray(0, vertices * 3), normals: normals.subarray(0, vertices * 3), indices: filtered };
}
