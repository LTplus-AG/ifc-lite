/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from './types.js';

/** Pack loaded meshes in the order expected by the WASM GLB assembler. */
export function packGlbMeshBuffers(meshes: readonly MeshData[]) {
  let positionLength = 0;
  let indexLength = 0;
  for (const mesh of meshes) {
    positionLength += mesh.positions.length;
    indexLength += mesh.indices.length;
  }
  const positions = new Float32Array(positionLength);
  const normals = new Float32Array(positionLength);
  const indices = new Uint32Array(indexLength);
  const vertexCounts = new Uint32Array(meshes.length);
  const indexCounts = new Uint32Array(meshes.length);
  const colors = new Float32Array(meshes.length * 4);
  const finishes = meshes.some((mesh) => mesh.material !== undefined)
    ? new Float32Array(meshes.length * 2)
    : undefined;
  const origins = new Float64Array(meshes.length * 3);
  const expressIds = new Uint32Array(meshes.length);
  let positionOffset = 0;
  let indexOffset = 0;
  for (let i = 0; i < meshes.length; i++) {
    const mesh = meshes[i];
    positions.set(mesh.positions, positionOffset);
    if (mesh.normals && mesh.normals.length === mesh.positions.length) normals.set(mesh.normals, positionOffset);
    indices.set(mesh.indices, indexOffset);
    vertexCounts[i] = mesh.positions.length / 3;
    indexCounts[i] = mesh.indices.length;
    const color = mesh.color ?? [0.8, 0.8, 0.8, 1];
    colors[i * 4] = color[0];
    colors[i * 4 + 1] = color[1];
    colors[i * 4 + 2] = color[2];
    colors[i * 4 + 3] = color[3];
    if (finishes) {
      finishes[i * 2] = mesh.material?.metallic ?? NaN;
      finishes[i * 2 + 1] = mesh.material?.roughness ?? NaN;
    }
    const origin = mesh.origin ?? [0, 0, 0];
    origins[i * 3] = origin[0];
    origins[i * 3 + 1] = origin[1];
    origins[i * 3 + 2] = origin[2];
    expressIds[i] = mesh.expressId ?? 0;
    positionOffset += mesh.positions.length;
    indexOffset += mesh.indices.length;
  }
  return { positions, normals, indices, vertexCounts, indexCounts, colors, origins, expressIds, finishes };
}
