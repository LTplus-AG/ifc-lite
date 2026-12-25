/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import { appearanceSourceTriangle } from './appearance-uvs.js';
import { reportableItemId } from './pick-resolve.js';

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

function buildIntersection(
  t: number, u: number, v: number,
  px: number, py: number, pz: number,
  nx: number, ny: number, nz: number,
  mesh: MeshData,
  meshIndex: number,
  triangleIndex: number,
  origin: readonly [number, number, number] | undefined,
  geometryItemId: number | undefined,
): Intersection {
  const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
  const worldPoint: Vec3 = origin
    ? { x: px + origin[0], y: py + origin[1], z: pz + origin[2] }
    : { x: px, y: py, z: pz };
  const sourceTriangleIndex = geometryItemId === undefined ? undefined : appearanceSourceTriangle(mesh, triangleIndex);
  return {
    point: worldPoint,
    normal: {
      x: len === 0 ? 0 : nx / len,
      y: len === 0 ? 0 : ny / len,
      z: len === 0 ? 1 : nz / len,
    },
    distance: t,
    meshIndex,
    triangleIndex,
    expressId: mesh.expressId,
    modelIndex: mesh.modelIndex ?? 0,
    ...(geometryItemId === undefined ? {} : { geometryItemId }),
    ...(sourceTriangleIndex === undefined ? {} : { sourceTriangleIndex }),
    barycentricCoord: { u, v, w: 1.0 - u - v },
  };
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
   * Cast ray through a single mesh using allocation-free scalar Möller–Trumbore
   * in the original floating-point evaluation order.
   */
  private raycastMesh(
    ray: Ray,
    mesh: MeshData,
    meshIndex: number,
    accept?: (intersection: Intersection, mesh: MeshData) => boolean,
  ): Intersection | null {
    const positions = mesh.positions;
    const indices = mesh.indices;

    if (!indices || indices.length === 0 || !positions || positions.length === 0) {
      return null;
    }

    // Positions are in the element's local frame (world = origin + position).
    // Shift the ray ONCE into that local frame; distance t and normal are unaffected.
    const o = mesh.origin;
    const ox = o ? ray.origin.x - o[0] : ray.origin.x;
    const oy = o ? ray.origin.y - o[1] : ray.origin.y;
    const oz = o ? ray.origin.z - o[2] : ray.origin.z;
    const dx = ray.direction.x, dy = ray.direction.y, dz = ray.direction.z;

    if (indices.length % 3 !== 0) {
      console.warn(`Invalid index count for mesh ${mesh.expressId}: ${indices.length}`);
      return null;
    }

    if (
      !Number.isFinite(ox) || !Number.isFinite(oy) || !Number.isFinite(oz) ||
      !Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz)
    ) {
      return null;
    }

    let closestIntersection: Intersection | null = null;
    let closestDistance = Infinity;
    const epsilon = this.epsilon;
    const maxIndex = positions.length / 3 - 1;
    let geometryItemId: number | undefined;
    let resolvedItemId = false;

    for (let i = 0; i < indices.length; i += 3) {
      const idx0 = indices[i];
      const idx1 = indices[i + 1];
      const idx2 = indices[i + 2];

      if (!(idx0 >= 0 && idx0 <= maxIndex && idx1 >= 0 && idx1 <= maxIndex && idx2 >= 0 && idx2 <= maxIndex)) {
        continue;
      }

      const i0 = idx0 * 3, i1 = idx1 * 3, i2 = idx2 * 3;
      const v0x = positions[i0], v0y = positions[i0 + 1], v0z = positions[i0 + 2];
      const v1x = positions[i1], v1y = positions[i1 + 1], v1z = positions[i1 + 2];
      const v2x = positions[i2], v2y = positions[i2 + 1], v2z = positions[i2 + 2];

      const e1x = v1x - v0x, e1y = v1y - v0y, e1z = v1z - v0z;
      const e2x = v2x - v0x, e2y = v2y - v0y, e2z = v2z - v0z;

      const hx = dy * e2z - dz * e2y;
      const hy = dz * e2x - dx * e2z;
      const hz = dx * e2y - dy * e2x;
      const det = e1x * hx + e1y * hy + e1z * hz;
      if (Math.abs(det) < epsilon) continue;

      const invDet = 1.0 / det;
      const sx = ox - v0x, sy = oy - v0y, sz = oz - v0z;
      const u = invDet * (sx * hx + sy * hy + sz * hz);
      if (u < 0.0 || u > 1.0) continue;

      const qx = sy * e1z - sz * e1y;
      const qy = sz * e1x - sx * e1z;
      const qz = sx * e1y - sy * e1x;
      const v = invDet * (dx * qx + dy * qy + dz * qz);
      if (v < 0.0 || u + v > 1.0) continue;

      const t = invDet * (e2x * qx + e2y * qy + e2z * qz);
      if (t < epsilon || !(t < closestDistance)) continue;

      // Reject triangles with any non-finite vertex coordinate (NaN already fails t < closestDistance;
      // this post-check also catches any ±Infinity vertex without taxing missed triangles).
      if (
        !Number.isFinite(v0x) || !Number.isFinite(v0y) || !Number.isFinite(v0z) ||
        !Number.isFinite(v1x) || !Number.isFinite(v1y) || !Number.isFinite(v1z) ||
        !Number.isFinite(v2x) || !Number.isFinite(v2y) || !Number.isFinite(v2z)
      ) {
        continue;
      }

      if (!resolvedItemId) {
        geometryItemId = reportableItemId(mesh, mesh.expressId);
        resolvedItemId = true;
      }

      const exact = buildIntersection(
        t, u, v,
        ox + dx * t, oy + dy * t, oz + dz * t,
        e1y * e2z - e1z * e2y,
        e1z * e2x - e1x * e2z,
        e1x * e2y - e1y * e2x,
        mesh, meshIndex, i / 3, o, geometryItemId,
      );
      if (!accept || accept(exact, mesh)) {
        closestDistance = exact.distance;
        closestIntersection = exact;
      }
    }

    return closestIntersection;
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
