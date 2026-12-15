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
    // fold the per-mesh origin to world BEFORE the Y-up→Z-up swap. The IFCX
    // consumer treats points as absolute, so bake into the points (no per-node
    // xformop). No-op when origin is absent/[0,0,0].
    const o = mesh.origin;
    const ox = o ? o[0] : 0, oy = o ? o[1] : 0, oz = o ? o[2] : 0;
    // Y-up (X right, Y up, Z back) -> Z-up (X right, Y forward, Z up)
    for (let i = 0; i < mesh.positions.length; i += 3) {
      const x = mesh.positions[i] + ox;
      const y = mesh.positions[i + 1] + oy;   // Y-up Y = Z-up Z
      const z = mesh.positions[i + 2] + oz;   // Y-up Z = -Z-up Y
      allPoints.push([x + world.x, -z + world.y, y + world.z]);
    }

    // Offset indices for merged mesh
    for (let i = 0; i < mesh.indices.length; i += 3) {
      allIndices.push(
        mesh.indices[i] + indexOffset,
        mesh.indices[i + 1] + indexOffset,
        mesh.indices[i + 2] + indexOffset,
      );
    }

    indexOffset += mesh.positions.length / 3;
  }

  return {
    points: allPoints,
    faceVertexIndices: allIndices,
  };
}
