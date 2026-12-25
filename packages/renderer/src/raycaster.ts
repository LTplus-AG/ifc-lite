/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import { reportableItemId } from './pick-resolve.js';
import {
  TRIANGLE_BVH_THRESHOLD,
  buildIntersection,
  intersectTriangleScalar,
  raycastLargeMesh,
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

export class Raycaster {
  private epsilon = 0.0000001;

  /**
   * Cast a ray through all meshes and return the closest intersection
   */
  raycast(
    ray: Ray,
    meshes: MeshData[],
    accept?: (intersection: Intersection, mesh: MeshData) => boolean,
  ): Intersection | null {
    let closestIntersection: Intersection | null = null;
    let closestDistance = Infinity;

    for (let meshIndex = 0; meshIndex < meshes.length; meshIndex++) {
      const mesh = meshes[meshIndex];
      const intersection = this.raycastMesh(ray, mesh, meshIndex, accept);

      if (intersection && intersection.distance < closestDistance) {
        closestDistance = intersection.distance;
        closestIntersection = intersection;
      }
    }

    return closestIntersection;
  }

  /**
   * Cast ray through a single mesh
   */
  private raycastMesh(
    ray: Ray,
    mesh: MeshData,
    meshIndex: number,
    accept?: (intersection: Intersection, mesh: MeshData) => boolean,
  ): Intersection | null {
    const positions = mesh.positions;
    const indices = mesh.indices;

    // Validate input
    if (!indices || indices.length === 0 || !positions || positions.length === 0) {
      return null;
    }

    // Positions are in the element's local frame (world = origin + position).
    // Shift the ray ONCE into that local frame instead of offsetting every
    // triangle vertex — a pure translation, so ray.direction, the distance t and
    // the normal are all unaffected. The hit point comes back in the local frame
    // and is lifted to world below. No-op when origin is absent/[0,0,0].
    const o = mesh.origin;
    const localRay: Ray = o
      ? {
          origin: { x: ray.origin.x - o[0], y: ray.origin.y - o[1], z: ray.origin.z - o[2] },
          direction: ray.direction,
        }
      : ray;

    // Ensure triangle count is valid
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

    const triCount = indices.length / 3;
    if (triCount >= TRIANGLE_BVH_THRESHOLD) {
      return raycastLargeMesh(this, localRay, mesh, meshIndex, this.epsilon, accept);
    }

    let closestIntersection: Intersection | null = null;
    let closestDistance = Infinity;
    const maxIndex = positions.length / 3 - 1;
    const geometryItemId = reportableItemId(mesh, mesh.expressId);

    // Test each triangle with scalar math (no per-triangle object allocations)
    for (let i = 0; i < indices.length; i += 3) {
      const idx0 = indices[i];
      const idx1 = indices[i + 1];
      const idx2 = indices[i + 2];

      // Validate indices are within bounds
      if (!(idx0 >= 0 && idx0 <= maxIndex && idx1 >= 0 && idx1 <= maxIndex && idx2 >= 0 && idx2 <= maxIndex)) {
        continue; // Skip invalid triangles
      }

      const i0 = idx0 * 3;
      const i1 = idx1 * 3;
      const i2 = idx2 * 3;

      // Skip degenerate triangles (NaN or non-finite vertices)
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
        this.epsilon, closestDistance, triIdx, Infinity,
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

  /**
   * Vector math utilities
   */
  private subtract(a: Vec3, b: Vec3): Vec3 {
    return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
  }

  private dot(a: Vec3, b: Vec3): number {
    return a.x * b.x + a.y * b.y + a.z * b.z;
  }

  private length(v: Vec3): number {
    return Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
  }

  /**
   * Get closest point on line segment to a point
   */
  closestPointOnSegment(p: Vec3, a: Vec3, b: Vec3): Vec3 {
    const ab = this.subtract(b, a);
    const ap = this.subtract(p, a);
    const t = Math.max(0, Math.min(1, this.dot(ap, ab) / this.dot(ab, ab)));

    return {
      x: a.x + ab.x * t,
      y: a.y + ab.y * t,
      z: a.z + ab.z * t,
    };
  }

  /**
   * Distance from point to point
   */
  distance(a: Vec3, b: Vec3): number {
    return this.length(this.subtract(a, b));
  }
}
