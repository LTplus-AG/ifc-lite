/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Compact binary packers for `IfcSweptDiskSolid`, `IfcRevolvedAreaSolid`, and `IfcSurfaceCurveSweptAreaSolid`. */

import {
  MAX_U32, ensureRingWinding2d, f32Finite, f32Pos, isF32AffineInvertible,
  ringSignedArea2F32, sanitizeRing2d, transformAabb, writeAffine,
} from './pack-helpers.js';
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
const norm3 = (x: number, y: number, z: number, fx: number, fy: number, fz: number): V3 => {
  const l = Math.hypot(x, y, z);
  return l > 1e-12 ? [x / l, y / l, z / l] : [fx, fy, fz];
};
const cross3 = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot3 = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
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
    if (inp.points.length % 3 !== 0 || !m.every(f32Finite) || !isF32AffineInvertible(m)) { fallbackIndices.push(i); continue; }
    const n = inp.points.length / 3;
    if (n < 2 || !Number.isFinite(inp.segments) || inp.segments < 1 || !f32Pos(inp.radius)) { fallbackIndices.push(i); continue; }
    const seg = Math.max(Math.round(inp.segments), 3);
    const innerR = inp.innerRadius ?? 0;
    if (!f32Finite(innerR) || innerR < 0 || (innerR > 0 && !(Math.fround(inp.radius - innerR) > 1e-12))) { fallbackIndices.push(i); continue; }
    if (!allF32Finite(inp.points)) { fallbackIndices.push(i); continue; }
    const preframed = Boolean(inp.uAxes && inp.vAxes && inp.uAxes.length >= n * 3 && inp.vAxes.length >= n * 3);
    if (preframed && (!allF32Finite(inp.uAxes!, n * 3) || !allF32Finite(inp.vAxes!, n * 3))) { fallbackIndices.push(i); continue; }

    const hollow = innerR > 0;
    const closed = Boolean(inp.closed);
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
    for (let j = 0; j < n; j++) {
      const px = inp.points[j * 3]!, py = inp.points[j * 3 + 1]!, pz = inp.points[j * 3 + 2]!;
      if (px < mnX) mnX = px; if (px > mxX) mxX = px;
      if (py < mnY) mnY = py; if (py > mxY) mxY = py;
      if (pz < mnZ) mnZ = pz; if (pz > mxZ) mxZ = pz;
    }
    const rPad = inp.radius * 1.5;
    const [bMin, bMax] = transformAabb(m, mnX - rPad, mnY - rPad, mnZ - rPad, mxX + rPad, mxY + rPad, mxZ + rPad);
    if (!bMin.every(f32Finite) || !bMax.every(f32Finite)) { fallbackIndices.push(i); continue; }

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
    u[o + 8] = (closed ? 1 : 0) | (preframed ? 2 : 0);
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
    if (!Number.isFinite(inp.segments) || inp.segments < 1) { fallbackIndices.push(i); continue; }
    const segs = Math.max(Math.round(inp.segments), 3);
    const outer = ensureRingWinding2d(sanitizeRing2d(inp.outer), true);
    const outerCount = outer.length / 2;
    if (outerCount < 3 || !(Math.abs(ringSignedArea2F32(outer)) > 0)) { fallbackIndices.push(i); continue; }
    const holes: number[][] = [];
    let holeInvalid = false;
    for (const rawH of inp.holes ?? []) {
      if (rawH.length === 0) continue;
      const cleaned = sanitizeRing2d(rawH);
      if (cleaned.length < 6 || !(Math.abs(ringSignedArea2F32(cleaned)) > 0)) { holeInvalid = true; break; }
      holes.push(ensureRingWinding2d(cleaned, false));
    }
    let totalPts = outerCount;
    for (const h of holes) totalPts += h.length / 2;
    if (holeInvalid || totalPts > MAX_SWEEP_POLY_VERTS || (!inp.fullCircle && holes.length > 0) || holes.length > MAX_SWEEP_HOLES) {
      fallbackIndices.push(i); continue;
    }
    const tris = segs * totalPts * 2 + (inp.fullCircle ? 0 : 2 * (outerCount - 2));
    const verts = tris * 3, indices = tris * 3;
    if (sumV + verts > MAX_U32 || sumI + indices > MAX_U32 || totalPtsAll + totalPts > MAX_U32 || totalHolesAll + holes.length > MAX_U32) {
      fallbackIndices.push(i); continue;
    }

    let maxR = 0;
    const [ax, ay, az] = inp.axisLocation;
    for (let j = 0; j < outerCount; j++) {
      const d = Math.hypot(outer[j * 2]! - ax, outer[j * 2 + 1]! - ay, -az);
      if (d > maxR) maxR = d;
    }
    const [bMin, bMax] = transformAabb(m, ax - maxR, ay - maxR, az - maxR, ax + maxR, ay + maxR, az + maxR);
    if (!bMin.every(f32Finite) || !bMax.every(f32Finite)) { fallbackIndices.push(i); continue; }

    sumV += verts; sumI += indices; totalPtsAll += totalPts; totalHolesAll += holes.length;
    const axisDir: V3 = [inp.axisDirection[0] / dirLen, inp.axisDirection[1] / dirLen, inp.axisDirection[2] / dirLen];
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

function buildSweepFrames3d(inp: SurfaceCurveSweepInput, n: number): Float32Array {
  const out = new Float32Array(n * 12);
  const tangents: V3[] = [];
  if (inp.tangents && inp.tangents.length >= n * 3) {
    for (let i = 0; i < n; i++) tangents.push(norm3(inp.tangents[i * 3]!, inp.tangents[i * 3 + 1]!, inp.tangents[i * 3 + 2]!, 0, 0, 1));
  } else {
    for (let i = 0; i < n; i++) {
      const i0 = Math.max(0, i - 1), i1 = Math.min(n - 1, i + 1);
      tangents.push(norm3(
        inp.points[i1 * 3]! - inp.points[i0 * 3]!,
        inp.points[i1 * 3 + 1]! - inp.points[i0 * 3 + 1]!,
        inp.points[i1 * 3 + 2]! - inp.points[i0 * 3 + 2]!, 0, 0, 1,
      ));
    }
  }

  let p1s: V3[] | null = null;
  let p2s: V3[] | null = null;
  const projectRef = (getRef: (i: number) => V3) => {
    const a1: V3[] = [], a2: V3[] = [];
    for (let i = 0; i < n; i++) {
      const t = tangents[i]!, r = getRef(i), d = dot3(r, t);
      const rx = r[0] - t[0] * d, ry = r[1] - t[1] * d, rz = r[2] - t[2] * d;
      const rl = Math.hypot(rx, ry, rz);
      if (rl <= 1e-9) return false;
      const u: V3 = [rx / rl, ry / rl, rz / rl];
      const c = cross3(t, u);
      a1.push(u); a2.push(norm3(c[0], c[1], c[2], 0, 1, 0));
    }
    p1s = a1; p2s = a2;
    return true;
  };
  if (inp.rollMode === 'projected' && inp.rollVector) {
    const rv = inp.rollVector;
    projectRef(() => [rv[0], rv[1], rv[2]]);
  } else if (inp.rollMode === 'normals' && inp.rollNormals && inp.rollNormals.length >= n * 3) {
    const rn = inp.rollNormals;
    projectRef((i) => [rn[i * 3]!, rn[i * 3 + 1]!, rn[i * 3 + 2]!]);
  }

  if (!p1s || !p2s) {
    const a1: V3[] = [], a2: V3[] = [];
    let prevT = tangents[0]!;
    const ref: V3 = Math.abs(prevT[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    let curU = norm3(...cross3(prevT, ref), 1, 0, 0);
    a1.push(curU); a2.push(cross3(prevT, curU));
    for (let i = 1; i < n; i++) {
      const t = tangents[i]!;
      const ax = cross3(prevT, t);
      const axL = Math.hypot(ax[0], ax[1], ax[2]);
      if (axL > 1e-6) {
        const k: V3 = [ax[0] / axL, ax[1] / axL, ax[2] / axL];
        const cosA = Math.max(-1, Math.min(1, dot3(prevT, t)));
        const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
        const ku = cross3(k, curU), kdu = dot3(k, curU) * (1 - cosA);
        curU = [curU[0] * cosA + ku[0] * sinA + k[0] * kdu, curU[1] * cosA + ku[1] * sinA + k[1] * kdu, curU[2] * cosA + ku[2] * sinA + k[2] * kdu];
      }
      const d = dot3(curU, t);
      curU = norm3(curU[0] - t[0] * d, curU[1] - t[1] * d, curU[2] - t[2] * d, curU[0], curU[1], curU[2]);
      a1.push(curU); a2.push(cross3(t, curU));
      prevT = t;
    }
    p1s = a1; p2s = a2;
  }

  for (let i = 0; i < n; i++) {
    const o = i * 12;
    out[o + 0] = inp.points[i * 3]!; out[o + 1] = inp.points[i * 3 + 1]!; out[o + 2] = inp.points[i * 3 + 2]!; out[o + 3] = 0;
    out[o + 4] = p1s[i]![0]; out[o + 5] = p1s[i]![1]; out[o + 6] = p1s[i]![2]; out[o + 7] = 0;
    out[o + 8] = p2s[i]![0]; out[o + 9] = p2s[i]![1]; out[o + 10] = p2s[i]![2]; out[o + 11] = 0;
  }
  return out;
}

export function packSurfaceCurveSweeps(inputs: readonly SurfaceCurveSweepInput[]): PackedSurfaceSweepBatch {
  type Entry = {
    input: SurfaceCurveSweepInput; idx: number; outer: number[]; outerCount: number;
    n: number; closed: boolean; verts: number; indices: number;
    boundsMin: [number, number, number]; boundsMax: [number, number, number];
  };
  const accepted: Entry[] = [];
  const fallbackIndices: number[] = [];
  let totalPtsAll = 0, totalFrames = 0, sumV = 0, sumI = 0;

  for (let i = 0; i < inputs.length; i++) {
    const inp = inputs[i]!;
    const m = inp.transform;
    if (inp.points.length % 3 !== 0 || !m.every(f32Finite) || !isF32AffineInvertible(m) || !allF32Finite(inp.points)) {
      fallbackIndices.push(i); continue;
    }
    const n = inp.points.length / 3;
    if (n < 2) { fallbackIndices.push(i); continue; }
    if (inp.tangents && inp.tangents.length >= n * 3 && !allF32Finite(inp.tangents, n * 3)) { fallbackIndices.push(i); continue; }
    if (inp.rollVector && !inp.rollVector.every(f32Finite)) { fallbackIndices.push(i); continue; }
    if (inp.rollNormals && inp.rollNormals.length >= n * 3 && !allF32Finite(inp.rollNormals, n * 3)) { fallbackIndices.push(i); continue; }
    const hasNonEmptyHole = (inp.holes ?? []).some((h) => h.length > 0);
    if (hasNonEmptyHole) { fallbackIndices.push(i); continue; }

    const outer = ensureRingWinding2d(sanitizeRing2d(inp.outer), true);
    const outerCount = outer.length / 2;
    if (outerCount < 3 || outerCount > MAX_SWEEP_POLY_VERTS || !(Math.abs(ringSignedArea2F32(outer)) > 0)) {
      fallbackIndices.push(i); continue;
    }
    const closed = Boolean(inp.closed);
    const strips = closed ? n : n - 1;
    const tris = strips * outerCount * 2 + (closed ? 0 : 2 * (outerCount - 2));
    const verts = tris * 3, indices = tris * 3;
    if (sumV + verts > MAX_U32 || sumI + indices > MAX_U32 || totalPtsAll + outerCount > MAX_U32 || totalFrames + n > MAX_U32) {
      fallbackIndices.push(i); continue;
    }

    let maxProfR = 0;
    for (let j = 0; j < outerCount; j++) {
      const r = Math.hypot(outer[j * 2]!, outer[j * 2 + 1]!);
      if (r > maxProfR) maxProfR = r;
    }
    let mnX = Infinity, mnY = Infinity, mnZ = Infinity, mxX = -Infinity, mxY = -Infinity, mxZ = -Infinity;
    for (let j = 0; j < n; j++) {
      const px = inp.points[j * 3]!, py = inp.points[j * 3 + 1]!, pz = inp.points[j * 3 + 2]!;
      if (px < mnX) mnX = px; if (px > mxX) mxX = px;
      if (py < mnY) mnY = py; if (py > mxY) mxY = py;
      if (pz < mnZ) mnZ = pz; if (pz > mxZ) mxZ = pz;
    }
    const [bMin, bMax] = transformAabb(m, mnX - maxProfR, mnY - maxProfR, mnZ - maxProfR, mxX + maxProfR, mxY + maxProfR, mxZ + maxProfR);
    if (!bMin.every(f32Finite) || !bMax.every(f32Finite)) { fallbackIndices.push(i); continue; }

    sumV += verts; sumI += indices; totalPtsAll += outerCount; totalFrames += n;
    accepted.push({ input: inp, idx: i, outer, outerCount, n, closed, verts, indices, boundsMin: bMin, boundsMax: bMax });
  }

  const descriptors = new ArrayBuffer(accepted.length * SURFACE_SWEEP_STRIDE_WORDS * 4);
  const u = new Uint32Array(descriptors), f = new Float32Array(descriptors);
  const points2d = new Float32Array(Math.max(totalPtsAll, 1) * 2);
  const holeMeta = new Uint32Array(2);
  const frames3d = new Float32Array(Math.max(totalFrames, 1) * 12);
  const spans: GpuMeshSpan[] = [];
  let ptCur = 0, frameCur = 0, totalVertices = 0, totalIndices = 0;

  for (let k = 0; k < accepted.length; k++) {
    const { input, idx, outer, outerCount, n, closed, verts, indices, boundsMin, boundsMax } = accepted[k]!;
    const ptOff = ptCur;
    for (let j = 0; j < outerCount; j++) { points2d[ptCur * 2] = outer[j * 2]!; points2d[ptCur * 2 + 1] = outer[j * 2 + 1]!; ptCur++; }
    frames3d.set(buildSweepFrames3d(input, n), frameCur * 12);
    const o = k * SURFACE_SWEEP_STRIDE_WORDS;
    u[o + 0] = input.entityId >>> 0; u[o + 1] = ptOff; u[o + 2] = outerCount;
    u[o + 3] = 0; u[o + 4] = 0; u[o + 5] = frameCur; u[o + 6] = n;
    u[o + 7] = totalVertices; u[o + 8] = totalIndices; u[o + 9] = verts; u[o + 10] = indices; u[o + 11] = closed ? 1 : 0;
    writeAffine(f, o + 16, input.transform);
    spans.push({ entityId: input.entityId, inputIndex: idx, vertexOffset: totalVertices, vertexCount: verts, indexOffset: totalIndices, indexCount: indices, boundsMin, boundsMax });
    frameCur += n; totalVertices += verts; totalIndices += indices;
  }

  return { descriptors, points2d, holeMeta, frames3d, count: accepted.length, totalVertices, totalIndices, spans, fallbackIndices };
}
