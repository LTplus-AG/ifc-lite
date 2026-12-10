/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Compact binary packers and budgets for all 14 parametric and arbitrary `IfcExtrudedAreaSolid` profiles. */

import {
  MAX_U32, ensureRingWinding2d, evalPlacedF32, f32Finite, f32Pos, hasNonDegenerateRingArea2d,
  isF32AffineInvertible, isHoleStrictlyInsideOuter2d, isPlacedBoxNonDegenerateInF32,
  rebaseAffineTranslation2d, ringBounds2d, sanitizeRing2d, transformAabb, writeAffine,
} from './pack-helpers.js';
import {
  ARBITRARY_EXTRUSION_STRIDE_WORDS,
  MAX_GPU_ARB_HOLES,
  MAX_GPU_POLY_VERTS,
  MAX_MED_ARB_VERTS,
  MAX_PARAM_POLY_VERTS,
  MAX_SMALL_ARB_VERTS,
  MAX_TINY_ARB_VERTS,
  PARAMETRIC_EXTRUSION_STRIDE_WORDS,
  ParametricProfileKind,
  type Affine3x4,
  type ArbitraryExtrusionInput,
  type GpuMeshSpan,
  type PackedArbitraryExtrusionBatch,
  type PackedParametricExtrusionBatch,
  type ParametricExtrusionInput,
} from './types.js';

export { transformAabb, writeAffine };

export function isFastAnalyticKind(kind: ParametricProfileKind): boolean {
  return kind === ParametricProfileKind.Rectangle || kind === ParametricProfileKind.Circle
    || kind === ParametricProfileKind.CircleHollow || kind === ParametricProfileKind.Ellipse
    || kind === ParametricProfileKind.Trapezium;
}

const same3 = (a: [number, number, number], b: [number, number, number]) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
const f32NonNeg = (x: number) => f32Finite(x) && Math.fround(x) >= 0;

function isPlacedExtrusionNonDegenerateInF32(
  m: Affine3x4, hx: number, hy: number, depth: number, kind: ParametricProfileKind, p: readonly number[],
): boolean {
  if (!isPlacedBoxNonDegenerateInF32(m, -hx, hx, -hy, hy, depth)) return false;
  const zMid = depth * 0.5;
  if (kind === ParametricProfileKind.CircleHollow) {
    const rOut = Math.fround(p[0] ?? 0), rIn = Math.fround(rOut - Math.fround(p[1] ?? 0));
    if (same3(evalPlacedF32(m, rOut, 0, zMid), evalPlacedF32(m, rIn, 0, zMid))) return false;
  } else if (kind === ParametricProfileKind.RectangleHollow) {
    const t = Math.fround(p[2] ?? 0);
    if (same3(evalPlacedF32(m, hx, 0, zMid), evalPlacedF32(m, Math.fround(hx - t), 0, zMid))
      || same3(evalPlacedF32(m, 0, hy, zMid), evalPlacedF32(m, 0, Math.fround(hy - t), zMid))) return false;
  } else if (kind === ParametricProfileKind.Trapezium) {
    const f0 = Math.fround(p[0] ?? 0), f1 = Math.fround(p[1] ?? 0), f3 = Math.fround(p[3] ?? 0);
    const cx = Math.fround(Math.fround(Math.min(0, f3) + Math.max(f0, Math.fround(f3 + f1))) * 0.5);
    if (same3(evalPlacedF32(m, Math.fround(-cx), -hy, zMid), evalPlacedF32(m, Math.fround(f0 - cx), -hy, zMid))
      || same3(evalPlacedF32(m, Math.fround(f3 - cx), hy, zMid), evalPlacedF32(m, Math.fround(Math.fround(f3 + f1) - cx), hy, zMid))) return false;
  }
  return true;
}

/** Exact upper-bound (vertices, indices, half-extents, resolved segment count/slot) for all 14 parametric profiles, or `null` for CPU fallback. */
export function parametricExtrusionBudget(
  kind: ParametricProfileKind, p: readonly number[],
): { verts: number; indices: number; hx: number; hy: number; segs?: number; segsSlot?: number } | null {
  const p0 = p[0] ?? 0, p1 = p[1] ?? 0, p2 = p[2] ?? 0, p3 = p[3] ?? 0;
  const p4 = p[4] ?? 0, p5 = p[5] ?? 0, p6 = p[6] ?? 0, p7 = p[7] ?? 0;
  const maxN = isFastAnalyticKind(kind) ? MAX_GPU_POLY_VERTS : MAX_PARAM_POLY_VERTS;
  const resolveCircleSegs = (raw: number): number | null =>
    !Number.isFinite(raw) || raw < 0 ? null : raw < 1 ? 36 : Math.max(Math.round(raw), 3);
  const resolveFilletSegs = (raw: number): number | null =>
    !Number.isFinite(raw) || raw < 0 ? null : raw < 0.5 ? 6 : Math.max(Math.round(raw), 1);
  const solid = (n: number, hx: number, hy: number, segs?: number, segsSlot?: number) =>
    f32Finite(hx) && f32Finite(hy) && n >= 3 && n <= maxN ? { verts: 6 * n, indices: 2 * (n - 2) * 3 + n * 6, hx, hy, segs, segsSlot } : null;
  const hollow = (n: number, hx: number, hy: number, segs?: number, segsSlot?: number) =>
    f32Finite(hx) && f32Finite(hy) && n >= 3 && n <= maxN ? { verts: 12 * n, indices: 24 * n, hx, hy, segs, segsSlot } : null;

  switch (kind) {
    case ParametricProfileKind.Rectangle:
      return f32Pos(p0) && f32Pos(p1) ? solid(4, p0 * 0.5, p1 * 0.5) : null;
    case ParametricProfileKind.RectangleHollow: {
      const s = resolveFilletSegs(p5);
      const ihx = Math.fround(Math.fround(p0 * 0.5) - Math.fround(p2));
      const ihy = Math.fround(Math.fround(p1 * 0.5) - Math.fround(p2));
      if (!f32Pos(p0) || !f32Pos(p1) || !f32Pos(p2) || !(ihx > 1e-12 && ihy > 1e-12)
        || !f32NonNeg(p3) || !f32NonNeg(p4) || s === null) return null;
      if (p4 * 2 > Math.min(p0, p1) || p3 * 2 > Math.min(p0 - 2 * p2, p1 - 2 * p2)) return null;
      return hollow(p3 > 1e-9 || p4 > 1e-9 ? 4 * (s + 1) : 4, p0 * 0.5, p1 * 0.5, s, 5);
    }
    case ParametricProfileKind.RoundedRectangle: {
      const s = resolveFilletSegs(p3);
      if (!f32Pos(p0) || !f32Pos(p1) || !f32NonNeg(p2) || s === null) return null;
      if (p2 * 2 > Math.min(p0, p1)) return null;
      return solid(p2 > 1e-9 ? 4 * (s + 1) : 4, p0 * 0.5, p1 * 0.5, s, 3);
    }
    case ParametricProfileKind.Circle: {
      const s = resolveCircleSegs(p1);
      return f32Pos(p0) && s !== null ? solid(s, p0, p0, s, 1) : null;
    }
    case ParametricProfileKind.CircleHollow: {
      const s = resolveCircleSegs(p2);
      const rOutF32 = Math.fround(p0), rInF32 = Math.fround(rOutF32 - Math.fround(p1));
      return f32Pos(p0) && f32Pos(p1) && rInF32 > 1e-12 && rInF32 < rOutF32 && s !== null ? hollow(s, p0, p0, s, 2) : null;
    }
    case ParametricProfileKind.Ellipse: {
      const s = resolveCircleSegs(p2);
      return f32Pos(p0) && f32Pos(p1) && s !== null ? solid(s, p0, p1, s, 2) : null;
    }
    case ParametricProfileKind.IShape: {
      const s = resolveFilletSegs(p5);
      if (!f32Pos(p0) || !f32Pos(p1) || !f32Pos(p2) || !f32Pos(p3) || !f32NonNeg(p4) || s === null) return null;
      const webH = Math.fround(p1 - 2 * p3), flangeShelf = Math.fround((p0 - p2) * 0.5);
      if (!(webH > 1e-12) || !(flangeShelf > 1e-12)) return null;
      // Reject overlapping fillets on shared web edge or oversized flange fillet so GPU matches Rust CPU without silent clamping.
      if (2 * p4 > p1 - 2 * p3 || p4 > (p0 - p2) * 0.5) return null;
      return solid(p4 > 1e-9 ? 12 + 4 * s : 12, p0 * 0.5, p1 * 0.5, s, 5);
    }
    case ParametricProfileKind.AsymmetricIShape: {
      if (!f32Pos(p0) || !f32Pos(p1) || !f32Pos(p2) || !f32Pos(p3) || !f32Pos(p4) || !f32Pos(p5)) return null;
      if (!(Math.fround(p0 - p2) > 1e-12) || !(Math.fround(p4 - p2) > 1e-12) || !(Math.fround(p1 - (p3 + p5)) > 1e-12)) return null;
      return solid(12, Math.max(p0, p4) * 0.5, p1 * 0.5);
    }
    case ParametricProfileKind.LShape: {
      const s = resolveFilletSegs(p5);
      if (!f32Pos(p0) || !f32Pos(p1) || !f32Pos(p2) || !f32NonNeg(p3) || !f32NonNeg(p4) || s === null) return null;
      if (!(Math.fround(p0 - p2) > 1e-12) || !(Math.fround(p1 - p2) > 1e-12)) return null;
      if (p4 > p2 || p3 + p4 > Math.min(p0 - p2, p1 - p2)) return null;
      return solid(6 + (p3 > 1e-9 ? s : 0) + (p4 > 1e-9 ? 2 * s : 0), p1 * 0.5, p0 * 0.5, s, 5);
    }
    case ParametricProfileKind.UShape: {
      const s = resolveFilletSegs(p6);
      if (!f32Pos(p0) || !f32Pos(p1) || !f32Pos(p2) || !f32Pos(p3) || !f32NonNeg(p4) || !f32NonNeg(p5) || s === null) return null;
      if (!(Math.fround(p1 - p2) > 1e-12) || !(Math.fround(p0 - 2 * p3) > 1e-12)) return null;
      if (2 * p4 > p0 - 2 * p3 || p4 + p5 > p1 - p2 || p5 > p3) return null;
      return solid(8 + (p4 > 1e-9 ? 2 * s : 0) + (p5 > 1e-9 ? 2 * s : 0), p1 * 0.5, p0 * 0.5, s, 6);
    }
    case ParametricProfileKind.TShape: {
      const s = resolveFilletSegs(p7);
      if (!f32Pos(p0) || !f32Pos(p1) || !f32Pos(p2) || !f32Pos(p3)
        || !f32NonNeg(p4) || !f32NonNeg(p5) || !f32NonNeg(p6) || s === null) return null;
      if (!(Math.fround(p1 - p2) > 1e-12) || !(Math.fround(p0 - p3) > 1e-12)) return null;
      if (2 * p6 > p2 || p6 + p4 > p0 - p3 || p4 + p5 > (p1 - p2) * 0.5 || p5 > p3) return null;
      return solid(8 + (p4 > 1e-9 ? 2 * s : 0) + (p5 > 1e-9 ? 2 * s : 0) + (p6 > 1e-9 ? 2 * s : 0), p1 * 0.5, p0 * 0.5, s, 7);
    }
    case ParametricProfileKind.CShape: {
      if (!f32Pos(p0) || !f32Pos(p1) || !f32Pos(p2) || !f32Pos(p3)) return null;
      if (!(Math.fround(p1 - 2 * p2) > 1e-12) || !(Math.fround(p0 - 2 * p2) > 1e-12)
        || !(Math.fround(p3 - p2) > 1e-12) || !(Math.fround(p0 - 2 * p3) > 1e-12)) return null;
      return solid(12, p1 * 0.5, p0 * 0.5);
    }
    case ParametricProfileKind.ZShape:
      // Rust CPU `process_z_shape` emits a distinct 12-vertex outline; route to CPU fallback to guarantee equivalence parity.
      return null;
    case ParametricProfileKind.Trapezium: {
      if (!f32Pos(p0) || !f32Pos(p1) || !f32Pos(p2) || !f32Finite(p3)) return null;
      const f0 = Math.fround(p0), f1 = Math.fround(p1), f2 = Math.fround(p2), f3 = Math.fround(p3);
      const topRight = Math.fround(f3 + f1);
      const cx = Math.fround(Math.fround(Math.min(0, f3) + Math.max(f0, topRight)) * 0.5);
      const c0x = Math.fround(-cx), c1x = Math.fround(f0 - cx);
      const c2x = Math.fround(topRight - cx), c3x = Math.fround(f3 - cx);
      const hy = Math.fround(f2 * 0.5);
      if (!Number.isFinite(topRight) || !Number.isFinite(cx)
        || !(Math.fround(c1x - c0x) > 1e-12) || !(Math.fround(c2x - c3x) > 1e-12) || !(hy > 0)) return null;
      return solid(4, Math.max(Math.abs(c0x), Math.abs(c1x), Math.abs(c2x), Math.abs(c3x)), hy);
    }
    default:
      return null;
  }
}

export function packParametricExtrusions(inputs: readonly ParametricExtrusionInput[]): PackedParametricExtrusionBatch {
  type Entry = {
    input: ParametricExtrusionInput; idx: number; verts: number; indices: number;
    hx: number; hy: number; segs?: number; segsSlot?: number;
    boundsMin: [number, number, number]; boundsMax: [number, number, number];
  };
  const fastList: Entry[] = [];
  const complexList: Entry[] = [];
  const fallbackIndices: number[] = [];
  let sumV = 0, sumI = 0;

  for (let i = 0; i < inputs.length; i++) {
    const inp = inputs[i]!;
    const m = inp.transform;
    if (!f32Pos(inp.depth) || !m.every(f32Finite) || !isF32AffineInvertible(m)) { fallbackIndices.push(i); continue; }
    const b = parametricExtrusionBudget(inp.kind, inp.params);
    if (!b || sumV + b.verts > MAX_U32 || sumI + b.indices > MAX_U32) { fallbackIndices.push(i); continue; }
    const [bMin, bMax] = transformAabb(m, -b.hx, -b.hy, 0, b.hx, b.hy, inp.depth);
    if (!bMin.every(f32Finite) || !bMax.every(f32Finite)
      || !isPlacedExtrusionNonDegenerateInF32(m, b.hx, b.hy, inp.depth, inp.kind, inp.params)) { fallbackIndices.push(i); continue; }
    sumV += b.verts; sumI += b.indices;
    const entry: Entry = { input: inp, idx: i, ...b, boundsMin: bMin, boundsMax: bMax };
    if (isFastAnalyticKind(inp.kind)) fastList.push(entry);
    else complexList.push(entry);
  }

  fastList.sort((a, b) => a.input.kind - b.input.kind);
  complexList.sort((a, b) => a.input.kind - b.input.kind);
  const fastCount = fastList.length;
  const accepted = fastList.concat(complexList);
  const descriptors = new ArrayBuffer(accepted.length * PARAMETRIC_EXTRUSION_STRIDE_WORDS * 4);
  const u = new Uint32Array(descriptors), f = new Float32Array(descriptors);
  const spans: GpuMeshSpan[] = [];
  let totalVertices = 0, totalIndices = 0;

  for (let k = 0; k < accepted.length; k++) {
    const { input, idx, verts, indices, segs, segsSlot, boundsMin, boundsMax } = accepted[k]!;
    const o = k * PARAMETRIC_EXTRUSION_STRIDE_WORDS;
    u[o] = input.kind; u[o + 1] = input.entityId >>> 0;
    u[o + 2] = totalVertices; u[o + 3] = totalIndices; u[o + 4] = verts; u[o + 5] = indices;
    f[o + 6] = input.depth; u[o + 7] = 0;
    for (let p = 0; p < 8; p++) f[o + 8 + p] = input.params[p] ?? 0;
    if (segs !== undefined && segsSlot !== undefined) f[o + 8 + segsSlot] = segs;
    writeAffine(f, o + 16, input.transform);
    spans.push({ entityId: input.entityId, inputIndex: idx, vertexOffset: totalVertices, vertexCount: verts, indexOffset: totalIndices, indexCount: indices, boundsMin, boundsMax });
    totalVertices += verts; totalIndices += indices;
  }
  return { descriptors, count: accepted.length, fastCount, totalVertices, totalIndices, spans, fallbackIndices };
}

export function packArbitraryExtrusions(inputs: readonly ArbitraryExtrusionInput[]): PackedArbitraryExtrusionBatch {
  type Entry = {
    input: ArbitraryExtrusionInput; idx: number; outer: number[]; outerCount: number; holes: number[][];
    cx: number; cy: number; rebasedTransform: Affine3x4;
    verts: number; indices: number; skipCaps: boolean;
    boundsMin: [number, number, number]; boundsMax: [number, number, number];
  };
  const tinyList: Entry[] = [], smallList: Entry[] = [], medList: Entry[] = [], generalList: Entry[] = [];
  const fallbackIndices: number[] = [];
  let totalPtsAll = 0, totalHolesAll = 0, sumV = 0, sumI = 0;

  for (let i = 0; i < inputs.length; i++) {
    const inp = inputs[i]!;
    const m = inp.transform;
    if (!f32Pos(inp.depth) || !m.every(f32Finite) || !isF32AffineInvertible(m)) { fallbackIndices.push(i); continue; }
    const outer = ensureRingWinding2d(sanitizeRing2d(inp.outer), true);
    const outerCount = outer.length / 2;
    if (outerCount < 3 || outerCount > MAX_GPU_POLY_VERTS) { fallbackIndices.push(i); continue; }
    const ob = ringBounds2d(outer);
    const cx = (ob.minX + ob.maxX) * 0.5, cy = (ob.minY + ob.maxY) * 0.5;
    if (!hasNonDegenerateRingArea2d(outer, cx, cy)) { fallbackIndices.push(i); continue; }
    const holes: number[][] = [];
    let totalPts = outerCount;
    let holeInvalid = false;
    for (const rawH of inp.holes ?? []) {
      if (rawH.length === 0) continue;
      const cleaned = sanitizeRing2d(rawH);
      const hc = cleaned.length / 2;
      if (
        hc < 3
        || holes.length + 1 > MAX_GPU_ARB_HOLES
        || totalPts + hc + 2 * (holes.length + 1) > MAX_GPU_POLY_VERTS
        || !hasNonDegenerateRingArea2d(cleaned, cx, cy)
        || !isHoleStrictlyInsideOuter2d(cleaned, outer, ob)
      ) { holeInvalid = true; break; }
      totalPts += hc;
      holes.push(ensureRingWinding2d(cleaned, false));
    }
    if (holeInvalid) { fallbackIndices.push(i); continue; }
    const bridgedPts = totalPts + 2 * holes.length;
    const skipCaps = Boolean(inp.skipCaps);
    const verts = (skipCaps ? 0 : 2 * totalPts) + 4 * totalPts;
    const indices = ((skipCaps ? 0 : 2 * (bridgedPts - 2)) + 2 * totalPts) * 3;
    if (sumV + verts > MAX_U32 || sumI + indices > MAX_U32
      || totalPtsAll + totalPts > MAX_U32 || totalHolesAll + holes.length > MAX_U32) { fallbackIndices.push(i); continue; }

    // Rebase 2D contour around bbox midpoint in f64 and fold into the affine double-single translation
    // so georeferenced/large-offset 2D contours retain full f32 precision when RTC-rebased.
    const rebasedTransform = rebaseAffineTranslation2d(m, cx, cy);
    if (!rebasedTransform.every(f32Finite)) { fallbackIndices.push(i); continue; }
    const lMinX = ob.minX - cx, lMaxX = ob.maxX - cx, lMinY = ob.minY - cy, lMaxY = ob.maxY - cy;
    const [bMin, bMax] = transformAabb(rebasedTransform, lMinX, lMinY, 0, lMaxX, lMaxY, inp.depth);
    if (!bMin.every(f32Finite) || !bMax.every(f32Finite)
      || !isPlacedBoxNonDegenerateInF32(rebasedTransform, lMinX, lMaxX, lMinY, lMaxY, inp.depth)) { fallbackIndices.push(i); continue; }
    // Guard un-rebased far-world outputs where f32 vertex buffer ULP would distort profile dimensions by >1%.
    const maxAbsOut = Math.max(Math.abs(bMin[0]), Math.abs(bMax[0]), Math.abs(bMin[1]), Math.abs(bMax[1]), Math.abs(bMin[2]), Math.abs(bMax[2]));
    const minExtent = Math.min(bMax[0] - bMin[0], bMax[1] - bMin[1], bMax[2] - bMin[2]);
    if (maxAbsOut * 1.1920928955078125e-7 > minExtent * 0.01) { fallbackIndices.push(i); continue; }

    sumV += verts; sumI += indices; totalPtsAll += totalPts; totalHolesAll += holes.length;
    const entry: Entry = { input: inp, idx: i, outer, outerCount, holes, cx, cy, rebasedTransform, verts, indices, skipCaps, boundsMin: bMin, boundsMax: bMax };
    if (holes.length === 0 && outerCount <= MAX_TINY_ARB_VERTS) tinyList.push(entry);
    else if (holes.length === 0 && outerCount <= MAX_SMALL_ARB_VERTS) smallList.push(entry);
    else if (bridgedPts <= MAX_MED_ARB_VERTS) medList.push(entry);
    else generalList.push(entry);
  }

  const tinyCount = tinyList.length;
  const smallCount = tinyCount + smallList.length;
  const medCount = smallCount + medList.length;
  const accepted = tinyList.concat(smallList, medList, generalList);
  const descriptors = new ArrayBuffer(accepted.length * ARBITRARY_EXTRUSION_STRIDE_WORDS * 4);
  const u = new Uint32Array(descriptors), f = new Float32Array(descriptors);
  const points = new Float32Array(Math.max(totalPtsAll, 1) * 2);
  const holeMeta = new Uint32Array(Math.max(totalHolesAll, 1) * 2);
  const spans: GpuMeshSpan[] = [];
  let ptCur = 0, holeCur = 0, totalVertices = 0, totalIndices = 0;

  for (let k = 0; k < accepted.length; k++) {
    const { input, idx, outer, outerCount, holes, cx, cy, rebasedTransform, verts, indices, skipCaps, boundsMin, boundsMax } = accepted[k]!;
    const ptOff = ptCur;
    for (let j = 0; j < outerCount; j++) { points[ptCur * 2] = outer[j * 2]! - cx; points[ptCur * 2 + 1] = outer[j * 2 + 1]! - cy; ptCur++; }
    const holeOff = holeCur;
    for (const h of holes) {
      const hc = h.length / 2;
      holeMeta[holeCur * 2] = ptCur; holeMeta[holeCur * 2 + 1] = hc; holeCur++;
      for (let j = 0; j < hc; j++) { points[ptCur * 2] = h[j * 2]! - cx; points[ptCur * 2 + 1] = h[j * 2 + 1]! - cy; ptCur++; }
    }
    const o = k * ARBITRARY_EXTRUSION_STRIDE_WORDS;
    u[o + 0] = input.entityId >>> 0; u[o + 1] = ptOff; u[o + 2] = outerCount;
    u[o + 3] = holeOff; u[o + 4] = holes.length;
    u[o + 5] = totalVertices; u[o + 6] = totalIndices; u[o + 7] = verts; u[o + 8] = indices;
    u[o + 9] = (skipCaps ? 1 : 0) | (input.smoothRadial ? 2 : 0);
    f[o + 10] = input.depth; f[o + 11] = 0;
    writeAffine(f, o + 12, rebasedTransform);
    spans.push({ entityId: input.entityId, inputIndex: idx, vertexOffset: totalVertices, vertexCount: verts, indexOffset: totalIndices, indexCount: indices, boundsMin, boundsMax });
    totalVertices += verts; totalIndices += indices;
  }
  return { descriptors, points, holeMeta, count: accepted.length, tinyCount, smallCount, medCount, totalVertices, totalIndices, spans, fallbackIndices };
}
