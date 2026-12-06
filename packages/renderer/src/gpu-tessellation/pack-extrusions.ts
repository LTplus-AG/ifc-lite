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

export function transformAabb(
  m: Affine3x4, minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number,
): [[number, number, number], [number, number, number]] {
  let bx0 = Infinity, by0 = Infinity, bz0 = Infinity, bx1 = -Infinity, by1 = -Infinity, bz1 = -Infinity;
  for (let c = 0; c < 8; c++) {
    const x = (c & 1) ? maxX : minX, y = (c & 2) ? maxY : minY, z = (c & 4) ? maxZ : minZ;
    const wx = m[0] * x + m[1] * y + m[2] * z + m[3];
    const wy = m[4] * x + m[5] * y + m[6] * z + m[7];
    const wz = m[8] * x + m[9] * y + m[10] * z + m[11];
    if (wx < bx0) bx0 = wx; if (wx > bx1) bx1 = wx;
    if (wy < by0) by0 = wy; if (wy > by1) by1 = wy;
    if (wz < bz0) bz0 = wz; if (wz > bz1) bz1 = wz;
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
      const rInF32 = Math.fround(p0) - Math.fround(p1);
      return f32Pos(p0) && f32Pos(p1) && rInF32 > 1e-12 && s !== null ? hollow(s, p0, p0, s) : null;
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
    const det = m[0] * (m[5] * m[10] - m[6] * m[9]) - m[1] * (m[4] * m[10] - m[6] * m[8]) + m[2] * (m[4] * m[9] - m[5] * m[8]);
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
