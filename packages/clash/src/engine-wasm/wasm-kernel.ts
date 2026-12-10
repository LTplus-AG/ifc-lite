/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ClashSession } from '@ifc-lite/wasm';
import type { AABB, ClashDistanceKind, ClashElement, ClashRule, ClashStatus, Mat4 } from '../types.js';
import type { ClashKernel, NarrowRecord, RuleDetection } from '../engine-ts/kernel.js';

const STATUS: ClashStatus[] = ['hard', 'clearance', 'touch'];
/** Mirrors the Rust `DistanceKind` discriminants (`Mesh = 0`, `Estimate = 1`). */
const DISTANCE_KIND: ClashDistanceKind[] = ['mesh', 'estimate'];

const U32_MAX = 0xffff_ffff;

/** Compatible session shape working against both current and legacy mock WASM bindings. */
interface BoundedClashSessionLike {
  ingest: ClashSession['ingest'];
  runRule: ClashSession['runRule'];
  free: ClashSession['free'];
  ingestF64?: (
    positions: Float32Array,
    posRanges: Uint32Array,
    indices: Uint32Array,
    idxRanges: Uint32Array,
    aabbs: Float64Array,
    objectIds?: Uint32Array,
  ) => void;
  runRuleBounded?: (
    groupA: Uint32Array,
    groupB: Uint32Array | undefined,
    mode: number,
    tolerance: number,
    clearance: number,
    reportTouch: boolean,
    maxPairs: number,
  ) => ReturnType<ClashSession['runRule']> & {
    candidatesProcessed?: number;
    candidatesDropped?: number;
  };
}

/**
 * WASM geometry kernel: packs element geometry directly into pre-sized typed
 * arrays (zero `number[]` boxing) into a Rust `ClashSession`, preserving full
 * `f64` AABBs, `sameClashObject` identity, `maxCandidatePairs`, and exact
 * `candidatesProcessed` / `candidatesDropped` accounting.
 */
export class WasmKernel implements ClashKernel {
  constructor(private readonly session: ClashSession) {}

  prepare(elements: ClashElement[]): void {
    const n = elements.length;
    // Pass 1: exact typed-array lengths (zero dynamic growth or JS float boxing).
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
    const objectIdMap = new Map<string, number>();

    let posCursor = 0;
    let idxCursor = 0;
    let nextObjId = 0;

    // Pass 2: direct typed-array writes.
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

      const objKey = `${el.model}\0${el.ref}`;
      let oid = objectIdMap.get(objKey);
      if (oid === undefined) {
        oid = nextObjId++;
        objectIdMap.set(objKey, oid);
      }
      objectIds[e] = oid;
    }

    const bounded: BoundedClashSessionLike = this.session;
    if (typeof bounded.ingestF64 === 'function') {
      bounded.ingestF64(positions, posRanges, indices, idxRanges, aabbsF64, objectIds);
    } else {
      bounded.ingest(positions, posRanges, indices, idxRanges, Float32Array.from(aabbsF64));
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
    if (signal?.aborted) {
      throw new DOMException('Clash run aborted', 'AbortError');
    }
    const mode = rule.mode === 'clearance' ? 1 : 0;
    const clearance = rule.clearance ?? 0;
    const reportTouch = rule.reportTouch ?? false;
    const groupA = Uint32Array.from(groupAIdx);
    const groupB = groupBIdx === null ? undefined : Uint32Array.from(groupBIdx);
    const maxPairsU32 =
      Number.isFinite(maxPairs) && maxPairs >= 0
        ? Math.min(U32_MAX - 1, Math.floor(maxPairs))
        : U32_MAX;

    const bounded: BoundedClashSessionLike = this.session;
    const res =
      typeof bounded.runRuleBounded === 'function'
        ? bounded.runRuleBounded(groupA, groupB, mode, tolerance, clearance, reportTouch, maxPairsU32)
        : bounded.runRule(groupA, groupB, mode, tolerance, clearance, reportTouch);

    const records: NarrowRecord[] = [];
    let candidatesProcessed = 0;
    let candidatesDropped = 0;
    try {
      const a = res.a;
      const b = res.b;
      const status = res.status;
      const distance = res.distance;
      const distanceKind = res.distanceKind;
      const depthFloor = res.depthFloor;
      const points = res.points;
      const bounds = res.bounds;
      const ext = res as typeof res & { candidatesProcessed?: number; candidatesDropped?: number };
      candidatesProcessed = ext.candidatesProcessed ?? 0;
      candidatesDropped = ext.candidatesDropped ?? 0;

      for (let k = 0; k < a.length; k += 1) {
        const bnds: AABB = {
          min: [bounds[k * 6], bounds[k * 6 + 1], bounds[k * 6 + 2]],
          max: [bounds[k * 6 + 3], bounds[k * 6 + 4], bounds[k * 6 + 5]],
        };
        records.push({
          a: a[k],
          b: b[k],
          status: STATUS[status[k]] ?? 'hard',
          distance: distance[k],
          distanceKind: DISTANCE_KIND[distanceKind[k]] ?? 'estimate',
          ...(Number.isNaN(depthFloor[k]) ? {} : { depthFloor: depthFloor[k] }),
          point: [points[k * 3], points[k * 3 + 1], points[k * 3 + 2]],
          bounds: bnds,
        });
      }
    } finally {
      res.free();
    }
    onProgress?.(candidatesProcessed, candidatesProcessed);
    return { records, candidatesProcessed, candidatesDropped };
  }

  dispose(): void {
    this.session.free();
  }
}
