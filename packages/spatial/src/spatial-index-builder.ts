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

function yieldToEventLoop(): Promise<void> {
  // A timer task gives input, timers and the browser's paint step a chance to
  // run. scheduler.yield() keeps its continuation at high priority and, in a
  // real Holter probe, no animation frame ran until the BVH was complete.
  // Hidden tabs heavily throttle timers, so use the existing task scheduler
  // there; it need not permit paint while the tab is invisible.
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
    const maybeScheduler = (globalThis as typeof globalThis & {
      scheduler?: { yield?: () => Promise<void> };
    }).scheduler;
    if (typeof maybeScheduler?.yield === 'function') return maybeScheduler.yield();
    return new Promise<void>(resolve => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        channel.port1.close();
        channel.port2.close();
        resolve();
      };
      channel.port2.postMessage(null);
    });
  }
  return new Promise<void>(resolve => setTimeout(resolve, 0));
}

/**
 * Build BVH spatial index from geometry meshes
 */
export function buildSpatialIndex(meshes: MeshData[]): BVH {
  const meshesWithBounds: MeshWithBounds[] = meshes.map(mesh => {
    const bounds = computeMeshBounds(mesh);
    return {
      expressId: mesh.expressId,
      bounds,
    };
  });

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
  const meshesWithBounds: MeshWithBounds[] = new Array(meshes.length);

  // Phase 1: compute bounds in time-sliced chunks
  let i = 0;
  while (i < meshes.length) {
    const chunkStart = performance.now();
    while (i < meshes.length) {
      meshesWithBounds[i] = {
        expressId: meshes[i].expressId,
        bounds: computeMeshBounds(meshes[i]),
      };
      i++;
      if (i % 500 === 0 && performance.now() - chunkStart >= budgetMs) {
        await yieldToEventLoop();
        break;
      }
    }
  }

  for (const box of boxes) meshesWithBounds.push(box);

  // Phase 2 also yields: its index partition and tree construction scale with
  // the number of meshes, even after the bounds pass is complete.
  return BVH.buildAsync(meshesWithBounds, budgetMs, yieldToEventLoop);
}

/**
 * Compute AABB bounds for a mesh from its positions. A compact mesh
 * (`MeshData.compact`) reads its row's box instead (moved with its origin): the
 * f64 `origin + position` box of its source vertices, the one a scan gives, where reading `positions`
 * would decode it and keep the decode alive for the life of the mesh.
 */
function computeMeshBounds(mesh: MeshData): AABB {
  const b = compactMeshBounds(mesh);
  if (b) return { min: [b[0], b[1], b[2]], max: [b[3], b[4], b[5]] };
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
    return {
      min: [ox, oy, oz],
      max: [ox, oy, oz],
    };
  }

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

  return {
    min: [minX + ox, minY + oy, minZ + oz],
    max: [maxX + ox, maxY + oy, maxZ + oz],
  };
}
