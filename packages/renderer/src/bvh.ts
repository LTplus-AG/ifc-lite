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

/** Package-internal typed-array BVH storage shared by `BVH` and `RaycastInstancedIndex`. */
export interface FlatBvhState {
  meshAABBs: Float32Array | null;
  order: Int32Array | null;
  nodeBounds: Float32Array | null;
  nodeLinks: Int32Array | null;
  nodeCount: number;
  stack: Int32Array;
}

export function createFlatBvhState(): FlatBvhState {
  return {
    meshAABBs: null,
    order: null,
    nodeBounds: null,
    nodeLinks: null,
    nodeCount: 0,
    stack: new Int32Array(64),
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

/** Build a flat median-split BVH in `state` from ready-made `aabbs` (6 floats per item). */
export function buildFlatBvhFromAabbs(
  state: FlatBvhState,
  aabbs: Float32Array,
  count: number,
  order?: Int32Array,
  maxLeaf = MAX_MESHES_PER_LEAF,
): void {
  state.nodeCount = 0;
  if (count === 0) {
    clearFlatBvh(state);
    return;
  }
  const perm = order ?? new Int32Array(count);
  if (!order) for (let i = 0; i < count; i++) perm[i] = i;
  // A median split stops at <= maxLeaf, so with count > maxLeaf every leaf holds >= maxLeaf/2 items.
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
  state.meshAABBs = aabbs;
  state.order = perm;
  state.nodeBounds = state.nodeCount * 6 < nodeBounds.length ? nodeBounds.slice(0, state.nodeCount * 6) : nodeBounds;
  state.nodeLinks = state.nodeCount * 2 < nodeLinks.length ? nodeLinks.slice(0, state.nodeCount * 2) : nodeLinks;
}

/** Push every item ordinal from leaves whose node AABB the ray crosses (exact BVH slab semantics, #9512). */
export function queryFlatBvh(
  state: FlatBvhState,
  ray: Ray,
  out: number[],
): void {
  if (state.nodeCount === 0) return;
  const ox = ray.origin.x, oy = ray.origin.y, oz = ray.origin.z;
  const dx = ray.direction.x, dy = ray.direction.y, dz = ray.direction.z;
  // A nonzero component can cross a slab even when its reciprocal overflows (#9512).
  const px = dx === 0, py = dy === 0, pz = dz === 0;
  const ix = 1 / dx, iy = 1 / dy, iz = 1 / dz;
  const finX = Number.isFinite(ix), finY = Number.isFinite(iy), finZ = Number.isFinite(iz);
  const bounds = state.nodeBounds!, links = state.nodeLinks!, order = state.order!;
  let stack = state.stack;
  let top = 0;
  stack[top++] = 0;
  while (top > 0) {
    const node = stack[--top], b = node * 6;
    const lx = bounds[b], hx = bounds[b + 3];
    if (!(lx <= hx)) continue;
    let tmin = -Infinity, tmax = Infinity;
    if (px) { if (ox < lx || ox > hx) continue; }
    else {
      let t0 = finX ? (lx - ox) * ix : (lx - ox) / dx;
      let t1 = finX ? (hx - ox) * ix : (hx - ox) / dx;
      if (t0 > t1) { const s = t0; t0 = t1; t1 = s; }
      if (t0 > tmin) tmin = t0;
      if (t1 < tmax) tmax = t1;
      if (tmin > tmax) continue;
    }
    const ly = bounds[b + 1], hy = bounds[b + 4];
    if (!(ly <= hy)) continue;
    if (py) { if (oy < ly || oy > hy) continue; }
    else {
      let t0 = finY ? (ly - oy) * iy : (ly - oy) / dy;
      let t1 = finY ? (hy - oy) * iy : (hy - oy) / dy;
      if (t0 > t1) { const s = t0; t0 = t1; t1 = s; }
      if (t0 > tmin) tmin = t0;
      if (t1 < tmax) tmax = t1;
      if (tmin > tmax) continue;
    }
    const lz = bounds[b + 2], hz = bounds[b + 5];
    if (!(lz <= hz)) continue;
    if (pz) { if (oz < lz || oz > hz) continue; }
    else {
      let t0 = finZ ? (lz - oz) * iz : (lz - oz) / dz;
      let t1 = finZ ? (hz - oz) * iz : (hz - oz) / dz;
      if (t0 > t1) { const s = t0; t0 = t1; t1 = s; }
      if (t0 > tmin) tmin = t0;
      if (t1 < tmax) tmax = t1;
      if (tmin > tmax) continue;
    }
    if (tmax < 0) continue; // box entirely behind the ray origin

    const a = links[node * 2], c = links[node * 2 + 1];
    if (c < 0) {
      for (let i = a, end = a - c; i < end; i++) out.push(order[i]);
      continue;
    }
    if (top + 2 > stack.length) {
      const grown = new Int32Array(stack.length * 2);
      grown.set(stack);
      stack = state.stack = grown;
    }
    stack[top++] = c;
    stack[top++] = a;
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
    queryFlatBvh(this.tree, ray, result);
    return result;
  }
}
