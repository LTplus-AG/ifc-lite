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

/**
 * Points this close are one (drawing units, metres in practice): faces that
 * meet in the model meet here only to the float32 noise of their meshes, a few
 * micrometres for a building-sized mesh; 0.05 mm is far below anything a
 * drawing shows.
 */
export const JOIN_TOL = 5e-5;
const TOL = JOIN_TOL;
/** How close a point must be to an edge to touch it. Closing the kept rings accepts the same gap, so a contact found while splitting never leaves a ring open. */
export const JOIN_CONTACT = TOL * 10;
const CONTACT = JOIN_CONTACT;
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
  if (len2 < TOL * TOL) return Math.hypot(p.x - a.x, p.y - a.y) < TOL;
  const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  if (t < -TOL || t > 1 + TOL) return false;
  return Math.hypot(a.x + t * dx - p.x, a.y + t * dy - p.y) < CONTACT;
}

function insideRing(p: Point2D, ring: readonly Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/**
 * Whether `o` runs the same way as `e` where the piece midpoint `m` lies on it
 * (both inside-left, so the two faces lie on one side of it: they overlap
 * there), `false` when it runs the opposite way (they abut), `undefined` when
 * `o` is not along `e` at `m`. A local test: no sample point to cross a thin face.
 */
function sameDirection(e: Seg, m: Point2D, edges: readonly Seg[]): boolean | undefined {
  const ex = e.b.x - e.a.x, ey = e.b.y - e.a.y;
  const elen = Math.hypot(ex, ey);
  let best: boolean | undefined;
  let bestSin = 0.1;
  for (const o of edges) {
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
const onEdges = (p: Point2D, edges: readonly Seg[]): boolean => edges.some((e) => onSegment(p, e.a, e.b));

/** Parameters along a→b where c→d crosses it or its ends touch it (collinear overlaps included). */
function splits(a: Point2D, b: Point2D, c: Point2D, d: Point2D): number[] {
  const rx = b.x - a.x;
  const ry = b.y - a.y;
  const sx = d.x - c.x;
  const sy = d.y - c.y;
  const len2 = rx * rx + ry * ry;
  const out: number[] = [];
  for (const p of [c, d]) if (onSegment(p, a, b)) out.push(((p.x - a.x) * rx + (p.y - a.y) * ry) / len2);
  const den = rx * sy - ry * sx;
  if (Math.abs(den) > 1e-12) {
    const t = ((c.x - a.x) * sy - (c.y - a.y) * sx) / den;
    const u = ((c.x - a.x) * ry - (c.y - a.y) * rx) / den;
    if (t > 0 && t < 1 && u >= -1e-9 && u <= 1 + 1e-9) out.push(t);
  }
  return out;
}

/** A coarse grid over segments: `near(q)` gives the segments whose cells `q`'s box (grown by the tolerance) touches. */
export function segmentGrid<S extends Seg>(segs: readonly S[]): (q: Seg) => S[] {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const e of segs) {
    minX = Math.min(minX, e.a.x, e.b.x); maxX = Math.max(maxX, e.a.x, e.b.x);
    minY = Math.min(minY, e.a.y, e.b.y); maxY = Math.max(maxY, e.a.y, e.b.y);
  }
  const n = Math.max(1, Math.min(1024, Math.ceil(Math.sqrt(segs.length / 4))));
  const cw = Math.max((maxX - minX) / n, TOL);
  const ch = Math.max((maxY - minY) / n, TOL);
  const cells = new Map<number, S[]>();
  const clamp = (v: number) => Math.max(0, Math.min(n, v));
  const range = (e: Seg, f: (k: number) => void) => {
    const x0 = clamp(Math.floor((Math.min(e.a.x, e.b.x) - minX - CONTACT) / cw));
    const x1 = clamp(Math.floor((Math.max(e.a.x, e.b.x) - minX + CONTACT) / cw));
    const y0 = clamp(Math.floor((Math.min(e.a.y, e.b.y) - minY - CONTACT) / ch));
    const y1 = clamp(Math.floor((Math.max(e.a.y, e.b.y) - minY + CONTACT) / ch));
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) f(x * 1031 + y);
  };
  for (const e of segs) range(e, (k) => { const c = cells.get(k); if (c) c.push(e); else cells.set(k, [e]); });
  return (q) => {
    const seen = new Set<S>();
    range(q, (k) => { for (const o of cells.get(k) ?? []) seen.add(o); });
    return [...seen];
  };
}

const cell = (v: number): number => Math.round(v / CONTACT);
const key = (p: Point2D): string => `${cell(p.x)},${cell(p.y)}`;
/** The keys of the cells round `p`: points within `CONTACT` of each other are at most one cell apart. */
const keysNear = (p: Point2D): string[] => {
  const cx = cell(p.x), cy = cell(p.y);
  const out: string[] = [];
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) out.push(`${cx + dx},${cy + dy}`);
  return out;
};
const near2 = (p: Point2D, q: Point2D): boolean => Math.hypot(p.x - q.x, p.y - q.y) <= CONTACT;
/**
 * Whether two piece ends are the same vertex: within the `TOL` gaps that skipped sub-`TOL` edges leave, two in a row at most.
 * Tighter than `near2`: runs keep only one of the two, so it must not merge distinct corners of a thin face.
 */
const sameVertex = (p: Point2D, q: Point2D): boolean => Math.hypot(p.x - q.x, p.y - q.y) <= TOL * 2;

/** Whether the pieces chain, end to start, into closed rings. */
function closes(pieces: readonly Seg[]): boolean {
  const from = new Map<string, number[]>();
  pieces.forEach((s, i) => { const k = key(s.a); const l = from.get(k); if (l) l.push(i); else from.set(k, [i]); });
  const used = new Set<number>();
  for (let i = 0; i < pieces.length; i++) {
    if (used.has(i)) continue;
    const start = pieces[i].a;
    let j = i;
    for (let steps = 0; ; steps++) {
      used.add(j);
      const end = pieces[j].b;
      if (near2(end, start) && steps > 0) break;
      const next = keysNear(end).flatMap((k) => from.get(k) ?? []).find((n) => !used.has(n) && near2(pieces[n].a, end));
      if (next === undefined) {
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
  // A face can contain a piece without any edge of it in the piece's grid cells (a big face round small ones),
  // so containment is asked of every face whose box holds the piece, not only those the grid hands back.
  const boxes = faces.map((f) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of f.outer) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
    return { x0: x0 - CONTACT, y0: y0 - CONTACT, x1: x1 + CONTACT, y1: y1 + CONTACT };
  });
  const byFace: Edge[][] = faces.map(() => []);
  for (const e of edges) byFace[e.face].push(e);
  const kept: Seg[][][] = faces.map((f) => [f.outer, ...f.holes].map(() => []));
  const interior: Seg[][] = faces.map(() => []);
  const changed = faces.map(() => false);
  for (const e of edges) {
    const others = near(e).filter((o) => o.face !== e.face);
    const ts = [0, 1];
    for (const o of others) ts.push(...splits(e.a, e.b, o.a, o.b));
    const sorted = [...new Set(ts.map((t) => Math.min(1, Math.max(0, t))))].sort((p, q) => p - q);
    const touching = new Set(others.map((o) => o.face));
    for (let i = 0; i + 1 < sorted.length; i++) {
      const t0 = sorted[i], t1 = sorted[i + 1];
      const a = { x: e.a.x + (e.b.x - e.a.x) * t0, y: e.a.y + (e.b.y - e.a.y) * t0 };
      const b = { x: e.a.x + (e.b.x - e.a.x) * t1, y: e.a.y + (e.b.y - e.a.y) * t1 };
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      if (len < TOL) continue;
      const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const nx = -((b.y - a.y) / len) * SIDE, ny = ((b.x - a.x) / len) * SIDE;
      const inSide = { x: m.x + nx, y: m.y + ny };
      const outSide = { x: m.x - nx, y: m.y - ny };
      let verdict: 'kept' | 'interior' | 'twin' = 'kept';
      for (let f = 0; f < faces.length; f++) {
        if (f === e.face) continue;
        const box = boxes[f];
        if (!touching.has(f) && !(m.x >= box.x0 && m.x <= box.x1 && m.y >= box.y0 && m.y <= box.y1)) continue;
        if (onEdges(m, byFace[f])) {
          // Shared: abutting faces (the other's inside on our outside) are joined there; overlapping ones keep the edge once.
          const along = sameDirection(e, m, byFace[f]);
          if (along === undefined) {
            // No edge along ours, so no other edge strokes this piece, and the side probes decide. The other face on our
            // outside abuts (or, on both sides, holds the piece); on our inside only, the piece bounds the union and is
            // kept. On neither side (they can step over a face thinner than SIDE), the face holds the piece if it holds
            // its midpoint (a thin face crossed), else it only grazes it (a thin strip's end on a block).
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
