/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Offload the AABB sweep, then refine only coincident objects by shape. */
import {
  DUPLICATES_RULE,
  type AABB, type Clash, type ClashProgress, type ClashResult, type ClashSeverity, type Vec3,
} from '@ifc-lite/clash';
import { maybeYield, mergeSortAsync, summarizeAsync } from './clash-publish-prep';
import { buildClashCatalog } from './clash-catalog';
import {
  catalogClashPairId, catalogElementRef, computeExactElementAabb, createCompactRuleCoverage,
  decodeCatalogElementGeometry, pairKeyForCatalog, type SharedCoverageTable,
} from './clash-catalog-geom';
import { createLazyElementTypesBuilder } from './clash-page-reduce';
import { ClashWorkerPool } from './clash-worker-pool';
import type { WorkerClashRunOutput } from './clash-worker-runner';

const SHAPE_REL_TOL = 0.05;

export interface ShapeSig { area: number; volume: number; }

/** Exact port of `packages/clash/src/shape-signature.ts` over transient buffers. */
export async function computeMeshSignature(positions: Float32Array, indices: Uint32Array, signal?: AbortSignal): Promise<ShapeSig> {
  const nVerts = Math.floor(positions.length / 3);
  let area = 0, volume = 0, start = performance.now();
  for (let t = 0; t + 2 < indices.length; t += 3) {
    if (t && (t & 4095) === 0) start = await maybeYield(start, signal);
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
  return Number.isFinite(x) && Number.isFinite(y)
    && Math.abs(x - y) <= SHAPE_REL_TOL * Math.max(Math.abs(x), Math.abs(y));
}

export function sameShape(a: ShapeSig, b: ShapeSig): boolean {
  return a.area > 0 && b.area > 0 && relClose(a.area, b.area) && relClose(a.volume, b.volume);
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

export async function coincidentObjects(packed: Uint32Array, objectIds: Uint32Array, signal?: AbortSignal) {
  const needed = new Set<number>();
  let sliceStart = performance.now();
  for (let k = 0; k + 2 < packed.length; k += 3) {
    if ((k & 4095) === 0) sliceStart = await maybeYield(sliceStart, signal);
    if (packed[k + 2] !== 1) continue;
    const a = packed[k], b = packed[k + 1];
    if (a < objectIds.length && b < objectIds.length) { needed.add(objectIds[a]); needed.add(objectIds[b]); }
  }
  return needed;
}

export async function runDuplicatesWithWorkers(opts: {
  positionTolerance: number; exactTolerance?: number; signal?: AbortSignal; onProgress?: (p: ClashProgress) => void;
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
    if ((i & 255) === 0) sliceStart = await maybeYield(sliceStart, signal);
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
  } finally { signal?.removeEventListener('abort', onAbort); pool.dispose(); }
  if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');

  // Group multi-part occurrences sharing `(model, ref)` only for objectIds in coincident pairs.
  const pairTotal = Math.floor(packed.length / 3);
  const partsByObjId = new Map<number, number[]>(), sigCache = new Map<number, ShapeSig>();
  const neededObjIds = await coincidentObjects(packed, catalog.objectIds, signal);
  for (let i = 0; neededObjIds.size && i < catalog.count; i++) {
    if ((i & 4095) === 0) sliceStart = await maybeYield(sliceStart, signal);
    const oid = catalog.objectIds[i];
    if (!neededObjIds.has(oid)) continue;
    const list = partsByObjId.get(oid);
    if (list) list.push(i); else partsByObjId.set(oid, [i]);
  }
  const signatureOf = async (idx: number): Promise<ShapeSig> => {
    const oid = catalog.objectIds[idx];
    let area = 0, volume = 0;
    for (const partIdx of partsByObjId.get(oid) ?? [idx]) {
      sliceStart = await maybeYield(sliceStart, signal);
      const geom = decodeCatalogElementGeometry(catalog, partIdx);
      const s = await computeMeshSignature(geom.positions, geom.indices, signal);
      area += s.area; volume += s.volume;
    }
    const sig = { area, volume }; sigCache.set(oid, sig); return sig;
  };
  const findings: Clash[] = [], seen = new Map<string, number>();
  sliceStart = performance.now();

  for (let k = 0; k < pairTotal; k += 1) {
    if ((k & 15) === 0) sliceStart = await maybeYield(sliceStart, signal);
    const i = packed[k * 3], j = packed[k * 3 + 1];
    if (i >= catalog.count || j >= catalog.count) continue;
    let exact = packed[k * 3 + 2] === 1;
    if (catalog.exclusions.isExcluded(
      catalog.modelIds[catalog.modelIdx[i]], catalog.keys[i], catalog.localRefs[i],
      catalog.modelIds[catalog.modelIdx[j]], catalog.keys[j], catalog.localRefs[j],
    )) continue;

    if (exact) exact = sameShape(
      sigCache.get(catalog.objectIds[i]) ?? await signatureOf(i),
      sigCache.get(catalog.objectIds[j]) ?? await signatureOf(j),
    );
    const severity: ClashSeverity = exact ? 'major' : 'minor';
    const id = catalogClashPairId(DUPLICATES_RULE.id, pairKeyForCatalog(catalog, i), pairKeyForCatalog(catalog, j));

    const existing = seen.get(id);
    if (existing !== undefined) {
      if (severity === 'major' && findings[existing].severity === 'minor') {
        const bounds = overlapAabb(exactAabbs, i, j);
        findings[existing] = { ...findings[existing], severity, distance: -Math.max(0, minExtent(bounds)), point: centerOf(bounds), bounds };
      }
      continue;
    }

    seen.set(id, findings.length);
    const bounds = overlapAabb(exactAabbs, i, j);
    findings.push({
      id, a: catalogElementRef(catalog, i), b: catalogElementRef(catalog, j),
      rule: DUPLICATES_RULE.id, status: 'hard', distance: -Math.max(0, minExtent(bounds)),
      distanceKind: 'estimate', point: centerOf(bounds), bounds, severity,
    });
  }

  const clashes = await mergeSortAsync(findings, (x, y) => x.id < y.id ? -1 : x.id > y.id ? 1 : 0, signal);

  const sharedTable: SharedCoverageTable = {
    modelIds: catalog.modelIds, modelIdx: catalog.modelIdx, keys: catalog.keys, refs: catalog.refs,
  };
  const allIndices = new Uint32Array(catalog.count);
  for (let i = 0; i < catalog.count; i++) {
    if ((i & 4095) === 0) sliceStart = await maybeYield(sliceStart, signal);
    allIndices[i] = i;
  }

  const result: ClashResult = {
    clashes, summary: await summarizeAsync(clashes, signal), rulesRun: [DUPLICATES_RULE],
    ruleCoverage: [createCompactRuleCoverage(DUPLICATES_RULE.id, sharedTable, allIndices, null, false, false)],
    settings: { tolerance: positionTolerance, excludeVoidsAndHosts: true },
  };
  const buildElementTypes = createLazyElementTypesBuilder(sharedTable, catalog.tags, catalog.count);
  return { result, federationIdentity: catalog.federationIdentity, exclusions: catalog.exclusions, rules: [], buildElementTypes };
}
