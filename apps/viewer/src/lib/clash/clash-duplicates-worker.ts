/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Off-thread exact duplicate / overlapping element scan.
 *
 * - Builds exact world-space f64 AABBs time-sliced (<= 3 ms/slice) without
 *   permanent compact-shell hydration or eager instanced mesh retention.
 * - Executes the bit-exact `duplicates.ts` sort-and-sweep (`findDuplicateCandidatesF64`)
 *   in a dedicated worker with zero WASM memory overhead.
 * - Computes lazy `shapeSignature` (area + enclosed volume, aggregated per
 *   `(model, ref)` object) ONLY for elements appearing in coincident pairs.
 * - Preserves exact sweep first-hit geometry and first minor -> major upgrade.
 */

import {
  DUPLICATES_RULE, summarizeClashes,
  type AABB, type Clash, type ClashProgress, type ClashResult, type ClashSeverity, type Vec3,
} from '@ifc-lite/clash';
import { buildClashCatalog, yieldSlice } from './clash-catalog';
import {
  catalogClashPairId, catalogElementRef, computeExactElementAabb, createCompactRuleCoverage,
  decodeCatalogElementGeometry, pairKeyForCatalog, type SharedCoverageTable,
} from './clash-catalog-geom';
import { createLazyElementTypesBuilder } from './clash-page-reduce';
import { ClashWorkerPool } from './clash-worker-pool';
import type { WorkerClashRunOutput } from './clash-worker-runner';

const SLICE_MS = 3;
const SHAPE_REL_TOL = 0.05;

export interface ShapeSig { area: number; volume: number; }

/** Exact port of `packages/clash/src/shape-signature.ts` over transient buffers. */
export function computeMeshSignature(positions: Float32Array, indices: Uint32Array): ShapeSig {
  const nVerts = Math.floor(positions.length / 3);
  let area = 0, volume = 0;
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const i0 = indices[t], i1 = indices[t + 1], i2 = indices[t + 2];
    if (i0 >= nVerts || i1 >= nVerts || i2 >= nVerts) continue;
    const ax = positions[i0 * 3], ay = positions[i0 * 3 + 1], az = positions[i0 * 3 + 2];
    const bx = positions[i1 * 3], by = positions[i1 * 3 + 1], bz = positions[i1 * 3 + 2];
    const cx = positions[i2 * 3], cy = positions[i2 * 3 + 1], cz = positions[i2 * 3 + 2];
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
    area += Math.sqrt(nx * nx + ny * ny + nz * nz) / 2;
    volume += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
  }
  return { area, volume: Math.abs(volume) };
}

function relClose(x: number, y: number): boolean {
  return Math.abs(x - y) <= SHAPE_REL_TOL * Math.max(Math.abs(x), Math.abs(y));
}

export function sameShape(a: ShapeSig, b: ShapeSig): boolean {
  return a.area > 0 && b.area > 0 && Number.isFinite(a.area) && Number.isFinite(b.area)
    && relClose(a.area, b.area) && relClose(a.volume, b.volume);
}

function overlapAabb(aabbs: Float64Array, i: number, j: number): AABB {
  const oa = i * 6, ob = j * 6;
  const min: Vec3 = [Math.max(aabbs[oa], aabbs[ob]), Math.max(aabbs[oa + 1], aabbs[ob + 1]), Math.max(aabbs[oa + 2], aabbs[ob + 2])];
  const max: Vec3 = [Math.min(aabbs[oa + 3], aabbs[ob + 3]), Math.min(aabbs[oa + 4], aabbs[ob + 4]), Math.min(aabbs[oa + 5], aabbs[ob + 5])];
  for (let k = 0; k < 3; k += 1) {
    if (min[k] > max[k]) { const m = (min[k] + max[k]) * 0.5; min[k] = m; max[k] = m; }
  }
  return { min, max };
}

const minExtent = (b: AABB): number => Math.min(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]);
const centerOf = (b: AABB): Vec3 => [(b.min[0] + b.max[0]) * 0.5, (b.min[1] + b.max[1]) * 0.5, (b.min[2] + b.max[2]) * 0.5];

export async function runDuplicatesWithWorkers(opts: {
  positionTolerance: number;
  exactTolerance?: number;
  signal?: AbortSignal;
  onProgress?: (p: ClashProgress) => void;
}): Promise<WorkerClashRunOutput | null> {
  const { positionTolerance, signal, onProgress } = opts;
  const exactTolerance = opts.exactTolerance ?? 0.001;
  if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
  onProgress?.({ phase: 'broad', rule: DUPLICATES_RULE.id, done: 0, total: 0 });
  if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
  const catalog = await buildClashCatalog(signal);
  if (catalog.count === 0) return null;

  // Compute exact f64 world AABBs time-sliced (<= 3 ms/slice) so widest-axis
  // selection, sweep order, and eviction match `duplicates.ts` bit-for-bit.
  const exactAabbs = new Float64Array(catalog.count * 6);
  let sliceStart = performance.now();
  for (let i = 0; i < catalog.count; i += 1) {
    if ((i & 255) === 0 && performance.now() - sliceStart >= SLICE_MS) {
      await yieldSlice();
      if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
      sliceStart = performance.now();
    }
    if (!computeExactElementAabb(catalog, i, exactAabbs, i * 6)) {
      exactAabbs.fill(NaN, i * 6, i * 6 + 6);
    }
  }

  const pool = new ClashWorkerPool(1);
  const onAbort = () => pool.dispose();
  signal?.addEventListener('abort', onAbort, { once: true });

  let packed: Uint32Array;
  try {
    await pool.init(signal, { skipWasm: true });
    if (signal?.aborted || pool.isDisposed()) throw new DOMException('Clash run aborted', 'AbortError');
    const aabbsCopy = new Float64Array(exactAabbs), objCopy = new Uint32Array(catalog.objectIds);
    const res = await pool.getWorker(0).send(
      { type: 'dupSweep', id: 0, aabbsF64: aabbsCopy, objectIds: objCopy, positionTolerance, exactTolerance, legacyIou: false, iouThreshold: 0.9, exactThreshold: 0.99 },
      [aabbsCopy.buffer, objCopy.buffer],
    );
    if (res.type !== 'dupResult') throw new Error('Unexpected duplicate sweep response');
    packed = res.packed;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    pool.dispose();
  }
  if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');

  // Group multi-part occurrences sharing `(model, ref)` only for objectIds in coincident pairs.
  const pairTotal = Math.floor(packed.length / 3);
  const partsByObjId = new Map<number, number[]>(), sigCache = new Map<number, ShapeSig>();
  if (pairTotal > 0) {
    const neededObjIds = new Set<number>();
    for (let k = 0; k < pairTotal; k += 1) {
      if (packed[k * 3 + 2] === 1) {
        const a = packed[k * 3], b = packed[k * 3 + 1];
        if (a < catalog.count && b < catalog.count) { neededObjIds.add(catalog.objectIds[a]); neededObjIds.add(catalog.objectIds[b]); }
      }
    }
    if (neededObjIds.size > 0) {
      sliceStart = performance.now();
      for (let i = 0; i < catalog.count; i += 1) {
        if ((i & 4095) === 0 && performance.now() - sliceStart >= SLICE_MS) {
          await yieldSlice(); if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError'); sliceStart = performance.now();
        }
        const oid = catalog.objectIds[i];
        if (!neededObjIds.has(oid)) continue;
        const list = partsByObjId.get(oid);
        if (list) list.push(i); else partsByObjId.set(oid, [i]);
      }
    }
  }
  const signatureOf = (idx: number): ShapeSig => {
    const oid = catalog.objectIds[idx];
    const cached = sigCache.get(oid);
    if (cached) return cached;
    let area = 0, volume = 0;
    for (const partIdx of partsByObjId.get(oid) ?? [idx]) {
      const geom = decodeCatalogElementGeometry(catalog, partIdx);
      const s = computeMeshSignature(geom.positions, geom.indices);
      area += s.area;
      volume += s.volume;
    }
    const sig = { area, volume };
    sigCache.set(oid, sig);
    return sig;
  };

  const clashes: Clash[] = [];
  const seen = new Map<string, number>();
  sliceStart = performance.now();

  for (let k = 0; k < pairTotal; k += 1) {
    if ((k & 15) === 0 && performance.now() - sliceStart >= SLICE_MS) {
      await yieldSlice(); if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError'); sliceStart = performance.now();
    }
    const i = packed[k * 3], j = packed[k * 3 + 1];
    if (i >= catalog.count || j >= catalog.count) continue;
    let exact = packed[k * 3 + 2] === 1;
    if (catalog.exclusions.isExcluded(
      catalog.modelIds[catalog.modelIdx[i]], catalog.keys[i], catalog.localRefs[i],
      catalog.modelIds[catalog.modelIdx[j]], catalog.keys[j], catalog.localRefs[j],
    )) continue;

    if (exact) exact = sameShape(signatureOf(i), signatureOf(j));
    const severity: ClashSeverity = exact ? 'major' : 'minor';
    const id = catalogClashPairId(DUPLICATES_RULE.id, pairKeyForCatalog(catalog, i), pairKeyForCatalog(catalog, j));

    const existing = seen.get(id);
    if (existing !== undefined) {
      if (severity === 'major' && clashes[existing].severity === 'minor') {
        const bounds = overlapAabb(exactAabbs, i, j);
        clashes[existing] = { ...clashes[existing], severity, distance: -Math.max(0, minExtent(bounds)), point: centerOf(bounds), bounds };
      }
      continue;
    }

    seen.set(id, clashes.length);
    const bounds = overlapAabb(exactAabbs, i, j);
    clashes.push({
      id, a: catalogElementRef(catalog, i), b: catalogElementRef(catalog, j),
      rule: DUPLICATES_RULE.id, status: 'hard', distance: -Math.max(0, minExtent(bounds)),
      distanceKind: 'estimate', point: centerOf(bounds), bounds, severity,
    });
  }

  clashes.sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));

  const sharedTable: SharedCoverageTable = {
    modelIds: catalog.modelIds, modelIdx: catalog.modelIdx, keys: catalog.keys, refs: catalog.refs,
  };
  const allIndices = new Uint32Array(catalog.count);
  for (let i = 0; i < catalog.count; i += 1) allIndices[i] = i;

  const result: ClashResult = {
    clashes,
    summary: summarizeClashes(clashes),
    rulesRun: [DUPLICATES_RULE],
    ruleCoverage: [createCompactRuleCoverage(DUPLICATES_RULE.id, sharedTable, allIndices, null, false, false)],
    settings: { tolerance: positionTolerance, excludeVoidsAndHosts: true },
  };
  const buildElementTypes = createLazyElementTypesBuilder(sharedTable, catalog.tags, catalog.count);
  return { result, federationIdentity: catalog.federationIdentity, exclusions: catalog.exclusions, rules: [], buildElementTypes };
}
