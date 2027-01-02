/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Raycasting utilities extracted from Scene.
 *
 * Pure math — takes positions/indices/rays and returns intersection results.
 * No dependency on Scene internal state.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { entityClip } from './section-exclusions.js';
import type { Vec3, PickClipState } from './types.js';
import { reportableItemId } from './pick-resolve.js';
import {
  boxFullyClipped,
  clipIsActive,
  clippedBoxEntryDistance,
  pointClipped,
  rayBoxDistance,
  rayIntersectsBox,
  type BoundingBox,
} from './ray-primitives.js';

export {
  boxFullyClipped,
  clipIsActive,
  clippedBoxEntryDistance,
  pointClipped,
  prepareRayDirInv,
  rayIntersectsBox,
  rayTriangleIntersect,
  type BoundingBox,
} from './ray-primitives.js';

/** The `MeshData` fields the triangle raycast reads. Taken from the real type,
 *  never re-spelled inline: an ad-hoc structural copy is why `geometryItemId`
 *  was invisible here in the first place (#2985), after two hand-widenings. */
export type RaycastPiece = Pick<MeshData, 'positions' | 'indices' | 'entityIds' | 'modelIndex' | 'origin' | 'geometryItemId'>;

/** Result of a CPU raycast hit. */
export interface RaycastHit {
  expressId: number;
  distance: number;
  modelIndex?: number;
  /** Source `MeshData.geometryItemId` of the piece hit, so the CPU pick fallback
   *  reports the same representation item the GPU path does rather than
   *  collapsing to the product on any model over the pick-mesh budget (#2985).
   *  `undefined` where there is nothing to report: this is an internal hit, so
   *  `PickingManager` is what turns that into a missing KEY on the PickResult.
   *  Which absences, and why: {@link PickResult.geometryItemId}. */
  geometryItemId?: number;
}

/**
 * CPU raycast against bounding-box-only data (post geometry release).
 * Returns the closest hit by bounding-box entry distance.
 */
export function raycastBoundingBoxes(
  rayOrigin: Vec3,
  rayDir: Vec3,
  rayDirInv: Vec3,
  rayDirSign: [number, number, number],
  boundingBoxes: Iterable<readonly [number, BoundingBox]>,
  hiddenIds?: Set<number>,
  isolatedIds?: Set<number> | null,
  clip?: PickClipState | null,
  hiddenModels?: ReadonlySet<number> | null,
): RaycastHit | null {
  let closestHit: RaycastHit | null = null;
  let closestDistance = Infinity;
  const hasClip = clipIsActive(clip);

  for (const [expressId, bbox] of boundingBoxes) {
    if (hiddenIds?.has(expressId)) continue;
    if (isolatedIds !== null && isolatedIds !== undefined && !isolatedIds.has(expressId)) continue;

    // Entry into the VISIBLE part of the box, so a box clipped (fully or
    // partially) by the section plane / crop box can't win the pick.
    const tNear = hasClip
      ? clippedBoxEntryDistance(rayOrigin, rayDir, rayDirInv, rayDirSign, bbox, entityClip(clip, expressId))
      : rayBoxDistance(rayOrigin, rayDirInv, rayDirSign, bbox);
    if (tNear !== null && tNear < closestDistance) {
      closestDistance = tNear;
      closestHit = { expressId, distance: tNear };
    }
  }
  return closestHit;
}

/**
 * CPU raycast against triangle mesh data with a bounding-box pre-filter.
 *
 * @param rayOrigin  - Ray origin in world space
 * @param rayDir     - Normalised ray direction
 * @param meshDataMap - Map expressId -> the {@link RaycastPiece} slice of each MeshData
 * @param getEntityBoundingBox - Function to obtain/cache a bounding box per entity
 * @param hiddenIds  - Optional set of hidden expressIds to skip
 * @param isolatedIds - Optional set; when non-null only these expressIds are tested
 */
export function raycastTriangles(
  rayOrigin: Vec3,
  rayDir: Vec3,
  rayDirInv: Vec3,
  rayDirSign: [number, number, number],
  meshDataMap: Map<number, RaycastPiece[]>,
  getEntityBoundingBox: (expressId: number) => BoundingBox | null,
  hiddenIds?: Set<number>,
  isolatedIds?: Set<number> | null,
  clip?: PickClipState | null,
  hiddenModels?: ReadonlySet<number> | null,
): RaycastHit | null {
  let closestHit: RaycastHit | null = null;
  let closestDistance = Infinity;
  const hasClip = clipIsActive(clip);

  // First pass: filter by bounding box (fast)
  const candidates: number[] = [];

  for (const expressId of meshDataMap.keys()) {
    if (hiddenIds?.has(expressId)) continue;
    if (isolatedIds !== null && isolatedIds !== undefined && !isolatedIds.has(expressId)) continue;

    const bbox = getEntityBoundingBox(expressId);
    if (!bbox) continue;
    // Skip entities the section plane / crop box fully hides.
    if (hasClip && boxFullyClipped(entityClip(clip, expressId), bbox)) continue;

    if (rayIntersectsBox(rayOrigin, rayDirInv, rayDirSign, bbox)) {
      candidates.push(expressId);
    }
  }

  // Second pass: test triangles for candidates (accurate)
  const rdx = rayDir.x;
  const rdy = rayDir.y;
  const rdz = rayDir.z;
  const EPSILON = 1e-7;

  for (const expressId of candidates) {
    const pieces = meshDataMap.get(expressId);
    if (!pieces) continue;

    for (const piece of pieces) {
      if (hiddenModels?.has(piece.modelIndex ?? 0)) continue;
      const positions = piece.positions;
      const indices = piece.indices;
      const pieceEntityIds = piece.entityIds;
      // A piece holding entities beyond `expressId` — the map key, who this hit
      // attributes to — has an id belonging to none of them. Shared with hydration.
      const pieceItemId = reportableItemId(piece, expressId);

      // Positions are in the element's local frame (world = origin + position).
      // Rather than offset every triangle vertex, shift the ray origin into the
      // local frame once (a pure translation; rayDir + the returned distance t
      // are translation-invariant). No-op when origin is absent/[0,0,0].
      const o = piece.origin;
      const ox = o ? rayOrigin.x - o[0] : rayOrigin.x;
      const oy = o ? rayOrigin.y - o[1] : rayOrigin.y;
      const oz = o ? rayOrigin.z - o[2] : rayOrigin.z;

      for (let i = 0; i < indices.length; i += 3) {
        // For color-merged meshes, skip triangles that don't belong to
        // this entity.
        if (pieceEntityIds) {
          const vertIdx = indices[i];
          if (pieceEntityIds[vertIdx] !== expressId) continue;
        }

        const i0 = indices[i] * 3;
        const i1 = indices[i + 1] * 3;
        const i2 = indices[i + 2] * 3;

        const v0x = positions[i0];
        const v0y = positions[i0 + 1];
        const v0z = positions[i0 + 2];

        // Scalar Möller–Trumbore matching rayTriangleIntersect without per-triangle Vec3 allocations.
        const e1x = positions[i1] - v0x;
        const e1y = positions[i1 + 1] - v0y;
        const e1z = positions[i1 + 2] - v0z;
        const e2x = positions[i2] - v0x;
        const e2y = positions[i2 + 1] - v0y;
        const e2z = positions[i2 + 2] - v0z;

        const hx = rdy * e2z - rdz * e2y;
        const hy = rdz * e2x - rdx * e2z;
        const hz = rdx * e2y - rdy * e2x;
        const a = e1x * hx + e1y * hy + e1z * hz;
        if (a > -EPSILON && a < EPSILON) continue;

        const f = 1.0 / a;
        const sx = ox - v0x;
        const sy = oy - v0y;
        const sz = oz - v0z;
        const u = f * (sx * hx + sy * hy + sz * hz);
        if (u < 0.0 || u > 1.0) continue;

        const qx = sy * e1z - sz * e1y;
        const qy = sz * e1x - sx * e1z;
        const qz = sx * e1y - sy * e1x;
        const v = f * (rdx * qx + rdy * qy + rdz * qz);
        if (v < 0.0 || u + v > 1.0) continue;

        const t = f * (e2x * qx + e2y * qy + e2z * qz);
        if (t > EPSILON && t < closestDistance) {
          // Reject hits the user has sectioned/cropped away so the pick falls
          // through to the nearest VISIBLE surface behind the cut. World hit =
          // rayOrigin + t*rayDir (the local-frame origin offset cancels).
          if (hasClip && pointClipped(
            entityClip(clip, expressId),
            rayOrigin.x + t * rdx,
            rayOrigin.y + t * rdy,
            rayOrigin.z + t * rdz,
          )) continue;
          closestDistance = t;
          closestHit = { expressId, distance: t, modelIndex: piece.modelIndex, geometryItemId: pieceItemId };
        }
      }
    }
  }

  return closestHit;
}
