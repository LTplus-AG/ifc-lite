/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Complete-CPU-coverage checks and exact float64 visibility rays for
 * `Renderer.pickCorner(x, y)` (#16138).
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { Camera } from './camera.js';
import { isEntityVisible } from './entity-visibility.js';
import { viewBasis } from './math.js';
import type { Ray, Vec3 } from './raycaster.js';
import type { Scene } from './scene.js';
import type { BoundingBox } from './scene-raycaster.js';

/**
 * Conservative screen-box overlap between a 3D AABB and the search circle
 * `[x - radius, x + radius] x [y - radius, y + radius]`. Missing, non-finite,
 * or camera-straddling bounds conservatively return `true` so no potential
 * candidate or occluder can slip past the completeness check.
 */
export function boxOverlapsSearchDisk(
  bounds: BoundingBox | { min: readonly [number, number, number]; max: readonly [number, number, number] } | null | undefined,
  camera: Camera,
  viewport: { width: number; height: number },
  x: number,
  y: number,
  radiusPx: number,
): boolean {
  if (!bounds) return true;
  const minX = 'x' in bounds.min ? bounds.min.x : bounds.min[0];
  const minY = 'x' in bounds.min ? bounds.min.y : bounds.min[1];
  const minZ = 'x' in bounds.min ? bounds.min.z : bounds.min[2];
  const maxX = 'x' in bounds.max ? bounds.max.x : bounds.max[0];
  const maxY = 'x' in bounds.max ? bounds.max.y : bounds.max[1];
  const maxZ = 'x' in bounds.max ? bounds.max.z : bounds.max[2];
  if (![minX, minY, minZ, maxX, maxY, maxZ].every(Number.isFinite)) return true;
  let sMinX = Infinity, sMaxX = -Infinity, sMinY = Infinity, sMaxY = -Infinity;
  for (let i = 0; i < 8; i++) {
    const p = camera.projectToScreen({
      x: (i & 1) ? maxX : minX,
      y: (i & 2) ? maxY : minY,
      z: (i & 4) ? maxZ : minZ,
    }, viewport.width, viewport.height);
    if (!p) return true;
    if (p.x < sMinX) sMinX = p.x;
    if (p.x > sMaxX) sMaxX = p.x;
    if (p.y < sMinY) sMinY = p.y;
    if (p.y > sMaxY) sMaxY = p.y;
  }
  return sMaxX >= x - radiusPx && sMinX <= x + radiusPx && sMaxY >= y - radiusPx && sMinY <= y + radiusPx;
}

/**
 * Reject if any drawn piece that could lie in the search circle or in front of
 * a candidate inside it lacks CPU triangles in memory.
 */
export function assertCompleteCpuCoverage(
  scene: Scene,
  camera: Camera,
  viewport: { width: number; height: number },
  x: number,
  y: number,
  radiusPx: number,
  hiddenIds: ReadonlySet<number> | undefined,
  isolatedIds: ReadonlySet<number> | null,
  fullReadback: readonly MeshData[],
): void {
  if (scene.hasDirectSnapshot()) {
    throw new Error('pickCorner cannot verify visibility: direct snapshot geometry has no CPU triangles in memory.');
  }
  if (scene.coldBuckets.size > 0) {
    for (const key of scene.coldBuckets) {
      const batch = scene.buckets.get(key)?.batchedMesh;
      if (!batch || boxOverlapsSearchDisk(batch.bounds, camera, viewport, x, y, radiusPx)) {
        throw new Error('pickCorner cannot verify visibility: cold-evicted geometry in the search area has no CPU triangles in memory.');
      }
    }
  }
  if (scene.hasGpuTessellatedBatches()) {
    for (const batch of scene.getGpuTessellatedBatches()) {
      for (let i = 0; i < batch.expressIds.length; i++) {
        const eid = batch.expressIds[i];
        if (!isEntityVisible(eid, hiddenIds, isolatedIds)) continue;
        const eb = scene.getGpuTessellatedEntityBounds(eid, batch.modelIndices?.[i]) ?? batch.bounds;
        if (boxOverlapsSearchDisk(eb, camera, viewport, x, y, radiusPx)) {
          throw new Error('pickCorner cannot verify visibility: GPU-tessellated geometry in the search area has no CPU triangles in memory.');
        }
      }
    }
  }

  let readbackKeys: Set<string> | null = null;
  const hasFullReadback = (eid: number, modelIndex?: number): boolean => {
    if (fullReadback.length === 0) return false;
    if (!readbackKeys) {
      readbackKeys = new Set();
      for (const piece of fullReadback) readbackKeys.add(`${piece.modelIndex ?? 0}:${piece.expressId}`);
    }
    return readbackKeys.has(`${modelIndex ?? 0}:${eid}`);
  };

  for (const batch of scene.getBatchedMeshes()) {
    if (scene.isGpuTessellatedBatch(batch)) continue;
    if (!boxOverlapsSearchDisk(batch.bounds, camera, viewport, x, y, radiusPx)) continue;
    for (let i = 0; i < batch.expressIds.length; i++) {
      const eid = batch.expressIds[i];
      if (!isEntityVisible(eid, hiddenIds, isolatedIds)) continue;
      const mi = batch.modelIndices?.[i];
      const pieces = scene.getMeshDataPieces(eid, mi);
      if ((!pieces || pieces.length === 0) && !hasFullReadback(eid, mi)) {
        throw new Error('pickCorner cannot verify visibility: flat geometry in the search area has no CPU triangles in memory.');
      }
    }
  }
  for (const mesh of scene.getMeshes()) {
    if (mesh.hydrated || mesh.mergedSelection) continue;
    if (!isEntityVisible(mesh.expressId, hiddenIds, isolatedIds)) continue;
    const pieces = scene.getMeshDataPieces(mesh.expressId, mesh.modelIndex);
    if ((!pieces || pieces.length === 0) && !hasFullReadback(mesh.expressId, mesh.modelIndex)) {
      throw new Error('pickCorner cannot verify visibility: mesh geometry has no CPU triangles in memory.');
    }
  }
  for (const tm of scene.getTexturedMeshes()) {
    if (!isEntityVisible(tm.expressId, hiddenIds, isolatedIds)) continue;
    if (!boxOverlapsSearchDisk(tm.bounds, camera, viewport, x, y, radiusPx)) continue;
    const pieces = scene.getMeshDataPieces(tm.expressId, tm.modelIndex);
    if ((!pieces || pieces.length === 0) && !hasFullReadback(tm.expressId, tm.modelIndex)) {
      throw new Error('pickCorner cannot verify visibility: textured geometry in the search area has no CPU triangles in memory.');
    }
  }
  if (scene.getReleasedInstanceModelIndices().length > 0) {
    for (const eid of scene.getInstancedEntityIds(true)) {
      if (!isEntityVisible(eid, hiddenIds, isolatedIds)) continue;
      const pieces = scene.getVisibleInstancedMeshDataPieces(eid);
      if (pieces && pieces.length > 0) continue;
      if (boxOverlapsSearchDisk(scene.getInstancedEntityBounds(eid), camera, viewport, x, y, radiusPx)) {
        throw new Error('pickCorner cannot verify visibility: released instanced geometry in the search area has no CPU triangles in memory.');
      }
    }
  }
}

/** Exact float64 ray from the camera to `point` plus `point`'s distance along it. */
export function exactRayToPoint(camera: Camera, point: Vec3): { ray: Ray; depth: number } | null {
  const eye = camera.getPosition();
  if (camera.getProjectionMode() === 'orthographic') {
    const basis = viewBasis(eye, camera.getTarget(), camera.getUp());
    const d = basis.forward;
    const depth = (point.x - basis.eye.x) * d.x + (point.y - basis.eye.y) * d.y + (point.z - basis.eye.z) * d.z;
    if (!(depth > 0) || !Number.isFinite(depth)) return null;
    return {
      ray: {
        origin: { x: point.x - d.x * depth, y: point.y - d.y * depth, z: point.z - d.z * depth },
        direction: d,
      },
      depth,
    };
  }
  const dx = point.x - eye.x, dy = point.y - eye.y, dz = point.z - eye.z;
  const depth = Math.hypot(dx, dy, dz);
  if (!(depth > 0) || !Number.isFinite(depth)) return null;
  return {
    ray: { origin: eye, direction: { x: dx / depth, y: dy / depth, z: dz / depth } },
    depth,
  };
}
