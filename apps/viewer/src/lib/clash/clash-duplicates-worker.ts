/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Offload the AABB sweep, then refine only coincident objects by shape. */
import {
  DUPLICATES_RULE,
  type AABB, type Clash, type ClashProgress, type ClashResult, type ClashSeverity, type Vec3,
} from '@ifc-lite/clash';
import { isReleasedMesh } from '@/lib/released-mesh-provenance';
import { maybeYield, mergeSortAsync, summarizeAsync } from './clash-publish-prep';
import { buildClashCatalog } from './clash-catalog';
import {
  catalogClashPairId, catalogElementRef, computeExactElementAabb, createCompactRuleCoverage,
  decodeCatalogElementGeometry, pairKeyForCatalog, type ClashCatalog, type SharedCoverageTable,
} from './clash-catalog-geom';
import { assertShapesHeld, readAgainWhenReleased } from './clash-released-shapes';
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

const hasReleasedPart = (catalog: ClashCatalog, i: number) => catalog.flatParts[i]?.some(p => isReleasedMesh(p.mesh));

export async function prepareDuplicateSweep(catalog: ClashCatalog, signal?: AbortSignal) {
  const { count, modelIds, modelIdx, keys, refs } = catalog;
  if (!count) return null;
  const indices = new Uint32Array(count), exactAabbs = new Float64Array(count * 6);
  let sliceStart = performance.now();
  for (let i = 0; i < count; i += 1) {
    if ((i & 255) === 0) sliceStart = await maybeYield(sliceStart, signal);
    // A single missed row can hide the only duplicate pair.
    if (hasReleasedPart(catalog, i) || !computeExactElementAabb(catalog, i, exactAabbs, i * 6)) return null;
    indices[i] = i;
  }
  const sharedTable: SharedCoverageTable = { modelIds, modelIdx, keys, refs };
  const coverage = createCompactRuleCoverage(DUPLICATES_RULE.id, sharedTable, indices, null, false, false);
  return { exactAabbs, sharedTable, coverage };
}

interface WorkerDuplicateScanOptions {
  positionTolerance: number; exactTolerance?: number; signal?: AbortSignal; onProgress?: (p: ClashProgress) => void;
}
type WorkerDuplicateScanOutput = WorkerClashRunOutput | 'empty' | 'incomplete';

/** Scan for duplicates, again when shapes were released from memory during it (#14887). */
export function runDuplicatesWithWorkers(opts: WorkerDuplicateScanOptions): Promise<WorkerDuplicateScanOutput> {
  return readAgainWhenReleased<WorkerDuplicateScanOutput>(opts.signal, () => scanWithWorkers(opts), () => 'incomplete');
}

async function scanWithWorkers(opts: WorkerDuplicateScanOptions): Promise<WorkerDuplicateScanOutput> {
  const { positionTolerance, exactTolerance = 0.001, signal, onProgress } = opts;
  if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
  onProgress?.({ phase: 'broad', rule: DUPLICATES_RULE.id, done: 0, total: 0 });
  if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
  const catalog = await buildClashCatalog(signal);
  // Without a released part, nothing the scan can do about it: a shape has no usable bounds.
  const incomplete = () => { for (const parts of catalog.flatParts) if (parts) assertShapesHeld(parts); return 'incomplete' as const; };
  const sweep = await prepareDuplicateSweep(catalog, signal);
  if (!sweep) return catalog.count ? incomplete() : 'empty';
  const { exactAabbs, sharedTable, coverage } = sweep;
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

  const clashes = await refineDuplicateCandidates(catalog, exactAabbs, packed, signal);
  if (!clashes) return incomplete();
  const result: ClashResult = {
    clashes, summary: await summarizeAsync(clashes, signal), rulesRun: [DUPLICATES_RULE], ruleCoverage: [coverage],
    settings: { tolerance: positionTolerance, excludeVoidsAndHosts: true },
  };
  const buildElementTypes = createLazyElementTypesBuilder(sharedTable, catalog.tags, catalog.count);
  return { result, federationIdentity: catalog.federationIdentity, exclusions: catalog.exclusions, rules: [], buildElementTypes };
}

export async function refineDuplicateCandidates(
  catalog: ClashCatalog, exactAabbs: Float64Array, packed: Uint32Array, signal?: AbortSignal,
): Promise<Clash[] | null> {
  const sigCache = new Map<number, ShapeSig>();
  const signatureOf = async (idx: number) => {
    const { positions, indices } = decodeCatalogElementGeometry(catalog, idx);
    const sig = await computeMeshSignature(positions, indices, signal);
    sigCache.set(idx, sig);
    return sig;
  };
  const findings: Clash[] = [], seen = new Map<string, number>();
  let sliceStart = performance.now();

  for (let k = 0; k < Math.floor(packed.length / 3); k += 1) {
    if ((k & 15) === 0) sliceStart = await maybeYield(sliceStart, signal);
    const i = packed[k * 3], j = packed[k * 3 + 1];
    if (i >= catalog.count || j >= catalog.count) continue;
    let exact = packed[k * 3 + 2] === 1;
    if (catalog.exclusions.isExcluded(
      catalog.modelIds[catalog.modelIdx[i]], catalog.keys[i], catalog.localRefs[i],
      catalog.modelIds[catalog.modelIdx[j]], catalog.keys[j], catalog.localRefs[j],
    )) continue;

    if (exact) {
      if (hasReleasedPart(catalog, i) || hasReleasedPart(catalog, j)) return null; // also when its shape is known already
      const a = sigCache.get(i) ?? await signatureOf(i), b = sigCache.get(j) ?? await signatureOf(j);
      exact = sameShape(a, b);
    }
    const severity: ClashSeverity = exact ? 'major' : 'minor';
    const id = catalogClashPairId(DUPLICATES_RULE.id, pairKeyForCatalog(catalog, i), pairKeyForCatalog(catalog, j));

    const existing = seen.get(id);
    if (existing !== undefined && (!exact || findings[existing].severity === 'major')) continue;
    const bounds = overlapAabb(exactAabbs, i, j);
    const hit = { bounds, severity, distance: -Math.max(0, minExtent(bounds)), point: centerOf(bounds) };
    if (existing !== undefined) findings[existing] = { ...findings[existing], ...hit };
    else {
      seen.set(id, findings.length);
      findings.push({ id, a: catalogElementRef(catalog, i), b: catalogElementRef(catalog, j),
        rule: DUPLICATES_RULE.id, status: 'hard', distanceKind: 'estimate', ...hit });
    }
  }

  return mergeSortAsync(findings, (x, y) => x.id < y.id ? -1 : x.id > y.id ? 1 : 0, signal);
}
