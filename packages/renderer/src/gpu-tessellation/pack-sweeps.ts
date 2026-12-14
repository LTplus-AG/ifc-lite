/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Compact binary packers for `IfcSweptDiskSolid`, `IfcRevolvedAreaSolid`, and `IfcSurfaceCurveSweptAreaSolid`. */

import {
  MAX_U32, ensureRingWinding2d, f32Finite, f32Pos, hasNonDegenerateRingArea2d,
  isF32AffineInvertible, isHoleStrictlyInsideOuter2d, ringBounds2d, sanitizeRing2d,
  transformAabb, writeAffine,
} from './pack-helpers.js';
import {
  buildSweepFrames3d, farWorldExceedsF32Tolerance, resolveStationCount3d,
} from './pack-sweep-frames.js';
import {
  MAX_SWEEP_HOLES,
  MAX_SWEEP_POLY_VERTS,
  REVOLVED_STRIDE_WORDS,
  SURFACE_SWEEP_STRIDE_WORDS,
  SWEPT_DISK_STRIDE_WORDS,
  type GpuMeshSpan,
  type PackedRevolvedBatch,
  type PackedSurfaceSweepBatch,
  type PackedSweptDiskBatch,
  type RevolvedInput,
  type SurfaceCurveSweepInput,
  type SweptDiskInput,
} from './types.js';

type V3 = [number, number, number];
// Per-thread work caps for single-thread revolved/surface-sweep shaders to prevent WebGPU TDR.
const MAX_REVOLVED_SEGMENTS = 512;
const MAX_SURFACE_SWEEP_STATIONS = 512;
const MAX_SWEEP_THREAD_QUADS = 32768;

const allF32Finite = (arr: readonly number[], count = arr.length): boolean => {
  for (let i = 0; i < count; i++) if (!f32Finite(arr[i]!)) return false;
  return true;
};

export function packSweptDisks(inputs: readonly SweptDiskInput[]): PackedSweptDiskBatch {
  type Entry = {
    input: SweptDiskInput; idx: number; n: number; seg: number; hollow: boolean;
    closed: boolean; preframed: boolean; verts: number; indices: number; work: number;
    boundsMin: [number, number, number]; boundsMax: [number, number, number];
  };
  const accepted: Entry[] = [];
  const fallbackIndices: number[] = [];
  let totalStations = 0, totalRingWork = 0, sumV = 0, sumI = 0;

  for (let i = 0; i < inputs.length; i++) {
    const inp = inputs[i]!;
    const m = inp.transform;
    const closed = Boolean(inp.closed);
    if (!m.every(f32Finite) || !isF32AffineInvertible(m)) { fallbackIndices.push(i); continue; }
    const n = resolveStationCount3d(inp.points, closed);
    if (n === null || !Number.isFinite(inp.segments) || inp.segments < 1 || !f32Pos(inp.radius)) {
      fallbackIndices.push(i); continue;
    }
    const seg = Math.max(Math.round(inp.segments), 3);
    const innerR = inp.innerRadius ?? 0;
    if (!f32Finite(innerR) || innerR < 0 || (innerR > 0 && (!f32Pos(innerR) || !(Math.fround(inp.radius - innerR) > 1e-12)))) {
      fallbackIndices.push(i); continue;
    }
    if (!allF32Finite(inp.points, n * 3)) { fallbackIndices.push(i); continue; }
    const hasPartialAxes = Boolean(inp.uAxes) !== Boolean(inp.vAxes);
    const preframed = Boolean(inp.uAxes && inp.vAxes && inp.uAxes.length >= n * 3 && inp.vAxes.length >= n * 3);
    if (hasPartialAxes || ((inp.uAxes || inp.vAxes) && !preframed)) { fallbackIndices.push(i); continue; }
    if (preframed && (!allF32Finite(inp.uAxes!, n * 3) || !allF32Finite(inp.vAxes!, n * 3))) {
      fallbackIndices.push(i); continue;
    }

    const hollow = f32Pos(innerR);
    const walls = hollow ? 2 : 1;
    const strips = closed ? n : n - 1;
    const work = walls * n * seg;
    const verts = work + (!closed && !hollow ? 2 : 0);
    const capTris = closed ? 0 : (hollow ? 4 * seg : 2 * seg);
    const indices = (walls * strips * seg * 2 + capTris) * 3;
    if (totalStations + n > MAX_U32 || totalRingWork + work > MAX_U32 || sumV + verts > MAX_U32 || sumI + indices > MAX_U32) {
      fallbackIndices.push(i); continue;
    }

    let mnX = Infinity, mnY = Infinity, mnZ = Infinity, mxX = -Infinity, mxY = -Infinity, mxZ = -Infinity;
    let maxAxisReach = 1.5;
    for (let j = 0; j < n; j++) {
      const px = inp.points[j * 3]!, py = inp.points[j * 3 + 1]!, pz = inp.points[j * 3 + 2]!;
      if (px < mnX) mnX = px; if (px > mxX) mxX = px;
      if (py < mnY) mnY = py; if (py > mxY) mxY = py;
      if (pz < mnZ) mnZ = pz; if (pz > mxZ) mxZ = pz;
      if (preframed) {
        const uLen = Math.hypot(inp.uAxes![j * 3]!, inp.uAxes![j * 3 + 1]!, inp.uAxes![j * 3 + 2]!);
        const vLen = Math.hypot(inp.vAxes![j * 3]!, inp.vAxes![j * 3 + 1]!, inp.vAxes![j * 3 + 2]!);
        if (uLen + vLen > maxAxisReach) maxAxisReach = uLen + vLen;
      }
    }
    const rPad = inp.radius * maxAxisReach;
    const [bMin, bMax] = transformAabb(m, mnX - rPad, mnY - rPad, mnZ - rPad, mxX + rPad, mxY + rPad, mxZ + rPad);
    if (!bMin.every(f32Finite) || !bMax.every(f32Finite) || farWorldExceedsF32Tolerance(bMin, bMax)) {
      fallbackIndices.push(i); continue;
    }

    totalStations += n; totalRingWork += work; sumV += verts; sumI += indices;
    accepted.push({ input: inp, idx: i, n, seg, hollow, closed, preframed, verts, indices, work, boundsMin: bMin, boundsMax: bMax });
  }

  const descriptors = new ArrayBuffer(accepted.length * SWEPT_DISK_STRIDE_WORDS * 4);
  const u = new Uint32Array(descriptors), f = new Float32Array(descriptors);
  const stations = new Float32Array(Math.max(totalStations, 1) * 12);
  const spans: GpuMeshSpan[] = [];

  let stCur = 0, workCur = 0, totalVertices = 0, totalIndices = 0;
  for (let k = 0; k < accepted.length; k++) {
    const { input, idx, n, seg, hollow, closed, preframed, verts, indices, work, boundsMin, boundsMax } = accepted[k]!;
    const stOff = stCur;
    for (let j = 0; j < n; j++) {
      const so = stCur * 12;
      stations[so + 0] = input.points[j * 3]!; stations[so + 1] = input.points[j * 3 + 1]!; stations[so + 2] = input.points[j * 3 + 2]!; stations[so + 3] = 0;
      if (preframed) {
        stations[so + 4] = input.uAxes![j * 3]!; stations[so + 5] = input.uAxes![j * 3 + 1]!; stations[so + 6] = input.uAxes![j * 3 + 2]!; stations[so + 7] = 0;
        stations[so + 8] = input.vAxes![j * 3]!; stations[so + 9] = input.vAxes![j * 3 + 1]!; stations[so + 10] = input.vAxes![j * 3 + 2]!; stations[so + 11] = 0;
      }
      stCur++;
    }
    const o = k * SWEPT_DISK_STRIDE_WORDS;
    u[o + 0] = input.entityId >>> 0; u[o + 1] = stOff; u[o + 2] = n; u[o + 3] = seg;
    u[o + 4] = totalVertices; u[o + 5] = totalIndices;
    f[o + 6] = input.radius; f[o + 7] = hollow ? (input.innerRadius ?? 0) : 0;
    u[o + 8] = (closed ? 1 : 0) | (preframed ? 2 : 0) | (hollow ? 4 : 0);
    u[o + 9] = workCur; u[o + 10] = work; u[o + 11] = 0;
    writeAffine(f, o + 12, input.transform);
    spans.push({ entityId: input.entityId, inputIndex: idx, vertexOffset: totalVertices, vertexCount: verts, indexOffset: totalIndices, indexCount: indices, boundsMin, boundsMax });
    workCur += work; totalVertices += verts; totalIndices += indices;
  }

  return { descriptors, stations, count: accepted.length, totalStations, totalRingWork, totalVertices, totalIndices, spans, fallbackIndices };
}

export function packRevolvedSolids(inputs: readonly RevolvedInput[]): PackedRevolvedBatch {
  type Entry = {
    input: RevolvedInput; idx: number; outer: number[]; outerCount: number; holes: number[][];
    segs: number; verts: number; indices: number; axisDir: V3;
    boundsMin: [number, number, number]; boundsMax: [number, number, number];
  };
  const accepted: Entry[] = [];
  const fallbackIndices: number[] = [];
  let totalPtsAll = 0, totalHolesAll = 0, sumV = 0, sumI = 0;

  for (let i = 0; i < inputs.length; i++) {
    const inp = inputs[i]!;
    const m = inp.transform;
    if (!m.every(f32Finite) || !isF32AffineInvertible(m) || !inp.axisLocation.every(f32Finite) || !inp.axisDirection.every(f32Finite)) {
      fallbackIndices.push(i); continue;
    }
    const dirLen = Math.hypot(inp.axisDirection[0], inp.axisDirection[1], inp.axisDirection[2]);
    if (!(dirLen > 1e-12) || !f32Finite(inp.angle) || (!inp.fullCircle && !(Math.abs(Math.fround(inp.angle)) > 1e-9))) {
      fallbackIndices.push(i); continue;
    }
    const axisDir: V3 = [inp.axisDirection[0] / dirLen, inp.axisDirection[1] / dirLen, inp.axisDirection[2] / dirLen];
    // Matches `revolved_plan.rs`: axis must lie in the profile XY plane.
    if (Math.abs(axisDir[2]) > 1e-6) { fallbackIndices.push(i); continue; }
    if (!Number.isFinite(inp.segments) || inp.segments < 1) { fallbackIndices.push(i); continue; }
    const segs = Math.max(Math.round(inp.segments), 3);
    if (segs > MAX_REVOLVED_SEGMENTS) { fallbackIndices.push(i); continue; }
    const outer = ensureRingWinding2d(sanitizeRing2d(inp.outer), true);
    const outerCount = outer.length / 2;
    if (outerCount < 3 || outerCount > MAX_SWEEP_POLY_VERTS || !hasNonDegenerateRingArea2d(outer)) {
      fallbackIndices.push(i); continue;
    }
    const outerBounds = ringBounds2d(outer);
    const holes: number[][] = [];
    let totalPts = outerCount;
    let holeInvalid = false;
    for (const rawH of inp.holes ?? []) {
      if (rawH.length === 0) continue;
      const cleaned = sanitizeRing2d(rawH);
      const hc = cleaned.length / 2;
      const nextHoles = holes.length + 1;
      const nextPts = totalPts + hc;
      const nextBridged = nextPts + (inp.fullCircle ? 0 : 2 * nextHoles);
      if (
        hc < 3
        || nextHoles > MAX_SWEEP_HOLES
        || nextBridged > MAX_SWEEP_POLY_VERTS
        || segs * nextPts > MAX_SWEEP_THREAD_QUADS
        || !hasNonDegenerateRingArea2d(cleaned)
        || !isHoleStrictlyInsideOuter2d(cleaned, outer, outerBounds)
      ) {
        holeInvalid = true; break;
      }
      totalPts = nextPts;
      holes.push(ensureRingWinding2d(cleaned, false));
    }
    if (holeInvalid || segs * totalPts > MAX_SWEEP_THREAD_QUADS) {
      fallbackIndices.push(i); continue;
    }
    const bridgedCapVerts = totalPts + (inp.fullCircle ? 0 : 2 * holes.length);
    const tris = segs * totalPts * 2 + (inp.fullCircle ? 0 : 2 * (bridgedCapVerts - 2));
    const verts = tris * 3, indices = tris * 3;
    if (sumV + verts > MAX_U32 || sumI + indices > MAX_U32 || totalPtsAll + totalPts > MAX_U32 || totalHolesAll + holes.length > MAX_U32) {
      fallbackIndices.push(i); continue;
    }

    let maxR = 0;
    let minSide = 0, maxSide = 0;
    const [ax, ay, az] = inp.axisLocation;
    for (let j = 0; j < outerCount; j++) {
      const dx = outer[j * 2]! - ax, dy = outer[j * 2 + 1]! - ay;
      maxR = Math.max(maxR, Math.hypot(dx, dy, az));
      const side = axisDir[0] * dy - axisDir[1] * dx;
      minSide = Math.min(minSide, side);
      maxSide = Math.max(maxSide, side);
    }
    // The shader assigns one winding to the entire profile. Across the axis
    // the orbital velocity reverses, so that winding cannot orient both sides.
    const axisTol = 8 * maxR * Number.EPSILON;
    if (minSide < -axisTol && maxSide > axisTol) { fallbackIndices.push(i); continue; }

    const [bMin, bMax] = transformAabb(m, ax - maxR, ay - maxR, az - maxR, ax + maxR, ay + maxR, az + maxR);
    if (!bMin.every(f32Finite) || !bMax.every(f32Finite) || farWorldExceedsF32Tolerance(bMin, bMax)) {
      fallbackIndices.push(i); continue;
    }

    sumV += verts; sumI += indices; totalPtsAll += totalPts; totalHolesAll += holes.length;
    accepted.push({ input: inp, idx: i, outer, outerCount, holes, segs, verts, indices, axisDir, boundsMin: bMin, boundsMax: bMax });
  }

  const descriptors = new ArrayBuffer(accepted.length * REVOLVED_STRIDE_WORDS * 4);
  const u = new Uint32Array(descriptors), f = new Float32Array(descriptors);
  const points = new Float32Array(Math.max(totalPtsAll, 1) * 2);
  const holeMeta = new Uint32Array(Math.max(totalHolesAll, 1) * 2);
  const spans: GpuMeshSpan[] = [];
  let ptCur = 0, holeCur = 0, totalVertices = 0, totalIndices = 0;

  for (let k = 0; k < accepted.length; k++) {
    const { input, idx, outer, outerCount, holes, segs, verts, indices, axisDir, boundsMin, boundsMax } = accepted[k]!;
    const ptOff = ptCur;
    for (let j = 0; j < outerCount; j++) { points[ptCur * 2] = outer[j * 2]!; points[ptCur * 2 + 1] = outer[j * 2 + 1]!; ptCur++; }
    const holeOff = holeCur;
    for (const h of holes) {
      const hc = h.length / 2;
      holeMeta[holeCur * 2] = ptCur; holeMeta[holeCur * 2 + 1] = hc; holeCur++;
      for (let j = 0; j < hc; j++) { points[ptCur * 2] = h[j * 2]!; points[ptCur * 2 + 1] = h[j * 2 + 1]!; ptCur++; }
    }
    const o = k * REVOLVED_STRIDE_WORDS;
    u[o + 0] = input.entityId >>> 0; u[o + 1] = ptOff; u[o + 2] = outerCount;
    u[o + 3] = holeOff; u[o + 4] = holes.length; u[o + 5] = segs;
    u[o + 6] = input.fullCircle ? 1 : 0; u[o + 7] = totalVertices; u[o + 8] = totalIndices;
    u[o + 9] = verts; u[o + 10] = indices; f[o + 11] = input.angle;
    f[o + 12] = input.axisLocation[0]; f[o + 13] = input.axisLocation[1]; f[o + 14] = input.axisLocation[2]; f[o + 15] = 0;
    f[o + 16] = axisDir[0]; f[o + 17] = axisDir[1]; f[o + 18] = axisDir[2]; f[o + 19] = 0;
    writeAffine(f, o + 20, input.transform);
    spans.push({ entityId: input.entityId, inputIndex: idx, vertexOffset: totalVertices, vertexCount: verts, indexOffset: totalIndices, indexCount: indices, boundsMin, boundsMax });
    totalVertices += verts; totalIndices += indices;
  }

  return { descriptors, points, holeMeta, count: accepted.length, totalVertices, totalIndices, spans, fallbackIndices };
}

export function packSurfaceCurveSweeps(inputs: readonly SurfaceCurveSweepInput[]): PackedSurfaceSweepBatch {
  type Entry = {
    input: SurfaceCurveSweepInput; idx: number; outer: number[]; outerCount: number; holes: number[][];
    n: number; closed: boolean; verts: number; indices: number; frames: Float32Array;
    boundsMin: [number, number, number]; boundsMax: [number, number, number];
  };
  const accepted: Entry[] = [];
  const fallbackIndices: number[] = [];
  let totalPtsAll = 0, totalHolesAll = 0, totalFrames = 0, sumV = 0, sumI = 0;

  for (let i = 0; i < inputs.length; i++) {
    const inp = inputs[i]!;
    const m = inp.transform;
    const closed = Boolean(inp.closed);
    if (!m.every(f32Finite) || !isF32AffineInvertible(m)) { fallbackIndices.push(i); continue; }
    const n = resolveStationCount3d(inp.points, closed);
    if (n === null || n > MAX_SURFACE_SWEEP_STATIONS || !allF32Finite(inp.points, n * 3)) {
      fallbackIndices.push(i); continue;
    }
    if (inp.tangents && inp.tangents.length >= n * 3 && !allF32Finite(inp.tangents, n * 3)) { fallbackIndices.push(i); continue; }
    if (inp.rollVector && !inp.rollVector.every(f32Finite)) { fallbackIndices.push(i); continue; }
    if (inp.rollNormals && inp.rollNormals.length >= n * 3 && !allF32Finite(inp.rollNormals, n * 3)) { fallbackIndices.push(i); continue; }
    const hasPartialAxes = Boolean(inp.uAxes) !== Boolean(inp.vAxes);
    const hasPreAxes = Boolean(inp.uAxes && inp.vAxes && inp.uAxes.length >= n * 3 && inp.vAxes.length >= n * 3);
    if (hasPartialAxes || ((inp.uAxes || inp.vAxes) && !hasPreAxes)) { fallbackIndices.push(i); continue; }
    if (hasPreAxes && (!allF32Finite(inp.uAxes!, n * 3) || !allF32Finite(inp.vAxes!, n * 3))) { fallbackIndices.push(i); continue; }

    const outer = ensureRingWinding2d(sanitizeRing2d(inp.outer), true);
    const outerCount = outer.length / 2;
    if (outerCount < 3 || outerCount > MAX_SWEEP_POLY_VERTS || !hasNonDegenerateRingArea2d(outer)) {
      fallbackIndices.push(i); continue;
    }
    const strips = closed ? n : n - 1;
    const outerBounds = ringBounds2d(outer);
    const holes: number[][] = [];
    let totalPts = outerCount;
    let holeInvalid = false;
    for (const rawH of inp.holes ?? []) {
      if (rawH.length === 0) continue;
      const cleaned = sanitizeRing2d(rawH);
      const hc = cleaned.length / 2;
      const nextHoles = holes.length + 1;
      const nextPts = totalPts + hc;
      const nextBridged = nextPts + (closed ? 0 : 2 * nextHoles);
      if (
        hc < 3
        || nextHoles > MAX_SWEEP_HOLES
        || nextBridged > MAX_SWEEP_POLY_VERTS
        || strips * nextPts > MAX_SWEEP_THREAD_QUADS
        || !hasNonDegenerateRingArea2d(cleaned)
        || !isHoleStrictlyInsideOuter2d(cleaned, outer, outerBounds)
      ) {
        holeInvalid = true; break;
      }
      totalPts = nextPts;
      holes.push(ensureRingWinding2d(cleaned, false));
    }
    if (holeInvalid || strips * totalPts > MAX_SWEEP_THREAD_QUADS) { fallbackIndices.push(i); continue; }
    const bridgedCapVerts = totalPts + (closed ? 0 : 2 * holes.length);
    const tris = strips * totalPts * 2 + (closed ? 0 : 2 * (bridgedCapVerts - 2));
    const verts = tris * 3, indices = tris * 3;
    if (sumV + verts > MAX_U32 || sumI + indices > MAX_U32 || totalPtsAll + totalPts > MAX_U32 || totalHolesAll + holes.length > MAX_U32 || totalFrames + n > MAX_U32) {
      fallbackIndices.push(i); continue;
    }

    let maxProfR = 0;
    for (let j = 0; j < outerCount; j++) {
      const r = Math.hypot(outer[j * 2]!, outer[j * 2 + 1]!);
      if (r > maxProfR) maxProfR = r;
    }
    const { frames3d, maxAxisReach } = buildSweepFrames3d(inp, n, closed, maxProfR);
    let mnX = Infinity, mnY = Infinity, mnZ = Infinity, mxX = -Infinity, mxY = -Infinity, mxZ = -Infinity;
    for (let j = 0; j < n; j++) {
      const px = inp.points[j * 3]!, py = inp.points[j * 3 + 1]!, pz = inp.points[j * 3 + 2]!;
      if (px < mnX) mnX = px; if (px > mxX) mxX = px;
      if (py < mnY) mnY = py; if (py > mxY) mxY = py;
      if (pz < mnZ) mnZ = pz; if (pz > mxZ) mxZ = pz;
    }
    const pad = maxProfR * maxAxisReach;
    const [bMin, bMax] = transformAabb(m, mnX - pad, mnY - pad, mnZ - pad, mxX + pad, mxY + pad, mxZ + pad);
    if (!bMin.every(f32Finite) || !bMax.every(f32Finite) || farWorldExceedsF32Tolerance(bMin, bMax)) {
      fallbackIndices.push(i); continue;
    }

    sumV += verts; sumI += indices; totalPtsAll += totalPts; totalHolesAll += holes.length; totalFrames += n;
    accepted.push({ input: inp, idx: i, outer, outerCount, holes, n, closed, verts, indices, frames: frames3d, boundsMin: bMin, boundsMax: bMax });
  }

  const descriptors = new ArrayBuffer(accepted.length * SURFACE_SWEEP_STRIDE_WORDS * 4);
  const u = new Uint32Array(descriptors), f = new Float32Array(descriptors);
  const points2d = new Float32Array(Math.max(totalPtsAll, 1) * 2);
  const holeMeta = new Uint32Array(Math.max(totalHolesAll, 1) * 2);
  const frames3d = new Float32Array(Math.max(totalFrames, 1) * 12);
  const spans: GpuMeshSpan[] = [];
  let ptCur = 0, holeCur = 0, frameCur = 0, totalVertices = 0, totalIndices = 0;

  for (let k = 0; k < accepted.length; k++) {
    const { input, idx, outer, outerCount, holes, n, closed, verts, indices, frames, boundsMin, boundsMax } = accepted[k]!;
    const ptOff = ptCur;
    for (let j = 0; j < outerCount; j++) { points2d[ptCur * 2] = outer[j * 2]!; points2d[ptCur * 2 + 1] = outer[j * 2 + 1]!; ptCur++; }
    const holeOff = holeCur;
    for (const h of holes) {
      const hc = h.length / 2;
      holeMeta[holeCur * 2] = ptCur; holeMeta[holeCur * 2 + 1] = hc; holeCur++;
      for (let j = 0; j < hc; j++) { points2d[ptCur * 2] = h[j * 2]!; points2d[ptCur * 2 + 1] = h[j * 2 + 1]!; ptCur++; }
    }
    frames3d.set(frames, frameCur * 12);
    const o = k * SURFACE_SWEEP_STRIDE_WORDS;
    u[o + 0] = input.entityId >>> 0; u[o + 1] = ptOff; u[o + 2] = outerCount;
    u[o + 3] = holeOff; u[o + 4] = holes.length; u[o + 5] = frameCur; u[o + 6] = n;
    u[o + 7] = totalVertices; u[o + 8] = totalIndices; u[o + 9] = verts; u[o + 10] = indices; u[o + 11] = closed ? 1 : 0;
    writeAffine(f, o + 16, input.transform);
    spans.push({ entityId: input.entityId, inputIndex: idx, vertexOffset: totalVertices, vertexCount: verts, indexOffset: totalIndices, indexCount: indices, boundsMin, boundsMax });
    frameCur += n; totalVertices += verts; totalIndices += indices;
  }

  return { descriptors, points2d, holeMeta, frames3d, count: accepted.length, totalVertices, totalIndices, spans, fallbackIndices };
}
