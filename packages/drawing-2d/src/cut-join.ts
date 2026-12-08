/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Like cut faces drawn as one region where they meet: walls with walls, slabs
 * with slabs, roofs with roofs, columns with columns, each only within one
 * `IfcMaterial` (a layered wall's brick layer with the next wall's brick
 * layer). A plan then shows no mitre diagonal at an L corner and no line
 * across a T.
 *
 * Every cut polygon stays as it was, one per element and layer, so fills,
 * hatches, picking and per-element export groups are unchanged. A polygon
 * whose rings run inside the joined region gets an `outline`: the parts of its
 * rings that are the region's outline, which renderers stroke instead of the
 * rings. The joined elements' cut lines lose the same interior parts.
 */

import type { DrawingLine, DrawingPolygon, Point2D } from './types.js';
import { JOIN_CONTACT, JOIN_TOL, joinPieces, onSegment, runsOf, segmentGrid, type Seg } from './cut-join-pieces.js';

/** A stroked run of a cut polygon's outline (`DrawingPolygon.outline`): open, or a whole ring. */
export interface OutlineRun {
  points: Point2D[];
  closed: boolean;
}

/** What makes two cut polygons alike; `null` or `undefined` never joins the polygon. */
export type LikeCutKey = (polygon: DrawingPolygon) => string | null | undefined;

const KIND_OF_CLASS: Readonly<Record<string, string>> = {
  IFCWALL: 'wall', IFCWALLSTANDARDCASE: 'wall', IFCWALLELEMENTEDCASE: 'wall',
  IFCSLAB: 'slab', IFCSLABSTANDARDCASE: 'slab', IFCSLABELEMENTEDCASE: 'slab',
  IFCROOF: 'roof',
  IFCCOLUMN: 'column', IFCCOLUMNSTANDARDCASE: 'column',
};

/**
 * The default {@link LikeCutKey}: the element's kind (wall, slab, roof,
 * column), its model, and the `IfcMaterial` its cut is made of
 * (`DrawingPolygon.materialId`, the same entity, not a material of the same
 * name). A polygon without a `materialId` never joins: the geometry carries
 * one only for the layers of an `IfcMaterialLayerSet` of two or more layers,
 * so a host that knows the material of other elements passes its own key.
 */
export function sameMaterialCutKey(polygon: DrawingPolygon): string | null {
  const kind = KIND_OF_CLASS[polygon.ifcType.toUpperCase()];
  if (!kind || polygon.materialId === undefined) return null;
  return `${kind}|${polygon.modelIndex}|${polygon.materialId}`;
}

/**
 * The lines a renderer strokes for a cut polygon: its `outline` when it joins
 * a like neighbour, else its rings, each closed.
 */
export function cutOutlineRuns(polygon: Pick<DrawingPolygon, 'polygon' | 'outline'>): OutlineRun[] {
  if (polygon.outline) return polygon.outline;
  return [polygon.polygon.outer, ...polygon.polygon.holes].filter((ring) => ring.length > 0).map((points) => ({ points, closed: true }));
}

type Box = { x0: number; y0: number; x1: number; y1: number };

const boxOf = (ring: readonly Point2D[], pad: number): Box => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of ring) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
  return { x0: x0 - pad, y0: y0 - pad, x1: x1 + pad, y1: y1 + pad };
};

/** The members in clusters whose boxes touch (a sweep along x): only polygons that may meet are joined together. */
function clusters<T>(members: readonly T[], box: (m: T) => Box): T[][] {
  const boxes = members.map(box);
  const parent = members.map((_, i) => i);
  const root = (i: number): number => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  const order = boxes.map((_, i) => i).sort((a, b) => boxes[a].x0 - boxes[b].x0);
  const open: number[] = [];
  for (const i of order) {
    for (let k = open.length - 1; k >= 0; k--) {
      const j = open[k];
      if (boxes[j].x1 < boxes[i].x0) open.splice(k, 1);
      else if (boxes[i].y0 <= boxes[j].y1 && boxes[j].y0 <= boxes[i].y1) parent[root(i)] = root(j);
    }
    open.push(i);
  }
  const out = new Map<number, T[]>();
  members.forEach((m, i) => { const r = root(i); const l = out.get(r); if (l) l.push(m); else out.set(r, [m]); });
  return [...out.values()];
}

const entityKey = (l: { modelIndex: number; entityId: number }): string => `${l.modelIndex}:${l.entityId}`;

/**
 * `line` without its spans that run along `interior` segments, except where a `stroked` segment (an edge its
 * element still draws) runs along it about as closely or closer: a seam within the contact tolerance of an
 * outline edge does not take that edge's line with it.
 */
function withoutSpans(line: DrawingLine, interior: (q: Seg) => Seg[], stroked: (q: Seg) => Seg[]): DrawingLine[] {
  const { start: a, end: b } = line.line;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < JOIN_TOL * JOIN_TOL) return [line];
  const len = Math.sqrt(len2);
  const off = (p: Point2D) => Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) / len;
  const along = (p: Point2D) => ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  /** The spans of `line` that `segs` run along, each with how far its segment strays from the line. */
  const spansOf = (segs: Seg[]): [number, number, number][] => segs.flatMap((s): [number, number, number][] => {
    const fit = Math.max(off(s.a), off(s.b));
    if (fit > JOIN_CONTACT) return [];
    const t0 = Math.max(0, Math.min(along(s.a), along(s.b)));
    const t1 = Math.min(1, Math.max(along(s.a), along(s.b)));
    return t1 - t0 > 1e-9 ? [[t0, t1, fit]] : [];
  });
  const cut = spansOf(interior({ a, b }));
  if (cut.length === 0) return [line];
  const keep = spansOf(stroked({ a, b }));
  const spans: [number, number][] = [];
  for (const [t0, t1, fit] of cut) {
    let parts: [number, number][] = [[t0, t1]];
    for (const [k0, k1, kFit] of keep) {
      if (kFit > fit + JOIN_TOL) continue;
      parts = parts.flatMap(([p0, p1]): [number, number][] =>
        ([[p0, Math.min(p1, k0)], [Math.max(p0, k1), p1]] as [number, number][]).filter(([u, v]) => v > u));
    }
    spans.push(...parts);
  }
  if (spans.length === 0) return [line];
  spans.sort((p, q) => p[0] - q[0]);
  const at = (t: number): Point2D => ({ x: a.x + dx * t, y: a.y + dy * t });
  const d0 = line.depth;
  const d1 = line.depthEnd ?? line.depth;
  const depthAt = (t: number): number => (t === 0 ? d0 : t === 1 ? d1 : d0 + (d1 - d0) * t);
  /** The part of `line` from `t0` to `t1`, with its depth taken at its own ends. */
  const piece = (t0: number, t1: number): DrawingLine => {
    const out: DrawingLine = { ...line, line: { start: at(t0), end: at(t1) }, depth: depthAt(t0) };
    const depthEnd = depthAt(t1);
    if (depthEnd !== out.depth) out.depthEnd = depthEnd;
    else delete out.depthEnd;
    return out;
  };
  const out: DrawingLine[] = [];
  let from = 0;
  const minT = JOIN_TOL / len;
  for (const [t0, t1] of spans) {
    if (t0 - from > minT) out.push(piece(from, t0));
    from = Math.max(from, t1);
  }
  if (1 - from > minT) out.push(piece(from, 1));
  return out;
}

/** The segments of `polygon`'s rings, one per ring edge. */
function ringSegments(polygon: DrawingPolygon): Seg[] {
  return [polygon.polygon.outer, ...polygon.polygon.holes].flatMap((ring) =>
    ring.map((a, i) => ({ a, b: ring[(i + 1) % ring.length] })));
}

/**
 * `polygons` with the like ones joined where they meet (see the module docs),
 * and `cutLines` without the joined elements' lines inside the joined regions.
 * The same arrays when nothing joins. `trim` takes the same parts out of other
 * lines of the drawing, for a caller that changes the lines after joining
 * (merging them would bridge a gap the trimming made).
 */
export function joinLikeCuts(
  polygons: DrawingPolygon[],
  cutLines: DrawingLine[],
  keyOf: LikeCutKey = sameMaterialCutKey,
): { polygons: DrawingPolygon[]; cutLines: DrawingLine[]; trim: (lines: DrawingLine[]) => DrawingLine[] } {
  const groups = new Map<string, number[]>();
  polygons.forEach((p, i) => {
    const k = keyOf(p);
    if (k === null || k === undefined) return;
    const g = groups.get(k);
    if (g) g.push(i); else groups.set(k, [i]);
  });
  const outlines = new Map<number, OutlineRun[]>();
  /** Per changed polygon, its pieces inside the joined region; per polygon of a joined cluster, the pieces still stroked. */
  const interiorOf = new Map<number, Seg[]>();
  const keptOf = new Map<number, Seg[]>();
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    for (const cluster of clusters(members, (i) => boxOf(polygons[i].polygon.outer, JOIN_CONTACT))) {
      if (cluster.length < 2) continue;
      const pieces = joinPieces(cluster.map((i) => polygons[i].polygon));
      if (!pieces) continue;
      cluster.forEach((index, f) => {
        keptOf.set(index, pieces.kept[f].flat());
        if (!pieces.changed[f]) return;
        outlines.set(index, pieces.kept[f].flatMap(runsOf));
        interiorOf.set(index, pieces.interior[f]);
      });
    }
  }
  if (outlines.size === 0) return { polygons, cutLines, trim: (lines) => lines };

  // An element's line is trimmed only where no other polygon of the element (another layer) still strokes it:
  // its lines do not say which layer they bound.
  const ofEntity = new Map<string, number[]>();
  polygons.forEach((p, i) => { const k = entityKey(p); const l = ofEntity.get(k); if (l) l.push(i); else ofEntity.set(k, [i]); });
  /** What polygon `i` still strokes: its kept pieces when joined, else its rings. */
  const strokedBy = (i: number): Seg[] => keptOf.get(i) ?? ringSegments(polygons[i]);
  const interior = new Map<string, Seg[]>();
  for (const [index, segs] of interiorOf) {
    const k = entityKey(polygons[index]);
    const others = ofEntity.get(k)!.filter((o) => o !== index).flatMap(strokedBy);
    const removable = segs.filter((s) => {
      const m = { x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2 };
      return !others.some((o) => onSegment(m, o.a, o.b));
    });
    if (removable.length > 0) interior.set(k, [...(interior.get(k) ?? []), ...removable]);
  }
  // Every segment belongs to one element: its interior pieces, and what the element still strokes.
  const ownerOf = new Map<Seg, string>();
  const stroked: Seg[] = [];
  for (const [k, segs] of interior) {
    for (const s of segs) ownerOf.set(s, k);
    for (const s of ofEntity.get(k)!.flatMap(strokedBy)) { ownerOf.set(s, k); stroked.push(s); }
  }
  const near = segmentGrid([...interior.values()].flat());
  const nearStroked = segmentGrid(stroked);
  const trim = (lines: DrawingLine[]): DrawingLine[] => lines.flatMap((l) => {
    const k = entityKey(l);
    if (l.category !== 'cut' || l.openSurfaceCut || !interior.has(k)) return [l];
    const mine = (segs: Seg[]) => segs.filter((s) => ownerOf.get(s) === k);
    return withoutSpans(l, (q) => mine(near(q)), (q) => mine(nearStroked(q)));
  });
  return {
    polygons: polygons.map((p, i) => (outlines.has(i) ? { ...p, outline: outlines.get(i) } : p)),
    cutLines: trim(cutLines),
    trim,
  };
}
