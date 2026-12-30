/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Column builders for ara3d G3D-compatible geometry Parquet tables
 * (`VertexBuffer.parquet`, `IndexBuffer.parquet`, `Meshes.parquet`).
 */

import type { GeometryResult } from '@ifc-lite/geometry';
import type { EffectiveEntityIndex } from './effective-index.js';

/** Build columnar `VertexBuffer.parquet` arrays in world coordinates with normals. */
export function buildVertexBufferColumns(
  geometryResult: GeometryResult,
  effective: EffectiveEntityIndex | null,
): Record<string, number[]> {
  let vertexCount = 0;
  for (const mesh of geometryResult.meshes) {
    if (effective?.isDeleted(mesh.expressId)) continue;
    vertexCount += Math.floor(mesh.positions.length / 3);
  }

  // Columnar layout (X[], Y[], Z[] instead of [x,y,z, x,y,z])
  const x = new Float32Array(vertexCount);
  const y = new Float32Array(vertexCount);
  const z = new Float32Array(vertexCount);
  const nx = new Float32Array(vertexCount);
  const ny = new Float32Array(vertexCount);
  const nz = new Float32Array(vertexCount);

  let dst = 0;
  for (const mesh of geometryResult.meshes) {
    // Same predicate as writeEntities/writeMeshes: a tombstoned
    // entity's geometry is not a row in Entities.parquet either.
    if (effective?.isDeleted(mesh.expressId)) continue;
    const o = mesh.origin;
    const ox = o ? o[0] : 0;
    const oy = o ? o[1] : 0;
    const oz = o ? o[2] : 0;
    const p = mesh.positions;
    const n = mesh.normals;
    const vCount = Math.floor(p.length / 3);
    const nCount = Math.floor(n.length / 3);
    for (let i = 0; i < vCount; i++, dst++) {
      const i3 = i * 3;
      x[dst] = p[i3] + ox;
      y[dst] = p[i3 + 1] + oy;
      z[dst] = p[i3 + 2] + oz;
      if (i < nCount) {
        nx[dst] = n[i3];
        ny[dst] = n[i3 + 1];
        nz[dst] = n[i3 + 2];
      } else {
        nx[dst] = 0;
        ny[dst] = 1;
        nz[dst] = 0;
      }
    }
  }

  return {
    X: Array.from(x),
    Y: Array.from(y),
    Z: Array.from(z),
    NormalX: Array.from(nx),
    NormalY: Array.from(ny),
    NormalZ: Array.from(nz),
  };
}

/** Build columnar `IndexBuffer.parquet` triangle index arrays. */
export function buildIndexBufferColumns(
  geometryResult: GeometryResult,
  effective: EffectiveEntityIndex | null,
): Record<string, number[]> {
  let triangleCount = 0;
  for (const mesh of geometryResult.meshes) {
    if (effective?.isDeleted(mesh.expressId)) continue;
    triangleCount += Math.floor(mesh.indices.length / 3);
  }

  const i0 = new Uint32Array(triangleCount);
  const i1 = new Uint32Array(triangleCount);
  const i2 = new Uint32Array(triangleCount);

  let dst = 0;
  for (const mesh of geometryResult.meshes) {
    if (effective?.isDeleted(mesh.expressId)) continue;
    const idx = mesh.indices;
    const triCount = Math.floor(idx.length / 3);
    for (let t = 0; t < triCount; t++, dst++) {
      const t3 = t * 3;
      i0[dst] = idx[t3];
      i1[dst] = idx[t3 + 1];
      i2[dst] = idx[t3 + 2];
    }
  }

  return { Index0: Array.from(i0), Index1: Array.from(i1), Index2: Array.from(i2) };
}

/** Build columnar `Meshes.parquet` slice ranges aligned with vertex and index buffers. */
export function buildMeshColumns(
  geometryResult: GeometryResult,
  effective: EffectiveEntityIndex | null,
): Record<string, number[]> {
  const meshes = geometryResult.meshes;
  const expressIds: number[] = [];
  const vertexStarts: number[] = [];
  const vertexCounts: number[] = [];
  const indexStarts: number[] = [];
  const indexCounts: number[] = [];

  let vertexOffset = 0;
  let indexOffset = 0;

  for (const mesh of meshes) {
    if (effective?.isDeleted(mesh.expressId)) continue;
    const vCount = Math.floor(mesh.positions.length / 3);
    const iCount = Math.floor(mesh.indices.length / 3) * 3;
    expressIds.push(mesh.expressId);
    vertexStarts.push(vertexOffset);
    vertexCounts.push(vCount);
    indexStarts.push(indexOffset);
    indexCounts.push(iCount);

    vertexOffset += vCount;
    indexOffset += iCount;
  }

  return {
    ExpressId: expressIds,
    VertexStart: vertexStarts,
    VertexCount: vertexCounts,
    IndexStart: indexStarts,
    IndexCount: indexCounts,
  };
}
