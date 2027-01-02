/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which parts of a group of cut faces' rings outline their union, so faces
 * that touch draw as one region: no line where two walls meet at a corner
 * (mitred or butted), across a T, where one wall continues another, or where
 * two overlap.
 *
 * Each ring edge is split where another face's edges cross or touch it. A
 * piece inside another face is interior, and so is a piece two faces share
 * from opposite sides (they abut there). Where two faces overlap along an edge
 * from the same side, the piece is kept once, by the earlier face. The pieces
 * kept must chain into closed rings; when they do not, the group is left
 * unjoined (`null`), so a degenerate input draws as before.
 */

import type { Point2D, Polygon2D } from './types.js';
import { buildSegmentGrid, FaceBoxIndex, type FaceBox } from './cut-join-grid.js';

export const JOIN_TOL = 5e-5;
const TOL = JOIN_TOL;
const TOL2 = TOL * TOL;
/** How close a point must be to an edge to touch it. Closing the kept rings accepts the same gap, so a contact found while splitting never leaves a ring open. */
export const JOIN_CONTACT = TOL * 10;
const CONTACT = JOIN_CONTACT;
const CONTACT2 = CONTACT * CONTACT;
/** How far beside an edge its inside is looked for, when no edge of the other face runs along it to say. */
const SIDE = 1e-3;

export interface Seg {
  a: Point2D;
  b: Point2D;
}

interface Edge extends Seg {
  face: number;
  ring: number;
}

/** Per face, per ring (outer first, then holes): the ring's pieces that outline the union, in ring order. */
export interface JoinPieces {
  kept: Seg[][][];
  /** Per face: its pieces inside the union, which no drawing of the union strokes. */
  interior: Seg[][];
  /** Per face: whether any piece of its rings is left out (inside the union, or drawn by an earlier face). */
  changed: boolean[];
}

const signedArea = (ring: readonly Point2D[]): number => {
  let s = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % ring.length];
    s += p.x * q.y - q.x * p.y;
  }
  return s / 2;
};

/** The ring wound as wanted: outlines counter-clockwise, holes clockwise, so a face's inside is left of its edges. */
const wound = (ring: readonly Point2D[], ccw: boolean): Point2D[] => ((signedArea(ring) > 0) === ccw ? [...ring] : [...ring].reverse());

function edgesOf(face: Polygon2D, index: number): Edge[] {
  const out: Edge[] = [];
  const rings = [wound(face.outer, true), ...face.holes.map((h) => wound(h, false))];
  rings.forEach((ring, r) => {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      if (Math.hypot(b.x - a.x, b.y - a.y) > TOL) out.push({ a, b, face: index, ring: r });
    }
  });
  return out;
}

export function onSegment(p: Point2D, a: Point2D, b: Point2D): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < TOL2) {
    const ex = p.x - a.x;
    const ey = p.y - a.y;
    return ex * ex + ey * ey <= TOL2 * 1.01 && Math.hypot(ex, ey) < TOL;
  }
  const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  if (t < -TOL || t > 1 + TOL) return false;
  const ex = a.x + t * dx - p.x;
  const ey = a.y + t * dy - p.y;
  return ex * ex + ey * ey <= CONTACT2 * 1.01 && Math.hypot(ex, ey) < CONTACT;
}

function insideRing(p: Point2D, ring: readonly Point2D[]): boolean {
  let inside = false;
  const px = p.x;
  const py = p.y;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if ((a.y > py) !== (b.y > py) && px < ((b.x - a.x) * (py - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function sameDirection(e: Seg, m: Point2D, edges: readonly Seg[]): boolean | undefined {
  const ex = e.b.x - e.a.x, ey = e.b.y - e.a.y;
  const elen = Math.hypot(ex, ey);
  let best: boolean | undefined;
  let bestSin = 0.1;
  for (let i = 0; i < edges.length; i++) {
    const o = edges[i];
    if (!onSegment(m, o.a, o.b)) continue;
    const ox = o.b.x - o.a.x, oy = o.b.y - o.a.y;
    const olen = Math.hypot(ox, oy);
    if (olen === 0) continue;
    const sin = Math.abs(ex * oy - ey * ox) / (elen * olen);
    if (sin < bestSin) { bestSin = sin; best = ex * ox + ey * oy > 0; }
  }
  return best;
}

const insideFace = (p: Point2D, f: Polygon2D): boolean => insideRing(p, f.outer) && !f.holes.some((h) => insideRing(p, h));

function onEdges(p: Point2D, edges: readonly Seg[]): boolean {
  for (let i = 0; i < edges.length; i++) {
    if (onSegment(p, edges[i].a, edges[i].b)) return true;
  }
  return false;
}

/** Parameters along a→b where c→d crosses it or its ends touch it (collinear overlaps included). */
function splits(a: Point2D, b: Point2D, c: Point2D, d: Point2D, out: number[]): void {
  const rx = b.x - a.x;
  const ry = b.y - a.y;
  const sx = d.x - c.x;
  const sy = d.y - c.y;
  const len2 = rx * rx + ry * ry;
  if (onSegment(c, a, b)) out.push(((c.x - a.x) * rx + (c.y - a.y) * ry) / len2);
  if (onSegment(d, a, b)) out.push(((d.x - a.x) * rx + (d.y - a.y) * ry) / len2);
  const den = rx * sy - ry * sx;
  if (Math.abs(den) > 1e-12) {
    const t = ((c.x - a.x) * sy - (c.y - a.y) * sx) / den;
    const u = ((c.x - a.x) * ry - (c.y - a.y) * rx) / den;
    if (t > 0 && t < 1 && u >= -1e-9 && u <= 1 + 1e-9) out.push(t);
  }
}

/** A coarse grid over segments: `near(q)` gives the segments whose cells `q`'s box (grown by the tolerance) touches. */
export function segmentGrid<S extends Seg>(segs: readonly S[]): (q: Seg) => S[] {
  return buildSegmentGrid(segs, TOL, CONTACT);
}

const MAX_STAMP = 0x7fffffff;
const cell = (v: number): number => Math.round(v / CONTACT);
const near2 = (p: Point2D, q: Point2D): boolean => {
  const dx = p.x - q.x, dy = p.y - q.y;
  return dx * dx + dy * dy <= CONTACT2 * 1.01 && Math.hypot(dx, dy) <= CONTACT;
};
const sameVertex = (p: Point2D, q: Point2D): boolean => Math.hypot(p.x - q.x, p.y - q.y) <= TOL * 2;

/** Whether the pieces chain, end to start, into closed rings. */
function closes(pieces: readonly Seg[]): boolean {
  // Exact nested (cx -> cy -> piece indices) map: collision-free and preserves
  // exact (-1,-1)..(1,1) cell visit order without string allocations.
  const from = new Map<number, Map<number, number[]>>();
  for (let i = 0; i < pieces.length; i++) {
    const pcx = cell(pieces[i].a.x);
    const pcy = cell(pieces[i].a.y);
    let col = from.get(pcx);
    if (!col) { col = new Map(); from.set(pcx, col); }
    const l = col.get(pcy);
    if (l) l.push(i); else col.set(pcy, [i]);
  }
  const used = new Uint8Array(pieces.length);
  for (let i = 0; i < pieces.length; i++) {
    if (used[i]) continue;
    const start = pieces[i].a;
    let j = i;
    for (let steps = 0; ; steps++) {
      used[j] = 1;
      const end = pieces[j].b;
      if (near2(end, start) && steps > 0) break;
      const cx = cell(end.x), cy = cell(end.y);
      let next = -1;
      for (let dx = -1; dx <= 1 && next === -1; dx++) {
        const col = from.get(cx + dx);
        if (!col) continue;
        for (let dy = -1; dy <= 1; dy++) {
          const bucket = col.get(cy + dy);
          if (!bucket) continue;
          for (let b = 0; b < bucket.length; b++) {
            const n = bucket[b];
            if (!used[n] && near2(pieces[n].a, end)) { next = n; break; }
          }
          if (next !== -1) break;
        }
      }
      if (next === -1) {
        if (near2(end, start)) break;
        return false;
      }
      j = next;
    }
  }
  return true;
}

/** The pieces of `faces`' rings that outline their union, and those inside it; `null` when the outline does not close. */
export function joinPieces(faces: readonly Polygon2D[]): JoinPieces | null {
  const edges = faces.flatMap((f, i) => edgesOf(f, i));
  const near = segmentGrid(edges);
  const boxes: FaceBox[] = faces.map((f) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of f.outer) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
    return { x0: x0 - CONTACT, y0: y0 - CONTACT, x1: x1 + CONTACT, y1: y1 + CONTACT };
  });
  const faceGrid = faces.length > 16 ? FaceBoxIndex.tryCreate(boxes) : null;
  const byFace: Edge[][] = faces.map(() => []);
  for (let i = 0; i < edges.length; i++) byFace[edges[i].face].push(edges[i]);
  const kept: Seg[][][] = faces.map((f) => [f.outer, ...f.holes].map(() => []));
  const interior: Seg[][] = faces.map(() => []);
  const changed = faces.map(() => false);
  const ts: number[] = [];
  const candidateFaces: number[] = [];
  const touchingSeen = new Int32Array(faces.length);
  let touchingStamp = 0;
  const touchingList: number[] = [];

  for (let ei = 0; ei < edges.length; ei++) {
    const e = edges[ei];
    const nearAll = near(e);
    ts.length = 0;
    ts.push(0, 1);
    touchingList.length = 0;
    if (touchingStamp >= MAX_STAMP) {
      touchingSeen.fill(0);
      touchingStamp = 0;
    }
    const tStamp = ++touchingStamp;
    for (let k = 0; k < nearAll.length; k++) {
      const o = nearAll[k];
      if (o.face === e.face) continue;
      splits(e.a, e.b, o.a, o.b, ts);
      if (touchingSeen[o.face] !== tStamp) {
        touchingSeen[o.face] = tStamp;
        touchingList.push(o.face);
      }
    }
    for (let k = 0; k < ts.length; k++) {
      if (ts[k] < 0) ts[k] = 0;
      else if (ts[k] > 1) ts[k] = 1;
    }
    ts.sort((p, q) => p - q);

    for (let i = 0; i + 1 < ts.length; i++) {
      const t0 = ts[i], t1 = ts[i + 1];
      if (t0 === t1) continue;
      const a = { x: e.a.x + (e.b.x - e.a.x) * t0, y: e.a.y + (e.b.y - e.a.y) * t0 };
      const b = { x: e.a.x + (e.b.x - e.a.x) * t1, y: e.a.y + (e.b.y - e.a.y) * t1 };
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      if (len < TOL) continue;
      const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const nx = -((b.y - a.y) / len) * SIDE, ny = ((b.x - a.x) / len) * SIDE;
      const inSide = { x: m.x + nx, y: m.y + ny };
      const outSide = { x: m.x - nx, y: m.y - ny };

      let verdict: 'kept' | 'interior' | 'twin' = 'kept';
      if (faceGrid) {
        faceGrid.candidatesAt(m, e.face, touchingList, candidateFaces);
      } else {
        candidateFaces.length = 0;
        for (let f = 0; f < faces.length; f++) {
          if (f === e.face) continue;
          const box = boxes[f];
          if (touchingSeen[f] === tStamp || (m.x >= box.x0 && m.x <= box.x1 && m.y >= box.y0 && m.y <= box.y1)) {
            candidateFaces.push(f);
          }
        }
      }

      for (let ci = 0; ci < candidateFaces.length; ci++) {
        const f = candidateFaces[ci];
        if (onEdges(m, byFace[f])) {
          const along = sameDirection(e, m, byFace[f]);
          if (along === undefined) {
            if (insideFace(outSide, faces[f]) || (!insideFace(inSide, faces[f]) && insideFace(m, faces[f]))) {
              verdict = 'interior';
              break;
            }
          } else if (!along) {
            verdict = 'interior';
            break;
          } else if (f < e.face) {
            verdict = 'twin';
          }
        } else if (insideFace(m, faces[f])) {
          verdict = 'interior';
          break;
        }
      }
      if (verdict === 'kept') kept[e.face][e.ring].push({ a, b });
      else if (verdict === 'interior') interior[e.face].push({ a, b });
      if (verdict !== 'kept') changed[e.face] = true;
    }
  }
  return closes(kept.flat(2)) ? { kept, interior, changed } : null;
}

/** One ring's kept pieces as runs: consecutive pieces joined, and the last run joined to the first when they meet. */
export function runsOf(pieces: readonly Seg[]): { points: Point2D[]; closed: boolean }[] {
  const runs: Point2D[][] = [];
  for (const s of pieces) {
    const last = runs.at(-1);
    if (last && sameVertex(last[last.length - 1], s.a)) last.push(s.b);
    else runs.push([s.a, s.b]);
  }
  if (runs.length > 1 && sameVertex(runs[runs.length - 1].at(-1)!, runs[0][0])) {
    const tail = runs.pop()!;
    runs[0] = [...tail, ...runs[0].slice(1)];
  }
  if (runs.length === 1 && runs[0].length > 2 && sameVertex(runs[0][runs[0].length - 1], runs[0][0])) {
    return [{ points: runs[0].slice(0, -1), closed: true }];
  }
  return runs.map((points) => ({ points, closed: false }));
}
