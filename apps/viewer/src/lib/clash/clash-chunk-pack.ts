/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Chunk partitioning, pool byte-budget estimation, exact excluded-pair
 * accounting, reusable ArrayBuffer ping-pong pooling, and time-sliced
 * (<= 2 ms/slice) chunk buffer packing for {@link runClashWithWorkers}.
 */

import { decodeCompactPositionsIndicesInto, type CompactDecodeArena } from '@ifc-lite/geometry/compact-shell';
import { yieldSlice } from './clash-catalog';
import {
  appendFlatElementToArena,
  computeExactElementAabb,
  type ClashCatalog, type FlatPartRef,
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
const IS_FIREFOX = typeof navigator !== 'undefined' && /Firefox/i.test(navigator.userAgent ?? '');
export const CHUNK_MAX_FLAT_BYTES = (IS_FIREFOX ? 2 : 4) * 1024 * 1024;
const PACK_SLICE_MS = 2;
const POOL_BUCKET_BYTES = 256 * 1024;
export const MAX_POOLED_BUFFER_BYTES = 32 * 1024 * 1024;

/** Bounded best-fit ArrayBuffer pool for main <-> worker zero-copy ping-pong reuse. */
export class ChunkBufferPool {
  private readonly buffers: ArrayBuffer[] = [];

  constructor(private readonly maxEntries: number) {}

  acquire(neededBytes: number): ArrayBuffer {
    if (neededBytes <= 0) return new ArrayBuffer(0);
    let bestIdx = -1;
    let bestSize = Infinity;
    for (let i = 0; i < this.buffers.length; i += 1) {
      const len = this.buffers[i].byteLength;
      if (len >= neededBytes && len < bestSize) {
        bestSize = len;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0) {
      const buf = this.buffers[bestIdx];
      this.buffers.splice(bestIdx, 1);
      return buf;
    }
    const allocBytes =
      neededBytes >= 65_536
        ? Math.ceil(neededBytes / POOL_BUCKET_BYTES) * POOL_BUCKET_BYTES
        : neededBytes;
    return new ArrayBuffer(allocBytes);
  }

  release(buf: ArrayBuffer | undefined): void {
    if (this.maxEntries <= 0 || !buf || buf.byteLength === 0 || buf.byteLength > MAX_POOLED_BUFFER_BYTES || this.buffers.includes(buf)) return;
    if (this.buffers.length >= this.maxEntries) {
      let smallestIdx = 0;
      for (let i = 1; i < this.buffers.length; i += 1) {
        if (this.buffers[i].byteLength < this.buffers[smallestIdx].byteLength) smallestIdx = i;
      }
      if (this.buffers[smallestIdx].byteLength >= buf.byteLength) return;
      this.buffers[smallestIdx] = buf;
      return;
    }
    this.buffers.push(buf);
  }

  get size(): number { return this.buffers.length; }

  clear(): void { this.buffers.length = 0; }
}

export interface ChunkBufferPools { readonly pos: ChunkBufferPool; readonly idx: ChunkBufferPool; }
export interface ChunkSpec { readonly pairsA: number[]; readonly pairsB: number[]; readonly origIdxs: number[]; readonly estimatedBytes: number; readonly oversized: boolean; }
export interface PartitionedPage { readonly chunks: ChunkSpec[]; readonly excludedExactExamined: number; }
const LARGE_FLAT_TRIS = 65_536, SLICE_COPY_STRIDE = 196_608, CHUNK_REBASE_THRESHOLD = 1024;
const ZERO_ORIGIN: readonly [number, number, number] = [0, 0, 0];

export function packPrototypes(catalog: ClashCatalog): PackedPrototypes | null {
  const n = catalog.prototypes.length;
  if (n === 0) return null;
  let totalPos = 0, totalIdx = 0;
  for (let i = 0; i < n; i += 1) { totalPos += catalog.prototypes[i].positions.length; totalIdx += catalog.prototypes[i].indices.length; }
  const positions = new Float32Array(totalPos), posRanges = new Uint32Array(n * 2);
  const indices = new Uint32Array(totalIdx), idxRanges = new Uint32Array(n * 2);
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

export function estimatePairBytes(catalog: ClashCatalog, a: number, b: number): number {
  const ta = catalog.approxTris[a], tb = catalog.approxTris[b];
  const bvhBytes = 56 * (ta + tb) + 32 * Math.max(ta, tb);
  const geomA = catalog.kind[a] === 0 ? ta * 48 : 68;
  const geomB = catalog.kind[b] === 0 ? tb * 48 : 68;
  return bvhBytes + geomA + geomB;
}

function exactPairPassesGate(
  catalog: ClashCatalog, a: number, b: number, isSelfRule: boolean, margin: number, cache: Map<number, Float64Array | null>,
): boolean {
  const getBox = (idx: number): Float64Array | null => {
    let box = cache.get(idx);
    if (box === undefined) { const buf = new Float64Array(6); box = computeExactElementAabb(catalog, idx, buf, 0) ? buf : null; cache.set(idx, box); }
    return box;
  };
  const ba = getBox(a), bb = getBox(b);
  if (!ba || !bb) return false;
  return isSelfRule
    ? ba[0] - margin <= bb[3] && ba[3] + margin >= bb[0] && ba[1] - margin <= bb[4] && ba[4] + margin >= bb[1] && ba[2] - margin <= bb[5] && ba[5] + margin >= bb[2]
    : bb[0] - margin <= ba[3] && bb[3] + margin >= ba[0] && bb[1] - margin <= ba[4] && bb[4] + margin >= ba[1] && bb[2] - margin <= ba[5] && bb[5] + margin >= ba[2];
}

/** Partition a broad-phase page into memory-bounded, spatially-sorted chunks. */
export async function partitionPageIntoChunks(
  catalog: ClashCatalog, pairs: Uint32Array, excludeEnabled: boolean,
  exclusions: CompactStepExclusions, isSelfRule: boolean, margin: number, signal?: AbortSignal,
): Promise<PartitionedPage> {
  if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
  const pairCount = pairs.length >>> 1;
  const fA = new Uint32Array(pairCount), fB = new Uint32Array(pairCount), fOrd = new Uint32Array(pairCount);
  const fLo = new Uint32Array(pairCount), fHi = new Uint32Array(pairCount), fCell = new Uint32Array(pairCount);
  let fCount = 0;
  const exactBoxCache = new Map<number, Float64Array | null>();
  let excludedExactExamined = 0;
  let sliceStart = performance.now();

  let minX = Infinity, minY = Infinity, minZ = Infinity, extentSum = 0, extentCount = 0;
  const aabbs = catalog.aabbs;
  const sampleStep = Math.max(1, Math.floor(pairCount / 256));
  for (let k = 0; k < pairCount; k += sampleStep) {
    const o = pairs[k * 2] * 6;
    const x0 = aabbs[o], y0 = aabbs[o + 1], z0 = aabbs[o + 2], x1 = aabbs[o + 3], y1 = aabbs[o + 4], z1 = aabbs[o + 5];
    if (Number.isFinite(x0) && Number.isFinite(x1) && Number.isFinite(y0) && Number.isFinite(z0)) {
      if (x0 < minX) minX = x0; if (y0 < minY) minY = y0; if (z0 < minZ) minZ = z0;
      extentSum += Math.max(x1 - x0, y1 - y0, z1 - z0); extentCount += 1;
    }
  }
  const invCell = 1 / (extentCount > 0 ? Math.min(64, Math.max(2, (extentSum / extentCount) * 1.5)) : 8);
  const baseX = Number.isFinite(minX) ? minX : 0, baseY = Number.isFinite(minY) ? minY : 0, baseZ = Number.isFinite(minZ) ? minZ : 0;

  for (let k = 0; k < pairCount; k += 1) {
    if ((k & 1023) === 0 && performance.now() - sliceStart >= PACK_SLICE_MS) {
      await yieldSlice(); if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError'); sliceStart = performance.now();
    }
    const a = pairs[k * 2], b = pairs[k * 2 + 1];
    if (excludeEnabled && exclusions.isExcluded(
      catalog.modelIds[catalog.modelIdx[a]], catalog.keys[a], catalog.localRefs[a],
      catalog.modelIds[catalog.modelIdx[b]], catalog.keys[b], catalog.localRefs[b],
    )) {
      if (exactPairPassesGate(catalog, a, b, isSelfRule, margin, exactBoxCache)) excludedExactExamined += 1;
      continue;
    }
    const lo = a < b ? a : b, hi = a < b ? b : a, oa = lo * 6;
    const cx = Math.min(1023, Math.max(0, Math.floor(((aabbs[oa] + aabbs[oa + 3]) * 0.5 - baseX) * invCell) || 0));
    const cy = Math.min(1023, Math.max(0, Math.floor(((aabbs[oa + 1] + aabbs[oa + 4]) * 0.5 - baseY) * invCell) || 0));
    const cz = Math.min(1023, Math.max(0, Math.floor(((aabbs[oa + 2] + aabbs[oa + 5]) * 0.5 - baseZ) * invCell) || 0));
    fA[fCount] = a; fB[fCount] = b; fOrd[fCount] = k;
    fLo[fCount] = lo; fHi[fCount] = hi; fCell[fCount] = (cz << 20) | (cy << 10) | cx; fCount += 1;
  }

  if (performance.now() - sliceStart >= PACK_SLICE_MS) {
    await yieldSlice(); if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError'); sliceStart = performance.now();
  }
  const order = new Uint32Array(fCount);
  for (let i = 0; i < fCount; i += 1) order[i] = i;
  order.sort((x, y) => (fCell[x] - fCell[y]) || (fLo[x] - fLo[y]) || (fHi[x] - fHi[y]));

  const chunks: ChunkSpec[] = [];
  let curA: number[] = [], curB: number[] = [], curOrd: number[] = [], seenFlat = new Set<number>();
  let curFlatBytes = 0, curMaxPairBytes = 0, anchorX = 0, anchorY = 0, anchorZ = 0, hasAnchor = false;
  const flush = () => {
    if (curA.length === 0) return;
    chunks.push({ pairsA: curA, pairsB: curB, origIdxs: curOrd, estimatedBytes: WORKER_BASE_OVERHEAD_BYTES + curFlatBytes + curMaxPairBytes, oversized: false });
    curA = []; curB = []; curOrd = []; seenFlat = new Set(); curFlatBytes = 0; curMaxPairBytes = 0; hasAnchor = false;
  };

  for (let i = 0; i < fCount; i += 1) {
    if ((i & 2047) === 0 && performance.now() - sliceStart >= PACK_SLICE_MS) {
      await yieldSlice(); if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError'); sliceStart = performance.now();
    }
    const idx = order[i], ia = fA[idx], ib = fB[idx], iOrd = fOrd[idx], pairBytes = estimatePairBytes(catalog, ia, ib);
    if (pairBytes > MAX_SINGLE_PAIR_BYTES) {
      throw new Error(`Element pair exceeds the ${Math.round(MAX_SINGLE_PAIR_BYTES / (1024 * 1024))} MiB single-pair memory budget (${Math.round(pairBytes / (1024 * 1024))} MiB estimated).`);
    }
    if (pairBytes > OVERSIZED_PAIR_THRESHOLD_BYTES) {
      flush(); chunks.push({ pairsA: [ia], pairsB: [ib], origIdxs: [iOrd], estimatedBytes: WORKER_BASE_OVERHEAD_BYTES + pairBytes, oversized: true }); continue;
    }
    let addedFlat = 0;
    if (catalog.kind[ia] === 0 && !seenFlat.has(ia)) addedFlat += catalog.approxTris[ia] * 48;
    if (catalog.kind[ib] === 0 && !seenFlat.has(ib) && ib !== ia) addedFlat += catalog.approxTris[ib] * 48;
    const oa = ia * 6, px = aabbs[oa], py = aabbs[oa + 1], pz = aabbs[oa + 2];
    const finiteAnchor = Number.isFinite(px) && Number.isFinite(py) && Number.isFinite(pz);
    const farFromAnchor = hasAnchor && finiteAnchor && (Math.abs(px - anchorX) > CHUNK_REBASE_THRESHOLD || Math.abs(py - anchorY) > CHUNK_REBASE_THRESHOLD || Math.abs(pz - anchorZ) > CHUNK_REBASE_THRESHOLD);
    if (curA.length > 0 && (farFromAnchor || curA.length >= CHUNK_MAX_PAIRS || curFlatBytes + addedFlat > CHUNK_MAX_FLAT_BYTES)) flush();
    if (!hasAnchor && finiteAnchor) { anchorX = px; anchorY = py; anchorZ = pz; hasAnchor = true; }
    if (catalog.kind[ia] === 0 && !seenFlat.has(ia)) { seenFlat.add(ia); curFlatBytes += catalog.approxTris[ia] * 48; }
    if (catalog.kind[ib] === 0 && !seenFlat.has(ib)) { seenFlat.add(ib); curFlatBytes += catalog.approxTris[ib] * 48; }
    if (pairBytes > curMaxPairBytes) curMaxPairBytes = pairBytes;
    curA.push(ia); curB.push(ib); curOrd.push(iOrd);
  }
  flush();
  return { chunks, excludedExactExamined };
}

/** Pick an f64 chunk-local rebase origin whenever any element origin exceeds 1 km (prevents f32 collapse). */
function pickChunkOrigin(catalog: ClashCatalog, globalElems: readonly number[]): readonly [number, number, number] {
  let cx = 0, cy = 0, cz = 0, bestMag = 0;
  for (let i = 0; i < globalElems.length; i += 1) {
    const g = globalElems[i];
    if (catalog.kind[g] === 0) {
      const parts = catalog.flatParts[g];
      if (!parts) continue;
      for (let p = 0; p < parts.length; p += 1) {
        const o = parts[p].placedOrigin, mag = Math.max(Math.abs(o[0]), Math.abs(o[1]), Math.abs(o[2]));
        if (Number.isFinite(mag) && mag > bestMag) { bestMag = mag; cx = o[0]; cy = o[1]; cz = o[2]; }
      }
    } else {
      const slot = catalog.instSlotOfElem[g];
      if (slot < 0) continue;
      const o = slot * 3, ox = catalog.instOrigins[o], oy = catalog.instOrigins[o + 1], oz = catalog.instOrigins[o + 2];
      const mag = Math.max(Math.abs(ox), Math.abs(oy), Math.abs(oz));
      if (Number.isFinite(mag) && mag > bestMag) { bestMag = mag; cx = ox; cy = oy; cz = oz; }
    }
  }
  return bestMag >= CHUNK_REBASE_THRESHOLD ? [cx, cy, cz] : ZERO_ORIGIN;
}

async function appendFlatElementToArenaSliced(
  parts: readonly FlatPartRef[], arena: CompactDecodeArena, chunkOrigin: readonly [number, number, number], signal?: AbortSignal,
): Promise<{ posStart: number; posLen: number; idxStart: number; idxLen: number }> {
  const posStart = arena.posLen, idxStart = arena.idxLen;
  let vertBase = 0, sliceStart = performance.now();
  const maybeYield = async () => {
    if (performance.now() - sliceStart < PACK_SLICE_MS) return;
    await yieldSlice(); if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError'); sliceStart = performance.now();
  };
  for (let p = 0; p < parts.length; p += 1) {
    await maybeYield();
    const { mesh, placedOrigin } = parts[p];
    const ox = placedOrigin[0] - chunkOrigin[0], oy = placedOrigin[1] - chunkOrigin[1], oz = placedOrigin[2] - chunkOrigin[2];
    if (mesh.compact) {
      vertBase += decodeCompactPositionsIndicesInto(mesh.compact, mesh.compact.origin ?? ZERO_ORIGIN, [ox, oy, oz], arena, vertBase);
      continue;
    }
    const srcPos = mesh.positions, srcIdx = mesh.indices;
    const posCount = Math.floor(srcPos.length / 3) * 3, idxCount = Math.floor(srcIdx.length / 3) * 3;
    if (posCount === 0 || idxCount === 0) continue;
    if (arena.positions.length < arena.posLen + posCount) {
      const next = new Float32Array(Math.max(arena.posLen + posCount, arena.positions.length * 2, 65536));
      if (arena.posLen > 0) next.set(arena.positions.subarray(0, arena.posLen)); arena.positions = next;
    }
    if (arena.indices.length < arena.idxLen + idxCount) {
      const next = new Uint32Array(Math.max(arena.idxLen + idxCount, arena.indices.length * 2, 65536));
      if (arena.idxLen > 0) next.set(arena.indices.subarray(0, arena.idxLen)); arena.indices = next;
    }
    const pOff = arena.posLen, iOff = arena.idxLen, hasOrigin = ox !== 0 || oy !== 0 || oz !== 0;
    for (let s = 0; s < posCount; s += SLICE_COPY_STRIDE) {
      if (s > 0) await maybeYield();
      const end = Math.min(posCount, s + SLICE_COPY_STRIDE);
      if (!hasOrigin) arena.positions.set(srcPos.subarray(s, end), pOff + s);
      else for (let i = s; i < end; i += 3) {
        arena.positions[pOff + i] = srcPos[i] + ox; arena.positions[pOff + i + 1] = srcPos[i + 1] + oy; arena.positions[pOff + i + 2] = srcPos[i + 2] + oz;
      }
    }
    for (let s = 0; s < idxCount; s += SLICE_COPY_STRIDE) {
      if (s > 0) await maybeYield();
      const end = Math.min(idxCount, s + SLICE_COPY_STRIDE);
      if (vertBase === 0) arena.indices.set(srcIdx.subarray(s, end), iOff + s);
      else for (let i = s; i < end; i += 1) arena.indices[iOff + i] = srcIdx[i] + vertBase;
    }
    arena.posLen += posCount; arena.idxLen += idxCount; vertBase += posCount / 3;
  }
  return { posStart, posLen: arena.posLen - posStart, idxStart, idxLen: arena.idxLen - idxStart };
}

async function copyTypedSliced<T extends Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>>(
  dst: T, src: Float32Array | Uint32Array, len: number, signal?: AbortSignal,
): Promise<void> {
  if (len <= SLICE_COPY_STRIDE) { if (len > 0) dst.set(src.subarray(0, len)); return; }
  let sliceStart = performance.now();
  for (let s = 0; s < len; s += SLICE_COPY_STRIDE) {
    if (s > 0 && performance.now() - sliceStart >= PACK_SLICE_MS) {
      await yieldSlice(); if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError'); sliceStart = performance.now();
    }
    dst.set(src.subarray(s, Math.min(len, s + SLICE_COPY_STRIDE)), s);
  }
}

/** Time-sliced chunk packer with f64 chunk-local rebase (>1 km), per-part compact yield, strided flat copy, and ping-pong reuse. */
export async function packChunkBuffers(
  catalog: ClashCatalog, chunk: ChunkSpec, arena: CompactDecodeArena, signal?: AbortSignal, bufferPools?: ChunkBufferPools,
) {
  if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
  const localMap = new Map<number, number>(), globalElems: number[] = [];
  const pairCount = chunk.pairsA.length;
  const pairA = new Uint32Array(pairCount), pairB = new Uint32Array(pairCount), origPairIdx = new Uint32Array(pairCount);
  const intern = (g: number): number => {
    let idx = localMap.get(g);
    if (idx === undefined) { idx = globalElems.length; localMap.set(g, idx); globalElems.push(g); }
    return idx;
  };
  for (let k = 0; k < pairCount; k += 1) { pairA[k] = intern(chunk.pairsA[k]); pairB[k] = intern(chunk.pairsB[k]); origPairIdx[k] = chunk.origIdxs[k]; }

  const m = globalElems.length, elemSlots = new Uint32Array(m);
  const chunkOrigin = pickChunkOrigin(catalog, globalElems);
  const hasChunkOrigin = chunkOrigin[0] !== 0 || chunkOrigin[1] !== 0 || chunkOrigin[2] !== 0;
  let flatCount = 0;
  for (let i = 0; i < m; i += 1) if (catalog.kind[globalElems[i]] === 0) flatCount += 1;
  const flatPosRanges = new Uint32Array(flatCount * 2), flatIdxRanges = new Uint32Array(flatCount * 2);
  const instList: number[] = [];
  arena.posLen = 0; arena.idxLen = 0;
  let flatSlot = 0, sliceStart = performance.now();

  for (let i = 0; i < m; i += 1) {
    if (performance.now() - sliceStart >= PACK_SLICE_MS) {
      await yieldSlice(); if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError'); sliceStart = performance.now();
    }
    const g = globalElems[i];
    if (catalog.kind[g] === 0) {
      elemSlots[i] = flatSlot;
      const parts = catalog.flatParts[g];
      if (parts) {
        const span = hasChunkOrigin || chunk.oversized || catalog.approxTris[g] >= LARGE_FLAT_TRIS
          ? await appendFlatElementToArenaSliced(parts, arena, chunkOrigin, signal)
          : appendFlatElementToArena(parts, arena);
        flatPosRanges[flatSlot * 2] = span.posStart; flatPosRanges[flatSlot * 2 + 1] = span.posLen;
        flatIdxRanges[flatSlot * 2] = span.idxStart; flatIdxRanges[flatSlot * 2 + 1] = span.idxLen;
      } else {
        flatPosRanges[flatSlot * 2] = arena.posLen; flatPosRanges[flatSlot * 2 + 1] = 0;
        flatIdxRanges[flatSlot * 2] = arena.idxLen; flatIdxRanges[flatSlot * 2 + 1] = 0;
      }
      flatSlot += 1;
    } else {
      elemSlots[i] = (INST_BIT | instList.length) >>> 0; instList.push(g);
    }
  }

  const flatPositions = bufferPools && arena.posLen > 0
    ? new Float32Array(bufferPools.pos.acquire(arena.posLen * 4), 0, arena.posLen) : new Float32Array(arena.posLen);
  const flatIndices = bufferPools && arena.idxLen > 0
    ? new Uint32Array(bufferPools.idx.acquire(arena.idxLen * 4), 0, arena.idxLen) : new Uint32Array(arena.idxLen);
  try {
    await copyTypedSliced(flatPositions, arena.positions, arena.posLen, signal);
    await copyTypedSliced(flatIndices, arena.indices, arena.idxLen, signal);
  } catch (err) {
    if (bufferPools) { bufferPools.pos.release(flatPositions.buffer); bufferPools.idx.release(flatIndices.buffer); }
    throw err;
  }

  const instProtoIds = new Uint32Array(instList.length);
  const instMat3 = new Float32Array(instList.length * 9), instOrigins = new Float64Array(instList.length * 3);
  for (let s = 0; s < instList.length; s += 1) {
    const slot = catalog.instSlotOfElem[instList[s]];
    instProtoIds[s] = catalog.instProtoIds[slot];
    const mSrc = slot * 9, mDst = s * 9, oSrc = slot * 3, oDst = s * 3;
    for (let k = 0; k < 9; k += 1) instMat3[mDst + k] = catalog.instMat3[mSrc + k];
    instOrigins[oDst] = catalog.instOrigins[oSrc] - chunkOrigin[0];
    instOrigins[oDst + 1] = catalog.instOrigins[oSrc + 1] - chunkOrigin[1];
    instOrigins[oDst + 2] = catalog.instOrigins[oSrc + 2] - chunkOrigin[2];
  }
  return { flatPositions, flatPosRanges, flatIndices, flatIdxRanges, instProtoIds, instMat3, instOrigins, elemSlots, pairA, pairB, origPairIdx, chunkOrigin };
}
