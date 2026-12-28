/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * CPU-side packing and unpacking for the GPU section cutter's buffers.
 * Layouts match the WGSL structs in `gpu-section-cut-shader.ts` byte for byte.
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { CutSegment, SectionPlaneConfig } from './types.js';
import { getAxisNormal, getProjectionAxes } from './math.js';

/** Per-mesh info a GPU segment's entity index resolves to. */
export type GpuEntityInfo = { entityId: number; ifcType: string; modelIndex: number; color?: [number, number, number, number]; materialId?: number };

/**
 * Collect triangles from meshes into a flat buffer
 */
export function collectTriangles(meshes: MeshData[]): {
  buffer: Float32Array;
  count: number;
  entityMap: Map<number, GpuEntityInfo>;
} {
  // Count total triangles
  let totalTriangles = 0;
  for (const mesh of meshes) {
    totalTriangles += mesh.indices.length / 3;
  }

  // 12 floats per triangle (48-byte stride) to match the WGSL std layout:
  // each vec3<f32> is 16-byte aligned, so v0=0..2, v1=4..6, v2=8..10, with
  // floats 3 and 7 as vec3 alignment padding and entityId (u32) in float 11.
  const buffer = new Float32Array(totalTriangles * 12);
  const entityMap = new Map<number, GpuEntityInfo>();

  let triIdx = 0;
  let entityCounter = 0;

  for (const mesh of meshes) {
    const { positions, indices, expressId, ifcType, modelIndex, origin } = mesh;
    const triangleCount = indices.length / 3;

    // Positions are stored in the element's local frame; the GPU plane test
    // runs in world space, so lift each vertex by the per-mesh origin
    // (world = origin + local). No-op when origin is absent/[0,0,0].
    const ox = origin ? origin[0] : 0;
    const oy = origin ? origin[1] : 0;
    const oz = origin ? origin[2] : 0;

    // Map entity counter to mesh info. `color` and `materialId` are per sub-mesh
    // (one MeshData per layer), so each layer reaches the polygon builder apart.
    entityMap.set(entityCounter, {
      entityId: expressId,
      ifcType: ifcType || 'Unknown',
      modelIndex: modelIndex || 0,
      color: mesh.color,
      ...(mesh.materialId !== undefined ? { materialId: mesh.materialId } : {}),
    });

    for (let t = 0; t < triangleCount; t++) {
      const i0 = indices[t * 3];
      const i1 = indices[t * 3 + 1];
      const i2 = indices[t * 3 + 2];

      const base = triIdx * 12;

      // v0
      buffer[base + 0] = positions[i0 * 3] + ox;
      buffer[base + 1] = positions[i0 * 3 + 1] + oy;
      buffer[base + 2] = positions[i0 * 3 + 2] + oz;
      // float 3 = vec3 alignment padding
      // v1
      buffer[base + 4] = positions[i1 * 3] + ox;
      buffer[base + 5] = positions[i1 * 3 + 1] + oy;
      buffer[base + 6] = positions[i1 * 3 + 2] + oz;
      // float 7 = vec3 alignment padding
      // v2
      buffer[base + 8] = positions[i2 * 3] + ox;
      buffer[base + 9] = positions[i2 * 3 + 1] + oy;
      buffer[base + 10] = positions[i2 * 3 + 2] + oz;
      // entityId (as u32, float slot 11)
      const entityView = new DataView(buffer.buffer, (base + 11) * 4, 4);
      entityView.setUint32(0, entityCounter, true);

      triIdx++;
    }

    entityCounter++;
  }

  return { buffer, count: totalTriangles, entityMap };
}

/**
 * Create plane uniform data
 */
export function createPlaneData(config: SectionPlaneConfig, triangleCount = 0): Float32Array {
  // Always use the unflipped normal — the plane equation describes the same
  // 3D plane regardless of which side is "kept", and the GPU cutter only
  // needs the intersection geometry. `flipped` is honoured separately by
  // the projection axes / U flip below. Using the flipped normal here would
  // mean the plane equation describes a different plane entirely (e.g.
  // y = -position instead of y = position), producing zero intersections.
  const normal = getAxisNormal(config.axis, false);
  const axes = getProjectionAxes(config.axis);

  const axisToIndex = { x: 0, y: 1, z: 2 };

  const data = new Float32Array(8);
  data[0] = normal.x;
  data[1] = normal.y;
  data[2] = normal.z;
  data[3] = config.position;

  // Store axis indices as float (will be cast to u32 in shader)
  const view = new DataView(data.buffer);
  view.setUint32(16, axisToIndex[axes.u], true); // axisU
  view.setUint32(20, axisToIndex[axes.v], true); // axisV
  data[6] = config.flipped ? -1.0 : 1.0; // flipU
  view.setUint32(28, triangleCount >>> 0, true); // triangleCount

  return data;
}

/**
 * Parse GPU output into CutSegment array
 */
export function parseSegments(
  data: Float32Array,
  count: number,
  entityMap: Map<number, GpuEntityInfo>
): CutSegment[] {
  const segments: CutSegment[] = [];

  for (let i = 0; i < count; i++) {
    const base = i * 16; // 64 bytes = 16 floats

    const valid = new DataView(data.buffer, (base + 13) * 4, 4).getUint32(0, true);
    if (valid !== 1) continue;

    const entityIdx = new DataView(data.buffer, (base + 12) * 4, 4).getUint32(0, true);
    const entityInfo = entityMap.get(entityIdx) || {
      entityId: 0,
      ifcType: 'Unknown',
      modelIndex: 0,
    };

    segments.push({
      p0: { x: data[base + 0], y: data[base + 1], z: data[base + 2] },
      p1: { x: data[base + 4], y: data[base + 5], z: data[base + 6] },
      p0_2d: { x: data[base + 8], y: data[base + 9] },
      p1_2d: { x: data[base + 10], y: data[base + 11] },
      ...entityInfo,
    });
  }

  return segments;
}
