/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Tessellated MeshData (Y-up) to IFC5 USD mesh (Z-up) geometry conversion.
 */

import type { MeshData, GeometryResult } from '@ifc-lite/geometry';
import { renderFrameWorldOffset } from '@ifc-lite/geometry/world-frame';

/**
 * Convert tessellated MeshData (Y-up) to USD mesh format (Z-up).
 * Merges multiple mesh fragments for the same entity.
 */
export function convertIfc5MeshesToUsd(
  meshes: MeshData[],
  coordinateInfo?: GeometryResult['coordinateInfo'],
): {
  points: number[][];
  faceVertexIndices: number[];
} {
  const allPoints: number[][] = [];
  const allIndices: number[] = [];
  let indexOffset = 0;
  // The viewer's meshes are in its shifted render frame; points are absolute (#7734).
  const world = renderFrameWorldOffset(coordinateInfo);
  for (const mesh of meshes) {
    // Positions are in the element's local frame (world = origin + position);
    // fold the per-mesh origin to world BEFORE the Y-up→Z-up swap.
    const o = mesh.origin;
    const ox = o ? o[0] : 0, oy = o ? o[1] : 0, oz = o ? o[2] : 0;
    if (!Number.isFinite(ox) || !Number.isFinite(oy) || !Number.isFinite(oz)) continue;
    const vCount = Math.floor(mesh.positions.length / 3);
    const triCount = Math.floor(mesh.indices.length / 3);
    if (vCount === 0) continue;
    let finiteVerts = true;
    for (let i = 0; i < vCount * 3; i++) {
      if (!Number.isFinite(mesh.positions[i])) { finiteVerts = false; break; }
    }
    if (!finiteVerts) continue;

    // Y-up (X right, Y up, Z back) -> Z-up (X right, Y forward, Z up)
    for (let i = 0; i < vCount * 3; i += 3) {
      const x = mesh.positions[i] + ox;
      const y = mesh.positions[i + 1] + oy;   // Y-up Y = Z-up Z
      const z = mesh.positions[i + 2] + oz;   // Y-up Z = -Z-up Y
      allPoints.push([x + world.x, -z + world.y, y + world.z]);
    }

    // Offset indices for merged mesh, keeping only complete in-range triangles
    for (let t = 0; t < triCount; t++) {
      const a = mesh.indices[t * 3];
      const b = mesh.indices[t * 3 + 1];
      const c = mesh.indices[t * 3 + 2];
      if (
        Number.isInteger(a) && Number.isInteger(b) && Number.isInteger(c)
        && a >= 0 && b >= 0 && c >= 0 && a < vCount && b < vCount && c < vCount
      ) {
        allIndices.push(a + indexOffset, b + indexOffset, c + indexOffset);
      }
    }

    indexOffset += vCount;
  }

  return {
    points: allPoints,
    faceVertexIndices: allIndices,
  };
}
