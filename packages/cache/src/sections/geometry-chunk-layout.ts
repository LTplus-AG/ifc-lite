/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which meshes share a v13 geometry chunk, and the chunk's directory box: a WRITE-side layout policy
 * (readers trust the directory). A compact mesh is placed and bounded from its row, never decoded.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { GEOMETRY_CHUNK_CELL_SIZE, GEOMETRY_CHUNK_SOFT_BYTES } from '../types.js';
import type { AppearanceSourcePool } from './appearance-provenance.js';
import { meshRecordByteLength } from './geometry.js';
import { compactAnchor, compactWorldBounds } from './geometry-compact.js';

/** Grid cell of a mesh's world anchor (origin + first vertex; a compact mesh's from its row) — a spatial
 *  grouping heuristic only; readers trust the directory, never this. */
function cellKeyOf(mesh: MeshData): string {
  const o = mesh.origin;
  const hasVertex = !mesh.compact && mesh.positions.length >= 3;
  const anchor = compactAnchor(mesh) ?? [
    (o ? o[0] : 0) + (hasVertex ? mesh.positions[0] : 0),
    (o ? o[1] : 0) + (hasVertex ? mesh.positions[1] : 0),
    (o ? o[2] : 0) + (hasVertex ? mesh.positions[2] : 0),
  ];
  const cx = Math.floor(anchor[0] / GEOMETRY_CHUNK_CELL_SIZE);
  const cy = Math.floor(anchor[1] / GEOMETRY_CHUNK_CELL_SIZE);
  const cz = Math.floor(anchor[2] / GEOMETRY_CHUNK_CELL_SIZE);
  if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(cz)) return 'nan';
  return `${cx},${cy},${cz}`;
}

interface PendingChunk {
  meshes: MeshData[];
  bytes: number;
}

/** Group meshes into spatially coherent, byte-capped chunks (order-stable). */
export function groupMeshesIntoChunks(
  meshes: MeshData[],
  softBytes: number = GEOMETRY_CHUNK_SOFT_BYTES,
  pool?: AppearanceSourcePool
): MeshData[][] {
  const open = new Map<string, PendingChunk>();
  const closed: MeshData[][] = [];
  for (const mesh of meshes) {
    const key = cellKeyOf(mesh);
    let chunk = open.get(key);
    const bytes = meshRecordByteLength(mesh, pool);
    if (chunk && chunk.bytes > 0 && chunk.bytes + bytes > softBytes) {
      closed.push(chunk.meshes);
      chunk = undefined;
    }
    if (!chunk) {
      chunk = { meshes: [], bytes: 0 };
      open.set(key, chunk);
    }
    chunk.meshes.push(mesh);
    chunk.bytes += bytes;
  }
  for (const chunk of open.values()) {
    if (chunk.meshes.length > 0) closed.push(chunk.meshes);
  }
  return closed;
}

export function chunkAabb(meshes: MeshData[]): { min: [number, number, number]; max: [number, number, number] } {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const mesh of meshes) {
    const box = compactWorldBounds(mesh);
    if (box) {
      minX = Math.min(minX, box.min[0]); minY = Math.min(minY, box.min[1]); minZ = Math.min(minZ, box.min[2]);
      maxX = Math.max(maxX, box.max[0]); maxY = Math.max(maxY, box.max[1]); maxZ = Math.max(maxZ, box.max[2]);
      continue;
    }
    const ox = mesh.origin ? mesh.origin[0] : 0;
    const oy = mesh.origin ? mesh.origin[1] : 0;
    const oz = mesh.origin ? mesh.origin[2] : 0;
    const pos = mesh.positions;
    for (let i = 0; i < pos.length; i += 3) {
      const x = ox + pos[i], y = oy + pos[i + 1], z = oz + pos[i + 2];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
  }
  if (minX === Infinity) { minX = minY = minZ = 0; maxX = maxY = maxZ = 0; }
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
}
