/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Compact binary packers, double-single affine writer, analytical AABB, and fast-kind classifier. */

import {
  MAX_FAST_EXTRUSION_SEGMENTS,
  PARAMETRIC_EXTRUSION_STRIDE_WORDS,
  ParametricProfileKind,
  type Affine3x4,
  type GpuMeshSpan,
  type PackedParametricExtrusionBatch,
  type ParametricExtrusionInput,
} from './types.js';

/**
 * Transform local AABB using packed f32 affine coefficients + double-single `tLo`,
 * enclosing any WGSL `dot(m.r.xyz, p) + tLo + tHi` rounding or reassociation error
 * (scaled by the sum of absolute intermediate terms so cancellation is covered)
 * while staying exact when at most two terms are non-zero and every operation is exact in f32.
 */
export function transformAabb(
  m: Affine3x4, minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number,
): [[number, number, number], [number, number, number]] {
  const m32 = m.map(Math.fround);
  const tLoX = Math.fround(m[3] - m32[3]!), tLoY = Math.fround(m[7] - m32[7]!), tLoZ = Math.fround(m[11] - m32[11]!);
  // 8 * 2^-24 (~4.77e-7): forward error bound for 3-term WGSL dot (any order / FMA) + tLo + tHi.
  const ERR_SCALE = 8 * 5.960464477539063e-8;
  const axisRange = (
    r: number, x: number, y: number, z: number, x32: number, y32: number, z32: number, exactIn: boolean, tLo: number,
  ): [number, number] => {
    const a0 = m32[r]!, a1 = m32[r + 1]!, a2 = m32[r + 2]!, tHi = m32[r + 3]!;
    const w64 = m[r]! * x + m[r + 1]! * y + m[r + 2]! * z + m[r + 3]!;
    const p0 = a0 * x32, p1 = a1 * y32, p2 = a2 * z32; // exact in f64 (24+24 <= 53 bits)
    const exactSum = p0 + p1 + p2 + tLo + tHi;
    const nz = (p0 !== 0 ? 1 : 0) + (p1 !== 0 ? 1 : 0) + (p2 !== 0 ? 1 : 0) + (tLo !== 0 ? 1 : 0) + (tHi !== 0 ? 1 : 0);
    const rowExact = a0 === m[r] && a1 === m[r + 1] && a2 === m[r + 2] && tHi === m[r + 3];
    if (exactIn && rowExact && nz <= 2
      && Math.fround(p0) === p0 && Math.fround(p1) === p1 && Math.fround(p2) === p2
      && Math.fround(w64) === w64 && w64 === exactSum) {
      return [w64, w64];
    }
    const absSum = Math.abs(p0) + Math.abs(p1) + Math.abs(p2) + Math.abs(tLo) + Math.abs(tHi);
    const err = absSum * ERR_SCALE + 1e-37;
    return [Math.min(w64, exactSum - err), Math.max(w64, exactSum + err)];
  };
  let bx0 = Infinity, by0 = Infinity, bz0 = Infinity, bx1 = -Infinity, by1 = -Infinity, bz1 = -Infinity;
  for (let c = 0; c < 8; c++) {
    const x = (c & 1) ? maxX : minX, y = (c & 2) ? maxY : minY, z = (c & 4) ? maxZ : minZ;
    const x32 = Math.fround(x), y32 = Math.fround(y), z32 = Math.fround(z);
    const exactIn = x32 === x && y32 === y && z32 === z;
    const [xLo, xHi] = axisRange(0, x, y, z, x32, y32, z32, exactIn, tLoX);
    const [yLo, yHi] = axisRange(4, x, y, z, x32, y32, z32, exactIn, tLoY);
    const [zLo, zHi] = axisRange(8, x, y, z, x32, y32, z32, exactIn, tLoZ);
    if (xLo < bx0) bx0 = xLo; if (xHi > bx1) bx1 = xHi;
    if (yLo < by0) by0 = yLo; if (yHi > by1) by1 = yHi;
    if (zLo < bz0) bz0 = zLo; if (zHi > bz1) bz1 = zHi;
  }
  return [[bx0, by0, bz0], [bx1, by1, bz1]];
}

/** Write 3x4 affine matrix (12 floats) + compensated double-single residuals `(txLo, tyLo, tzLo, 0)` (16 floats). */
export function writeAffine(f: Float32Array, wordOff: number, m: Affine3x4): void {
  for (let i = 0; i < 12; i++) f[wordOff + i] = m[i]!;
  f[wordOff + 12] = m[3] - Math.fround(m[3]);
  f[wordOff + 13] = m[7] - Math.fround(m[7]);
  f[wordOff + 14] = m[11] - Math.fround(m[11]);
  f[wordOff + 15] = 0;
}

export function isFastAnalyticKind(kind: ParametricProfileKind): boolean {
  return kind === ParametricProfileKind.Rectangle || kind === ParametricProfileKind.Circle
    || kind === ParametricProfileKind.CircleHollow || kind === ParametricProfileKind.Ellipse
    || kind === ParametricProfileKind.Trapezium;
}

const f32Finite = (x: number) => Number.isFinite(x) && Number.isFinite(Math.fround(x));
const f32Pos = (x: number) => f32Finite(x) && Math.fround(x) > 1e-12;

/** Verify the packed f32 3x3 linear matrix stays finite and non-singular across WGSL `cross`/`dot` products and sums. */
function isF32AffineInvertible(m: Affine3x4): boolean {
  const m0 = Math.fround(m[0]), m1 = Math.fround(m[1]), m2 = Math.fround(m[2]);
  const m4 = Math.fround(m[4]), m5 = Math.fround(m[5]), m6 = Math.fround(m[6]);
  const m8 = Math.fround(m[8]), m9 = Math.fround(m[9]), m10 = Math.fround(m[10]);
  const cross32 = (ax: number, ay: number, az: number, bx: number, by: number, bz: number): [number, number, number] | null => {
    const p0 = Math.fround(ay * bz), p1 = Math.fround(az * by);
    const p2 = Math.fround(az * bx), p3 = Math.fround(ax * bz);
    const p4 = Math.fround(ax * by), p5 = Math.fround(ay * bx);
    const x = Math.fround(p0 - p1), y = Math.fround(p2 - p3), z = Math.fround(p4 - p5);
    return Number.isFinite(p0) && Number.isFinite(p1) && Number.isFinite(p2) && Number.isFinite(p3)
      && Number.isFinite(p4) && Number.isFinite(p5) && Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)
      ? [x, y, z] : null;
  };
  const cof0 = cross32(m1, m5, m9, m2, m6, m10);
  const cof1 = cross32(m2, m6, m10, m0, m4, m8);
  const cof2 = cross32(m0, m4, m8, m1, m5, m9);
  if (!cof0 || !cof1 || !cof2) return false;
  const d0 = Math.fround(m0 * cof0[0]), d1 = Math.fround(m4 * cof0[1]), d2 = Math.fround(m8 * cof0[2]);
  const s01 = Math.fround(d0 + d1), s12 = Math.fround(d1 + d2), s02 = Math.fround(d0 + d2);
  const det32 = Math.fround(s01 + d2);
  const det64 = m0 * (m5 * m10 - m6 * m9) - m1 * (m4 * m10 - m6 * m8) + m2 * (m4 * m9 - m5 * m8);
  return Number.isFinite(d0) && Number.isFinite(d1) && Number.isFinite(d2)
    && Number.isFinite(s01) && Number.isFinite(s12) && Number.isFinite(s02) && Number.isFinite(det32)
    && Math.abs(det32) > 1e-24 && Math.abs(det64) > 1e-24 && Math.sign(det32) === Math.sign(det64);
}

/** Verify placed f32 extrusion endpoints retain non-zero 3D volume (and hollow wall/trapezium edges) after translation rounding. */
function isPlacedExtrusionNonDegenerateInF32(
  m: Affine3x4, hx: number, hy: number, depth: number, kind: ParametricProfileKind, p: readonly number[],
): boolean {
  const m32 = m.map(Math.fround);
  const tLoX = Math.fround(m[3] - m32[3]!), tLoY = Math.fround(m[7] - m32[7]!), tLoZ = Math.fround(m[11] - m32[11]!);
  const eval32 = (x: number, y: number, z: number): [number, number, number] => {
    const x32 = Math.fround(x), y32 = Math.fround(y), z32 = Math.fround(z);
    const ax = (r: number, tLo: number) =>
      Math.fround(Math.fround(Math.fround(Math.fround(Math.fround(m32[r]! * x32) + Math.fround(m32[r + 1]! * y32)) + Math.fround(m32[r + 2]! * z32)) + tLo) + m32[r + 3]!);
    return [ax(0, tLoX), ax(4, tLoY), ax(8, tLoZ)];
  };
  const same3 = (a: [number, number, number], b: [number, number, number]) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
  const zMid = depth * 0.5;
  const pX0 = eval32(-hx, 0, zMid), pX1 = eval32(hx, 0, zMid);
  const pY0 = eval32(0, -hy, zMid), pY1 = eval32(0, hy, zMid);
  const pZ0 = eval32(0, 0, 0), pZ1 = eval32(0, 0, depth);
  const ex = [pX1[0] - pX0[0], pX1[1] - pX0[1], pX1[2] - pX0[2]] as const;
  const ey = [pY1[0] - pY0[0], pY1[1] - pY0[1], pY1[2] - pY0[2]] as const;
  const ez = [pZ1[0] - pZ0[0], pZ1[1] - pZ0[1], pZ1[2] - pZ0[2]] as const;
  const vol = ex[0] * (ey[1] * ez[2] - ey[2] * ez[1]) - ex[1] * (ey[0] * ez[2] - ey[2] * ez[0]) + ex[2] * (ey[0] * ez[1] - ey[1] * ez[0]);
  if (!(Math.abs(vol) > 0)) return false;
  if (kind === ParametricProfileKind.CircleHollow) {
    const rOut = Math.fround(p[0] ?? 0), rIn = Math.fround(rOut - Math.fround(p[1] ?? 0));
    if (same3(eval32(rOut, 0, zMid), eval32(rIn, 0, zMid))) return false;
  } else if (kind === ParametricProfileKind.Trapezium) {
    const f0 = Math.fround(p[0] ?? 0), f1 = Math.fround(p[1] ?? 0), f3 = Math.fround(p[3] ?? 0);
    const cx = Math.fround(Math.fround(Math.min(0, f3) + Math.max(f0, Math.fround(f3 + f1))) * 0.5);
    if (same3(eval32(Math.fround(-cx), -hy, zMid), eval32(Math.fround(f0 - cx), -hy, zMid))
      || same3(eval32(Math.fround(f3 - cx), hy, zMid), eval32(Math.fround(Math.fround(f3 + f1) - cx), hy, zMid))) return false;
  }
  return true;
}

/** Exact upper-bound (vertices, indices, half-extents, resolved segment count) for fast analytic kinds, or `null` for CPU fallback. */
export function parametricExtrusionBudget(
  kind: ParametricProfileKind, p: readonly number[],
): { verts: number; indices: number; hx: number; hy: number; segs?: number } | null {
  const p0 = p[0] ?? 0, p1 = p[1] ?? 0, p2 = p[2] ?? 0, p3 = p[3] ?? 0;
  const resolveSegs = (raw: number): number | null => {
    if (!Number.isFinite(raw) || raw < 0) return null;
    return raw < 1 ? 36 : Math.max(Math.round(raw), 3);
  };
  const solid = (n: number, hx: number, hy: number, segs?: number) =>
    f32Finite(hx) && f32Finite(hy) && n >= 3 && n <= MAX_FAST_EXTRUSION_SEGMENTS ? { verts: 6 * n, indices: 2 * (n - 2) * 3 + n * 6, hx, hy, segs } : null;
  const hollow = (n: number, hx: number, hy: number, segs?: number) =>
    f32Finite(hx) && f32Finite(hy) && n >= 3 && n <= MAX_FAST_EXTRUSION_SEGMENTS ? { verts: 12 * n, indices: 24 * n, hx, hy, segs } : null;

  switch (kind) {
    case ParametricProfileKind.Rectangle:
      return f32Pos(p0) && f32Pos(p1) ? solid(4, p0 * 0.5, p1 * 0.5) : null;
    case ParametricProfileKind.Circle: {
      const s = resolveSegs(p1);
      return f32Pos(p0) && s !== null ? solid(s, p0, p0, s) : null;
    }
    case ParametricProfileKind.CircleHollow: {
      const s = resolveSegs(p2);
      const rOutF32 = Math.fround(p0), rInF32 = Math.fround(rOutF32 - Math.fround(p1));
      return f32Pos(p0) && f32Pos(p1) && rInF32 > 1e-12 && rInF32 < rOutF32 && s !== null ? hollow(s, p0, p0, s) : null;
    }
    case ParametricProfileKind.Ellipse: {
      const s = resolveSegs(p2);
      return f32Pos(p0) && f32Pos(p1) && s !== null ? solid(s, p0, p1, s) : null;
    }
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
  type Entry = { input: ParametricExtrusionInput; idx: number; verts: number; indices: number; hx: number; hy: number; segs?: number; boundsMin: [number, number, number]; boundsMax: [number, number, number] };
  const accepted: Entry[] = [];
  const fallbackIndices: number[] = [];

  for (let i = 0; i < inputs.length; i++) {
    const inp = inputs[i]!;
    const m = inp.transform;
    if (!f32Pos(inp.depth) || !m.every(f32Finite) || !isF32AffineInvertible(m)) { fallbackIndices.push(i); continue; }
    const b = parametricExtrusionBudget(inp.kind, inp.params);
    if (!b) { fallbackIndices.push(i); continue; }
    const [bMin, bMax] = transformAabb(m, -b.hx, -b.hy, 0, b.hx, b.hy, inp.depth);
    if (!bMin.every(f32Finite) || !bMax.every(f32Finite)
      || !isPlacedExtrusionNonDegenerateInF32(m, b.hx, b.hy, inp.depth, inp.kind, inp.params)) { fallbackIndices.push(i); continue; }
    accepted.push({ input: inp, idx: i, ...b, boundsMin: bMin, boundsMax: bMax });
  }

  accepted.sort((a, b) => a.input.kind - b.input.kind);
  const descriptors = new ArrayBuffer(accepted.length * PARAMETRIC_EXTRUSION_STRIDE_WORDS * 4);
  const u = new Uint32Array(descriptors), f = new Float32Array(descriptors);
  const spans: GpuMeshSpan[] = [];
  let totalVertices = 0, totalIndices = 0;

  for (let k = 0; k < accepted.length; k++) {
    const { input, idx, verts, indices, segs, boundsMin, boundsMax } = accepted[k]!;
    const o = k * PARAMETRIC_EXTRUSION_STRIDE_WORDS;
    u[o] = input.kind; u[o + 1] = input.entityId >>> 0;
    u[o + 2] = totalVertices; u[o + 3] = totalIndices; u[o + 4] = verts; u[o + 5] = indices;
    f[o + 6] = input.depth; u[o + 7] = 0;
    for (let p = 0; p < 8; p++) f[o + 8 + p] = input.params[p] ?? 0;
    if (segs !== undefined) f[o + 8 + (input.kind === ParametricProfileKind.Circle ? 1 : 2)] = segs;
    writeAffine(f, o + 16, input.transform);
    spans.push({ entityId: input.entityId, inputIndex: idx, vertexOffset: totalVertices, vertexCount: verts, indexOffset: totalIndices, indexCount: indices, boundsMin, boundsMax });
    totalVertices += verts; totalIndices += indices;
  }
  return { descriptors, count: accepted.length, totalVertices, totalIndices, spans, fallbackIndices };
}
