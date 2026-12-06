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
 * rounding non-exact endpoints outward by 2 f32 ULPs so span bounds conservatively
 * enclose GPU shader vertices while staying exact when endpoints are exact.
 */
export function transformAabb(
  m: Affine3x4, minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number,
): [[number, number, number], [number, number, number]] {
  const m32 = m.map(Math.fround);
  const tLoX = Math.fround(m[3] - m32[3]!), tLoY = Math.fround(m[7] - m32[7]!), tLoZ = Math.fround(m[11] - m32[11]!);
  const f32Axis = (r: number, x32: number, y32: number, z32: number, tLo: number) =>
    Math.fround(Math.fround(Math.fround(Math.fround(Math.fround(m32[r]! * x32) + Math.fround(m32[r + 1]! * y32)) + Math.fround(m32[r + 2]! * z32)) + tLo) + m32[r + 3]!);
  const pad = (v: number) => Math.max(Math.abs(v), 1e-30) * 1.1920929e-7; // 2 f32 ULPs
  let bx0 = Infinity, by0 = Infinity, bz0 = Infinity, bx1 = -Infinity, by1 = -Infinity, bz1 = -Infinity;
  for (let c = 0; c < 8; c++) {
    const x = (c & 1) ? maxX : minX, y = (c & 2) ? maxY : minY, z = (c & 4) ? maxZ : minZ;
    const x32 = Math.fround(x), y32 = Math.fround(y), z32 = Math.fround(z);
    const exactIn = x32 === x && y32 === y && z32 === z;
    const wx = m[0] * x + m[1] * y + m[2] * z + m[3], wx32 = f32Axis(0, x32, y32, z32, tLoX);
    const wy = m[4] * x + m[5] * y + m[6] * z + m[7], wy32 = f32Axis(4, x32, y32, z32, tLoY);
    const wz = m[8] * x + m[9] * y + m[10] * z + m[11], wz32 = f32Axis(8, x32, y32, z32, tLoZ);
    const xLo = exactIn && wx32 === wx ? wx : Math.min(wx, Math.fround(wx32 - pad(wx32)));
    const xHi = exactIn && wx32 === wx ? wx : Math.max(wx, Math.fround(wx32 + pad(wx32)));
    const yLo = exactIn && wy32 === wy ? wy : Math.min(wy, Math.fround(wy32 - pad(wy32)));
    const yHi = exactIn && wy32 === wy ? wy : Math.max(wy, Math.fround(wy32 + pad(wy32)));
    const zLo = exactIn && wz32 === wz ? wz : Math.min(wz, Math.fround(wz32 - pad(wz32)));
    const zHi = exactIn && wz32 === wz ? wz : Math.max(wz, Math.fround(wz32 + pad(wz32)));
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
    case ParametricProfileKind.Trapezium:
      return f32Pos(p0) && f32Pos(p1) && f32Pos(p2) && f32Finite(p3)
        ? solid(4, (Math.max(p0, p3 + p1) - Math.min(0, p3)) * 0.5, p2 * 0.5) : null;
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
    if (!f32Pos(inp.depth) || !m.every(f32Finite)) { fallbackIndices.push(i); continue; }
    const m0 = Math.fround(m[0]), m1 = Math.fround(m[1]), m2 = Math.fround(m[2]);
    const m4 = Math.fround(m[4]), m5 = Math.fround(m[5]), m6 = Math.fround(m[6]);
    const m8 = Math.fround(m[8]), m9 = Math.fround(m[9]), m10 = Math.fround(m[10]);
    const det = m0 * (m5 * m10 - m6 * m9) - m1 * (m4 * m10 - m6 * m8) + m2 * (m4 * m9 - m5 * m8);
    if (!(Math.abs(det) > 1e-24) || !f32Finite(det)) { fallbackIndices.push(i); continue; }
    const b = parametricExtrusionBudget(inp.kind, inp.params);
    if (!b) { fallbackIndices.push(i); continue; }
    const [bMin, bMax] = transformAabb(m, -b.hx, -b.hy, 0, b.hx, b.hy, inp.depth);
    if (!bMin.every(f32Finite) || !bMax.every(f32Finite)) { fallbackIndices.push(i); continue; }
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
