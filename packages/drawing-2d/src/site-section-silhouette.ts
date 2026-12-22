/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The silhouette of a neighbouring building in a site section (#14219): the
 * outline of everything it has in the depth band behind the plane, as the
 * section sees it. A gable shows its slopes, a stepped roof its steps; the
 * diagonals of its triangulation and the edges hidden inside it do not show.
 *
 * 1. Clip every triangle to the band `0 <= w <= depth` and project it onto
 *    `(u, v)`. Triangles seen edge-on cover nothing and are dropped.
 * 2. Drop every edge with exactly one projected triangle on each side: the
 *    surface goes on across it. What is left contains the outline.
 * 3. Split those edges where they cross or touch, and keep each piece that has
 *    the building on one side only.
 * 4. Join pieces that continue each other on one line.
 */

import type { Point2D } from './types.js';

/** A vertex as the section sees it: along the plane, elevation, depth behind it. */
export type Uvw = readonly [number, number, number];

export interface BandOutline {
  segments: { start: Point2D; end: Point2D }[];
  /** Depth of the nearest part in the band. */
  nearestDepth: number;
}

/** Past this, the outline falls back to the band's bounding rectangle. */
const MAX_TRIANGLES = 50_000;
/** Spatial-index entries and edge pairs tested, each, before that fallback. */
const MAX_WORK = 4_000_000;
const MIN_LENGTH = 1e-6;

type Seg = { p: Point2D; q: Point2D };
type Tri = readonly [Point2D, Point2D, Point2D];

const cross = (o: Point2D, a: Point2D, b: Point2D) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
const key2 = (p: Point2D) => `${Math.round(p.x * 1e6)},${Math.round(p.y * 1e6)}`;
const key3 = (p: Uvw) => `${Math.round(p[0] * 1e6)},${Math.round(p[1] * 1e6)},${Math.round(p[2] * 1e6)}`;

/** The part of `poly` where `dist >= 0`. */
function clip(poly: Uvw[], dist: (p: Uvw) => number): Uvw[] {
  const out: Uvw[] = [];
  for (let i = 0; i < poly.length; i += 1) {
    const [p, q] = [poly[i]!, poly[(i + 1) % poly.length]!];
    const [dp, dq] = [dist(p), dist(q)];
    if (dp >= 0) out.push(p);
    if ((dp > 0 && dq < 0) || (dp < 0 && dq > 0)) {
      const t = dp / (dp - dq);
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t]);
    }
  }
  return out;
}

/** A uniform grid of buckets over `bounds`, filled by bounding box. */
class Buckets {
  private readonly cells: (number[] | undefined)[];
  private readonly n: number;
  private readonly min: Point2D;
  private readonly max: Point2D;
  constructor(min: Point2D, max: Point2D, items: number) {
    this.min = min;
    this.max = max;
    this.n = Math.max(1, Math.min(256, Math.ceil(Math.sqrt(items))));
    this.cells = new Array<number[] | undefined>(this.n * this.n);
  }
  private index(v: number, lo: number, hi: number): number {
    const t = hi > lo ? (v - lo) / (hi - lo) : 0;
    return Math.max(0, Math.min(this.n - 1, Math.floor(t * this.n)));
  }
  /** Calls `visit` for each cell overlapping the box; returns how many. */
  cover(a: Point2D, b: Point2D, visit: (cell: number) => void): number {
    const [i0, i1] = [this.index(Math.min(a.x, b.x), this.min.x, this.max.x), this.index(Math.max(a.x, b.x), this.min.x, this.max.x)];
    const [j0, j1] = [this.index(Math.min(a.y, b.y), this.min.y, this.max.y), this.index(Math.max(a.y, b.y), this.min.y, this.max.y)];
    for (let j = j0; j <= j1; j += 1) for (let i = i0; i <= i1; i += 1) visit(j * this.n + i);
    return (i1 - i0 + 1) * (j1 - j0 + 1);
  }
  add(cell: number, id: number): void {
    (this.cells[cell] ??= []).push(id);
  }
  at(cell: number): readonly number[] {
    return this.cells[cell] ?? [];
  }
  cellOf(p: Point2D): number {
    return this.index(p.y, this.min.y, this.max.y) * this.n + this.index(p.x, this.min.x, this.max.x);
  }
}

/** Parameters along `s` where `t` crosses, touches or overlaps it. */
function meet(s: Seg, t: Seg, onS: number[], onT: number[]): void {
  const d1 = { x: s.q.x - s.p.x, y: s.q.y - s.p.y };
  const d2 = { x: t.q.x - t.p.x, y: t.q.y - t.p.y };
  const [l1, l2] = [Math.hypot(d1.x, d1.y), Math.hypot(d2.x, d2.y)];
  const denom = d1.x * d2.y - d1.y * d2.x;
  const r = { x: t.p.x - s.p.x, y: t.p.y - s.p.y };
  const tol = 1e-9;
  if (Math.abs(denom) > 1e-12 * l1 * l2) {
    const a = (r.x * d2.y - r.y * d2.x) / denom;
    const b = (r.x * d1.y - r.y * d1.x) / denom;
    if (a >= -tol && a <= 1 + tol && b >= -tol && b <= 1 + tol) {
      onS.push(a);
      onT.push(b);
    }
    return;
  }
  // Parallel: only collinear overlaps split, at each other's ends.
  if (Math.abs(r.x * d1.y - r.y * d1.x) > MIN_LENGTH * l1) return;
  const along = (p: Point2D, o: Point2D, d: Point2D, l: number) => ((p.x - o.x) * d.x + (p.y - o.y) * d.y) / (l * l);
  onS.push(along(t.p, s.p, d1, l1), along(t.q, s.p, d1, l1));
  onT.push(along(s.p, t.p, d2, l2), along(s.q, t.p, d2, l2));
}

function rectangle(min: Point2D, max: Point2D): Seg[] {
  const [bl, br, tr, tl] = [min, { x: max.x, y: min.y }, max, { x: min.x, y: max.y }];
  return [{ p: bl, q: tl }, { p: tl, q: tr }, { p: tr, q: br }, { p: br, q: bl }];
}

/** Steps 1 and 2: the projected triangles in the band and the edges where the surface may end. */
function project(triangles: Iterable<readonly [Uvw, Uvw, Uvw]>, depth: number) {
  let tris: Tri[] = [];
  const min = { x: Infinity, y: Infinity };
  const max = { x: -Infinity, y: -Infinity };
  let nearestDepth = Infinity;
  let hasVisible = false;
  let overflowed = false;
  let edges: Map<string, { p: Point2D; q: Point2D; left: number; right: number }> | null = new Map();
  for (const tri of triangles) {
    const ws = tri.map((v) => v[2]);
    if (Math.max(...ws) <= 1e-6 || Math.min(...ws) > depth) continue;
    const poly = clip(clip([...tri], (v) => v[2]), (v) => depth - v[2]);
    for (let k = 1; k + 1 < poly.length; k += 1) {
      const corners = [poly[0]!, poly[k]!, poly[k + 1]!] as const;
      const flat: Tri = [{ x: corners[0][0], y: corners[0][1] }, { x: corners[1][0], y: corners[1][1] }, { x: corners[2][0], y: corners[2][1] }];
      const area = cross(flat[0], flat[1], flat[2]);
      const longest = Math.max(...[0, 1, 2].map((i) => Math.hypot(flat[(i + 1) % 3]!.x - flat[i]!.x, flat[(i + 1) % 3]!.y - flat[i]!.y)));
      if (!(Math.abs(area) > 1e-9 * longest * longest)) continue; // edge-on
      hasVisible = true;
      for (const v of corners) nearestDepth = Math.min(nearestDepth, v[2]);
      for (const p of flat) {
        [min.x, min.y, max.x, max.y] = [Math.min(min.x, p.x), Math.min(min.y, p.y), Math.max(max.x, p.x), Math.max(max.y, p.y)];
      }
      if (overflowed) continue;
      if (tris.length >= MAX_TRIANGLES) {
        overflowed = true;
        tris = [];
        edges = null;
        continue;
      }
      tris.push(area > 0 ? flat : [flat[0], flat[2], flat[1]]);
      for (let i = 0; i < 3; i += 1) {
        const [a, b, c] = [i, (i + 1) % 3, (i + 2) % 3];
        const [ka, kb] = [key3(corners[a]), key3(corners[b])];
        if (ka === kb) continue;
        const [lo, hi] = ka < kb ? [a, b] : [b, a];
        const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
        const entry = edges!.get(key) ?? { p: flat[lo]!, q: flat[hi]!, left: 0, right: 0 };
        if (cross(flat[lo]!, flat[hi]!, flat[c]!) > 0) entry.left += 1;
        else entry.right += 1;
        edges!.set(key, entry);
      }
    }
  }
  if (overflowed || !edges) {
    return { tris: [], min, max, nearestDepth, hasVisible, overflowed: true, candidates: [] as Seg[] };
  }
  const candidates = new Map<string, Seg>();
  for (const e of edges.values()) {
    if (e.left === 1 && e.right === 1) continue;
    const [kp, kq] = [key2(e.p), key2(e.q)];
    if (kp !== kq && Math.hypot(e.q.x - e.p.x, e.q.y - e.p.y) >= MIN_LENGTH) {
      candidates.set(kp < kq ? `${kp}|${kq}` : `${kq}|${kp}`, kp < kq ? { p: e.p, q: e.q } : { p: e.q, q: e.p });
    }
  }
  return { tris, min, max, nearestDepth, hasVisible, overflowed: false, candidates: [...candidates.values()] };
}

/**
 * Exact infinitesimal side test for CCW triangle `tri` at `mid + eps*dir + eps^2*tDir`
 * (`dir` and `tDir` orthonormal), avoiding any global offset that can jump across thin strips.
 */
function triangleCoversSide(tri: Tri, mid: Point2D, dir: Point2D, tDir: Point2D): boolean {
  for (let i = 0; i < 3; i += 1) {
    const [u, v] = [tri[i]!, tri[(i + 1) % 3]!];
    const [ex, ey] = [v.x - u.x, v.y - u.y];
    const edgeLen = Math.hypot(ex, ey);
    if (!(edgeLen > 0)) return false;
    const d0 = ((ex * (mid.y - u.y) - ey * (mid.x - u.x)) / edgeLen);
    const scale = Math.max(edgeLen, Math.abs(u.x), Math.abs(u.y), Math.abs(mid.x), Math.abs(mid.y), 1e-6);
    const tol = 64 * Number.EPSILON * scale;
    if (d0 > tol) continue;
    if (d0 < -tol) return false;
    const d1 = (ex * dir.y - ey * dir.x) / edgeLen;
    if (d1 > 1e-12) continue;
    if (d1 < -1e-12) return false;
    const d2 = (ex * tDir.y - ey * tDir.x) / edgeLen;
    if (d2 <= 0) return false;
  }
  return true;
}

/** Step 3: split the candidates where they meet and keep the pieces on the outline. */
function outlinePieces(tris: readonly Tri[], candidates: readonly Seg[], min: Point2D, max: Point2D): Seg[] | null {
  let work = 0;
  const segGrid = new Buckets(min, max, candidates.length);
  const cellsOf: number[][] = [];
  for (let id = 0; id < candidates.length; id += 1) {
    const s = candidates[id]!;
    const cells: number[] = [];
    if ((work += segGrid.cover(s.p, s.q, (cell) => { segGrid.add(cell, id); cells.push(cell); })) > MAX_WORK) return null;
    cellsOf.push(cells);
  }
  const splits: number[][] = candidates.map(() => [0, 1]);
  const tested = new Int32Array(candidates.length).fill(-1);
  for (let i = 0; i < candidates.length; i += 1) {
    for (const cell of cellsOf[i]!) {
      for (const j of segGrid.at(cell)) {
        if ((work += 1) > MAX_WORK) return null;
        if (j <= i || tested[j] === i) continue;
        tested[j] = i;
        meet(candidates[i]!, candidates[j]!, splits[i]!, splits[j]!);
      }
    }
  }
  const triGrid = new Buckets(min, max, tris.length);
  for (let t = 0; t < tris.length; t += 1) {
    const [a, b, c] = tris[t]!;
    const lo = { x: Math.min(a.x, b.x, c.x), y: Math.min(a.y, b.y, c.y) };
    const hi = { x: Math.max(a.x, b.x, c.x), y: Math.max(a.y, b.y, c.y) };
    if ((work += triGrid.cover(lo, hi, (cell) => triGrid.add(cell, t))) > MAX_WORK) return null;
  }
  let exhausted = false;
  const coveredSide = (mid: Point2D, dir: Point2D, tDir: Point2D): boolean => {
    const cellTris = triGrid.at(triGrid.cellOf(mid));
    for (const t of cellTris) {
      if ((work += 1) > MAX_WORK) { exhausted = true; return false; }
      if (triangleCoversSide(tris[t]!, mid, dir, tDir)) return true;
    }
    return false;
  };
  const pieces = new Map<string, Seg>();
  for (let i = 0; i < candidates.length; i += 1) {
    const s = candidates[i]!;
    const ts = splits[i]!.filter((t) => t >= 0 && t <= 1).sort((a, b) => a - b);
    const at = (t: number) => ({ x: s.p.x + (s.q.x - s.p.x) * t, y: s.p.y + (s.q.y - s.p.y) * t });
    for (let k = 0; k + 1 < ts.length; k += 1) {
      const [p, q] = [at(ts[k]!), at(ts[k + 1]!)];
      const len = Math.hypot(q.x - p.x, q.y - p.y);
      const [kp, kq] = [key2(p), key2(q)];
      if (len < MIN_LENGTH || kp === kq) continue;
      const key = kp < kq ? `${kp}|${kq}` : `${kq}|${kp}`;
      if (pieces.has(key)) continue;
      const tDir = { x: (q.x - p.x) / len, y: (q.y - p.y) / len };
      const leftDir = { x: -tDir.y, y: tDir.x };
      const rightDir = { x: tDir.y, y: -tDir.x };
      const mid = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
      const outline = coveredSide(mid, leftDir, tDir) !== coveredSide(mid, rightDir, tDir);
      if (exhausted) return null;
      if (outline) pieces.set(key, kp < kq ? { p, q } : { p: q, q: p });
    }
  }
  return [...pieces.values()];
}

/** Step 4: one segment per straight run of the outline. */
function joinCollinear(pieces: readonly Seg[]): Seg[] {
  const ends = new Map<string, number[]>();
  pieces.forEach((s, i) => {
    for (const k of [key2(s.p), key2(s.q)]) {
      const list = ends.get(k);
      if (list) list.push(i);
      else ends.set(k, [i]);
    }
  });
  const used = new Uint8Array(pieces.length);
  const straight = (a: Seg, b: Seg) => {
    const [la, lb] = [Math.hypot(a.q.x - a.p.x, a.q.y - a.p.y), Math.hypot(b.q.x - b.p.x, b.q.y - b.p.y)];
    return Math.abs((a.q.x - a.p.x) * (b.q.y - b.p.y) - (a.q.y - a.p.y) * (b.q.x - b.p.x)) <= 1e-9 * la * lb;
  };
  /** The far end of the run that leaves `from` through its end `at`. */
  const extend = (from: number, at: Point2D): Point2D => {
    for (let cur = from, end = at; ;) {
      const next = ends.get(key2(end)) ?? [];
      const other = next.length !== 2 ? -1 : next[0] === cur ? next[1]! : next[0]!;
      if (other < 0 || used[other] || !straight(pieces[cur]!, pieces[other]!)) return end;
      used[other] = 1;
      const s = pieces[other]!;
      [cur, end] = [other, key2(s.p) === key2(end) ? s.q : s.p];
    }
  };
  const out: Seg[] = [];
  pieces.forEach((s, i) => {
    if (used[i]) return;
    used[i] = 1;
    const [p, q] = [extend(i, s.p), extend(i, s.q)];
    out.push(key2(p) < key2(q) ? { p, q } : { p: q, q: p });
  });
  return out.sort((a, b) => a.p.x - b.p.x || a.p.y - b.p.y || a.q.x - b.q.x || a.q.y - b.q.y);
}

/** The outline of `triangles` within `0 <= w <= depth`, or null when nothing there shows. */
export function depthBandOutline(triangles: Iterable<readonly [Uvw, Uvw, Uvw]>, depth: number): BandOutline | null {
  const { tris, min, max, nearestDepth, hasVisible, overflowed, candidates } = project(triangles, depth);
  if (!hasVisible || max.x - min.x < 1e-4 || max.y - min.y < 1e-4) return null;
  const pieces = overflowed ? null : outlinePieces(tris, candidates, min, max);
  const segs = pieces ? joinCollinear(pieces) : rectangle(min, max);
  return { segments: segs.map(({ p, q }) => ({ start: p, end: q })), nearestDepth: Math.max(0, nearestDepth) };
}
