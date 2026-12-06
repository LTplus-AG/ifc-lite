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

export interface OutlineProjectionFrame {
  project(x: number, y: number, z: number): { x: number; y: number };
  viewDepth(x: number, y: number, z: number): number;
}

export interface DepthSpan {
  t0: number;
  t1: number;
  d0: number;
  d1: number;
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
const EPS_D = 1e-7;
const DEPTH_MERGE_EPS = 2e-4;
const GRID_THRESHOLD = 64;

function evalSpan(s: DepthSpan, t: number): number {
  const dt = s.t1 - s.t0;
  return dt <= EPS_T ? Math.min(s.d0, s.d1) : s.d0 + ((s.d1 - s.d0) * (t - s.t0)) / dt;
}

function subSpan(s: DepthSpan, a: number, b: number): DepthSpan {
  return { t0: a, t1: b, d0: evalSpan(s, a), d1: evalSpan(s, b) };
}

function coalesceEnvelope(spans: DepthSpan[], eps: number): DepthSpan[] {
  if (spans.length <= 1) return spans;
  const out: DepthSpan[] = [spans[0]];
  for (let i = 1; i < spans.length; i++) {
    const prev = out[out.length - 1];
    const cur = spans[i];
    if (Math.abs(cur.t0 - prev.t1) <= 1e-7 && Math.abs(cur.d0 - prev.d1) <= eps) {
      const totalDt = cur.t1 - prev.t0;
      if (totalDt > EPS_T) {
        const interpJoin = prev.d0 + ((cur.d1 - prev.d0) * (prev.t1 - prev.t0)) / totalDt;
        const slopePrev = (prev.d1 - prev.d0) / Math.max(prev.t1 - prev.t0, EPS_T);
        const slopeCur = (cur.d1 - cur.d0) / Math.max(cur.t1 - cur.t0, EPS_T);
        if (Math.abs(interpJoin - prev.d1) <= eps && Math.abs(slopeCur - slopePrev) * totalDt <= eps * 2) {
          prev.t1 = cur.t1;
          prev.d1 = cur.d1;
          continue;
        }
      }
    }
    out.push(cur);
  }
  return out;
}

function insertIntoEnvelope(env: DepthSpan[], seg: DepthSpan): DepthSpan[] {
  if (seg.t1 - seg.t0 <= EPS_T) return env;
  const out: DepthSpan[] = [];
  let cursor = seg.t0;

  for (let i = 0; i < env.length; i++) {
    const e = env[i];
    if (e.t1 <= cursor + EPS_T) { out.push(e); continue; }
    if (e.t0 >= seg.t1 - EPS_T) {
      if (seg.t1 > cursor + EPS_T) { out.push(subSpan(seg, cursor, seg.t1)); cursor = seg.t1; }
      out.push(e);
      continue;
    }
    if (cursor < e.t0 - EPS_T) { out.push(subSpan(seg, cursor, e.t0)); cursor = e.t0; }
    if (e.t0 < cursor - EPS_T) out.push(subSpan(e, e.t0, cursor));

    const a = Math.max(cursor, e.t0);
    const b = Math.min(seg.t1, e.t1);
    if (b > a + EPS_T) {
      const ea = evalSpan(e, a), eb = evalSpan(e, b);
      const sa = evalSpan(seg, a), sb = evalSpan(seg, b);
      const diffA = sa - ea, diffB = sb - eb;
      if (diffA >= -EPS_D && diffB >= -EPS_D) {
        out.push({ t0: a, t1: b, d0: ea, d1: eb });
      } else if (diffA <= EPS_D && diffB <= EPS_D) {
        out.push({ t0: a, t1: b, d0: sa, d1: sb });
      } else {
        const tCross = a + ((b - a) * diffA) / (diffA - diffB);
        const dCross = evalSpan(e, tCross);
        if (tCross > a + EPS_T) {
          out.push(diffA < 0 ? { t0: a, t1: tCross, d0: sa, d1: dCross } : { t0: a, t1: tCross, d0: ea, d1: dCross });
        }
        if (b > tCross + EPS_T) {
          out.push(diffB < 0 ? { t0: tCross, t1: b, d0: dCross, d1: sb } : { t0: tCross, t1: b, d0: dCross, d1: eb });
        }
      }
    }
    if (e.t1 > b + EPS_T) out.push(subSpan(e, b, e.t1));
    cursor = Math.max(cursor, b);
  }

  if (seg.t1 > cursor + EPS_T) out.push(subSpan(seg, cursor, seg.t1));
  return coalesceEnvelope(out, DEPTH_MERGE_EPS);
}

function clipPolygonHalfPlane(poly: PolyVertex[], evalFn: (v: PolyVertex) => number): PolyVertex[] {
  const n = poly.length;
  if (n === 0) return [];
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

function fillEnvelopeGaps(env: DepthSpan[], gapTol: number, fallbackDepth: number): DepthSpan[] {
  const filled: DepthSpan[] = [];
  if (env[0].t0 > gapTol) {
    filled.push({ t0: 0, t1: env[0].t0, d0: fallbackDepth, d1: fallbackDepth });
  } else {
    env[0].t0 = 0;
  }
  for (let i = 0; i < env.length; i++) {
    const cur = env[i];
    if (i > 0) {
      const prev = filled[filled.length - 1];
      const gap = cur.t0 - prev.t1;
      if (gap > gapTol) {
        filled.push({ t0: prev.t1, t1: cur.t0, d0: fallbackDepth, d1: fallbackDepth });
      } else if (gap > 0) {
        const mid = (prev.t1 + cur.t0) * 0.5;
        prev.t1 = mid;
        cur.t0 = mid;
      }
    }
    filled.push(cur);
  }
  const last = filled[filled.length - 1];
  if (1 - last.t1 > gapTol) {
    filled.push({ t0: last.t1, t1: 1, d0: fallbackDepth, d1: fallbackDepth });
  } else {
    last.t1 = 1;
  }
  return coalesceEnvelope(filled, DEPTH_MERGE_EPS);
}

export class OutlineDepthIndex {
  private constructor(
    private readonly vx: Float64Array,
    private readonly vy: Float64Array,
    private readonly vd: Float64Array,
    private readonly triIdx: Uint32Array,
    private readonly triBounds: Float64Array,
    private readonly triCount: number,
    private readonly tol: number,
    private readonly grid: SpatialGrid | null,
  ) {}

  static build(mesh: MeshData, frame: OutlineProjectionFrame): OutlineDepthIndex | null {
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
    let localMaxCoord = 0;
    for (let i = 0; i < vertexCount; i++) {
      const base = i * 3;
      const lx = positions[base], ly = positions[base + 1], lz = positions[base + 2];
      const absLocal = Math.max(Math.abs(lx), Math.abs(ly), Math.abs(lz));
      if (absLocal > localMaxCoord) localMaxCoord = absLocal;
      const wx = lx + ox, wy = ly + oy, wz = lz + oz;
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
    // Scale tolerance to local float32 positions and mesh span (never world
    // origin offset) so a large origin cannot widen the band onto off-edge faces.
    const tol = Math.max(1e-5, localMaxCoord * 1e-5, meshSpan * 1e-5);
    const grid = buildSpatialGrid(triBounds, kept, minX, minY, maxX, maxY);
    return new OutlineDepthIndex(vx, vy, vd, triIdx, triBounds, kept, tol, grid);
  }

  sampleSegment(sx: number, sy: number, ex: number, ey: number, fallbackDepth: number): DepthSpan[] {
    const dx = ex - sx, dy = ey - sy;
    const len = Math.hypot(dx, dy);
    if (len < 1e-7) return [{ t0: 0, t1: 1, d0: fallbackDepth, d1: fallbackDepth }];

    const ux = dx / len, uy = dy / len;
    const nx = -uy, ny = ux;
    const tol = this.tol;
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
      const dim = grid.dim;
      const cx0 = Math.max(0, Math.min(dim - 1, Math.floor((segMinX - grid.minX) * grid.invX)));
      const cy0 = Math.max(0, Math.min(dim - 1, Math.floor((segMinY - grid.minY) * grid.invY)));
      const cx1 = Math.max(0, Math.min(dim - 1, Math.floor((segMaxX - grid.minX) * grid.invX)));
      const cy1 = Math.max(0, Math.min(dim - 1, Math.floor((segMaxY - grid.minY) * grid.invY)));
      for (let cy = cy0; cy <= cy1; cy++) {
        const row = cy * dim;
        for (let cx = cx0; cx <= cx1; cx++) {
          const bucket = grid.cells[row + cx];
          for (let k = 0; k < bucket.length; k++) {
            const tri = bucket[k];
            if (grid.seen[tri] !== grid.stamp) {
              grid.seen[tri] = grid.stamp;
              visit(tri);
            }
          }
        }
      }
    } else {
      for (let t = 0; t < this.triCount; t++) visit(t);
    }

    if (env.length === 0) return [{ t0: 0, t1: 1, d0: fallbackDepth, d1: fallbackDepth }];
    return fillEnvelopeGaps(env, Math.min(0.05, Math.max(1e-4, (2 * tol) / len)), fallbackDepth);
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

    let nextEnv = env;
    const m = poly.length;
    const edgeCount = m === 2 ? 1 : m;
    for (let k = 0; k < edgeCount; k++) {
      const a = poly[k], b = poly[(k + 1) % m];
      const dt = b.t - a.t;
      if (Math.abs(dt) <= EPS_T) continue;
      const da = Math.max(0, a.d), db = Math.max(0, b.d);
      nextEnv = dt > 0
        ? insertIntoEnvelope(nextEnv, { t0: a.t, t1: b.t, d0: da, d1: db })
        : insertIntoEnvelope(nextEnv, { t0: b.t, t1: a.t, d0: db, d1: da });
    }
    return nextEnv;
  }
}
