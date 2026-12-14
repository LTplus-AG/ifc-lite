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
  // Collect all positions and normals from meshes
  const allPositions: number[] = [];
  const allNormals: number[] = [];

  for (const mesh of geometryResult.meshes) {
    // Same predicate as writeEntities/writeMeshes: a tombstoned
    // entity's geometry is not a row in Entities.parquet either, so
    // leaving its vertices here would let VertexBuffer.parquet name
    // (via Meshes.VertexStart/VertexCount) an entity no other table
    // has.
    if (effective?.isDeleted(mesh.expressId)) continue;
    // Positions are in the element's local frame (world = origin + position).
    // The BOS columnar layout has no transform column, so bake the per-mesh
    // origin into the world vertices. Normals are origin-invariant. No-op
    // when origin is absent/[0,0,0].
    const o = mesh.origin;
    if (o && (o[0] !== 0 || o[1] !== 0 || o[2] !== 0)) {
      const p = mesh.positions;
      for (let i = 0; i < p.length; i += 3) {
        allPositions.push(p[i] + o[0], p[i + 1] + o[1], p[i + 2] + o[2]);
      }
    } else {
      allPositions.push(...Array.from(mesh.positions));
    }
    allNormals.push(...Array.from(mesh.normals));
  }

  const vertexCount = allPositions.length / 3;

  // Columnar layout (X[], Y[], Z[] instead of [x,y,z, x,y,z])
  const x = new Float32Array(vertexCount);
  const y = new Float32Array(vertexCount);
  const z = new Float32Array(vertexCount);
  const nx = new Float32Array(vertexCount);
  const ny = new Float32Array(vertexCount);
  const nz = new Float32Array(vertexCount);

  for (let i = 0; i < vertexCount; i++) {
    x[i] = allPositions[i * 3];
    y[i] = allPositions[i * 3 + 1];
    z[i] = allPositions[i * 3 + 2];
    nx[i] = allNormals[i * 3];
    ny[i] = allNormals[i * 3 + 1];
    nz[i] = allNormals[i * 3 + 2];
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
  // Collect all indices from meshes
  const allIndices: number[] = [];
  for (const mesh of geometryResult.meshes) {
    if (effective?.isDeleted(mesh.expressId)) continue;
    allIndices.push(...Array.from(mesh.indices));
  }

  const triangleCount = allIndices.length / 3;

  const i0 = new Uint32Array(triangleCount);
  const i1 = new Uint32Array(triangleCount);
  const i2 = new Uint32Array(triangleCount);

  for (let i = 0; i < triangleCount; i++) {
    i0[i] = allIndices[i * 3];
    i1[i] = allIndices[i * 3 + 1];
    i2[i] = allIndices[i * 3 + 2];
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
    // Must match writeVertexBuffer/writeIndexBuffer's skip exactly —
    // those two accumulate the offsets this loop reports, so a mesh
    // dropped there but kept here (or vice versa) would misalign
    // every subsequent VertexStart/IndexStart.
    if (effective?.isDeleted(mesh.expressId)) continue;
    expressIds.push(mesh.expressId);
    vertexStarts.push(vertexOffset);
    vertexCounts.push(mesh.positions.length / 3);
    indexStarts.push(indexOffset);
    indexCounts.push(mesh.indices.length);

    vertexOffset += mesh.positions.length / 3;
    indexOffset += mesh.indices.length;
  }

  return {
    ExpressId: expressIds,
    VertexStart: vertexStarts,
    VertexCount: vertexCounts,
    IndexStart: indexStarts,
    IndexCount: indexCounts,
  };
}
