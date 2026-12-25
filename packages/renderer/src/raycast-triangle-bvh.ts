/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Per-mesh triangle BVH owned by `RaycastEngine` (valid for one
 * `getPickGeometryRevision()`), plus zero-allocation scalar Möller–Trumbore.
 *
 * Builds on the SECOND hit against the same `MeshData` object at the same
 * revision: streaming loads, drags, and freshly materialized instanced pieces
 * (which return a new `MeshData` object per ray) stay on the scalar linear scan
 * and never pay a throwaway build. Public `Raycaster` instances never attach
 * this index, so external in-place mesh edits can never see stale geometry.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { appearanceSourceTriangle } from './appearance-uvs.js';
import {
  buildFlatBvhFromAabbs,
  clearFlatBvh,
  createFlatBvhState,
  f32Ceil,
  f32Floor,
  queryFlatBvhNearFirst,
  visitFlatBvhArrays,
  type FlatBvhState,
} from './bvh.js';
import type { CpuGeometryVisitor } from './cpu-geometry-visit.js';
import { reportableItemId } from './pick-resolve.js';
import type { Intersection, Ray, Vec3 } from './raycaster.js';

/** Below this triangle count a linear scalar scan beats building a tree. */
export const TRIANGLE_BVH_THRESHOLD = 1024;
const MAX_TRIS_PER_LEAF = 12;

export interface RawTriHit {
  t: number; u: number; v: number;
  px: number; py: number; pz: number;
  nx: number; ny: number; nz: number;
}

/** Exact scalar Möller–Trumbore matching Raycaster's FP evaluation order. */
export function intersectTriangleScalar(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  positions: ArrayLike<number>,
  idx0: number, idx1: number, idx2: number,
  epsilon: number,
  closestDistance: number,
  triIdx: number,
  closestTri: number,
): RawTriHit | null {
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
  if (Math.abs(det) < epsilon) return null;

  const invDet = 1.0 / det;
  const sx = ox - v0x, sy = oy - v0y, sz = oz - v0z;
  const u = invDet * (sx * hx + sy * hy + sz * hz);
  if (u < 0.0 || u > 1.0) return null;

  const qx = sy * e1z - sz * e1y;
  const qy = sz * e1x - sx * e1z;
  const qz = sx * e1y - sy * e1x;
  const v = invDet * (dx * qx + dy * qy + dz * qz);
  if (v < 0.0 || u + v > 1.0) return null;

  const t = invDet * (e2x * qx + e2y * qy + e2z * qz);
  if (t < epsilon) return null;
  if (!(t < closestDistance || (t === closestDistance && triIdx < closestTri))) return null;

  const nx = e1y * e2z - e1z * e2y;
  const ny = e1z * e2x - e1x * e2z;
  const nz = e1x * e2y - e1y * e2x;
  const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
  return {
    t, u, v,
    px: ox + dx * t, py: oy + dy * t, pz: oz + dz * t,
    nx: len === 0 ? 0 : nx / len,
    ny: len === 0 ? 0 : ny / len,
    nz: len === 0 ? 1 : nz / len,
  };
}

export function buildIntersection(
  hit: RawTriHit,
  mesh: MeshData,
  meshIndex: number,
  triangleIndex: number,
  origin: readonly [number, number, number] | undefined,
  geometryItemId: number | undefined,
): Intersection {
  const worldPoint: Vec3 = origin
    ? { x: hit.px + origin[0], y: hit.py + origin[1], z: hit.pz + origin[2] }
    : { x: hit.px, y: hit.py, z: hit.pz };
  const sourceTriangleIndex = geometryItemId === undefined ? undefined : appearanceSourceTriangle(mesh, triangleIndex);
  return {
    point: worldPoint,
    normal: { x: hit.nx, y: hit.ny, z: hit.nz },
    distance: hit.t,
    meshIndex,
    triangleIndex,
    expressId: mesh.expressId,
    modelIndex: mesh.modelIndex ?? 0,
    ...(geometryItemId === undefined ? {} : { geometryItemId }),
    ...(sourceTriangleIndex === undefined ? {} : { sourceTriangleIndex }),
    barycentricCoord: { u: hit.u, v: hit.v, w: 1.0 - hit.u - hit.v },
  };
}

interface TriangleEntry {
  positions: ArrayLike<number>;
  indices: ArrayLike<number>;
  tree: FlatBvhState;
}

function buildTriangleTree(positions: ArrayLike<number>, indices: ArrayLike<number>): FlatBvhState {
  const triCount = (indices.length / 3) | 0;
  const maxIndex = positions.length / 3 - 1;
  const exactF32 = positions instanceof Float32Array;
  const aabbs = new Float32Array(triCount * 6);
  const validTris = new Int32Array(triCount);
  let validCount = 0;

  for (let t = 0; t < triCount; t++) {
    const base = t * 3;
    const idx0 = indices[base], idx1 = indices[base + 1], idx2 = indices[base + 2];
    if (!(idx0 >= 0 && idx0 <= maxIndex && idx1 >= 0 && idx1 <= maxIndex && idx2 >= 0 && idx2 <= maxIndex)) continue;
    const i0 = idx0 * 3, i1 = idx1 * 3, i2 = idx2 * 3;
    const x0 = positions[i0], y0 = positions[i0 + 1], z0 = positions[i0 + 2];
    const x1 = positions[i1], y1 = positions[i1 + 1], z1 = positions[i1 + 2];
    const x2 = positions[i2], y2 = positions[i2 + 1], z2 = positions[i2 + 2];
    if (
      !Number.isFinite(x0) || !Number.isFinite(y0) || !Number.isFinite(z0) ||
      !Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(z1) ||
      !Number.isFinite(x2) || !Number.isFinite(y2) || !Number.isFinite(z2)
    ) continue;
    const minX = x0 < x1 ? (x0 < x2 ? x0 : x2) : (x1 < x2 ? x1 : x2);
    const minY = y0 < y1 ? (y0 < y2 ? y0 : y2) : (y1 < y2 ? y1 : y2);
    const minZ = z0 < z1 ? (z0 < z2 ? z0 : z2) : (z1 < z2 ? z1 : z2);
    const maxX = x0 > x1 ? (x0 > x2 ? x0 : x2) : (x1 > x2 ? x1 : x2);
    const maxY = y0 > y1 ? (y0 > y2 ? y0 : y2) : (y1 > y2 ? y1 : y2);
    const maxZ = z0 > z1 ? (z0 > z2 ? z0 : z2) : (z1 > z2 ? z1 : z2);
    const slot = validCount++;
    validTris[slot] = t;
    const o = slot * 6;
    if (exactF32) {
      aabbs[o] = minX; aabbs[o + 1] = minY; aabbs[o + 2] = minZ;
      aabbs[o + 3] = maxX; aabbs[o + 4] = maxY; aabbs[o + 5] = maxZ;
    } else {
      aabbs[o] = f32Floor(minX); aabbs[o + 1] = f32Floor(minY); aabbs[o + 2] = f32Floor(minZ);
      aabbs[o + 3] = f32Ceil(maxX); aabbs[o + 4] = f32Ceil(maxY); aabbs[o + 5] = f32Ceil(maxZ);
    }
  }

  const tree = createFlatBvhState();
  if (validCount === 0) return tree;
  const perm = new Int32Array(validCount);
  for (let i = 0; i < validCount; i++) perm[i] = i;
  buildFlatBvhFromAabbs(tree, aabbs, validCount, perm, MAX_TRIS_PER_LEAF, false);
  // Remap slot permutation to actual triangle indices; transient `aabbs` is released.
  for (let i = 0; i < validCount; i++) perm[i] = validTris[perm[i]];
  return tree;
}

/** Revision-scoped triangle BVH cache owned by `RaycastEngine`. */
export class RaycastTriangleIndex {
  private revision: number | undefined;
  private seen = new WeakSet<MeshData>();
  private built = new WeakMap<MeshData, TriangleEntry>();
  private liveRefs: WeakRef<FlatBvhState>[] = [];

  syncRevision(pickRevision: number | undefined): void {
    if (pickRevision === undefined || pickRevision !== this.revision) {
      this.clear();
      this.revision = pickRevision;
    }
  }

  /**
   * Returns `Intersection | null` when handled by the triangle BVH, or
   * `undefined` when the caller should run the plain linear scan (unknown
   * revision or first ray on this `MeshData` object).
   */
  raycastMesh(
    localRay: Ray,
    mesh: MeshData,
    meshIndex: number,
    epsilon: number,
    accept?: (intersection: Intersection, mesh: MeshData) => boolean,
  ): Intersection | null | undefined {
    if (this.revision === undefined) return undefined;
    const positions = mesh.positions, indices = mesh.indices;
    let entry = this.built.get(mesh);
    if (!entry || entry.positions !== positions || entry.indices !== indices) {
      if (!this.seen.has(mesh)) {
        this.seen.add(mesh);
        return undefined;
      }
      const tree = buildTriangleTree(positions, indices);
      entry = { positions, indices, tree };
      this.built.set(mesh, entry);
      if (this.liveRefs.length > 64) {
        this.liveRefs = this.liveRefs.filter((ref) => ref.deref() !== undefined);
      }
      this.liveRefs.push(new WeakRef(tree));
    }

    const ox = localRay.origin.x, oy = localRay.origin.y, oz = localRay.origin.z;
    const dx = localRay.direction.x, dy = localRay.direction.y, dz = localRay.direction.z;
    const o = mesh.origin;
    const geometryItemId = reportableItemId(mesh, mesh.expressId);
    let closestIntersection: Intersection | null = null;
    let closestDistance = Infinity;
    let closestTri = Infinity;

    queryFlatBvhNearFirst(entry.tree, localRay, () => closestDistance, (order, start, end) => {
      for (let i = start; i < end; i++) {
        const triIdx = order[i];
        const base = triIdx * 3;
        const hit = intersectTriangleScalar(
          ox, oy, oz, dx, dy, dz,
          positions, indices[base], indices[base + 1], indices[base + 2],
          epsilon, closestDistance, triIdx, closestTri,
        );
        if (!hit) continue;
        const exact = buildIntersection(hit, mesh, meshIndex, triIdx, o, geometryItemId);
        if (!accept || accept(exact, mesh)) {
          closestDistance = exact.distance;
          closestTri = triIdx;
          closestIntersection = exact;
        }
      }
    });
    return closestIntersection;
  }

  clear(): void {
    for (const ref of this.liveRefs) {
      const tree = ref.deref();
      if (tree) clearFlatBvh(tree);
    }
    this.liveRefs = [];
    this.seen = new WeakSet<MeshData>();
    this.built = new WeakMap<MeshData, TriangleEntry>();
    this.revision = undefined;
  }

  visitCpuGeometry(visit: CpuGeometryVisitor): void {
    const alive: WeakRef<FlatBvhState>[] = [];
    for (const ref of this.liveRefs) {
      const tree = ref.deref();
      if (!tree) continue;
      alive.push(ref);
      visitFlatBvhArrays(tree, (array) => visit('pick.bvh', array, 'other'));
    }
    this.liveRefs = alive;
  }
}
