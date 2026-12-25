/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Ray-culled GPU-instanced candidates for `RaycastEngine`.
 *
 * Mirrors `RaycastFlatIndex` (#9504), reusing `bvh.ts`'s flat typed-array BVH.
 * Counts scanned parts at an unchanged revision (no clock) and builds the BVH
 * once plain scans have paid for the build (`5 * entityCount` parts scanned, so
 * a single `raycastSceneMagnetic` call of up to 5 rays per revision change never
 * triggers a throwaway build).
 */

import {
  buildFlatBvhFromAabbs,
  clearFlatBvh,
  createFlatBvhState,
  f32Ceil,
  f32Floor,
  queryFlatBvh,
  visitFlatBvhArrays,
  type FlatBvhState,
} from './bvh.js';
import type { CpuGeometryVisitor } from './cpu-geometry-visit.js';
import { isEntityVisible } from './entity-visibility.js';
import type { Ray } from './raycaster.js';
import type { RaycastScene } from './raycast-flat-index.js';
import type { MeshData } from '@ifc-lite/geometry';
import type { PickOptions } from './types.js';

const MAX_ENTITIES_PER_LEAF = 16;
/**
 * Build the instanced BVH once plain scans at the current revision have scanned
 * at least this many times `entityCount` parts. Five scans roughly match one
 * BVH build and keep a single `raycastSceneMagnetic` call (up to 5 rays) per
 * revision change from paying a throwaway build.
 */
const BUILD_SCAN_MULTIPLIER = 5;

/** Exact scalar equivalent of main's `rayHitsBounds` (`Math.abs(d) < 1e-12` parallel rule). */
function rayHitsBoundsScalar(
  ox: number, oy: number, oz: number,
  px: boolean, py: boolean, pz: boolean,
  ix: number, iy: number, iz: number,
  mnX: number, mnY: number, mnZ: number,
  mxX: number, mxY: number, mxZ: number,
): boolean {
  let tmin = -Infinity, tmax = Infinity;
  if (px) {
    if (ox < mnX || ox > mxX) return false;
  } else {
    let t1 = (mnX - ox) * ix, t2 = (mxX - ox) * ix;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return false;
  }
  if (py) {
    if (oy < mnY || oy > mxY) return false;
  } else {
    let t1 = (mnY - oy) * iy, t2 = (mxY - oy) * iy;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return false;
  }
  if (pz) {
    if (oz < mnZ || oz > mxZ) return false;
  } else {
    let t1 = (mnZ - oz) * iz, t2 = (mxZ - oz) * iz;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return false;
  }
  return tmax >= Math.max(tmin, 0);
}

function appendPieces(scene: RaycastScene, eid: number, seenInstancedKeys: Set<string>, out: MeshData[]): void {
  const pieces = scene.getVisibleInstancedMeshDataPieces
    ? scene.getVisibleInstancedMeshDataPieces(eid)
    : scene.getInstancedMeshDataPieces(eid);
  if (!pieces) return;
  // Key by piece INDEX, not buffer sizes (#1238 review).
  for (let p = 0; p < pieces.length; p++) {
    const piece = pieces[p];
    const key = `${piece.expressId}:inst:${p}`;
    if (seenInstancedKeys.has(key)) continue;
    seenInstancedKeys.add(key);
    out.push(piece);
  }
}

/** Plain scalar linear scan over visible instanced entities whose world AABB the ray crosses. */
export function pushInstancedPiecesOnRay(scene: RaycastScene, ray: Ray, options: PickOptions | undefined, out: MeshData[]): void {
  const ox = ray.origin.x, oy = ray.origin.y, oz = ray.origin.z;
  const dx = ray.direction.x, dy = ray.direction.y, dz = ray.direction.z;
  const px = Math.abs(dx) < 1e-12, py = Math.abs(dy) < 1e-12, pz = Math.abs(dz) < 1e-12;
  const ix = px ? 0 : 1 / dx, iy = py ? 0 : 1 / dy, iz = pz ? 0 : 1 / dz;
  const hidden = options?.hiddenIds, isolated = options?.isolatedIds;
  const seenInstancedKeys = new Set<string>();
  for (const eid of scene.getInstancedEntityIds(true)) {
    if (!isEntityVisible(eid, hidden, isolated)) continue;
    const b = scene.getInstancedEntityBounds(eid);
    if (!b || !rayHitsBoundsScalar(ox, oy, oz, px, py, pz, ix, iy, iz, b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z)) continue;
    appendPieces(scene, eid, seenInstancedKeys, out);
  }
}

interface FreshKey {
  pickRevision: number;
  instancedRevision: number;
  entityCount: number;
  getIds: RaycastScene['getInstancedEntityIds'];
  getBounds: RaycastScene['getInstancedEntityBounds'];
}

interface InstancedSnapshot {
  key: FreshKey;
  eids: Int32Array | Float64Array;
  /** Outward-rounded f32 bounds (6 per ordinal), shared with `tree.meshAABBs`. */
  f32Bounds: Float32Array;
  /** Non-finite or inverted boxes kept out of the BVH and tested with exact f64 bounds. */
  unindexedOrdinals: Int32Array | null;
  unindexedBounds: Float64Array | null;
  tree: FlatBvhState;
}

/** Spatial index over GPU-instanced entity world AABBs for `RaycastEngine`. */
export class RaycastInstancedIndex {
  private seenKey: FreshKey | null = null;
  private scannedParts = 0;
  private skipKey: FreshKey | null = null;
  private snapshot: InstancedSnapshot | null = null;

  constructor(private readonly scene: RaycastScene, private readonly bvhThreshold: number) {}

  private keyMatches(k: FreshKey | null, pickRevision: number, instancedRevision: number, entityCount: number): boolean {
    return k !== null
      && k.pickRevision === pickRevision
      && k.instancedRevision === instancedRevision
      && k.entityCount === entityCount
      && k.getIds === this.scene.getInstancedEntityIds
      && k.getBounds === this.scene.getInstancedEntityBounds;
  }

  private build(key: FreshKey): InstancedSnapshot | null {
    let cap = Math.max(key.entityCount, 16);
    let eids: Int32Array | Float64Array = new Int32Array(cap);
    let f32Bounds = new Float32Array(cap * 6);
    let indexedOrdinals = new Int32Array(cap);
    let count = 0, indexedCount = 0;
    let unindexedOrd: number[] | null = null;
    let unindexedBox: number[] | null = null;

    for (const eid of this.scene.getInstancedEntityIds(true)) {
      const b = this.scene.getInstancedEntityBounds(eid);
      if (!b) continue;
      if (count >= cap) {
        cap *= 2;
        const nextEids: Int32Array | Float64Array = eids instanceof Int32Array ? new Int32Array(cap) : new Float64Array(cap);
        nextEids.set(eids); eids = nextEids;
        const nextF32 = new Float32Array(cap * 6); nextF32.set(f32Bounds); f32Bounds = nextF32;
        const nextOrd = new Int32Array(cap); nextOrd.set(indexedOrdinals); indexedOrdinals = nextOrd;
      }
      if (eids instanceof Int32Array && (eid | 0) !== eid) {
        const wide = new Float64Array(cap); wide.set(eids); eids = wide;
      }
      const ordinal = count++;
      eids[ordinal] = eid;
      const mnX = b.min.x, mnY = b.min.y, mnZ = b.min.z;
      const mxX = b.max.x, mxY = b.max.y, mxZ = b.max.z;
      const o = ordinal * 6;
      if (
        Number.isFinite(mnX) && Number.isFinite(mnY) && Number.isFinite(mnZ) &&
        Number.isFinite(mxX) && Number.isFinite(mxY) && Number.isFinite(mxZ) &&
        mnX <= mxX && mnY <= mxY && mnZ <= mxZ
      ) {
        f32Bounds[o] = f32Floor(mnX); f32Bounds[o + 1] = f32Floor(mnY); f32Bounds[o + 2] = f32Floor(mnZ);
        f32Bounds[o + 3] = f32Ceil(mxX); f32Bounds[o + 4] = f32Ceil(mxY); f32Bounds[o + 5] = f32Ceil(mxZ);
        indexedOrdinals[indexedCount++] = ordinal;
      } else {
        (unindexedOrd ??= []).push(ordinal);
        (unindexedBox ??= []).push(mnX, mnY, mnZ, mxX, mxY, mxZ);
      }
    }

    // Too few valid finite boxes (e.g. hidden pass or nearly all invalid): stay on plain scan.
    if (indexedCount <= this.bvhThreshold) {
      this.skipKey = key;
      return null;
    }

    const finalEids = count < eids.length ? eids.slice(0, count) : eids;
    const finalF32 = count * 6 < f32Bounds.length ? f32Bounds.slice(0, count * 6) : f32Bounds;
    const tree = createFlatBvhState();
    buildFlatBvhFromAabbs(tree, finalF32, indexedCount, indexedOrdinals.slice(0, indexedCount), MAX_ENTITIES_PER_LEAF);
    const snap: InstancedSnapshot = {
      key,
      eids: finalEids,
      f32Bounds: finalF32,
      unindexedOrdinals: unindexedOrd ? Int32Array.from(unindexedOrd) : null,
      unindexedBounds: unindexedBox ? Float64Array.from(unindexedBox) : null,
      tree,
    };
    this.snapshot = snap;
    return snap;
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
    if (!this.keyMatches(this.seenKey, pickRevision, instancedRevision, entityCount)) {
      this.invalidate();
      this.seenKey = {
        pickRevision,
        instancedRevision,
        entityCount,
        getIds: this.scene.getInstancedEntityIds,
        getBounds: this.scene.getInstancedEntityBounds,
      };
    }

    let snap = this.snapshot;
    if (!snap) {
      if (this.keyMatches(this.skipKey, pickRevision, instancedRevision, entityCount)) {
        pushInstancedPiecesOnRay(this.scene, ray, options, out);
        return;
      }
      if (this.scannedParts < entityCount * BUILD_SCAN_MULTIPLIER) {
        this.scannedParts += entityCount;
        pushInstancedPiecesOnRay(this.scene, ray, options, out);
        return;
      }
      snap = this.build(this.seenKey!);
      if (!snap) {
        pushInstancedPiecesOnRay(this.scene, ray, options, out);
        return;
      }
    }

    const ox = ray.origin.x, oy = ray.origin.y, oz = ray.origin.z;
    const dx = ray.direction.x, dy = ray.direction.y, dz = ray.direction.z;
    if (
      !Number.isFinite(ox) || !Number.isFinite(oy) || !Number.isFinite(oz) ||
      !Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz)
    ) {
      pushInstancedPiecesOnRay(this.scene, ray, options, out);
      return;
    }
    const px = Math.abs(dx) < 1e-12, py = Math.abs(dy) < 1e-12, pz = Math.abs(dz) < 1e-12;
    const ix = px ? 0 : 1 / dx, iy = py ? 0 : 1 / dy, iz = pz ? 0 : 1 / dz;
    const hidden = options?.hiddenIds, isolated = options?.isolatedIds;
    const eids = snap.eids, bounds = snap.f32Bounds;

    const hits: number[] = [];
    queryFlatBvh(snap.tree, ray, hits);
    let write = 0;
    for (let i = 0; i < hits.length; i++) {
      const ordinal = hits[i];
      if (!isEntityVisible(eids[ordinal], hidden, isolated)) continue;
      const o = ordinal * 6;
      if (rayHitsBoundsScalar(ox, oy, oz, px, py, pz, ix, iy, iz, bounds[o], bounds[o + 1], bounds[o + 2], bounds[o + 3], bounds[o + 4], bounds[o + 5])) {
        hits[write++] = ordinal;
      }
    }
    hits.length = write;
    const unindexed = snap.unindexedOrdinals, uBounds = snap.unindexedBounds;
    if (unindexed !== null && uBounds !== null) {
      for (let i = 0; i < unindexed.length; i++) {
        const ordinal = unindexed[i];
        if (!isEntityVisible(eids[ordinal], hidden, isolated)) continue;
        const o = i * 6;
        if (rayHitsBoundsScalar(ox, oy, oz, px, py, pz, ix, iy, iz, uBounds[o], uBounds[o + 1], uBounds[o + 2], uBounds[o + 3], uBounds[o + 4], uBounds[o + 5])) {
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
    if (this.snapshot) clearFlatBvh(this.snapshot.tree);
    this.snapshot = null;
    this.seenKey = null;
    this.skipKey = null;
    this.scannedParts = 0;
  }

  visitCpuGeometry(visit: CpuGeometryVisitor): void {
    const s = this.snapshot;
    if (!s) return;
    visit('pick.bvh', s.eids, 'other');
    visitFlatBvhArrays(s.tree, (array) => visit('pick.bvh', array, 'other'));
    if (s.unindexedOrdinals) visit('pick.bvh', s.unindexedOrdinals, 'other');
    if (s.unindexedBounds) visit('pick.bvh', s.unindexedBounds, 'other');
  }
}
