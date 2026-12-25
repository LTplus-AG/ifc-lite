/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lazy flat-array triangle BVH for large meshes in `Raycaster.raycastMesh`,
 * plus scalar Möller–Trumbore intersection. Kept package-internal so
 * `Raycaster` adds no public surface while `RaycastEngine` can clear or
 * inspect its buffers on invalidation and geometry release.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { appearanceSourceTriangle } from './appearance-uvs.js';
import type { CpuGeometryVisitor } from './cpu-geometry-visit.js';
import { reportableItemId } from './pick-resolve.js';
import { buildFlatAabbBvh, rayBoxEntryT, type AabbArray, type FlatAabbBvh } from './raycast-bvh-core.js';
import type { Intersection, Ray, Raycaster, Vec3 } from './raycaster.js';

/** Below this triangle count a linear scalar scan beats building a tree. */
export const TRIANGLE_BVH_THRESHOLD = 1024;
const MAX_TRIS_PER_LEAF = 12;
const POS_SAMPLE_COUNT = 16;
const IDX_SAMPLE_COUNT = 8;

interface TriangleBvhEntry {
  positions: ArrayLike<number>;
  indices: ArrayLike<number>;
  posLen: number;
  idxLen: number;
  posSampleIdx: Int32Array;
  posSampleVal: Float64Array;
  idxSampleIdx: Int32Array;
  idxSampleVal: Float64Array;
  bvh: TriangleBvh;
}

class TriangleBvh {
  private readonly tree: FlatAabbBvh<AabbArray>;
  private stack = new Int32Array(64);
  private inUse = false;

  constructor(positions: ArrayLike<number>, indices: ArrayLike<number>) {
    const triCount = (indices.length / 3) | 0;
    const maxIndex = positions.length / 3 - 1;
    const useF32 = positions instanceof Float32Array;
    const aabbs: AabbArray = useF32 ? new Float32Array(triCount * 6) : new Float64Array(triCount * 6);
    const validTris = new Int32Array(triCount);
    let validCount = 0;
    let cMinX = Infinity, cMinY = Infinity, cMinZ = Infinity;
    let cMaxX = -Infinity, cMaxY = -Infinity, cMaxZ = -Infinity;

    for (let t = 0; t < triCount; t++) {
      const base = t * 3;
      const idx0 = indices[base];
      const idx1 = indices[base + 1];
      const idx2 = indices[base + 2];
      if (!(idx0 >= 0 && idx0 <= maxIndex && idx1 >= 0 && idx1 <= maxIndex && idx2 >= 0 && idx2 <= maxIndex)) {
        continue;
      }
      const i0 = idx0 * 3, i1 = idx1 * 3, i2 = idx2 * 3;
      const x0 = positions[i0], y0 = positions[i0 + 1], z0 = positions[i0 + 2];
      const x1 = positions[i1], y1 = positions[i1 + 1], z1 = positions[i1 + 2];
      const x2 = positions[i2], y2 = positions[i2 + 1], z2 = positions[i2 + 2];
      if (
        !Number.isFinite(x0) || !Number.isFinite(y0) || !Number.isFinite(z0) ||
        !Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(z1) ||
        !Number.isFinite(x2) || !Number.isFinite(y2) || !Number.isFinite(z2)
      ) {
        continue;
      }
      const minX = x0 < x1 ? (x0 < x2 ? x0 : x2) : (x1 < x2 ? x1 : x2);
      const minY = y0 < y1 ? (y0 < y2 ? y0 : y2) : (y1 < y2 ? y1 : y2);
      const minZ = z0 < z1 ? (z0 < z2 ? z0 : z2) : (z1 < z2 ? z1 : z2);
      const maxX = x0 > x1 ? (x0 > x2 ? x0 : x2) : (x1 > x2 ? x1 : x2);
      const maxY = y0 > y1 ? (y0 > y2 ? y0 : y2) : (y1 > y2 ? y1 : y2);
      const maxZ = z0 > z1 ? (z0 > z2 ? z0 : z2) : (z1 > z2 ? z1 : z2);
      const slot = validCount++;
      validTris[slot] = t;
      const o = slot * 6;
      aabbs[o] = minX; aabbs[o + 1] = minY; aabbs[o + 2] = minZ;
      aabbs[o + 3] = maxX; aabbs[o + 4] = maxY; aabbs[o + 5] = maxZ;
      const cx = minX + maxX, cy = minY + maxY, cz = minZ + maxZ;
      if (cx < cMinX) cMinX = cx; if (cx > cMaxX) cMaxX = cx;
      if (cy < cMinY) cMinY = cy; if (cy > cMaxY) cMaxY = cy;
      if (cz < cMinZ) cMinZ = cz; if (cz > cMaxZ) cMaxZ = cz;
    }

    const perm = new Int32Array(validCount);
    for (let i = 0; i < validCount; i++) perm[i] = i;
    this.tree = buildFlatAabbBvh(aabbs, perm, MAX_TRIS_PER_LEAF, cMinX, cMinY, cMinZ, cMaxX, cMaxY, cMaxZ);
    // Remap slot permutation to actual triangle indices and release transient AABBs.
    for (let i = 0; i < validCount; i++) perm[i] = validTris[perm[i]];
  }

  visitArrays(visit: (array: ArrayBufferView) => void): void {
    visit(this.tree.order);
    visit(this.tree.nodeBounds);
    visit(this.tree.nodeLinks);
  }

  query(
    localRay: Ray,
    mesh: MeshData,
    meshIndex: number,
    epsilon: number,
    accept?: (intersection: Intersection, mesh: MeshData) => boolean,
  ): Intersection | null {
    const { nodeCount, nodeBounds: bounds, nodeLinks: links, order } = this.tree;
    if (nodeCount === 0) return null;
    const ox = localRay.origin.x, oy = localRay.origin.y, oz = localRay.origin.z;
    const dx = localRay.direction.x, dy = localRay.direction.y, dz = localRay.direction.z;
    const px = dx === 0, py = dy === 0, pz = dz === 0;
    const ix = px ? 0 : 1 / dx, iy = py ? 0 : 1 / dy, iz = pz ? 0 : 1 / dz;
    const finX = Number.isFinite(ix), finY = Number.isFinite(iy), finZ = Number.isFinite(iz);
    const positions = mesh.positions, indices = mesh.indices;
    const o = mesh.origin;
    const geometryItemId = reportableItemId(mesh, mesh.expressId);

    const hitBox = (node: number): number => {
      const b = node * 6;
      return rayBoxEntryT(
        ox, oy, oz, dx, dy, dz, px, py, pz, ix, iy, iz, finX, finY, finZ,
        bounds[b], bounds[b + 1], bounds[b + 2], bounds[b + 3], bounds[b + 4], bounds[b + 5],
      );
    };
    if (Number.isNaN(hitBox(0))) return null;

    let closestIntersection: Intersection | null = null;
    let closestDistance = Infinity;
    let closestTri = Infinity;
    const ownsStack = !this.inUse;
    if (ownsStack) this.inUse = true;
    let stack = ownsStack ? this.stack : new Int32Array(64);
    let top = 0;
    stack[top++] = 0;

    try {
      while (top > 0) {
        const node = stack[--top];
        const a = links[node * 2], c = links[node * 2 + 1];
        if (c < 0) {
          for (let i = a, end = a - c; i < end; i++) {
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
          continue;
        }

        const dLeft = hitBox(a);
        const dRight = hitBox(c);
        const limit = closestDistance < Infinity ? closestDistance + 1e-12 * (1 + closestDistance) : Infinity;
        const keepLeft = dLeft <= limit;
        const keepRight = dRight <= limit;
        if (keepLeft && keepRight) {
          if (top + 2 > stack.length) {
            const grown = new Int32Array(stack.length * 2);
            grown.set(stack);
            stack = grown;
            if (ownsStack) this.stack = grown;
          }
          if (dLeft <= dRight) {
            stack[top++] = c;
            stack[top++] = a;
          } else {
            stack[top++] = a;
            stack[top++] = c;
          }
        } else if (keepLeft) {
          stack[top++] = a;
        } else if (keepRight) {
          stack[top++] = c;
        }
      }
    } finally {
      if (ownsStack) this.inUse = false;
    }

    return closestIntersection;
  }
}

interface RawTriHit {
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

function captureSamples(data: ArrayLike<number>, count: number): { idx: Int32Array; val: Float64Array } {
  const len = data.length;
  const n = Math.min(len, count);
  const idx = new Int32Array(n);
  const val = new Float64Array(n);
  if (n === 0) return { idx, val };
  if (n === 1) { idx[0] = 0; val[0] = data[0]; return { idx, val }; }
  for (let i = 0; i < n; i++) {
    const pos = i < 3 && i < len ? i : i >= n - 3 ? len - (n - i) : Math.floor((i * (len - 1)) / (n - 1));
    idx[i] = pos;
    val[i] = data[pos];
  }
  return { idx, val };
}

function samplesMatch(data: ArrayLike<number>, idx: Int32Array, val: Float64Array): boolean {
  for (let i = 0; i < idx.length; i++) {
    if (!Object.is(data[idx[i]], val[i])) return false;
  }
  return true;
}

class TriangleBvhCache {
  private byMesh = new WeakMap<MeshData, TriangleBvhEntry>();
  private liveRefs: WeakRef<TriangleBvh>[] = [];

  getOrBuild(mesh: MeshData): TriangleBvh {
    const positions = mesh.positions;
    const indices = mesh.indices;
    const cached = this.byMesh.get(mesh);
    if (
      cached &&
      cached.positions === positions &&
      cached.indices === indices &&
      cached.posLen === positions.length &&
      cached.idxLen === indices.length &&
      samplesMatch(positions, cached.posSampleIdx, cached.posSampleVal) &&
      samplesMatch(indices, cached.idxSampleIdx, cached.idxSampleVal)
    ) {
      return cached.bvh;
    }
    const bvh = new TriangleBvh(positions, indices);
    const posS = captureSamples(positions, POS_SAMPLE_COUNT);
    const idxS = captureSamples(indices, IDX_SAMPLE_COUNT);
    this.byMesh.set(mesh, {
      positions, indices,
      posLen: positions.length, idxLen: indices.length,
      posSampleIdx: posS.idx, posSampleVal: posS.val,
      idxSampleIdx: idxS.idx, idxSampleVal: idxS.val,
      bvh,
    });
    if (this.liveRefs.length > 64) {
      this.liveRefs = this.liveRefs.filter((ref) => ref.deref() !== undefined);
    }
    this.liveRefs.push(new WeakRef(bvh));
    return bvh;
  }

  visitCpuGeometry(visit: CpuGeometryVisitor): void {
    const alive: WeakRef<TriangleBvh>[] = [];
    for (const ref of this.liveRefs) {
      const bvh = ref.deref();
      if (!bvh) continue;
      alive.push(ref);
      bvh.visitArrays((array) => visit('pick.bvh', array, 'other'));
    }
    this.liveRefs = alive;
  }
}

const raycasterCaches = new WeakMap<Raycaster, TriangleBvhCache>();

export function raycastLargeMesh(
  raycaster: Raycaster,
  localRay: Ray,
  mesh: MeshData,
  meshIndex: number,
  epsilon: number,
  accept?: (intersection: Intersection, mesh: MeshData) => boolean,
): Intersection | null {
  let cache = raycasterCaches.get(raycaster);
  if (!cache) {
    cache = new TriangleBvhCache();
    raycasterCaches.set(raycaster, cache);
  }
  return cache.getOrBuild(mesh).query(localRay, mesh, meshIndex, epsilon, accept);
}

export function clearRaycasterTriangleCache(raycaster: Raycaster): void {
  raycasterCaches.delete(raycaster);
}

export function visitRaycasterTriangleCache(raycaster: Raycaster, visit: CpuGeometryVisitor): void {
  raycasterCaches.get(raycaster)?.visitCpuGeometry(visit);
}
