/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import type { Ray } from './raycaster.js';

const MAX_MESHES_PER_LEAF = 8;

const F32 = new Float32Array(1);
const F32_BITS = new Uint32Array(F32.buffer);

/** Largest float32 <= v, so a stored lower bound never moves inward. */
export function f32Floor(v: number): number {
  const r = Math.fround(v);
  if (!(r > v)) return r;
  F32[0] = r;
  if (r > 0) F32_BITS[0]--;
  else if (r < 0) F32_BITS[0]++;
  else F32_BITS[0] = 0x80000001; // v is a tiny negative: the smallest negative subnormal
  return F32[0];
}

/** Smallest float32 >= v, so a stored upper bound never moves inward. */
export function f32Ceil(v: number): number {
  const r = Math.fround(v);
  if (!(r < v)) return r;
  F32[0] = r;
  if (r > 0) F32_BITS[0]++;
  else if (r < 0) F32_BITS[0]--;
  else F32_BITS[0] = 1; // v is a tiny positive: the smallest positive subnormal
  return F32[0];
}

/** Package-internal typed-array BVH storage shared by `BVH`, instanced and triangle indexes. */
export interface FlatBvhState {
  meshAABBs: Float32Array | null;
  order: Int32Array | null;
  nodeBounds: Float32Array | null;
  nodeLinks: Int32Array | null;
  nodeCount: number;
  stack: Int32Array;
  inUse: boolean;
}

export function createFlatBvhState(): FlatBvhState {
  return {
    meshAABBs: null,
    order: null,
    nodeBounds: null,
    nodeLinks: null,
    nodeCount: 0,
    stack: new Int32Array(64),
    inUse: false,
  };
}

export function clearFlatBvh(state: FlatBvhState): void {
  state.nodeCount = 0;
  state.meshAABBs = state.order = state.nodeBounds = state.nodeLinks = null;
  if (state.stack.length > 64) state.stack = new Int32Array(64);
}

export function visitFlatBvhArrays(state: FlatBvhState, visit: (array: ArrayBufferView) => void): void {
  for (const array of [state.meshAABBs, state.order, state.nodeBounds, state.nodeLinks]) {
    if (array) visit(array);
  }
}

/**
 * Scalar slab ray-AABB test returning entry `tmin` on hit or `NaN` on miss.
 * Handles zero and subnormal ray components (#9512), empty/NaN boxes (`!(low <= high)`),
 * rays starting inside/on a face, flat boxes, and 1-ULP reciprocal rounding.
 */
function slabEntryT(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  px: boolean, py: boolean, pz: boolean,
  ix: number, iy: number, iz: number,
  finX: boolean, finY: boolean, finZ: boolean,
  lx: number, ly: number, lz: number,
  hx: number, hy: number, hz: number,
): number {
  if (!(lx <= hx && ly <= hy && lz <= hz)) return NaN;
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

/** Hoare quickselect: partitions order[lo..hi] around `target` by centroid on `axis`. */
function selectMedian(aabbs: Float32Array, order: Int32Array, lo: number, hi: number, target: number, axis: number): void {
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
 * Build a flat median-split BVH in `state` from ready-made `aabbs` (6 floats per item).
 * When `retainAabbs` is false, `state.meshAABBs` is cleared after build to save memory.
 */
export function buildFlatBvhFromAabbs(
  state: FlatBvhState,
  aabbs: Float32Array,
  count: number,
  order?: Int32Array,
  maxLeaf = MAX_MESHES_PER_LEAF,
  retainAabbs = true,
): void {
  state.nodeCount = 0;
  if (count === 0) {
    clearFlatBvh(state);
    return;
  }
  const perm = order ?? new Int32Array(count);
  if (!order) for (let i = 0; i < count; i++) perm[i] = i;
  const capacity = 2 * Math.ceil(count / Math.max(1, maxLeaf >> 1)) + 1;
  let nodeBounds = new Float32Array(capacity * 6);
  let nodeLinks = new Int32Array(capacity * 2);

  const allocNode = (): number => {
    const node = state.nodeCount++;
    if (node * 2 >= nodeLinks.length) {
      const nb = new Float32Array(nodeBounds.length * 2); nb.set(nodeBounds); nodeBounds = nb;
      const nl = new Int32Array(nodeLinks.length * 2); nl.set(nodeLinks); nodeLinks = nl;
    }
    return node;
  };

  const buildNode = (start: number, end: number): number => {
    const node = allocNode();
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = start; i < end; i++) {
      const o = perm[i] * 6;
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

    const len = end - start;
    if (len <= maxLeaf) {
      nodeLinks[node * 2] = start;
      nodeLinks[node * 2 + 1] = -len;
      return node;
    }

    const ex = maxX - minX, ey = maxY - minY, ez = maxZ - minZ;
    const axis = ex > ey && ex > ez ? 0 : ey > ez ? 1 : 2;
    const mid = start + (len >> 1);
    selectMedian(aabbs, perm, start, end - 1, mid, axis);
    const left = buildNode(start, mid);
    const right = buildNode(mid, end);
    nodeLinks[node * 2] = left;
    nodeLinks[node * 2 + 1] = right;
    return node;
  };

  buildNode(0, count);
  state.meshAABBs = retainAabbs ? aabbs : null;
  state.order = perm;
  state.nodeBounds = state.nodeCount * 6 < nodeBounds.length ? nodeBounds.slice(0, state.nodeCount * 6) : nodeBounds;
  state.nodeLinks = state.nodeCount * 2 < nodeLinks.length ? nodeLinks.slice(0, state.nodeCount * 2) : nodeLinks;
}

/** Traverse every leaf whose node AABB the ray crosses. */
export function queryFlatBvhLeaves(
  state: FlatBvhState,
  ray: Ray,
  onLeaf: (order: Int32Array, start: number, end: number) => void,
): void {
  if (state.nodeCount === 0) return;
  const ox = ray.origin.x, oy = ray.origin.y, oz = ray.origin.z;
  const dx = ray.direction.x, dy = ray.direction.y, dz = ray.direction.z;
  const px = dx === 0, py = dy === 0, pz = dz === 0;
  const ix = px ? 0 : 1 / dx, iy = py ? 0 : 1 / dy, iz = pz ? 0 : 1 / dz;
  const finX = Number.isFinite(ix), finY = Number.isFinite(iy), finZ = Number.isFinite(iz);
  const bounds = state.nodeBounds!, links = state.nodeLinks!, order = state.order!;
  const owns = !state.inUse;
  if (owns) state.inUse = true;
  let stack = owns ? state.stack : new Int32Array(64);
  let top = 0;
  stack[top++] = 0;
  try {
    while (top > 0) {
      const node = stack[--top], b = node * 6;
      if (Number.isNaN(slabEntryT(
        ox, oy, oz, dx, dy, dz, px, py, pz, ix, iy, iz, finX, finY, finZ,
        bounds[b], bounds[b + 1], bounds[b + 2], bounds[b + 3], bounds[b + 4], bounds[b + 5],
      ))) continue;
      const a = links[node * 2], c = links[node * 2 + 1];
      if (c < 0) {
        onLeaf(order, a, a - c);
        continue;
      }
      if (top + 2 > stack.length) {
        const grown = new Int32Array(stack.length * 2);
        grown.set(stack);
        stack = grown;
        if (owns) state.stack = grown;
      }
      stack[top++] = c;
      stack[top++] = a;
    }
  } finally {
    if (owns) state.inUse = false;
  }
}

/** Traverse leaves near-first, pruning subtrees farther than `getLimit()`. */
export function queryFlatBvhNearFirst(
  state: FlatBvhState,
  ray: Ray,
  getLimit: () => number,
  onLeaf: (order: Int32Array, start: number, end: number) => void,
): void {
  if (state.nodeCount === 0) return;
  const ox = ray.origin.x, oy = ray.origin.y, oz = ray.origin.z;
  const dx = ray.direction.x, dy = ray.direction.y, dz = ray.direction.z;
  const px = dx === 0, py = dy === 0, pz = dz === 0;
  const ix = px ? 0 : 1 / dx, iy = py ? 0 : 1 / dy, iz = pz ? 0 : 1 / dz;
  const finX = Number.isFinite(ix), finY = Number.isFinite(iy), finZ = Number.isFinite(iz);
  const bounds = state.nodeBounds!, links = state.nodeLinks!, order = state.order!;
  const hitBox = (node: number): number => {
    const b = node * 6;
    return slabEntryT(
      ox, oy, oz, dx, dy, dz, px, py, pz, ix, iy, iz, finX, finY, finZ,
      bounds[b], bounds[b + 1], bounds[b + 2], bounds[b + 3], bounds[b + 4], bounds[b + 5],
    );
  };
  if (Number.isNaN(hitBox(0))) return;

  const owns = !state.inUse;
  if (owns) state.inUse = true;
  let stack = owns ? state.stack : new Int32Array(64);
  let top = 0;
  stack[top++] = 0;
  try {
    while (top > 0) {
      const node = stack[--top];
      const a = links[node * 2], c = links[node * 2 + 1];
      if (c < 0) {
        onLeaf(order, a, a - c);
        continue;
      }
      const dLeft = hitBox(a);
      const dRight = hitBox(c);
      const best = getLimit();
      const limit = best < Infinity ? best + 1e-12 * (1 + best) : Infinity;
      const keepLeft = dLeft <= limit;
      const keepRight = dRight <= limit;
      if (keepLeft && keepRight) {
        if (top + 2 > stack.length) {
          const grown = new Int32Array(stack.length * 2);
          grown.set(stack);
          stack = grown;
          if (owns) state.stack = grown;
        }
        if (dLeft <= dRight) { stack[top++] = c; stack[top++] = a; }
        else { stack[top++] = a; stack[top++] = c; }
      } else if (keepLeft) {
        stack[top++] = a;
      } else if (keepRight) {
        stack[top++] = c;
      }
    }
  } finally {
    if (owns) state.inUse = false;
  }
}

/**
 * Median-split BVH held in typed arrays and split in place, so a build over
 * millions of meshes allocates a few flat buffers rather than a node object
 * and a sorted copy per level (#9504).
 */
export class BVH {
  private readonly tree = createFlatBvhState();
  // Exposed as private getters so memory-release tests (#9512) can inspect them.
  private get meshAABBs(): Float32Array | null { return this.tree.meshAABBs; }
  private get order(): Int32Array | null { return this.tree.order; }
  private get nodeBounds(): Float32Array | null { return this.tree.nodeBounds; }
  private get nodeLinks(): Int32Array | null { return this.tree.nodeLinks; }

  /** Diagnostic (#10264): the geometry-sized arrays this BVH holds. */
  visitArrays(visit: (array: ArrayBufferView) => void): void {
    for (const array of [this.meshAABBs, this.order, this.nodeBounds, this.nodeLinks]) {
      if (array) visit(array);
    }
  }

  /** Release every geometry-sized allocation (#9512). */
  clear(): void {
    clearFlatBvh(this.tree);
  }

  /** Build BVH from meshes. */
  build(meshes: readonly MeshData[]): void {
    const n = meshes.length;
    if (n === 0) {
      this.clear();
      return;
    }
    const aabbs = new Float32Array(n * 6);
    for (let m = 0; m < n; m++) {
      const positions = meshes[m].positions;
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (let i = 0; i < positions.length; i += 3) {
        const x = positions[i], y = positions[i + 1], z = positions[i + 2];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
      // Positions are element-local (world = origin + position); the ray is world-space.
      const orig = meshes[m].origin;
      const ox = orig ? orig[0] : 0, oy = orig ? orig[1] : 0, oz = orig ? orig[2] : 0;
      const o = m * 6;
      aabbs[o] = f32Floor(minX + ox);
      aabbs[o + 1] = f32Floor(minY + oy);
      aabbs[o + 2] = f32Floor(minZ + oz);
      aabbs[o + 3] = f32Ceil(maxX + ox);
      aabbs[o + 4] = f32Ceil(maxY + oy);
      aabbs[o + 5] = f32Ceil(maxZ + oz);
    }
    buildFlatBvhFromAabbs(this.tree, aabbs, n);
  }

  /** Get meshes that potentially intersect with ray. */
  getMeshesForRay(ray: Ray, meshes: readonly MeshData[]): number[] {
    if (this.tree.nodeCount === 0) return meshes.map((_, i) => i);
    const result: number[] = [];
    queryFlatBvhLeaves(this.tree, ray, (order, start, end) => {
      for (let i = start; i < end; i++) result.push(order[i]);
    });
    return result;
  }
}
