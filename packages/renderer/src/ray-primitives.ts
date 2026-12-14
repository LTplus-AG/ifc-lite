/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure ray-AABB, ray-triangle, and clip-space math primitives for CPU raycasting.
 */

import type { Vec3, PickClipState } from './types.js';
import { MathUtils } from './math.js';
import { boxBehindPlane, clipRayByPlanes, extraPlanesClip } from './extra-clip-planes.js';

export interface BoundingBox {
  min: Vec3;
  max: Vec3;
}

/** True when `clip` actually clips anything (a section plane, an extra plane or an enabled box). */
export function clipIsActive(clip?: PickClipState | null): boolean {
  return !!(clip && (clip.sectionPlane || clip.extraPlanes?.length || clip.clipBox?.enabled));
}

/**
 * Is world point (x,y,z) clipped away (invisible) by the section plane or crop
 * box? Mirrors the renderer's fragment discard EXACTLY so a CPU pick can't select
 * geometry the GPU cropped/sectioned off. Section: discard where
 * (dot(p,n) - distance) * side > 0; box: discard outside the AABB.
 */
export function pointClipped(clip: PickClipState | null | undefined, x: number, y: number, z: number): boolean {
  const sp = clip?.sectionPlane;
  if (sp) {
    const side = sp.flipped ? -1 : 1;
    if ((x * sp.normal[0] + y * sp.normal[1] + z * sp.normal[2] - sp.distance) * side > 0) return true;
  }
  if (extraPlanesClip(clip?.extraPlanes, x, y, z)) return true;
  const b = clip?.clipBox;
  if (b?.enabled) {
    if (x < b.min[0] || y < b.min[1] || z < b.min[2] || x > b.max[0] || y > b.max[1] || z > b.max[2]) return true;
  }
  return false;
}

/**
 * Is the whole AABB clipped away: every corner cut by the section plane, or no
 * overlap with the crop box? Used to skip fully-hidden entities/boxes before the
 * triangle test (perf) and to clip the bounding-box-only raycast (released geom).
 * Conservative: only skips when NOTHING of the box could be visible.
 */
export function boxFullyClipped(clip: PickClipState | null | undefined, box: BoundingBox): boolean {
  const sp = clip?.sectionPlane;
  if (sp && boxBehindPlane(box, sp)) return true;
  if (clip?.extraPlanes?.some((plane) => boxBehindPlane(box, plane))) return true;
  const b = clip?.clipBox;
  if (b?.enabled) {
    if (
      box.max.x < b.min[0] || box.min.x > b.max[0] ||
      box.max.y < b.min[1] || box.min.y > b.max[1] ||
      box.max.z < b.min[2] || box.min.z > b.max[2]
    ) return true; // no overlap with crop box
  }
  return false;
}

/**
 * Ray-box intersection test (slab method).
 * Handles zero ray direction components (axis-aligned rays) safely.
 */
export function rayIntersectsBox(
  rayOrigin: Vec3,
  rayDirInv: Vec3,  // 1/rayDir for efficiency
  rayDirSign: [number, number, number],
  box: BoundingBox
): boolean {
  const bounds = [box.min, box.max];

  let tmin = -Infinity;
  let tmax = Infinity;

  // X axis
  if (!isFinite(rayDirInv.x)) {
    if (rayOrigin.x < box.min.x || rayOrigin.x > box.max.x) return false;
  } else {
    tmin = (bounds[rayDirSign[0]].x - rayOrigin.x) * rayDirInv.x;
    tmax = (bounds[1 - rayDirSign[0]].x - rayOrigin.x) * rayDirInv.x;
  }

  // Y axis
  if (!isFinite(rayDirInv.y)) {
    if (rayOrigin.y < box.min.y || rayOrigin.y > box.max.y) return false;
  } else {
    const tymin = (bounds[rayDirSign[1]].y - rayOrigin.y) * rayDirInv.y;
    const tymax = (bounds[1 - rayDirSign[1]].y - rayOrigin.y) * rayDirInv.y;
    if (tmin > tymax || tymin > tmax) return false;
    if (tymin > tmin) tmin = tymin;
    if (tymax < tmax) tmax = tymax;
  }

  // Z axis
  if (!isFinite(rayDirInv.z)) {
    if (rayOrigin.z < box.min.z || rayOrigin.z > box.max.z) return false;
  } else {
    const tzmin = (bounds[rayDirSign[2]].z - rayOrigin.z) * rayDirInv.z;
    const tzmax = (bounds[1 - rayDirSign[2]].z - rayOrigin.z) * rayDirInv.z;
    if (tmin > tzmax || tzmin > tmax) return false;
    if (tzmin > tmin) tmin = tzmin;
    if (tzmax < tmax) tmax = tzmax;
  }

  return tmax >= 0;
}

/**
 * Ray-box intersection returning entry distance (tNear).
 * Returns null if no intersection, otherwise the distance along the ray
 * to the entry point (clamped to 0 if the ray originates inside the box).
 * Handles zero ray direction components (axis-aligned rays) safely.
 */
export function rayBoxDistance(
  rayOrigin: Vec3,
  rayDirInv: Vec3,
  rayDirSign: [number, number, number],
  box: BoundingBox
): number | null {
  const bounds = [box.min, box.max];

  let tmin = -Infinity;
  let tmax = Infinity;

  // X axis
  if (!isFinite(rayDirInv.x)) {
    // Ray parallel to X: miss if origin outside X slab
    if (rayOrigin.x < box.min.x || rayOrigin.x > box.max.x) return null;
  } else {
    const t1 = (bounds[rayDirSign[0]].x - rayOrigin.x) * rayDirInv.x;
    const t2 = (bounds[1 - rayDirSign[0]].x - rayOrigin.x) * rayDirInv.x;
    tmin = t1;
    tmax = t2;
  }

  // Y axis
  if (!isFinite(rayDirInv.y)) {
    if (rayOrigin.y < box.min.y || rayOrigin.y > box.max.y) return null;
  } else {
    const tymin = (bounds[rayDirSign[1]].y - rayOrigin.y) * rayDirInv.y;
    const tymax = (bounds[1 - rayDirSign[1]].y - rayOrigin.y) * rayDirInv.y;
    if (tmin > tymax || tymin > tmax) return null;
    if (tymin > tmin) tmin = tymin;
    if (tymax < tmax) tmax = tymax;
  }

  // Z axis
  if (!isFinite(rayDirInv.z)) {
    if (rayOrigin.z < box.min.z || rayOrigin.z > box.max.z) return null;
  } else {
    const tzmin = (bounds[rayDirSign[2]].z - rayOrigin.z) * rayDirInv.z;
    const tzmax = (bounds[1 - rayDirSign[2]].z - rayOrigin.z) * rayDirInv.z;
    if (tmin > tzmax || tzmin > tmax) return null;
    if (tzmin > tmin) tmin = tzmin;
    if (tzmax < tmax) tmax = tzmax;
  }

  if (tmax < 0) return null;
  return tmin < 0 ? 0 : tmin;
}

/** Ray-box entry/exit params [tmin, tmax] (unclamped), or null on miss. */
function rayBoxInterval(
  rayOrigin: Vec3,
  rayDirInv: Vec3,
  rayDirSign: [number, number, number],
  box: BoundingBox,
): { tmin: number; tmax: number } | null {
  const bounds = [box.min, box.max];
  let tmin = -Infinity;
  let tmax = Infinity;
  const axes: (keyof Vec3)[] = ['x', 'y', 'z'];
  for (let a = 0; a < 3; a++) {
    const ax = axes[a];
    if (!isFinite(rayDirInv[ax])) {
      if (rayOrigin[ax] < box.min[ax] || rayOrigin[ax] > box.max[ax]) return null;
    } else {
      const t1 = (bounds[rayDirSign[a]][ax] - rayOrigin[ax]) * rayDirInv[ax];
      const t2 = (bounds[1 - rayDirSign[a]][ax] - rayOrigin[ax]) * rayDirInv[ax];
      if (t1 > tmin) tmin = t1;
      if (t2 < tmax) tmax = t2;
    }
  }
  if (tmax < tmin || tmax < 0) return null;
  return { tmin, tmax };
}

/**
 * Entry distance into the VISIBLE part of `box` under the section plane / crop
 * box, or null if the box is wholly clipped along the ray. Unlike a plain box
 * entry, this clips the crop box exactly (AABB intersection) and the section
 * plane as a half-space, so the released-geometry bbox raycast can't return a box
 * whose only ray overlap is in the cropped/sectioned-away region.
 */
export function clippedBoxEntryDistance(
  rayOrigin: Vec3,
  rayDir: Vec3,
  rayDirInv: Vec3,
  rayDirSign: [number, number, number],
  box: BoundingBox,
  clip: PickClipState | null | undefined,
): number | null {
  // Crop box: the visible region inside `box` is exactly box intersect cropBox (both AABB).
  let testBox = box;
  const cb = clip?.clipBox;
  if (cb?.enabled) {
    const min: Vec3 = { x: Math.max(box.min.x, cb.min[0]), y: Math.max(box.min.y, cb.min[1]), z: Math.max(box.min.z, cb.min[2]) };
    const max: Vec3 = { x: Math.min(box.max.x, cb.max[0]), y: Math.min(box.max.y, cb.max[1]), z: Math.min(box.max.z, cb.max[2]) };
    if (min.x > max.x || min.y > max.y || min.z > max.z) return null;
    testBox = { min, max };
  }
  const iv = rayBoxInterval(rayOrigin, rayDirInv, rayDirSign, testBox);
  if (!iv) return null;
  let { tmin, tmax } = iv;

  // Section plane(s): visible where f(t) = (dot(P(t),n) - dist) * side <= 0, for every plane.
  const interval = clipRayByPlanes(clip, rayOrigin, rayDir, tmin, tmax);
  if (!interval) return null;
  ({ tmin, tmax } = interval);
  return tmin < 0 ? 0 : tmin;
}

/**
 * Möller–Trumbore ray-triangle intersection.
 * Returns distance to intersection or null if no hit.
 */
export function rayTriangleIntersect(
  rayOrigin: Vec3,
  rayDir: Vec3,
  v0: Vec3,
  v1: Vec3,
  v2: Vec3
): number | null {
  const EPSILON = 1e-7;

  const edge1 = MathUtils.subtract(v1, v0);
  const edge2 = MathUtils.subtract(v2, v0);
  const h = MathUtils.cross(rayDir, edge2);
  const a = MathUtils.dot(edge1, h);

  if (a > -EPSILON && a < EPSILON) return null; // Ray parallel to triangle

  const f = 1.0 / a;
  const s = MathUtils.subtract(rayOrigin, v0);
  const u = f * MathUtils.dot(s, h);

  if (u < 0.0 || u > 1.0) return null;

  const q = MathUtils.cross(s, edge1);
  const v = f * MathUtils.dot(rayDir, q);

  if (v < 0.0 || u + v > 1.0) return null;

  const t = f * MathUtils.dot(edge2, q);

  if (t > EPSILON) return t; // Ray intersection
  return null;
}

/**
 * Precompute inverse direction and sign arrays for a ray direction.
 * Shared by both the boolean and distance box tests.
 */
export function prepareRayDirInv(rayDir: Vec3): { rayDirInv: Vec3; rayDirSign: [number, number, number] } {
  const rayDirInv: Vec3 = {
    x: rayDir.x !== 0 ? 1.0 / rayDir.x : Infinity,
    y: rayDir.y !== 0 ? 1.0 / rayDir.y : Infinity,
    z: rayDir.z !== 0 ? 1.0 / rayDir.z : Infinity,
  };
  const rayDirSign: [number, number, number] = [
    rayDirInv.x < 0 ? 1 : 0,
    rayDirInv.y < 0 ? 1 : 0,
    rayDirInv.z < 0 ? 1 : 0,
  ];
  return { rayDirInv, rayDirSign };
}
