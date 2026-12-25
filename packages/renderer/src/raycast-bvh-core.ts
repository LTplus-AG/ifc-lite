/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared flat-array spatial-midpoint BVH builder and scalar slab tests used by
 * both `RaycastInstancedIndex` and `Raycaster`'s large-mesh triangle BVH.
 */

export type AabbArray = Float32Array | Float64Array;

export interface FlatAabbBvh<TBounds extends AabbArray> {
  readonly order: Int32Array;
  readonly nodeBounds: TBounds;
  readonly nodeLinks: Int32Array;
  readonly nodeCount: number;
}

const MAX_SPLIT_DEPTH = 48;

/**
 * Conservative scalar slab test returning entry `tmin` on hit or `NaN` on miss.
 * Handles zero and subnormal ray components (#9512), rays starting inside or on
 * a box face, flat boxes (`low === high`), and 1-ULP reciprocal rounding.
 */
export function rayBoxEntryT(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  px: boolean, py: boolean, pz: boolean,
  ix: number, iy: number, iz: number,
  finX: boolean, finY: boolean, finZ: boolean,
  lx: number, ly: number, lz: number,
  hx: number, hy: number, hz: number,
): number {
  let tmin = -Infinity, tmax = Infinity;
  if (px) { if (ox < lx || ox > hx) return NaN; }
  else {
    let t0 = finX ? (lx - ox) * ix : (lx - ox) / dx;
    let t1 = finX ? (hx - ox) * ix : (hx - ox) / dx;
    if (t0 > t1) { const s = t0; t0 = t1; t1 = s; }
    if (t0 > tmin) tmin = t0;
    if (t1 < tmax) tmax = t1;
  }
  if (py) { if (oy < ly || oy > hy) return NaN; }
  else {
    let t0 = finY ? (ly - oy) * iy : (ly - oy) / dy;
    let t1 = finY ? (hy - oy) * iy : (hy - oy) / dy;
    if (t0 > t1) { const s = t0; t0 = t1; t1 = s; }
    if (t0 > tmin) tmin = t0;
    if (t1 < tmax) tmax = t1;
  }
  if (pz) { if (oz < lz || oz > hz) return NaN; }
  else {
    let t0 = finZ ? (lz - oz) * iz : (lz - oz) / dz;
    let t1 = finZ ? (hz - oz) * iz : (hz - oz) / dz;
    if (t0 > t1) { const s = t0; t0 = t1; t1 = s; }
    if (t0 > tmin) tmin = t0;
    if (t1 < tmax) tmax = t1;
  }
  if (tmax < 0 && !(Number.isFinite(tmax) && tmax >= -1e-12)) return NaN;
  if (tmin > tmax) {
    if (!Number.isFinite(tmin) || !Number.isFinite(tmax)) return NaN;
    if (tmin > tmax + 1e-12 * (1 + Math.abs(tmin) + Math.abs(tmax))) return NaN;
  }
  return tmin;
}

function selectMedian(aabbs: AabbArray, order: Int32Array, lo: number, hi: number, target: number, axis: number): void {
  const axis3 = axis + 3;
  while (hi > lo) {
    const pivIdx = order[(lo + hi) >> 1] * 6;
    const pivot = aabbs[pivIdx + axis] + aabbs[pivIdx + axis3];
    let i = lo, j = hi;
    while (i <= j) {
      while (aabbs[order[i] * 6 + axis] + aabbs[order[i] * 6 + axis3] < pivot) i++;
      while (aabbs[order[j] * 6 + axis] + aabbs[order[j] * 6 + axis3] > pivot) j--;
      if (i <= j) {
        const swap = order[i];
        order[i] = order[j];
        order[j] = swap;
        i++;
        j--;
      }
    }
    if (target <= j) hi = j;
    else if (target >= i) lo = i;
    else return;
  }
}

/**
 * Build a flat-array BVH over `order.length` finite AABBs stored in `aabbs`
 * (6 elements per entry indexed by `order[k] * 6`). Permutes `order` in place
 * and uses spatial-midpoint splits with a balanced quickselect fallback.
 */
export function buildFlatAabbBvh<TBounds extends AabbArray>(
  aabbs: TBounds,
  order: Int32Array,
  maxLeaf: number,
  cMinX: number, cMinY: number, cMinZ: number,
  cMaxX: number, cMaxY: number, cMaxZ: number,
): FlatAabbBvh<TBounds> {
  const n = order.length;
  const makeBounds = (len: number): TBounds =>
    (aabbs instanceof Float32Array ? new Float32Array(len) : new Float64Array(len)) as TBounds;
  if (n === 0) {
    return { order, nodeBounds: makeBounds(0), nodeLinks: new Int32Array(0), nodeCount: 0 };
  }

  const cap = 2 * Math.ceil(n / Math.max(1, maxLeaf >> 1)) + 1;
  let nodeBounds = makeBounds(cap * 6);
  let nodeLinks = new Int32Array(cap * 2);
  let nodeCount = 0;

  const allocNode = (): number => {
    const node = nodeCount++;
    if (node * 2 >= nodeLinks.length) {
      const nextBounds = makeBounds(nodeBounds.length * 2);
      nextBounds.set(nodeBounds);
      nodeBounds = nextBounds;
      const nextLinks = new Int32Array(nodeLinks.length * 2);
      nextLinks.set(nodeLinks);
      nodeLinks = nextLinks;
    }
    return node;
  };

  const buildNode = (
    start: number,
    end: number,
    bMinX: number, bMinY: number, bMinZ: number,
    bMaxX: number, bMaxY: number, bMaxZ: number,
    depth: number,
  ): number => {
    const node = allocNode();
    const count = end - start;
    if (count <= maxLeaf) {
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (let i = start; i < end; i++) {
        const o = order[i] * 6;
        if (aabbs[o] < minX) minX = aabbs[o];
        if (aabbs[o + 1] < minY) minY = aabbs[o + 1];
        if (aabbs[o + 2] < minZ) minZ = aabbs[o + 2];
        if (aabbs[o + 3] > maxX) maxX = aabbs[o + 3];
        if (aabbs[o + 4] > maxY) maxY = aabbs[o + 4];
        if (aabbs[o + 5] > maxZ) maxZ = aabbs[o + 5];
      }
      const b = node * 6;
      nodeBounds[b] = minX; nodeBounds[b + 1] = minY; nodeBounds[b + 2] = minZ;
      nodeBounds[b + 3] = maxX; nodeBounds[b + 4] = maxY; nodeBounds[b + 5] = maxZ;
      nodeLinks[node * 2] = start;
      nodeLinks[node * 2 + 1] = -count;
      return node;
    }

    const ex = bMaxX - bMinX, ey = bMaxY - bMinY, ez = bMaxZ - bMinZ;
    const axis = ex >= ey && ex >= ez ? 0 : ey >= ez ? 1 : 2;
    const axis3 = axis + 3;
    const extent = axis === 0 ? ex : axis === 1 ? ey : ez;

    let mid: number;
    let lcMinX = Infinity, lcMinY = Infinity, lcMinZ = Infinity, lcMaxX = -Infinity, lcMaxY = -Infinity, lcMaxZ = -Infinity;
    let rcMinX = Infinity, rcMinY = Infinity, rcMinZ = Infinity, rcMaxX = -Infinity, rcMaxY = -Infinity, rcMaxZ = -Infinity;

    if (extent <= 0 || !Number.isFinite(extent)) {
      mid = start + (count >> 1);
      lcMinX = rcMinX = bMinX; lcMinY = rcMinY = bMinY; lcMinZ = rcMinZ = bMinZ;
      lcMaxX = rcMaxX = bMaxX; lcMaxY = rcMaxY = bMaxY; lcMaxZ = rcMaxZ = bMaxZ;
    } else {
      const pivot = 0.5 * (axis === 0 ? bMinX + bMaxX : axis === 1 ? bMinY + bMaxY : bMinZ + bMaxZ);
      let i = start, j = end - 1;
      while (i <= j) {
        const oi = order[i] * 6;
        if (aabbs[oi + axis] + aabbs[oi + axis3] < pivot) {
          i++;
        } else {
          const tmp = order[i];
          order[i] = order[j];
          order[j] = tmp;
          j--;
        }
      }
      mid = i;
      if (depth >= MAX_SPLIT_DEPTH || mid <= start || mid >= end || (mid - start) * 8 < count || (end - mid) * 8 < count) {
        mid = start + (count >> 1);
        selectMedian(aabbs, order, start, end - 1, mid, axis);
      }
      for (let k = start; k < mid; k++) {
        const o = order[k] * 6;
        const cx = aabbs[o] + aabbs[o + 3], cy = aabbs[o + 1] + aabbs[o + 4], cz = aabbs[o + 2] + aabbs[o + 5];
        if (cx < lcMinX) lcMinX = cx; if (cx > lcMaxX) lcMaxX = cx;
        if (cy < lcMinY) lcMinY = cy; if (cy > lcMaxY) lcMaxY = cy;
        if (cz < lcMinZ) lcMinZ = cz; if (cz > lcMaxZ) lcMaxZ = cz;
      }
      for (let k = mid; k < end; k++) {
        const o = order[k] * 6;
        const cx = aabbs[o] + aabbs[o + 3], cy = aabbs[o + 1] + aabbs[o + 4], cz = aabbs[o + 2] + aabbs[o + 5];
        if (cx < rcMinX) rcMinX = cx; if (cx > rcMaxX) rcMaxX = cx;
        if (cy < rcMinY) rcMinY = cy; if (cy > rcMaxY) rcMaxY = cy;
        if (cz < rcMinZ) rcMinZ = cz; if (cz > rcMaxZ) rcMaxZ = cz;
      }
    }

    const left = buildNode(start, mid, lcMinX, lcMinY, lcMinZ, lcMaxX, lcMaxY, lcMaxZ, depth + 1);
    const right = buildNode(mid, end, rcMinX, rcMinY, rcMinZ, rcMaxX, rcMaxY, rcMaxZ, depth + 1);
    const b = node * 6, lb = left * 6, rb = right * 6;
    nodeBounds[b] = nodeBounds[lb] < nodeBounds[rb] ? nodeBounds[lb] : nodeBounds[rb];
    nodeBounds[b + 1] = nodeBounds[lb + 1] < nodeBounds[rb + 1] ? nodeBounds[lb + 1] : nodeBounds[rb + 1];
    nodeBounds[b + 2] = nodeBounds[lb + 2] < nodeBounds[rb + 2] ? nodeBounds[lb + 2] : nodeBounds[rb + 2];
    nodeBounds[b + 3] = nodeBounds[lb + 3] > nodeBounds[rb + 3] ? nodeBounds[lb + 3] : nodeBounds[rb + 3];
    nodeBounds[b + 4] = nodeBounds[lb + 4] > nodeBounds[rb + 4] ? nodeBounds[lb + 4] : nodeBounds[rb + 4];
    nodeBounds[b + 5] = nodeBounds[lb + 5] > nodeBounds[rb + 5] ? nodeBounds[lb + 5] : nodeBounds[rb + 5];
    nodeLinks[node * 2] = left;
    nodeLinks[node * 2 + 1] = right;
    return node;
  };

  buildNode(0, n, cMinX, cMinY, cMinZ, cMaxX, cMaxY, cMaxZ, 0);
  if (nodeCount * 6 < nodeBounds.length) {
    nodeBounds = nodeBounds.slice(0, nodeCount * 6) as TBounds;
    nodeLinks = nodeLinks.slice(0, nodeCount * 2);
  }
  return { order, nodeBounds, nodeLinks, nodeCount };
}
