/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ClashChunkWorker, ClashSession } from '@ifc-lite/wasm';
import type { AABB, ClashDistanceKind, ClashElement, ClashRule, ClashStatus, Mat4 } from '../types.js';
import type { ClashKernel, NarrowRecord, RuleDetection } from '../engine-ts/kernel.js';

const STATUS: ClashStatus[] = ['hard', 'clearance', 'touch'];
/** Mirrors the Rust `DistanceKind` discriminants (`Mesh = 0`, `Estimate = 1`). */
const DISTANCE_KIND: ClashDistanceKind[] = ['mesh', 'estimate'];

const U32_MAX = 0xffff_ffff;
const BROAD_PAGE_LIMIT = 32_768;

function abortError(): DOMException {
  return new DOMException('Clash run aborted', 'AbortError');
}

function normalizeMaxPairs(maxPairs: number): number {
  if (Number.isNaN(maxPairs)) return U32_MAX;
  if (maxPairs <= 0) return 0;
  if (!Number.isFinite(maxPairs) || maxPairs >= U32_MAX) return U32_MAX;
  return Math.ceil(maxPairs);
}

interface PackedElements {
  count: number;
  positions: Float32Array;
  posRanges: Uint32Array;
  indices: Uint32Array;
  idxRanges: Uint32Array;
  aabbsF64: Float64Array;
  objectIds: Uint32Array;
}

function isChunkWorker(handle: ClashSession | ClashChunkWorker): handle is ClashChunkWorker {
  return typeof (handle as ClashChunkWorker).runChunk === 'function';
}

function packElements(elements: ClashElement[]): PackedElements {
  const n = elements.length;
  let totalPos = 0;
  let totalIdx = 0;
  for (let e = 0; e < n; e += 1) {
    const el = elements[e];
    totalPos += el.transform ? Math.floor(el.positions.length / 3) * 3 : el.positions.length;
    totalIdx += el.indices.length;
  }

  const positions = new Float32Array(totalPos);
  const posRanges = new Uint32Array(n * 2);
  const indices = new Uint32Array(totalIdx);
  const idxRanges = new Uint32Array(n * 2);
  const aabbsF64 = new Float64Array(n * 6);
  const objectIds = new Uint32Array(n);
  const objectIdMap = new Map<string, Map<number | string, number>>();

  let posCursor = 0;
  let idxCursor = 0;
  let nextObjId = 0;

  for (let e = 0; e < n; e += 1) {
    const el = elements[e];
    const t: Mat4 | undefined = el.transform;
    const posOffset = posCursor;
    if (t) {
      const src = el.positions;
      for (let i = 0; i + 2 < src.length; i += 3) {
        const x = src[i];
        const y = src[i + 1];
        const z = src[i + 2];
        positions[posCursor++] = t[0] * x + t[4] * y + t[8] * z + t[12];
        positions[posCursor++] = t[1] * x + t[5] * y + t[9] * z + t[13];
        positions[posCursor++] = t[2] * x + t[6] * y + t[10] * z + t[14];
      }
    } else {
      positions.set(el.positions, posCursor);
      posCursor += el.positions.length;
    }
    posRanges[e * 2] = posOffset;
    posRanges[e * 2 + 1] = posCursor - posOffset;

    const idxOffset = idxCursor;
    indices.set(el.indices, idxCursor);
    idxCursor += el.indices.length;
    idxRanges[e * 2] = idxOffset;
    idxRanges[e * 2 + 1] = el.indices.length;

    const ab = e * 6;
    aabbsF64[ab] = el.bounds.min[0];
    aabbsF64[ab + 1] = el.bounds.min[1];
    aabbsF64[ab + 2] = el.bounds.min[2];
    aabbsF64[ab + 3] = el.bounds.max[0];
    aabbsF64[ab + 4] = el.bounds.max[1];
    aabbsF64[ab + 5] = el.bounds.max[2];

    let byRef = objectIdMap.get(el.model);
    if (!byRef) {
      byRef = new Map();
      objectIdMap.set(el.model, byRef);
    }
    let oid = byRef.get(el.ref);
    if (oid === undefined) {
      oid = nextObjId++;
      byRef.set(el.ref, oid);
    }
    objectIds[e] = oid;
  }

  return { count: n, positions, posRanges, indices, idxRanges, aabbsF64, objectIds };
}

/**
 * WASM geometry kernel: packs element geometry directly into pre-sized typed
 * arrays (zero `number[]` boxing). Drives `ClashChunkWorker` (paged `f64` broad
 * phase, `sameClashObject` filtering, `maxCandidatePairs` accounting, Belady +
 * LRU BVH eviction) when supplied, and supports uncapped runs on legacy
 * `ClashSession` handles (finite `maxCandidatePairs` throws `RangeError`).
 */
export class WasmKernel implements ClashKernel {
  private packed: PackedElements | null = null;
  private disposed = false;

  constructor(private readonly session: ClashSession | ClashChunkWorker) {}

  prepare(elements: ClashElement[]): void {
    if (this.disposed) throw new Error('WasmKernel has been disposed');
    const packed = packElements(elements);
    if (isChunkWorker(this.session)) {
      this.packed = packed;
    } else {
      this.session.ingest(
        packed.positions,
        packed.posRanges,
        packed.indices,
        packed.idxRanges,
        Float32Array.from(packed.aabbsF64),
      );
    }
  }

  async detectRule(
    _elements: ClashElement[],
    groupAIdx: number[],
    groupBIdx: number[] | null,
    rule: ClashRule,
    tolerance: number,
    maxPairs: number,
    signal?: AbortSignal,
    onProgress?: (done: number, total: number) => void,
  ): Promise<RuleDetection> {
    if (this.disposed) throw new Error('WasmKernel has been disposed');
    if (signal?.aborted) throw abortError();
    if (groupAIdx.length === 0 || (groupBIdx !== null && groupBIdx.length === 0)) {
      return { records: [], candidatesProcessed: 0, candidatesDropped: 0 };
    }

    if (isChunkWorker(this.session)) {
      return this.detectRuleChunked(
        this.session,
        groupAIdx,
        groupBIdx,
        rule,
        tolerance,
        maxPairs,
        signal,
        onProgress,
      );
    }
    return this.detectRuleLegacy(
      this.session,
      groupAIdx,
      groupBIdx,
      rule,
      tolerance,
      maxPairs,
      onProgress,
    );
  }

  private detectRuleChunked(
    worker: ClashChunkWorker, groupAIdx: number[], groupBIdx: number[] | null,
    rule: ClashRule, tolerance: number, maxPairs: number,
    signal?: AbortSignal, onProgress?: (done: number, total: number) => void,
  ): RuleDetection {
    const data = this.packed;
    if (!data || data.count === 0) return { records: [], candidatesProcessed: 0, candidatesDropped: 0 };

    const mode = rule.mode === 'clearance' ? 1 : 0;
    const clearance = rule.clearance ?? 0;
    const margin = Math.max(tolerance, mode === 1 ? clearance : 0);
    const isSelf = groupBIdx === null;
    const maxPairsU32 = normalizeMaxPairs(maxPairs);

    const aLen = groupAIdx.length;
    const bLen = groupBIdx ? groupBIdx.length : 0;
    const broadPacked = new Uint32Array(5 + data.count + aLen + bLen);
    broadPacked[0] = data.count;
    broadPacked[1] = aLen;
    broadPacked[2] = bLen;
    broadPacked[3] = isSelf ? 0 : 1;
    broadPacked[4] = maxPairsU32;
    broadPacked.set(data.objectIds, 5);
    let off = 5 + data.count;
    for (let i = 0; i < aLen; i += 1) broadPacked[off++] = groupAIdx[i];
    if (groupBIdx) for (let i = 0; i < bLen; i += 1) broadPacked[off++] = groupBIdx[i];

    const emptyF32 = new Float32Array(0);
    const emptyF64 = new Float64Array(0);
    const flags = (isSelf ? 1 : 0) | (mode === 1 ? 2 : 0) | (rule.reportTouch ? 4 : 0);
    const records: NarrowRecord[] = [];
    let candidatesProcessed = 0;
    let candidatesDropped = 0;

    worker.broadInit(data.aabbsF64, broadPacked, margin);
    try {
      for (;;) {
        if (signal?.aborted) throw abortError();
        const page = worker.broadNextPage(BROAD_PAGE_LIMIT);
        const accepted = page[1] ?? 0;
        const dropped = page[2] ?? 0;
        const done = (page[3] ?? 1) !== 0;
        candidatesDropped += dropped;
        if (accepted > 0) {
          this.runPageChunk(worker, data, page, accepted, flags, tolerance, clearance, emptyF32, emptyF64, records);
          candidatesProcessed += accepted;
        }
        if (done) break;
      }
    } finally {
      worker.broadInit(emptyF64, new Uint32Array(5), 0);
    }
    onProgress?.(candidatesProcessed, candidatesProcessed);
    return { records, candidatesProcessed, candidatesDropped };
  }

  private runPageChunk(
    worker: ClashChunkWorker, data: PackedElements, page: Uint32Array, pairCount: number,
    flags: number, tolerance: number, clearance: number,
    emptyF32: Float32Array, emptyF64: Float64Array, outRecords: NarrowRecord[],
  ): void {
    const globalToLocal = new Map<number, number>();
    const localToGlobal: number[] = [];
    let totalPos = 0;
    let totalIdx = 0;

    const intern = (g: number): number => {
      const existing = globalToLocal.get(g);
      if (existing !== undefined) return existing;
      const loc = localToGlobal.length;
      globalToLocal.set(g, loc);
      localToGlobal.push(g);
      totalPos += data.posRanges[g * 2 + 1];
      totalIdx += data.idxRanges[g * 2 + 1];
      return loc;
    };

    for (let k = 0; k < pairCount; k += 1) {
      intern(page[4 + k * 2]);
      intern(page[4 + k * 2 + 1]);
    }

    const elemCount = localToGlobal.length;
    const flatPos = new Float32Array(totalPos);
    const flatIdx = new Uint32Array(totalIdx);
    const packed = new Uint32Array(6 + elemCount * 5 + pairCount * 3);
    packed[0] = elemCount * 2;
    packed[1] = elemCount * 2;
    packed[2] = 0;
    packed[3] = elemCount;
    packed[4] = pairCount;
    packed[5] = flags;

    const posROff = 6;
    const idxROff = posROff + elemCount * 2;
    const elemSlotsOff = idxROff + elemCount * 2;
    const pairAOff = elemSlotsOff + elemCount;
    const pairBOff = pairAOff + pairCount;
    const origOff = pairBOff + pairCount;

    let posCursor = 0;
    let idxCursor = 0;
    for (let loc = 0; loc < elemCount; loc += 1) {
      const g = localToGlobal[loc];
      const pOff = data.posRanges[g * 2];
      const pLen = data.posRanges[g * 2 + 1];
      const iOff = data.idxRanges[g * 2];
      const iLen = data.idxRanges[g * 2 + 1];
      flatPos.set(data.positions.subarray(pOff, pOff + pLen), posCursor);
      flatIdx.set(data.indices.subarray(iOff, iOff + iLen), idxCursor);
      packed[posROff + loc * 2] = posCursor;
      packed[posROff + loc * 2 + 1] = pLen;
      packed[idxROff + loc * 2] = idxCursor;
      packed[idxROff + loc * 2 + 1] = iLen;
      packed[elemSlotsOff + loc] = loc;
      posCursor += pLen;
      idxCursor += iLen;
    }

    for (let k = 0; k < pairCount; k += 1) {
      packed[pairAOff + k] = globalToLocal.get(page[4 + k * 2]) ?? 0;
      packed[pairBOff + k] = globalToLocal.get(page[4 + k * 2 + 1]) ?? 0;
      packed[origOff + k] = k;
    }

    const meta = worker.runChunk(flatPos, flatIdx, packed, emptyF32, emptyF64, tolerance, clearance);
    const floats = worker.takeChunkFloats();
    const hits = meta[2] ?? 0;

    for (let h = 0; h < hits; h += 1) {
      const k = meta[3 + h * 2];
      const packedKind = meta[4 + h * 2];
      const fBase = h * 11;
      const df = floats[fBase + 1];
      const bounds: AABB = {
        min: [floats[fBase + 5], floats[fBase + 6], floats[fBase + 7]],
        max: [floats[fBase + 8], floats[fBase + 9], floats[fBase + 10]],
      };
      const rec: NarrowRecord = {
        a: page[4 + k * 2],
        b: page[4 + k * 2 + 1],
        status: STATUS[packedKind & 0xff] ?? 'hard',
        distance: floats[fBase],
        distanceKind: DISTANCE_KIND[(packedKind >> 8) & 0xff] ?? 'estimate',
        point: [floats[fBase + 2], floats[fBase + 3], floats[fBase + 4]],
        bounds,
      };
      if (Number.isFinite(df)) rec.depthFloor = df;
      outRecords.push(rec);
    }
  }

  private detectRuleLegacy(
    session: ClashSession, groupAIdx: number[], groupBIdx: number[] | null,
    rule: ClashRule, tolerance: number, maxPairs: number,
    onProgress?: (done: number, total: number) => void,
  ): RuleDetection {
    if (Number.isFinite(maxPairs) || maxPairs === -Infinity) {
      throw new RangeError('Legacy ClashSession does not support maxCandidatePairs; construct WasmKernel with ClashChunkWorker');
    }
    const mode = rule.mode === 'clearance' ? 1 : 0;
    const clearance = rule.clearance ?? 0;
    const res = session.runRule(
      new Uint32Array(groupAIdx), groupBIdx ? new Uint32Array(groupBIdx) : undefined,
      mode, tolerance, clearance, Boolean(rule.reportTouch),
    );
    let a: Uint32Array, b: Uint32Array, status: Uint8Array, distance: Float64Array;
    let distanceKind: Uint8Array, depthFloor: Float64Array, points: Float64Array, bounds: Float64Array;
    try {
      ({ a, b, status, distance, distanceKind, depthFloor, points, bounds } = res);
    } finally {
      res.free();
    }

    const total = a.length;
    const records: NarrowRecord[] = new Array(total);
    for (let i = 0; i < total; i += 1) {
      const p = i * 3;
      const bo = i * 6;
      const box: AABB = {
        min: [bounds[bo], bounds[bo + 1], bounds[bo + 2]],
        max: [bounds[bo + 3], bounds[bo + 4], bounds[bo + 5]],
      };
      const rec: NarrowRecord = {
        a: a[i],
        b: b[i],
        status: STATUS[status[i]] ?? 'hard',
        distance: distance[i],
        distanceKind: DISTANCE_KIND[distanceKind[i]] ?? 'estimate',
        point: [points[p], points[p + 1], points[p + 2]],
        bounds: box,
      };
      const df = depthFloor[i];
      if (Number.isFinite(df)) rec.depthFloor = df;
      records[i] = rec;
    }

    onProgress?.(total, total);
    return { records, candidatesProcessed: 0, candidatesDropped: 0 };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.packed = null;
    this.session.free();
  }
}
