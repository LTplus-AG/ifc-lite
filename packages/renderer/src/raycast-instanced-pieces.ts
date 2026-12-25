/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Ray-culled GPU-instanced candidates for `RaycastEngine`.
 *
 * Mirrors `RaycastFlatIndex` (#9504): builds a flat typed-array spatial index
 * over instanced entity world AABBs (visibility NOT applied), keyed on both
 * `getPickGeometryRevision()` and `getInstancedEntityRevision()` plus method
 * identity and count. Below `bvhThreshold` or for adapters without revisions,
 * runs the plain scalar scan with zero retained memory.
 */

import { isEntityVisible } from './entity-visibility.js';
import type { CpuGeometryVisitor } from './cpu-geometry-visit.js';
import type { Ray } from './raycaster.js';
import { buildFlatAabbBvh, rayBoxEntryT, type FlatAabbBvh } from './raycast-bvh-core.js';
import type { RaycastScene } from './raycast-flat-index.js';
import type { MeshData } from '@ifc-lite/geometry';
import type { PickOptions } from './types.js';

const MAX_ENTITIES_PER_LEAF = 16;

function appendPieces(scene: RaycastScene, eid: number, seenInstancedKeys: Set<string>, out: MeshData[]): void {
  const pieces = scene.getVisibleInstancedMeshDataPieces
    ? scene.getVisibleInstancedMeshDataPieces(eid)
    : scene.getInstancedMeshDataPieces(eid);
  if (!pieces) return;
  // Key by piece INDEX, not buffer sizes: an entity can have several
  // sub-pieces with identical position/index lengths, which a
  // size-based key would collide → the later piece dropped → raycast
  // / snap silently misses part of the instance. (#1238 review)
  for (let p = 0; p < pieces.length; p++) {
    const piece = pieces[p];
    const key = `${piece.expressId}:inst:${p}`;
    if (seenInstancedKeys.has(key)) continue;
    seenInstancedKeys.add(key);
    out.push(piece);
  }
}

/**
 * Plain linear scan over visible instanced entities whose world AABB the ray crosses.
 * Used directly below the BVH threshold and for custom adapters without revisions.
 */
export function pushInstancedPiecesOnRay(scene: RaycastScene, ray: Ray, options: PickOptions | undefined, out: MeshData[]): void {
  const ox = ray.origin.x, oy = ray.origin.y, oz = ray.origin.z;
  const dx = ray.direction.x, dy = ray.direction.y, dz = ray.direction.z;
  const px = dx === 0, py = dy === 0, pz = dz === 0;
  const ix = px ? 0 : 1 / dx, iy = py ? 0 : 1 / dy, iz = pz ? 0 : 1 / dz;
  const finX = Number.isFinite(ix), finY = Number.isFinite(iy), finZ = Number.isFinite(iz);
  const hidden = options?.hiddenIds, isolated = options?.isolatedIds;
  const seenInstancedKeys = new Set<string>();
  for (const eid of scene.getInstancedEntityIds(true)) {
    if (!isEntityVisible(eid, hidden, isolated)) continue;
    const b = scene.getInstancedEntityBounds(eid);
    if (!b || Number.isNaN(rayBoxEntryT(
      ox, oy, oz, dx, dy, dz, px, py, pz, ix, iy, iz, finX, finY, finZ,
      b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z,
    ))) continue;
    appendPieces(scene, eid, seenInstancedKeys, out);
  }
}

interface InstancedSnapshot {
  pickRevision: number;
  instancedRevision: number;
  entityCount: number;
  getIds: RaycastScene['getInstancedEntityIds'];
  getBounds: RaycastScene['getInstancedEntityBounds'];
  eids: Int32Array | Float64Array;
  aabbs: Float64Array;
  count: number;
  unindexedOrdinals: Int32Array | null;
  bvh: FlatAabbBvh<Float64Array> | null;
}

/**
 * Spatial index over GPU-instanced entity world AABBs for `RaycastEngine`.
 * Matches `RaycastFlatIndex` invalidation semantics and preserves exact scan
 * order so equal-distance tie-breaking matches the linear path.
 */
export class RaycastInstancedIndex {
  private snapshot: InstancedSnapshot | null = null;
  private stack = new Int32Array(64);
  private stackInUse = false;

  constructor(private readonly scene: RaycastScene, private readonly bvhThreshold: number) {}

  private isFresh(pickRevision: number, instancedRevision: number, entityCount: number): boolean {
    const s = this.snapshot;
    return s !== null
      && s.pickRevision === pickRevision
      && s.instancedRevision === instancedRevision
      && s.entityCount === entityCount
      && s.getIds === this.scene.getInstancedEntityIds
      && s.getBounds === this.scene.getInstancedEntityBounds;
  }

  private build(pickRevision: number, instancedRevision: number, entityCount: number): InstancedSnapshot {
    let cap = Math.max(entityCount, 16);
    let eids: Int32Array | Float64Array = new Int32Array(cap);
    let aabbs = new Float64Array(cap * 6);
    let count = 0;
    let indexedCount = 0;
    let indexedOrdinals = new Int32Array(cap);
    let unindexed: number[] | null = null;
    let cMinX = Infinity, cMinY = Infinity, cMinZ = Infinity;
    let cMaxX = -Infinity, cMaxY = -Infinity, cMaxZ = -Infinity;

    for (const eid of this.scene.getInstancedEntityIds(true)) {
      const b = this.scene.getInstancedEntityBounds(eid);
      if (!b) continue;
      if (count >= cap) {
        cap *= 2;
        const nextEids: Int32Array | Float64Array = eids instanceof Int32Array ? new Int32Array(cap) : new Float64Array(cap);
        nextEids.set(eids);
        eids = nextEids;
        const nextAabbs = new Float64Array(cap * 6);
        nextAabbs.set(aabbs);
        aabbs = nextAabbs;
        const nextOrd = new Int32Array(cap);
        nextOrd.set(indexedOrdinals);
        indexedOrdinals = nextOrd;
      }
      if (eids instanceof Int32Array && (eid | 0) !== eid) {
        const wide = new Float64Array(cap);
        wide.set(eids);
        eids = wide;
      }
      const ordinal = count++;
      eids[ordinal] = eid;
      const mnX = b.min.x, mnY = b.min.y, mnZ = b.min.z;
      const mxX = b.max.x, mxY = b.max.y, mxZ = b.max.z;
      const o = ordinal * 6;
      aabbs[o] = mnX; aabbs[o + 1] = mnY; aabbs[o + 2] = mnZ;
      aabbs[o + 3] = mxX; aabbs[o + 4] = mxY; aabbs[o + 5] = mxZ;
      if (
        Number.isFinite(mnX) && Number.isFinite(mnY) && Number.isFinite(mnZ) &&
        Number.isFinite(mxX) && Number.isFinite(mxY) && Number.isFinite(mxZ) &&
        mnX <= mxX && mnY <= mxY && mnZ <= mxZ
      ) {
        indexedOrdinals[indexedCount++] = ordinal;
        const cx = mnX + mxX, cy = mnY + mxY, cz = mnZ + mxZ;
        if (cx < cMinX) cMinX = cx; if (cx > cMaxX) cMaxX = cx;
        if (cy < cMinY) cMinY = cy; if (cy > cMaxY) cMaxY = cy;
        if (cz < cMinZ) cMinZ = cz; if (cz > cMaxZ) cMaxZ = cz;
      } else {
        (unindexed ??= []).push(ordinal);
      }
    }

    const finalEids = count < eids.length ? eids.slice(0, count) : eids;
    const finalAabbs = count * 6 < aabbs.length ? aabbs.slice(0, count * 6) : aabbs;
    const bvh = indexedCount > this.bvhThreshold
      ? buildFlatAabbBvh(finalAabbs, indexedOrdinals.slice(0, indexedCount), MAX_ENTITIES_PER_LEAF, cMinX, cMinY, cMinZ, cMaxX, cMaxY, cMaxZ)
      : null;
    const snap: InstancedSnapshot = {
      pickRevision,
      instancedRevision,
      entityCount,
      getIds: this.scene.getInstancedEntityIds,
      getBounds: this.scene.getInstancedEntityBounds,
      eids: finalEids,
      aabbs: finalAabbs,
      count,
      unindexedOrdinals: unindexed ? Int32Array.from(unindexed) : null,
      bvh,
    };
    this.snapshot = snap;
    return snap;
  }

  private queryTree(
    bvh: FlatAabbBvh<Float64Array>,
    aabbs: Float64Array,
    eids: Int32Array | Float64Array,
    ox: number, oy: number, oz: number,
    dx: number, dy: number, dz: number,
    px: boolean, py: boolean, pz: boolean,
    ix: number, iy: number, iz: number,
    finX: boolean, finY: boolean, finZ: boolean,
    hidden: ReadonlySet<number> | undefined,
    isolated: ReadonlySet<number> | null | undefined,
    hits: number[],
  ): void {
    if (bvh.nodeCount === 0) return;
    const bounds = bvh.nodeBounds, links = bvh.nodeLinks, order = bvh.order;
    const ownsStack = !this.stackInUse;
    if (ownsStack) this.stackInUse = true;
    let stack = ownsStack ? this.stack : new Int32Array(64);
    let top = 0;
    stack[top++] = 0;
    try {
      while (top > 0) {
        const node = stack[--top], b = node * 6;
        if (Number.isNaN(rayBoxEntryT(
          ox, oy, oz, dx, dy, dz, px, py, pz, ix, iy, iz, finX, finY, finZ,
          bounds[b], bounds[b + 1], bounds[b + 2], bounds[b + 3], bounds[b + 4], bounds[b + 5],
        ))) continue;
        const a = links[node * 2], c = links[node * 2 + 1];
        if (c < 0) {
          for (let i = a, end = a - c; i < end; i++) {
            const ordinal = order[i];
            if (!isEntityVisible(eids[ordinal], hidden, isolated)) continue;
            const o = ordinal * 6;
            if (!Number.isNaN(rayBoxEntryT(
              ox, oy, oz, dx, dy, dz, px, py, pz, ix, iy, iz, finX, finY, finZ,
              aabbs[o], aabbs[o + 1], aabbs[o + 2], aabbs[o + 3], aabbs[o + 4], aabbs[o + 5],
            ))) {
              hits.push(ordinal);
            }
          }
          continue;
        }
        if (top + 2 > stack.length) {
          const grown = new Int32Array(stack.length * 2);
          grown.set(stack);
          stack = grown;
          if (ownsStack) this.stack = grown;
        }
        stack[top++] = c;
        stack[top++] = a;
      }
    } finally {
      if (ownsStack) this.stackInUse = false;
    }
  }

  pushOnRay(ray: Ray, options: PickOptions | undefined, out: MeshData[]): void {
    const pickRevision = this.scene.getPickGeometryRevision?.();
    const instancedRevision = this.scene.getInstancedEntityRevision?.();
    if (pickRevision === undefined || instancedRevision === undefined) {
      this.invalidate();
      pushInstancedPiecesOnRay(this.scene, ray, options, out);
      return;
    }
    const entityCount = this.scene.getInstancedEntityCount();
    if (entityCount <= this.bvhThreshold) {
      this.invalidate();
      pushInstancedPiecesOnRay(this.scene, ray, options, out);
      return;
    }
    const snap = this.isFresh(pickRevision, instancedRevision, entityCount)
      ? this.snapshot!
      : this.build(pickRevision, instancedRevision, entityCount);
    if (snap.count === 0) return;

    const ox = ray.origin.x, oy = ray.origin.y, oz = ray.origin.z;
    const dx = ray.direction.x, dy = ray.direction.y, dz = ray.direction.z;
    if (
      !Number.isFinite(ox) || !Number.isFinite(oy) || !Number.isFinite(oz) ||
      !Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz)
    ) {
      pushInstancedPiecesOnRay(this.scene, ray, options, out);
      return;
    }
    const px = dx === 0, py = dy === 0, pz = dz === 0;
    const ix = px ? 0 : 1 / dx, iy = py ? 0 : 1 / dy, iz = pz ? 0 : 1 / dz;
    const finX = Number.isFinite(ix), finY = Number.isFinite(iy), finZ = Number.isFinite(iz);
    const hidden = options?.hiddenIds, isolated = options?.isolatedIds;
    const eids = snap.eids, aabbs = snap.aabbs;

    if (snap.bvh === null) {
      const seen = new Set<string>();
      for (let i = 0; i < snap.count; i++) {
        const eid = eids[i];
        if (!isEntityVisible(eid, hidden, isolated)) continue;
        const o = i * 6;
        if (Number.isNaN(rayBoxEntryT(
          ox, oy, oz, dx, dy, dz, px, py, pz, ix, iy, iz, finX, finY, finZ,
          aabbs[o], aabbs[o + 1], aabbs[o + 2], aabbs[o + 3], aabbs[o + 4], aabbs[o + 5],
        ))) continue;
        appendPieces(this.scene, eid, seen, out);
      }
      return;
    }

    const hits: number[] = [];
    this.queryTree(snap.bvh, aabbs, eids, ox, oy, oz, dx, dy, dz, px, py, pz, ix, iy, iz, finX, finY, finZ, hidden, isolated, hits);
    const unindexed = snap.unindexedOrdinals;
    if (unindexed !== null) {
      for (let i = 0; i < unindexed.length; i++) {
        const ordinal = unindexed[i];
        if (!isEntityVisible(eids[ordinal], hidden, isolated)) continue;
        const o = ordinal * 6;
        if (!Number.isNaN(rayBoxEntryT(
          ox, oy, oz, dx, dy, dz, px, py, pz, ix, iy, iz, finX, finY, finZ,
          aabbs[o], aabbs[o + 1], aabbs[o + 2], aabbs[o + 3], aabbs[o + 4], aabbs[o + 5],
        ))) {
          hits.push(ordinal);
        }
      }
    }
    if (hits.length === 0) return;
    if (hits.length > 1) hits.sort((a, b) => a - b);
    const seen = new Set<string>();
    for (let i = 0; i < hits.length; i++) {
      appendPieces(this.scene, eids[hits[i]], seen, out);
    }
  }

  invalidate(): void {
    this.snapshot = null;
    if (this.stack.length > 64) this.stack = new Int32Array(64);
  }

  visitCpuGeometry(visit: CpuGeometryVisitor): void {
    const s = this.snapshot;
    if (!s) return;
    visit('pick.bvh', s.eids, 'other');
    visit('pick.bvh', s.aabbs, 'other');
    if (s.unindexedOrdinals) visit('pick.bvh', s.unindexedOrdinals, 'other');
    if (s.bvh) {
      visit('pick.bvh', s.bvh.order, 'other');
      visit('pick.bvh', s.bvh.nodeBounds, 'other');
      visit('pick.bvh', s.bvh.nodeLinks, 'other');
    }
  }
}
