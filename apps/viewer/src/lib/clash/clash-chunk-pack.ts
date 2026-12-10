/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Chunk partitioning, pool byte-budget estimation, exact excluded-pair
 * accounting, and time-sliced (<= 3 ms/slice) chunk buffer packing for
 * {@link runClashWithWorkers}.
 */

import { yieldSlice } from './clash-catalog';
import {
  computeExactElementAabb,
  decodeFlatElementGeometry,
  type ClashCatalog,
} from './clash-catalog-geom';
import {
  MAX_SINGLE_PAIR_BYTES,
  OVERSIZED_PAIR_THRESHOLD_BYTES,
  WORKER_BASE_OVERHEAD_BYTES,
  type PackedPrototypes,
} from './clash-worker-pool';
import type { CompactStepExclusions } from './clash-compact-exclusions';

const INST_BIT = 0x8000_0000;
export const CHUNK_MAX_PAIRS = 2_048;
export const CHUNK_MAX_FLAT_BYTES = 4 * 1024 * 1024;
const PACK_SLICE_MS = 2;

export interface ChunkSpec {
  readonly pairsA: number[];
  readonly pairsB: number[];
  readonly origIdxs: number[];
  readonly estimatedBytes: number;
  readonly oversized: boolean;
}

export interface PartitionedPage {
  readonly chunks: ChunkSpec[];
  /** Excluded pairs that passed the exact asymmetric AABB gate (preserves exact `candidatesExamined`). */
  readonly excludedExactExamined: number;
}

export function packPrototypes(catalog: ClashCatalog): PackedPrototypes | null {
  const n = catalog.prototypes.length;
  if (n === 0) return null;
  let totalPos = 0, totalIdx = 0;
  for (let i = 0; i < n; i += 1) {
    totalPos += catalog.prototypes[i].positions.length;
    totalIdx += catalog.prototypes[i].indices.length;
  }
  const positions = new Float32Array(totalPos);
  const posRanges = new Uint32Array(n * 2);
  const indices = new Uint32Array(totalIdx);
  const idxRanges = new Uint32Array(n * 2);
  let pCur = 0, iCur = 0;
  for (let i = 0; i < n; i += 1) {
    const p = catalog.prototypes[i];
    posRanges[i * 2] = pCur; posRanges[i * 2 + 1] = p.positions.length;
    positions.set(p.positions, pCur); pCur += p.positions.length;
    idxRanges[i * 2] = iCur; idxRanges[i * 2 + 1] = p.indices.length;
    indices.set(p.indices, iCur); iCur += p.indices.length;
  }
  return { positions, posRanges, indices, idxRanges };
}

/** Estimate worst-case worker memory bytes for one pair (both TriBvhs + build scratch + flat geom). */
export function estimatePairBytes(catalog: ClashCatalog, a: number, b: number): number {
  const ta = catalog.approxTris[a];
  const tb = catalog.approxTris[b];
  const bvhBytes = 56 * (ta + tb) + 32 * Math.max(ta, tb);
  const geomA = catalog.kind[a] === 0 ? ta * 48 : 68;
  const geomB = catalog.kind[b] === 0 ? tb * 48 : 68;
  return bvhBytes + geomA + geomB;
}

function exactPairPassesGate(
  catalog: ClashCatalog,
  a: number,
  b: number,
  isSelfRule: boolean,
  margin: number,
  cache: Map<number, Float64Array | null>,
): boolean {
  const getBox = (idx: number): Float64Array | null => {
    let box = cache.get(idx);
    if (box === undefined) {
      const buf = new Float64Array(6);
      box = computeExactElementAabb(catalog, idx, buf, 0) ? buf : null;
      cache.set(idx, box);
    }
    return box;
  };
  const ba = getBox(a);
  const bb = getBox(b);
  if (!ba || !bb) return false;
  if (isSelfRule) {
    return (
      ba[0] - margin <= bb[3] && ba[3] + margin >= bb[0] &&
      ba[1] - margin <= bb[4] && ba[4] + margin >= bb[1] &&
      ba[2] - margin <= bb[5] && ba[5] + margin >= bb[2]
    );
  }
  return (
    bb[0] - margin <= ba[3] && bb[3] + margin >= ba[0] &&
    bb[1] - margin <= ba[4] && bb[4] + margin >= ba[1] &&
    bb[2] - margin <= ba[5] && bb[5] + margin >= ba[2]
  );
}

/**
 * Partition a broad-phase page into memory-bounded, spatially-sorted chunks.
 *
 * Excluded pairs (void/host/assembly) skip narrow-phase geometry transfer while
 * still counting exact asymmetric AABB hits into `excludedExactExamined` so
 * `ruleCoverage.candidatesExamined` matches TS `orchestrator.ts` identically.
 */
export async function partitionPageIntoChunks(
  catalog: ClashCatalog,
  pairs: Uint32Array,
  startOrdinal: number,
  excludeEnabled: boolean,
  exclusions: CompactStepExclusions,
  isSelfRule: boolean,
  margin: number,
  signal?: AbortSignal,
): Promise<PartitionedPage> {
  const pairCount = pairs.length >>> 1;
  const filtered: Array<{ a: number; b: number; ord: number; lo: number; hi: number; cellKey: number }> = [];
  const exactBoxCache = new Map<number, Float64Array | null>();
  let excludedExactExamined = 0;
  let sliceStart = performance.now();

  // Compute spatial grid cell size from sampled element extents so co-located
  // elements (e.g. one building bay) land in the same chunk -> minimal compact
  // decodes and maximum worker TriBvh Belady cache reuse.
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let extentSum = 0, extentCount = 0;
  const aabbs = catalog.aabbs;
  const sampleStep = Math.max(1, Math.floor(pairCount / 256));
  for (let k = 0; k < pairCount; k += sampleStep) {
    const o = pairs[k * 2] * 6;
    const x0 = aabbs[o], y0 = aabbs[o + 1], z0 = aabbs[o + 2];
    const x1 = aabbs[o + 3], y1 = aabbs[o + 4], z1 = aabbs[o + 5];
    if (Number.isFinite(x0) && Number.isFinite(x1) && Number.isFinite(y0) && Number.isFinite(z0)) {
      if (x0 < minX) minX = x0;
      if (y0 < minY) minY = y0;
      if (z0 < minZ) minZ = z0;
      extentSum += Math.max(x1 - x0, y1 - y0, z1 - z0);
      extentCount += 1;
    }
  }
  const cellSize = extentCount > 0 ? Math.min(64, Math.max(2, (extentSum / extentCount) * 1.5)) : 8;
  const invCell = 1 / cellSize;
  const baseX = Number.isFinite(minX) ? minX : 0;
  const baseY = Number.isFinite(minY) ? minY : 0;
  const baseZ = Number.isFinite(minZ) ? minZ : 0;

  for (let k = 0; k < pairCount; k += 1) {
    if ((k & 1023) === 0 && performance.now() - sliceStart >= PACK_SLICE_MS) {
      await yieldSlice();
      if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
      sliceStart = performance.now();
    }
    const a = pairs[k * 2];
    const b = pairs[k * 2 + 1];
    if (
      excludeEnabled &&
      exclusions.isExcluded(
        catalog.modelIds[catalog.modelIdx[a]], catalog.keys[a], catalog.localRefs[a],
        catalog.modelIds[catalog.modelIdx[b]], catalog.keys[b], catalog.localRefs[b],
      )
    ) {
      if (exactPairPassesGate(catalog, a, b, isSelfRule, margin, exactBoxCache)) {
        excludedExactExamined += 1;
      }
      continue;
    }
    const lo = a < b ? a : b;
    const hi = a < b ? b : a;
    const oa = lo * 6;
    const cx = Math.min(1023, Math.max(0, Math.floor(((aabbs[oa] + aabbs[oa + 3]) * 0.5 - baseX) * invCell) || 0));
    const cy = Math.min(1023, Math.max(0, Math.floor(((aabbs[oa + 1] + aabbs[oa + 4]) * 0.5 - baseY) * invCell) || 0));
    const cz = Math.min(1023, Math.max(0, Math.floor(((aabbs[oa + 2] + aabbs[oa + 5]) * 0.5 - baseZ) * invCell) || 0));
    const cellKey = cz * 1_048_576 + cy * 1024 + cx;
    filtered.push({ a, b, ord: startOrdinal + k, lo, hi, cellKey });
  }

  if (performance.now() - sliceStart >= PACK_SLICE_MS) {
    await yieldSlice();
    if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
    sliceStart = performance.now();
  }
  filtered.sort((x, y) => (x.cellKey - y.cellKey) || (x.lo - y.lo) || (x.hi - y.hi));

  const chunks: ChunkSpec[] = [];
  let curA: number[] = [];
  let curB: number[] = [];
  let curOrd: number[] = [];
  let seenFlat = new Set<number>();
  let curFlatBytes = 0;
  let curMaxPairBytes = 0;

  const flush = () => {
    if (curA.length === 0) return;
    chunks.push({
      pairsA: curA,
      pairsB: curB,
      origIdxs: curOrd,
      estimatedBytes: WORKER_BASE_OVERHEAD_BYTES + curFlatBytes + curMaxPairBytes,
      oversized: false,
    });
    curA = []; curB = []; curOrd = [];
    seenFlat = new Set(); curFlatBytes = 0; curMaxPairBytes = 0;
  };

  for (let i = 0; i < filtered.length; i += 1) {
    if ((i & 2047) === 0 && performance.now() - sliceStart >= PACK_SLICE_MS) {
      await yieldSlice();
      if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
      sliceStart = performance.now();
    }
    const item = filtered[i];
    const pairBytes = estimatePairBytes(catalog, item.a, item.b);
    if (pairBytes > MAX_SINGLE_PAIR_BYTES) {
      throw new Error(
        `Element pair exceeds the ${Math.round(MAX_SINGLE_PAIR_BYTES / (1024 * 1024))} MiB single-pair memory budget (${Math.round(pairBytes / (1024 * 1024))} MiB estimated).`,
      );
    }
    if (pairBytes > OVERSIZED_PAIR_THRESHOLD_BYTES) {
      flush();
      chunks.push({
        pairsA: [item.a],
        pairsB: [item.b],
        origIdxs: [item.ord],
        estimatedBytes: WORKER_BASE_OVERHEAD_BYTES + pairBytes,
        oversized: true,
      });
      continue;
    }

    let addedFlat = 0;
    if (catalog.kind[item.a] === 0 && !seenFlat.has(item.a)) addedFlat += catalog.approxTris[item.a] * 48;
    if (catalog.kind[item.b] === 0 && !seenFlat.has(item.b) && item.b !== item.a) addedFlat += catalog.approxTris[item.b] * 48;

    if (curA.length > 0 && (curA.length >= CHUNK_MAX_PAIRS || curFlatBytes + addedFlat > CHUNK_MAX_FLAT_BYTES)) {
      flush();
    }
    if (catalog.kind[item.a] === 0 && !seenFlat.has(item.a)) {
      seenFlat.add(item.a);
      curFlatBytes += catalog.approxTris[item.a] * 48;
    }
    if (catalog.kind[item.b] === 0 && !seenFlat.has(item.b)) {
      seenFlat.add(item.b);
      curFlatBytes += catalog.approxTris[item.b] * 48;
    }
    if (pairBytes > curMaxPairBytes) curMaxPairBytes = pairBytes;
    curA.push(item.a);
    curB.push(item.b);
    curOrd.push(item.ord);
  }
  flush();
  return { chunks, excludedExactExamined };
}

/** Time-sliced chunk geometry packer (transfers only unique flat meshes & 68 B inst records). */
export async function packChunkBuffers(
  catalog: ClashCatalog,
  chunk: ChunkSpec,
  signal?: AbortSignal,
) {
  const localMap = new Map<number, number>();
  const globalElems: number[] = [];
  const pairCount = chunk.pairsA.length;
  const pairA = new Uint32Array(pairCount);
  const pairB = new Uint32Array(pairCount);
  const origPairIdx = new Uint32Array(pairCount);

  const intern = (g: number): number => {
    let idx = localMap.get(g);
    if (idx === undefined) {
      idx = globalElems.length;
      localMap.set(g, idx);
      globalElems.push(g);
    }
    return idx;
  };

  for (let k = 0; k < pairCount; k += 1) {
    pairA[k] = intern(chunk.pairsA[k]);
    pairB[k] = intern(chunk.pairsB[k]);
    origPairIdx[k] = chunk.origIdxs[k];
  }

  const m = globalElems.length;
  const elemSlots = new Uint32Array(m);
  const decodedFlats: Array<{ positions: Float32Array; indices: Uint32Array }> = [];
  const instList: number[] = [];
  let totalFlatPos = 0, totalFlatIdx = 0;
  let sliceStart = performance.now();

  for (let i = 0; i < m; i += 1) {
    if (performance.now() - sliceStart >= PACK_SLICE_MS) {
      await yieldSlice();
      if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
      sliceStart = performance.now();
    }
    const g = globalElems[i];
    if (catalog.kind[g] === 0) {
      const flatSlot = decodedFlats.length;
      elemSlots[i] = flatSlot;
      const parts = catalog.flatParts[g];
      const geom = parts ? decodeFlatElementGeometry(parts) : { positions: new Float32Array(0), indices: new Uint32Array(0) };
      decodedFlats.push(geom);
      totalFlatPos += geom.positions.length;
      totalFlatIdx += geom.indices.length;
    } else {
      const instSlot = instList.length;
      elemSlots[i] = (INST_BIT | instSlot) >>> 0;
      instList.push(g);
    }
  }

  const flatPositions = new Float32Array(totalFlatPos);
  const flatPosRanges = new Uint32Array(decodedFlats.length * 2);
  const flatIndices = new Uint32Array(totalFlatIdx);
  const flatIdxRanges = new Uint32Array(decodedFlats.length * 2);
  let pOff = 0, iOff = 0;
  for (let f = 0; f < decodedFlats.length; f += 1) {
    const g = decodedFlats[f];
    flatPosRanges[f * 2] = pOff; flatPosRanges[f * 2 + 1] = g.positions.length;
    flatPositions.set(g.positions, pOff); pOff += g.positions.length;
    flatIdxRanges[f * 2] = iOff; flatIdxRanges[f * 2 + 1] = g.indices.length;
    flatIndices.set(g.indices, iOff); iOff += g.indices.length;
  }

  const instProtoIds = new Uint32Array(instList.length);
  const instMat3 = new Float32Array(instList.length * 9);
  const instOrigins = new Float64Array(instList.length * 3);
  for (let s = 0; s < instList.length; s += 1) {
    const slot = catalog.instSlotOfElem[instList[s]];
    instProtoIds[s] = catalog.instProtoIds[slot];
    const mSrc = slot * 9;
    const mDst = s * 9;
    for (let k = 0; k < 9; k += 1) instMat3[mDst + k] = catalog.instMat3[mSrc + k];
    const oSrc = slot * 3;
    const oDst = s * 3;
    instOrigins[oDst] = catalog.instOrigins[oSrc];
    instOrigins[oDst + 1] = catalog.instOrigins[oSrc + 1];
    instOrigins[oDst + 2] = catalog.instOrigins[oSrc + 2];
  }

  return {
    flatPositions, flatPosRanges, flatIndices, flatIdxRanges,
    instProtoIds, instMat3, instOrigins, elemSlots, pairA, pairB, origPairIdx,
  };
}
