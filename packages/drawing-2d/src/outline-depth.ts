/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Per-segment nearest surface depth sampling for 2D footprint outlines (#12702).
 *
 * Projects an element's own triangles into the drawing frame once, clips each
 * candidate triangle to a thin quantization band around an outline edge and to
 * the kept half of the section (`viewDepth >= 0`), and computes the exact 1D
 * piecewise-linear lower envelope of view depth along the edge.
 *
 * Internal module: not exported from the package index.
 */

import type { MeshData } from '@ifc-lite/geometry';
import {
  type DepthSpan,
  fillEnvelopeGaps,
  findUncoveredIntervals,
  insertIntoEnvelope,
  mergeFallbackEnvelope,
} from './outline-depth-envelope.js';

export type { DepthSpan };

export interface OutlineProjectionFrame {
  project(x: number, y: number, z: number): { x: number; y: number };
  viewDepth(x: number, y: number, z: number): number;
}

interface PolyVertex { t: number; w: number; d: number }

interface SpatialGrid {
  dim: number;
  minX: number;
  minY: number;
  invX: number;
  invY: number;
  cells: number[][];
  seen: Uint32Array;
  stamp: number;
}

const CUT_EPS = 1e-5;
const EPS_T = 1e-9;
const GRID_THRESHOLD = 64;
// Upper bound on IEEE-754 float32 ULP / |x| (2^-23 ~= 1.192e-7). Used only as
// a fallback band when Float32 contour rounding shifts an intersection edge
// slightly outside its source triangle at large coordinates.
const F32_EPS = 2 ** -23;

function clipPolygonHalfPlane(poly: PolyVertex[], evalFn: (v: PolyVertex) => number): PolyVertex[] {
  const n = poly.length;
  // Most triangles lie wholly on the kept side: nothing to clip.
  let kept = 0;
  while (kept < n && evalFn(poly[kept]) >= 0) kept++;
  if (kept === n) return poly;
  const out: PolyVertex[] = [];
  let prev = poly[n - 1];
  let prevVal = evalFn(prev);
  for (let i = 0; i < n; i++) {
    const cur = poly[i];
    const curVal = evalFn(cur);
    const prevIn = prevVal >= 0;
    const curIn = curVal >= 0;
    if (curIn !== prevIn) {
      const denom = prevVal - curVal;
      const alpha = denom !== 0 ? Math.max(0, Math.min(1, prevVal / denom)) : 0;
      out.push({
        t: prev.t + (cur.t - prev.t) * alpha,
        w: prev.w + (cur.w - prev.w) * alpha,
        d: prev.d + (cur.d - prev.d) * alpha,
      });
    }
    if (curIn) out.push(cur);
    prev = cur;
    prevVal = curVal;
  }
  return out;
}

function buildSpatialGrid(
  triBounds: Float64Array,
  triCount: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): SpatialGrid | null {
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  if (triCount <= GRID_THRESHOLD || spanX <= EPS_T || spanY <= EPS_T) return null;
  const dim = Math.min(32, Math.max(4, Math.ceil(Math.sqrt(triCount / 4))));
  const invX = dim / spanX;
  const invY = dim / spanY;
  const cells: number[][] = Array.from({ length: dim * dim }, () => []);
  for (let t = 0; t < triCount; t++) {
    const b = t * 4;
    const cx0 = Math.max(0, Math.min(dim - 1, Math.floor((triBounds[b] - minX) * invX)));
    const cy0 = Math.max(0, Math.min(dim - 1, Math.floor((triBounds[b + 1] - minY) * invY)));
    const cx1 = Math.max(0, Math.min(dim - 1, Math.floor((triBounds[b + 2] - minX) * invX)));
    const cy1 = Math.max(0, Math.min(dim - 1, Math.floor((triBounds[b + 3] - minY) * invY)));
    for (let cy = cy0; cy <= cy1; cy++) {
      const row = cy * dim;
      for (let cx = cx0; cx <= cx1; cx++) cells[row + cx].push(t);
    }
  }
  return { dim, minX, minY, invX, invY, cells, seen: new Uint32Array(triCount), stamp: 0 };
}

export class OutlineDepthIndex {
  private constructor(
    private readonly vx: Float64Array,
    private readonly vy: Float64Array,
    private readonly vd: Float64Array,
    private readonly triIdx: Uint32Array,
    private readonly triBounds: Float64Array,
    private readonly triCount: number,
    private readonly baseTol: number,
    private readonly quantizeF32: boolean,
    private readonly grid: SpatialGrid | null,
  ) {}

  static build(
    mesh: MeshData,
    frame: OutlineProjectionFrame,
    quantizeF32 = false,
  ): OutlineDepthIndex | null {
    const { positions, indices, origin } = mesh;
    const vertexCount = Math.floor(positions.length / 3);
    const rawTriCount = Math.floor(indices.length / 3);
    if (vertexCount === 0 || rawTriCount === 0) return null;

    const ox = origin ? origin[0] : 0;
    const oy = origin ? origin[1] : 0;
    const oz = origin ? origin[2] : 0;
    const vx = new Float64Array(vertexCount);
    const vy = new Float64Array(vertexCount);
    const vd = new Float64Array(vertexCount);
    for (let i = 0; i < vertexCount; i++) {
      const base = i * 3;
      const wx = positions[base] + ox;
      const wy = positions[base + 1] + oy;
      const wz = positions[base + 2] + oz;
      // Project unrounded float64 world coordinates so triangle depth planes
      // agree with the depth rasterizer at every contour position.
      const p = frame.project(wx, wy, wz);
      vx[i] = p.x;
      vy[i] = p.y;
      vd[i] = frame.viewDepth(wx, wy, wz);
    }

    const triIdx = new Uint32Array(rawTriCount * 3);
    const triBounds = new Float64Array(rawTriCount * 4);
    let kept = 0;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;

    for (let t = 0; t < rawTriCount; t++) {
      const i0 = indices[t * 3], i1 = indices[t * 3 + 1], i2 = indices[t * 3 + 2];
      if (i0 >= vertexCount || i1 >= vertexCount || i2 >= vertexCount) continue;
      const d0 = vd[i0], d1 = vd[i1], d2 = vd[i2];
      if (!Number.isFinite(d0) || !Number.isFinite(d1) || !Number.isFinite(d2)) continue;
      if (d0 < -CUT_EPS && d1 < -CUT_EPS && d2 < -CUT_EPS) continue;

      const x0 = vx[i0], y0 = vy[i0], x1 = vx[i1], y1 = vy[i1], x2 = vx[i2], y2 = vy[i2];
      if (!Number.isFinite(x0) || !Number.isFinite(y0) || !Number.isFinite(x1)
        || !Number.isFinite(y1) || !Number.isFinite(x2) || !Number.isFinite(y2)) continue;

      // Skip edge-on / sliver triangles (matching meshOutline2d & the depth
      // rasterizer) so every kept triangle defines a well-conditioned 2D depth plane.
      const area2 = Math.abs((x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0));
      if (area2 < 1e-10) continue;
      const longestSq = Math.max(
        (x1 - x0) ** 2 + (y1 - y0) ** 2,
        (x2 - x1) ** 2 + (y2 - y1) ** 2,
        (x0 - x2) ** 2 + (y0 - y2) ** 2,
      );
      if (area2 < 1e-6 * longestSq) continue;

      const bMinX = Math.min(x0, x1, x2), bMinY = Math.min(y0, y1, y2);
      const bMaxX = Math.max(x0, x1, x2), bMaxY = Math.max(y0, y1, y2);
      const ti = kept * 3;
      triIdx[ti] = i0; triIdx[ti + 1] = i1; triIdx[ti + 2] = i2;
      const bi = kept * 4;
      triBounds[bi] = bMinX; triBounds[bi + 1] = bMinY; triBounds[bi + 2] = bMaxX; triBounds[bi + 3] = bMaxY;
      kept++;

      if (bMinX < minX) minX = bMinX;
      if (bMinY < minY) minY = bMinY;
      if (bMaxX > maxX) maxX = bMaxX;
      if (bMaxY > maxY) maxY = bMaxY;
    }

    if (kept === 0) return null;
    const meshSpan = Math.max(maxX - minX, maxY - minY);
    // Bounded geometric tolerance for 2D overlay snapping; per-segment ULP
    // rounding along the edge normal is added in sampleSegment().
    const baseTol = Math.max(1e-5, Math.min(1e-3, meshSpan * 1e-5));
    const grid = buildSpatialGrid(triBounds, kept, minX, minY, maxX, maxY);
    return new OutlineDepthIndex(vx, vy, vd, triIdx, triBounds, kept, baseTol, quantizeF32, grid);
  }

  sampleSegment(sx: number, sy: number, ex: number, ey: number, fallbackDepth: number): DepthSpan[] {
    const dx = ex - sx, dy = ey - sy;
    const len = Math.hypot(dx, dy);
    if (len < 1e-7) return [{ t0: 0, t1: 1, d0: fallbackDepth, d1: fallbackDepth }];

    const ux = dx / len, uy = dy / len;
    const nx = -uy, ny = ux;
    let tol = this.baseTol;
    let env = this.collectEnvelope(sx, sy, ex, ey, ux, uy, nx, ny, len, tol);
    const alongRound = this.quantizeF32
      ? Math.abs(ux) * Math.max(Math.abs(sx), Math.abs(ex)) * F32_EPS
        + Math.abs(uy) * Math.max(Math.abs(sy), Math.abs(ey)) * F32_EPS
      : 0;
    let gapTol = Math.min(0.05, Math.max(1e-4, (2 * tol) / len));
    let endGapTol = Math.min(0.5, Math.max(gapTol, alongRound / len));
    if (this.quantizeF32) {
      const gaps = findUncoveredIntervals(env, gapTol, endGapTol);
      if (gaps.length > 0) {
        const roundTol = Math.abs(nx) * Math.max(Math.abs(sx), Math.abs(ex)) * F32_EPS
          + Math.abs(ny) * Math.max(Math.abs(sy), Math.abs(ey)) * F32_EPS;
        if (roundTol > 0) {
          tol = this.baseTol + roundTol;
          const wideEnv = this.collectEnvelope(sx, sy, ex, ey, ux, uy, nx, ny, len, tol);
          if (wideEnv.length > 0) {
            env = mergeFallbackEnvelope(env, wideEnv, gaps);
            gapTol = Math.min(0.05, Math.max(1e-4, (2 * tol) / len));
            endGapTol = Math.min(0.5, Math.max(gapTol, alongRound / len));
          }
        }
      }
    }

    if (env.length === 0) return [{ t0: 0, t1: 1, d0: fallbackDepth, d1: fallbackDepth }];
    return fillEnvelopeGaps(env, gapTol, fallbackDepth, endGapTol);
  }

  private collectEnvelope(
    sx: number, sy: number, ex: number, ey: number,
    ux: number, uy: number, nx: number, ny: number, len: number, tol: number,
  ): DepthSpan[] {
    const segMinX = Math.min(sx, ex) - tol, segMinY = Math.min(sy, ey) - tol;
    const segMaxX = Math.max(sx, ex) + tol, segMaxY = Math.max(sy, ey) + tol;

    let env: DepthSpan[] = [];
    const visit = (t: number) => {
      const bi = t * 4;
      if (this.triBounds[bi + 2] < segMinX || this.triBounds[bi] > segMaxX
        || this.triBounds[bi + 3] < segMinY || this.triBounds[bi + 1] > segMaxY) return;
      env = this.accumulateTriangle(t, sx, sy, ux, uy, nx, ny, len, tol, env);
    };

    const grid = this.grid;
    if (grid) {
      grid.stamp++;
      if (grid.stamp === 0xffffffff) { grid.seen.fill(0); grid.stamp = 1; }
      const { dim, minX, minY, invX, invY, cells, seen, stamp } = grid;
      const cx0 = Math.max(0, Math.min(dim - 1, Math.floor((segMinX - minX) * invX)));
      const cy0 = Math.max(0, Math.min(dim - 1, Math.floor((segMinY - minY) * invY)));
      const cx1 = Math.max(0, Math.min(dim - 1, Math.floor((segMaxX - minX) * invX)));
      const cy1 = Math.max(0, Math.min(dim - 1, Math.floor((segMaxY - minY) * invY)));
      for (let cy = cy0; cy <= cy1; cy++) {
        const row = cy * dim;
        for (let cx = cx0; cx <= cx1; cx++) {
          const bucket = cells[row + cx];
          for (let k = 0; k < bucket.length; k++) {
            const tri = bucket[k];
            if (seen[tri] !== stamp) {
              seen[tri] = stamp;
              visit(tri);
            }
          }
        }
      }
    } else {
      for (let t = 0; t < this.triCount; t++) visit(t);
    }
    return env;
  }

  private accumulateTriangle(
    t: number, sx: number, sy: number, ux: number, uy: number,
    nx: number, ny: number, len: number, tol: number, env: DepthSpan[],
  ): DepthSpan[] {
    const ti = t * 3;
    const i0 = this.triIdx[ti], i1 = this.triIdx[ti + 1], i2 = this.triIdx[ti + 2];
    const rx0 = this.vx[i0] - sx, ry0 = this.vy[i0] - sy;
    const rx1 = this.vx[i1] - sx, ry1 = this.vy[i1] - sy;
    const rx2 = this.vx[i2] - sx, ry2 = this.vy[i2] - sy;

    const w0 = rx0 * nx + ry0 * ny, w1 = rx1 * nx + ry1 * ny, w2 = rx2 * nx + ry2 * ny;
    if (Math.max(w0, w1, w2) < -tol || Math.min(w0, w1, w2) > tol) return env;

    const invLen = 1 / len;
    const t0 = (rx0 * ux + ry0 * uy) * invLen;
    const t1 = (rx1 * ux + ry1 * uy) * invLen;
    const t2 = (rx2 * ux + ry2 * uy) * invLen;
    if (Math.max(t0, t1, t2) < -EPS_T || Math.min(t0, t1, t2) > 1 + EPS_T) return env;

    let poly: PolyVertex[] = [
      { t: t0, w: w0, d: this.vd[i0] },
      { t: t1, w: w1, d: this.vd[i1] },
      { t: t2, w: w2, d: this.vd[i2] },
    ];
    poly = clipPolygonHalfPlane(poly, (v) => v.w + tol);
    if (poly.length < 2) return env;
    poly = clipPolygonHalfPlane(poly, (v) => tol - v.w);
    if (poly.length < 2) return env;
    poly = clipPolygonHalfPlane(poly, (v) => v.t);
    if (poly.length < 2) return env;
    poly = clipPolygonHalfPlane(poly, (v) => 1 - v.t);
    if (poly.length < 2) return env;
    poly = clipPolygonHalfPlane(poly, (v) => v.d + CUT_EPS);
    if (poly.length < 2) return env;

    // Evaluate the unrounded triangle's exact affine depth plane at w = 0
    // (on the contour segment itself) so sampled depths match the depth
    // rasterizer even when Float32 contour rounding shifts an edge by <= 0.5 ULP.
    const d0 = this.vd[i0], d1 = this.vd[i1], d2 = this.vd[i2];
    const dt1 = t1 - t0, dw1 = w1 - w0, dd1 = d1 - d0;
    const dt2 = t2 - t0, dw2 = w2 - w0, dd2 = d2 - d0;
    const det = dt1 * dw2 - dt2 * dw1;
    if (Math.abs(det) <= 1e-18) return env;
    const gradT = (dd1 * dw2 - dd2 * dw1) / det;
    const gradW = (dt1 * dd2 - dt2 * dd1) / det;
    const dAtZero = d0 - gradT * t0 - gradW * w0;

    let tMin = Infinity;
    let tMax = -Infinity;
    for (let k = 0; k < poly.length; k++) {
      const vt = poly[k].t;
      if (vt < tMin) tMin = vt;
      if (vt > tMax) tMax = vt;
    }
    if (tMax - tMin <= EPS_T) return env;
    return insertIntoEnvelope(env, {
      t0: tMin,
      t1: tMax,
      d0: Math.max(0, dAtZero + gradT * tMin),
      d1: Math.max(0, dAtZero + gradT * tMax),
    });
  }
}
