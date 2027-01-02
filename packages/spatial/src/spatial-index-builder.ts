/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Spatial index builder - builds BVH from geometry results
 */

import { BVH, type MeshWithBounds } from './bvh.js';
import type { AABB } from './aabb.js';
import type { MeshData } from '@ifc-lite/geometry';
import { compactMeshBounds } from '@ifc-lite/geometry/compact';
import { yieldToEventLoop, yieldToTimer } from '@ifc-lite/data/yield';

// A timer task gives input, timers and the browser's paint step a chance to
// run; with scheduler.yield no animation frame ran until the BVH was complete
// (real Holter probe). Hidden tabs throttle timers and need no paint, so use
// scheduler.yield there.
function yieldBetweenSlices(): Promise<void> {
  const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
  return hidden ? yieldToEventLoop() : yieldToTimer();
}

/**
 * Build BVH spatial index from geometry meshes
 */
function isFiniteAABB(bounds: AABB): boolean {
  return (
    Number.isFinite(bounds.min[0]) &&
    Number.isFinite(bounds.min[1]) &&
    Number.isFinite(bounds.min[2]) &&
    Number.isFinite(bounds.max[0]) &&
    Number.isFinite(bounds.max[1]) &&
    Number.isFinite(bounds.max[2])
  );
}

export function buildSpatialIndex(meshes: MeshData[]): BVH {
  const local = new LocalBounds();
  const meshesWithBounds: MeshWithBounds[] = [];
  for (const mesh of meshes) {
    const bounds = computeMeshBounds(mesh, local);
    if (isFiniteAABB(bounds)) {
      meshesWithBounds.push({
        expressId: mesh.expressId,
        bounds,
      });
    }
  }

  return BVH.build(meshesWithBounds);
}

/**
 * Time-sliced version of buildSpatialIndex.
 * Computes mesh bounds in chunks, yielding to the event loop between chunks
 * so orbit/pan stays responsive during index construction.
 *
 * @param meshes  All mesh data
 * @param budgetMs  Max ms per chunk (finite and non-negative; default 4 — quarter of a 60fps frame)
 * @param boxes  Entries already reduced to a world box, added to the index as they are
 * @returns Promise that resolves to the BVH
 */
export async function buildSpatialIndexAsync(
  meshes: MeshData[],
  budgetMs: number = 4,
  /** Entries whose world box is already known (no geometry to read), indexed beside `meshes`. */
  boxes: readonly MeshWithBounds[] = [],
): Promise<BVH> {
  if (!Number.isFinite(budgetMs) || budgetMs < 0) {
    throw new RangeError('budgetMs must be a finite, non-negative number');
  }
  const meshesWithBounds: MeshWithBounds[] = [];

  // Phase 1: compute bounds in time-sliced chunks
  let i = 0;
  while (i < meshes.length) {
    const chunkStart = performance.now();
    // The caller can edit positions while we yield. Start each slice cold.
    const local = new LocalBounds();
    while (i < meshes.length) {
      const bounds = computeMeshBounds(meshes[i], local);
      if (isFiniteAABB(bounds)) {
        meshesWithBounds.push({
          expressId: meshes[i].expressId,
          bounds,
        });
      }
      i++;
      if (i % 500 === 0 && performance.now() - chunkStart >= budgetMs) {
        await yieldBetweenSlices();
        break;
      }
    }
  }

  for (const box of boxes) {
    if (isFiniteAABB(box.bounds)) {
      meshesWithBounds.push(box);
    }
  }

  // Phase 2 also yields: its index partition and tree construction scale with
  // the number of meshes, even after the bounds pass is complete.
  return BVH.buildAsync(meshesWithBounds, budgetMs, yieldBetweenSlices);
}

/**
 * Compute AABB bounds for a mesh from its positions. A compact mesh
 * (`MeshData.compact`) reads its row's box instead (moved with its origin): the
 * f64 `origin + position` box of its source vertices, the one a scan gives, where reading `positions`
 * would decode it and keep the decode alive for the life of the mesh.
 */
function computeMeshBounds(mesh: MeshData, local: LocalBounds): AABB {
  const b = compactMeshBounds(mesh);
  if (b) {
    local.positions = undefined;
    return { min: [b[0], b[1], b[2]], max: [b[3], b[4], b[5]] };
  }
  // Check before reading. A getter can refill the previous scratch view
  // and replace itself with a data property during this very access.
  const canReuse = local.positions !== undefined &&
    Object.getOwnPropertyDescriptor(mesh, 'positions')?.value === local.positions;
  const positions = mesh.positions;

  // Positions are in the element's local frame (world = origin + position). The
  // spatial index is queried in world space, so lift the AABB by the per-mesh
  // origin. Origin is constant per mesh, so a single add to the final extents is
  // exact and cheapest. No-op when origin is absent/[0,0,0]. Extracted once, above
  // every return, so the empty-mesh path can't diverge from the general path.
  const o = mesh.origin;
  const ox = o ? o[0] : 0;
  const oy = o ? o[1] : 0;
  const oz = o ? o[2] : 0;

  if (positions.length === 0) {
    local.positions = undefined;
    return {
      min: [ox, oy, oz],
      max: [ox, oy, oz],
    };
  }

  // Material parts and terrain bands can share one vertex array with different
  // indices. The scan covers the whole view, independent of indices and origin.
  // Adjacent subarrays of one buffer can cover entirely different vertices.
  // Shared memory can change on another thread.
  if (!canReuse || positions !== local.positions || !(positions.buffer instanceof ArrayBuffer)) {
    scanPositions(positions, local);
  }
  return {
    min: [local.minX + ox, local.minY + oy, local.minZ + oz],
    max: [local.maxX + ox, local.maxY + oy, local.maxZ + oz],
  };
}

// One scratch record per synchronous pass, independent of the mesh count.
class LocalBounds {
  positions?: Float32Array;
  minX = 0;
  minY = 0;
  minZ = 0;
  maxX = 0;
  maxY = 0;
  maxZ = 0;
}

function scanPositions(positions: Float32Array, local: LocalBounds): void {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  // Positions are stored as [x, y, z, x, y, z, ...]
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];

    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    minZ = Math.min(minZ, z);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
    maxZ = Math.max(maxZ, z);
  }

  local.positions = positions;
  local.minX = minX;
  local.minY = minY;
  local.minZ = minZ;
  local.maxX = maxX;
  local.maxY = maxY;
  local.maxZ = maxZ;
}
