/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import { reportableItemId } from './pick-resolve.js';
import {
  TRIANGLE_BVH_THRESHOLD,
  buildIntersection,
  intersectTriangleScalar,
  type RaycastTriangleIndex,
} from './raycast-triangle-bvh.js';

export interface Ray {
  origin: { x: number; y: number; z: number };
  direction: { x: number; y: number; z: number };
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface Intersection {
  point: Vec3;
  normal: Vec3;
  distance: number;
  meshIndex: number;
  triangleIndex: number;
  expressId: number;
  /** Federation model slot of the exact rendered piece. */
  modelIndex?: number;
  /** Exact representation item, absent for an ambiguous merged piece. */
  geometryItemId?: number;
  /** Triangle ordinal in the canonical evaluated surface. */
  sourceTriangleIndex?: number;
  barycentricCoord: { u: number; v: number; w: number };
}

const EPSILON = 0.0000001;

/**
 * Package-internal mesh raycast supporting an optional revision-scoped triangle
 * index (`RaycastEngine`). Standalone `Raycaster` instances pass `undefined`
 * so external in-place mesh edits can never observe cached geometry.
 */
export function raycastMeshes(
  ray: Ray,
  meshes: MeshData[],
  accept?: (intersection: Intersection, mesh: MeshData) => boolean,
  triangleIndex?: RaycastTriangleIndex,
): Intersection | null {
  let closestIntersection: Intersection | null = null;
  let closestDistance = Infinity;

  for (let meshIndex = 0; meshIndex < meshes.length; meshIndex++) {
    const mesh = meshes[meshIndex];
    const intersection = raycastSingleMesh(ray, mesh, meshIndex, EPSILON, accept, triangleIndex);
    if (intersection && intersection.distance < closestDistance) {
      closestDistance = intersection.distance;
      closestIntersection = intersection;
    }
  }

  return closestIntersection;
}

function raycastSingleMesh(
  ray: Ray,
  mesh: MeshData,
  meshIndex: number,
  epsilon: number,
  accept?: (intersection: Intersection, mesh: MeshData) => boolean,
  triangleIndex?: RaycastTriangleIndex,
): Intersection | null {
  const positions = mesh.positions;
  const indices = mesh.indices;

  if (!indices || indices.length === 0 || !positions || positions.length === 0) {
    return null;
  }

  // Positions are in the element's local frame (world = origin + position).
  const o = mesh.origin;
  const localRay: Ray = o
    ? {
        origin: { x: ray.origin.x - o[0], y: ray.origin.y - o[1], z: ray.origin.z - o[2] },
        direction: ray.direction,
      }
    : ray;

  if (indices.length % 3 !== 0) {
    console.warn(`Invalid index count for mesh ${mesh.expressId}: ${indices.length}`);
    return null;
  }

  const ox = localRay.origin.x, oy = localRay.origin.y, oz = localRay.origin.z;
  const dx = localRay.direction.x, dy = localRay.direction.y, dz = localRay.direction.z;
  if (
    !Number.isFinite(ox) || !Number.isFinite(oy) || !Number.isFinite(oz) ||
    !Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz)
  ) {
    return null;
  }

  if (triangleIndex && indices.length / 3 >= TRIANGLE_BVH_THRESHOLD) {
    const indexed = triangleIndex.raycastMesh(localRay, mesh, meshIndex, epsilon, accept);
    if (indexed !== undefined) return indexed;
  }

  let closestIntersection: Intersection | null = null;
  let closestDistance = Infinity;
  const maxIndex = positions.length / 3 - 1;
  const geometryItemId = reportableItemId(mesh, mesh.expressId);

  for (let i = 0; i < indices.length; i += 3) {
    const idx0 = indices[i];
    const idx1 = indices[i + 1];
    const idx2 = indices[i + 2];

    if (!(idx0 >= 0 && idx0 <= maxIndex && idx1 >= 0 && idx1 <= maxIndex && idx2 >= 0 && idx2 <= maxIndex)) {
      continue;
    }

    const i0 = idx0 * 3, i1 = idx1 * 3, i2 = idx2 * 3;
    if (
      !Number.isFinite(positions[i0]) || !Number.isFinite(positions[i0 + 1]) || !Number.isFinite(positions[i0 + 2]) ||
      !Number.isFinite(positions[i1]) || !Number.isFinite(positions[i1 + 1]) || !Number.isFinite(positions[i1 + 2]) ||
      !Number.isFinite(positions[i2]) || !Number.isFinite(positions[i2 + 1]) || !Number.isFinite(positions[i2 + 2])
    ) {
      continue;
    }

    const triIdx = i / 3;
    const hit = intersectTriangleScalar(
      ox, oy, oz, dx, dy, dz,
      positions, idx0, idx1, idx2,
      epsilon, closestDistance, triIdx, -1,
    );
    if (hit) {
      const exact = buildIntersection(hit, mesh, meshIndex, triIdx, o, geometryItemId);
      if (!accept || accept(exact, mesh)) {
        closestDistance = exact.distance;
        closestIntersection = exact;
      }
    }
  }

  return closestIntersection;
}

export class Raycaster {
  /**
   * Cast a ray through all meshes and return the closest intersection
   */
  raycast(
    ray: Ray,
    meshes: MeshData[],
    accept?: (intersection: Intersection, mesh: MeshData) => boolean,
  ): Intersection | null {
    return raycastMeshes(ray, meshes, accept);
  }

  /**
   * Get closest point on line segment to a point
   */
  closestPointOnSegment(p: Vec3, a: Vec3, b: Vec3): Vec3 {
    const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
    const apx = p.x - a.x, apy = p.y - a.y, apz = p.z - a.z;
    const t = Math.max(0, Math.min(1, (apx * abx + apy * aby + apz * abz) / (abx * abx + aby * aby + abz * abz)));

    return {
      x: a.x + abx * t,
      y: a.y + aby * t,
      z: a.z + abz * t,
    };
  }

  /**
   * Distance from point to point
   */
  distance(a: Vec3, b: Vec3): number {
    const dx = a.x - b.x, dy = a.y - b.y, dz = a.z - b.z;
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }
}
