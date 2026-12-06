/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Compact binary packers and budgets for parametric and arbitrary `IfcExtrudedAreaSolid`. */

import { ensureRingWinding2d, sanitizeRing2d, transformAabb, writeAffine } from './pack-helpers.js';
import {
  ARBITRARY_EXTRUSION_STRIDE_WORDS,
  MAX_GPU_POLY_VERTS,
  MAX_MED_ARB_VERTS,
  MAX_PARAM_POLY_VERTS,
  MAX_SMALL_ARB_VERTS,
  MAX_TINY_ARB_VERTS,
  PARAMETRIC_EXTRUSION_STRIDE_WORDS,
  ParametricProfileKind,
  type ArbitraryExtrusionInput,
  type GpuMeshSpan,
  type PackedArbitraryExtrusionBatch,
  type PackedParametricExtrusionBatch,
  type ParametricExtrusionInput,
} from './types.js';

export function isFastAnalyticKind(kind: ParametricProfileKind): boolean {
  return (
    kind === ParametricProfileKind.Rectangle ||
    kind === ParametricProfileKind.Circle ||
    kind === ParametricProfileKind.CircleHollow ||
    kind === ParametricProfileKind.Ellipse ||
    kind === ParametricProfileKind.Trapezium
  );
}

/** Exact upper-bound (vertices, indices) and local 2D half-extents for a parametric profile. */
export function parametricExtrusionBudget(
  kind: ParametricProfileKind,
  p: readonly number[],
): { verts: number; indices: number; hx: number; hy: number } | null {
  const p0 = p[0] ?? 0, p1 = p[1] ?? 0, p2 = p[2] ?? 0, p3 = p[3] ?? 0;
  const p4 = p[4] ?? 0, p5 = p[5] ?? 0, p6 = p[6] ?? 0, p7 = p[7] ?? 0;
  const maxN = isFastAnalyticKind(kind) ? MAX_GPU_POLY_VERTS : MAX_PARAM_POLY_VERTS;
  const solid = (n: number, hx: number, hy: number) =>
    n >= 3 && n <= maxN ? { verts: 6 * n, indices: 2 * (n - 2) * 3 + n * 6, hx, hy } : null;
  const hollow = (n: number, hx: number, hy: number) =>
    n >= 3 && n <= maxN ? { verts: 12 * n, indices: 24 * n, hx, hy } : null;

  switch (kind) {
    case ParametricProfileKind.Rectangle:
      return p0 > 0 && p1 > 0 ? solid(4, p0 * 0.5, p1 * 0.5) : null;
    case ParametricProfileKind.RectangleHollow: {
      if (!(p0 > 0 && p1 > 0 && p2 > 0 && p2 < p0 * 0.5 && p2 < p1 * 0.5)) return null;
      const segs = Math.max(Math.round(p5 || 6), 1);
      return hollow(p3 > 1e-9 || p4 > 1e-9 ? 4 * (segs + 1) : 4, p0 * 0.5, p1 * 0.5);
    }
    case ParametricProfileKind.RoundedRectangle: {
      if (!(p0 > 0 && p1 > 0)) return null;
      const segs = Math.max(Math.round(p3 || 6), 1);
      return solid(p2 > 1e-9 ? 4 * (segs + 1) : 4, p0 * 0.5, p1 * 0.5);
    }
    case ParametricProfileKind.Circle:
      return p0 > 0 ? solid(Math.max(Math.round(p1 || 36), 3), p0, p0) : null;
    case ParametricProfileKind.CircleHollow:
      return p0 > 0 && p1 > 0 && p1 < p0 ? hollow(Math.max(Math.round(p2 || 36), 3), p0, p0) : null;
    case ParametricProfileKind.Ellipse:
      return p0 > 0 && p1 > 0 ? solid(Math.max(Math.round(p2 || 36), 3), p0, p1) : null;
    case ParametricProfileKind.IShape: {
      if (!(p0 > 0 && p1 > 0 && p2 > 0 && p3 > 0)) return null;
      const segs = Math.max(Math.round(p5 || 6), 1);
      return solid(p4 > 1e-9 ? 12 + 4 * segs : 12, p0 * 0.5, p1 * 0.5);
    }
    case ParametricProfileKind.AsymmetricIShape:
      return p0 > 0 && p1 > 0 && p2 > 0 && p3 > 0 && p4 > 0 && p5 > 0 ? solid(12, Math.max(p0, p4) * 0.5, p1 * 0.5) : null;
    case ParametricProfileKind.LShape: {
      if (!(p0 > 0 && p1 > 0 && p2 > 0)) return null;
      const segs = Math.max(Math.round(p5 || 6), 1);
      return solid(6 + (p3 > 1e-9 ? segs : 0) + (p4 > 1e-9 ? 2 * segs : 0), p1 * 0.5, p0 * 0.5);
    }
    case ParametricProfileKind.UShape: {
      if (!(p0 > 0 && p1 > 0 && p2 > 0 && p3 > 0)) return null;
      const segs = Math.max(Math.round(p6 || 6), 1);
      return solid(8 + (p4 > 1e-9 ? 2 * segs : 0) + (p5 > 1e-9 ? 2 * segs : 0), p1 * 0.5, p0 * 0.5);
    }
    case ParametricProfileKind.TShape: {
      if (!(p0 > 0 && p1 > 0 && p2 > 0 && p3 > 0)) return null;
      const segs = Math.max(Math.round(p7 || 6), 1);
      return solid(8 + (p4 > 1e-9 ? 2 * segs : 0) + (p5 > 1e-9 ? 2 * segs : 0) + (p6 > 1e-9 ? 2 * segs : 0), p1 * 0.5, p0 * 0.5);
    }
    case ParametricProfileKind.CShape:
      return p0 > 0 && p1 > 0 && p2 > 0 ? solid(12, p1 * 0.5, p0 * 0.5) : null;
    case ParametricProfileKind.ZShape:
      return p0 > 0 && p1 > 0 && p2 > 0 && p3 > 0 ? solid(12, p2 * 0.5 + p1, p0 * 0.5) : null;
    case ParametricProfileKind.Trapezium:
      return p0 > 0 && p1 > 0 && p2 > 0 ? solid(4, (Math.max(p0, p3 + p1) - Math.min(0, p3)) * 0.5, p2 * 0.5) : null;
    default:
      return null;
  }
}

export function packParametricExtrusions(
  inputs: readonly ParametricExtrusionInput[],
): PackedParametricExtrusionBatch {
  type Entry = { input: ParametricExtrusionInput; idx: number; verts: number; indices: number; hx: number; hy: number };
  const fastList: Entry[] = [];
  const complexList: Entry[] = [];
  const fallbackIndices: number[] = [];

  for (let i = 0; i < inputs.length; i++) {
    const inp = inputs[i]!;
    if (!(inp.depth > 0 && Number.isFinite(inp.depth))) { fallbackIndices.push(i); continue; }
    const b = parametricExtrusionBudget(inp.kind, inp.params);
    if (!b) { fallbackIndices.push(i); continue; }
    const entry: Entry = { input: inp, idx: i, ...b };
    if (isFastAnalyticKind(inp.kind)) fastList.push(entry);
    else complexList.push(entry);
  }

  // Group fast items by kind (Rectangles together, Circles together) to eliminate warp divergence.
  fastList.sort((a, b) => a.input.kind - b.input.kind);
  const fastCount = fastList.length;
  const accepted = fastList.concat(complexList);
  const descriptors = new ArrayBuffer(accepted.length * PARAMETRIC_EXTRUSION_STRIDE_WORDS * 4);
  const u = new Uint32Array(descriptors);
  const f = new Float32Array(descriptors);
  const spans: GpuMeshSpan[] = [];
  let totalVertices = 0, totalIndices = 0;

  for (let k = 0; k < accepted.length; k++) {
    const { input, idx, verts, indices, hx, hy } = accepted[k]!;
    const o = k * PARAMETRIC_EXTRUSION_STRIDE_WORDS;
    u[o + 0] = input.kind; u[o + 1] = input.entityId >>> 0;
    u[o + 2] = totalVertices; u[o + 3] = totalIndices;
    u[o + 4] = verts; u[o + 5] = indices;
    f[o + 6] = input.depth; u[o + 7] = 0;
    for (let p = 0; p < 8; p++) f[o + 8 + p] = input.params[p] ?? 0;
    writeAffine(f, o + 16, input.transform);

    const [boundsMin, boundsMax] = transformAabb(input.transform, -hx, -hy, 0, hx, hy, input.depth);
    spans.push({ entityId: input.entityId, inputIndex: idx, vertexOffset: totalVertices, vertexCount: verts, indexOffset: totalIndices, indexCount: indices, boundsMin, boundsMax });
    totalVertices += verts; totalIndices += indices;
  }

  return { descriptors, count: accepted.length, fastCount, totalVertices, totalIndices, spans, fallbackIndices };
}

export function packArbitraryExtrusions(
  inputs: readonly ArbitraryExtrusionInput[],
): PackedArbitraryExtrusionBatch {
  type Entry = {
    input: ArbitraryExtrusionInput; idx: number; outer: number[]; outerCount: number; holes: number[][];
    totalPts: number; verts: number; indices: number; skipCaps: boolean;
  };
  const tinyList: Entry[] = [];
  const smallList: Entry[] = [];
  const medList: Entry[] = [];
  const generalList: Entry[] = [];
  const fallbackIndices: number[] = [];
  let totalPtsAll = 0, totalHolesAll = 0;

  for (let i = 0; i < inputs.length; i++) {
    const inp = inputs[i]!;
    if (!(inp.depth > 0 && Number.isFinite(inp.depth))) { fallbackIndices.push(i); continue; }
    const outer = ensureRingWinding2d(sanitizeRing2d(inp.outer), true);
    const outerCount = outer.length / 2;
    if (outerCount < 3) { fallbackIndices.push(i); continue; }
    const holes: number[][] = [];
    for (const rawH of inp.holes ?? []) {
      const cleaned = sanitizeRing2d(rawH);
      if (cleaned.length >= 6) holes.push(ensureRingWinding2d(cleaned, false));
    }
    if (holes.length > 32) { fallbackIndices.push(i); continue; }
    let totalPts = outerCount;
    for (const h of holes) totalPts += h.length / 2;
    const bridgedPts = totalPts + 2 * holes.length;
    if (bridgedPts > MAX_GPU_POLY_VERTS) { fallbackIndices.push(i); continue; }
    const skipCaps = Boolean(inp.skipCaps);
    const verts = (skipCaps ? 0 : 2 * totalPts) + 4 * totalPts;
    const indices = ((skipCaps ? 0 : 2 * (bridgedPts - 2)) + 2 * totalPts) * 3;
    const entry: Entry = { input: inp, idx: i, outer, outerCount, holes, totalPts, verts, indices, skipCaps };
    if (holes.length === 0 && outerCount <= MAX_TINY_ARB_VERTS) tinyList.push(entry);
    else if (holes.length === 0 && outerCount <= MAX_SMALL_ARB_VERTS) smallList.push(entry);
    else if (bridgedPts <= MAX_MED_ARB_VERTS) medList.push(entry);
    else generalList.push(entry);
    totalPtsAll += totalPts; totalHolesAll += holes.length;
  }

  const tinyCount = tinyList.length;
  const smallCount = tinyCount + smallList.length;
  const medCount = smallCount + medList.length;
  const accepted = tinyList.concat(smallList, medList, generalList);
  const descriptors = new ArrayBuffer(accepted.length * ARBITRARY_EXTRUSION_STRIDE_WORDS * 4);
  const u = new Uint32Array(descriptors);
  const f = new Float32Array(descriptors);
  const points = new Float32Array(Math.max(totalPtsAll, 1) * 2);
  const holeMeta = new Uint32Array(Math.max(totalHolesAll, 1) * 2);
  const spans: GpuMeshSpan[] = [];

  let ptCur = 0, holeCur = 0, totalVertices = 0, totalIndices = 0;
  for (let k = 0; k < accepted.length; k++) {
    const { input, idx, outer, outerCount, holes, verts, indices, skipCaps } = accepted[k]!;
    const ptOff = ptCur;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let j = 0; j < outerCount; j++) {
      const x = outer[j * 2]!, y = outer[j * 2 + 1]!;
      points[ptCur * 2] = x; points[ptCur * 2 + 1] = y; ptCur++;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
    const holeOff = holeCur;
    for (const h of holes) {
      const hc = h.length / 2;
      holeMeta[holeCur * 2] = ptCur; holeMeta[holeCur * 2 + 1] = hc; holeCur++;
      for (let j = 0; j < hc; j++) { points[ptCur * 2] = h[j * 2]!; points[ptCur * 2 + 1] = h[j * 2 + 1]!; ptCur++; }
    }
    const o = k * ARBITRARY_EXTRUSION_STRIDE_WORDS;
    u[o + 0] = input.entityId >>> 0; u[o + 1] = ptOff; u[o + 2] = outerCount;
    u[o + 3] = holeOff; u[o + 4] = holes.length;
    u[o + 5] = totalVertices; u[o + 6] = totalIndices;
    u[o + 7] = verts; u[o + 8] = indices;
    u[o + 9] = (skipCaps ? 1 : 0) | (input.smoothRadial ? 2 : 0);
    f[o + 10] = input.depth; f[o + 11] = 0;
    writeAffine(f, o + 12, input.transform);

    const [boundsMin, boundsMax] = transformAabb(input.transform, minX, minY, 0, maxX, maxY, input.depth);
    spans.push({ entityId: input.entityId, inputIndex: idx, vertexOffset: totalVertices, vertexCount: verts, indexOffset: totalIndices, indexCount: indices, boundsMin, boundsMax });
    totalVertices += verts; totalIndices += indices;
  }

  return { descriptors, points, holeMeta, count: accepted.length, tinyCount, smallCount, medCount, totalVertices, totalIndices, spans, fallbackIndices };
}
