/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A face whose bounds are all `IfcFaceOuterBound` loops. AxisVM writes a structural slab this way:
 * one face of dozens of outer-bound triangles and no inner bound (#9945). Each loop that lies in no
 * other loop is a region of the face; a loop inside another loop is that loop's opening (a writer
 * that tags an opening as an outer bound), and a loop inside an opening is a region again.
 * Pure geometry in world metres; internal to `structural-item-geometry.ts`.
 */

import { cross, dot, normalize, sub, type Vec3 } from './structural-item-geometry.js';

/** Twice-signed-area magnitude of a ring, from its vector area; zero for a sliver or a line. */
export function ringArea(ring: readonly Vec3[]): number {
  let sum: Vec3 = [0, 0, 0];
  for (let i = 1; i + 1 < ring.length; i++) {
    const c = cross(sub(ring[i], ring[0]), sub(ring[i + 1], ring[0]));
    sum = [sum[0] + c[0], sum[1] + c[1], sum[2] + c[2]];
  }
  return Math.hypot(...sum) / 2;
}

/** One region of a face: its outer ring and the openings in it. */
export interface FaceRegion {
  polygon: Vec3[];
  innerBounds: Vec3[][];
}

type Flat = readonly (readonly [number, number])[];

/** Even-odd point-in-polygon in 2D. */
function inside([x, y]: readonly [number, number], poly: Flat): boolean {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

/** Whether a point lies on the boundary of a polygon, to a tolerance relative to its size. */
function onBoundary([x, y]: readonly [number, number], poly: Flat, precomputedScale?: number): boolean {
  let scale = precomputedScale ?? 1;
  if (precomputedScale === undefined) {
    for (let i = 0; i < poly.length; i++) {
      const ax = Math.abs(poly[i][0]);
      const ay = Math.abs(poly[i][1]);
      if (ax > scale) scale = ax;
      if (ay > scale) scale = ay;
    }
  }
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [ax, ay] = poly[j];
    const [ex, ey] = [poly[i][0] - ax, poly[i][1] - ay];
    const t = Math.max(0, Math.min(1, ((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey || 1)));
    if (Math.hypot(x - ax - t * ex, y - ay - t * ey) <= 1e-9 * scale) return true;
  }
  return false;
}

/** Whether segments ab and cd cross at a point interior to both (touching and overlapping do not count). */
function crosses(a: readonly [number, number], b: readonly [number, number], c: readonly [number, number], d: readonly [number, number]): boolean {
  const side = (p: readonly [number, number], q: readonly [number, number], r: readonly [number, number]) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  const [s1, s2, s3, s4] = [side(a, b, c), side(a, b, d), side(c, d, a), side(c, d, b)];
  return s1 * s2 < 0 && s3 * s4 < 0;
}

/** Whether every edge of `ring` stays in `outer`: no edge crosses an edge of `outer`, and each edge midpoint is in or on it. */
function stays(ring: Flat, outer: Flat): boolean {
  return ring.every((p, k) => {
    const q = ring[(k + 1) % ring.length];
    const mid: readonly [number, number] = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
    return (inside(mid, outer) || onBoundary(mid, outer)) && outer.every((c, m) => !crosses(p, q, c, outer[(m + 1) % outer.length]));
  });
}

/** Whether no part of `outer`'s boundary enters the interior of `ring`: each outer edge has its endpoint and midpoint
 *  outside or on `ring` (a proper crossing is refused by `stays`, and crossing is symmetric). A ring inside the outer loop
 *  cannot contain a piece of it, whether a vertex or a thin slit whose ends touch the ring's boundary. */
function clear(outer: Flat, ring: Flat): boolean {
  const strictlyInside = (p: readonly [number, number]) => inside(p, ring) && !onBoundary(p, ring);
  return outer.every((v, k) => {
    const w = outer[(k + 1) % outer.length];
    return !strictlyInside(v) && !strictlyInside([(v[0] + w[0]) / 2, (v[1] + w[1]) / 2]);
  });
}

/** Max edge-pair work for nested-region containment checks. */
const MAX_REGION_EDGE_PAIRS = 1_000_000;
/** Max grid-indexed edge tests per ring pair for adversarial overlapping polygons. */
const MAX_GRID_EDGE_OPS = 4_000_000;
/** Max edge checks across scanlines in `interiorPoint`. */
const MAX_INTERIOR_SCANLINE_EDGES = 200_000;

/** A point inside a simple polygon: the midpoint of the first span of a scanline between two vertex heights (even-odd). */
function interiorPoint(poly: Flat): readonly [number, number] {
  const heightSet = new Set<number>();
  for (let i = 0; i < poly.length; i++) heightSet.add(poly[i][1]);
  const heights = [...heightSet].sort((a, b) => a - b);
  const maxRows = Math.max(1, Math.floor(MAX_INTERIOR_SCANLINE_EDGES / Math.max(poly.length, 1)));
  const step = heights.length > 1 ? Math.max(1, Math.floor((heights.length - 1) / maxRows)) : 1;
  for (let k = 1; k < heights.length; k += step) {
    const y = (heights[k - 1] + heights[k]) / 2;
    const xs: number[] = [];
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i];
      const [xj, yj] = poly[j];
      if ((yi > y) !== (yj > y)) xs.push(((xj - xi) * (y - yi)) / (yj - yi) + xi);
    }
    xs.sort((a, b) => a - b);
    if (xs.length >= 2 && xs[1] - xs[0] > 1e-12) return [(xs[0] + xs[1]) / 2, y];
  }
  return poly[0];
}

const area = (poly: Flat): number => {
  let twice = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) twice += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
  return Math.abs(twice) / 2;
};

interface EdgeGrid {
  poly: Flat;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  ySpan: number;
  tol: number;
  strips: number[][];
  longEdges: number[];
}

function stripIndex(y: number, minY: number, ySpan: number, count: number): number {
  if (!(ySpan > 0)) return 0;
  const idx = Math.floor(((y - minY) / ySpan) * count);
  return idx < 0 ? 0 : idx >= count ? count - 1 : idx;
}

function buildEdgeGrid(poly: Flat, box: readonly [number, number, number, number], scale: number): EdgeGrid {
  const [minX, maxX, minY, maxY] = box;
  const ySpan = maxY - minY;
  const count = Math.min(512, Math.max(16, Math.ceil(Math.sqrt(poly.length) * 4)));
  const strips: number[][] = Array.from({ length: count }, () => []);
  const longEdges: number[] = [];
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const y0 = poly[j][1];
    const y1 = poly[i][1];
    const s0 = stripIndex(Math.min(y0, y1), minY, ySpan, count);
    const s1 = stripIndex(Math.max(y0, y1), minY, ySpan, count);
    if (s1 - s0 <= 4) {
      for (let s = s0; s <= s1; s++) strips[s].push(i);
    } else {
      longEdges.push(i);
    }
  }
  return { poly, minX, maxX, minY, maxY, ySpan, tol: 1e-9 * scale, strips, longEdges };
}

function insideGrid(x: number, y: number, grid: EdgeGrid, ops: { n: number }): boolean {
  if (x < grid.minX || x > grid.maxX || y < grid.minY || y > grid.maxY) return false;
  const { poly, strips, longEdges } = grid;
  const n = poly.length;
  let hit = false;
  const check = (edges: readonly number[]) => {
    ops.n += edges.length;
    for (let k = 0; k < edges.length; k++) {
      const i = edges[k];
      const j = i === 0 ? n - 1 : i - 1;
      const [xi, yi] = poly[i];
      const [xj, yj] = poly[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
    }
  };
  check(strips[stripIndex(y, grid.minY, grid.ySpan, strips.length)]);
  if (longEdges.length > 0) check(longEdges);
  return hit;
}

function onBoundaryGrid(x: number, y: number, grid: EdgeGrid, ops: { n: number }): boolean {
  const tol = grid.tol;
  if (x < grid.minX - tol || x > grid.maxX + tol || y < grid.minY - tol || y > grid.maxY + tol) return false;
  const { poly, strips, longEdges } = grid;
  const n = poly.length;
  const s0 = stripIndex(y - tol, grid.minY, grid.ySpan, strips.length);
  const s1 = stripIndex(y + tol, grid.minY, grid.ySpan, strips.length);
  const check = (edges: readonly number[]) => {
    ops.n += edges.length;
    for (let k = 0; k < edges.length; k++) {
      const i = edges[k];
      const j = i === 0 ? n - 1 : i - 1;
      const [ax, ay] = poly[j];
      const ex = poly[i][0] - ax;
      const ey = poly[i][1] - ay;
      const t = Math.max(0, Math.min(1, ((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey || 1)));
      if (Math.hypot(x - ax - t * ex, y - ay - t * ey) <= tol) return true;
    }
    return false;
  };
  for (let s = s0; s <= s1; s++) {
    if (check(strips[s])) return true;
  }
  return longEdges.length > 0 && check(longEdges);
}

function anyEdgeCrossesGrid(
  a: readonly [number, number],
  b: readonly [number, number],
  grid: EdgeGrid,
  ops: { n: number },
): boolean {
  const loX = Math.min(a[0], b[0]);
  const hiX = Math.max(a[0], b[0]);
  const loY = Math.min(a[1], b[1]);
  const hiY = Math.max(a[1], b[1]);
  if (hiX < grid.minX || loX > grid.maxX || hiY < grid.minY || loY > grid.maxY) return false;
  const { poly, strips, longEdges } = grid;
  const n = poly.length;
  const s0 = stripIndex(loY, grid.minY, grid.ySpan, strips.length);
  const s1 = stripIndex(hiY, grid.minY, grid.ySpan, strips.length);
  const check = (edges: readonly number[]) => {
    ops.n += edges.length;
    for (let k = 0; k < edges.length; k++) {
      const i = edges[k];
      const j = i === 0 ? n - 1 : i - 1;
      const c = poly[j];
      const d = poly[i];
      if (Math.max(c[0], d[0]) < loX || Math.min(c[0], d[0]) > hiX) continue;
      if (crosses(a, b, c, d)) return true;
    }
    return false;
  };
  for (let s = s0; s <= s1; s++) {
    if (check(strips[s])) return true;
    if (ops.n > MAX_GRID_EDGE_OPS) return false;
  }
  return longEdges.length > 0 && check(longEdges);
}

/** Exact Y-strip-indexed containment check for large polygons, preserving full boundary/slit detection without O(N*M) stalls. */
function containsIndexed(ring: Flat, outer: Flat, ringGrid: EdgeGrid, outerGrid: EdgeGrid): boolean {
  const ops = { n: 0 };
  for (let k = 0; k < ring.length; k++) {
    const p = ring[k];
    const q = ring[(k + 1) % ring.length];
    if (!(insideGrid(p[0], p[1], outerGrid, ops) || onBoundaryGrid(p[0], p[1], outerGrid, ops))) return false;
    const mx = (p[0] + q[0]) / 2;
    const my = (p[1] + q[1]) / 2;
    if (!(insideGrid(mx, my, outerGrid, ops) || onBoundaryGrid(mx, my, outerGrid, ops))) return false;
    if (anyEdgeCrossesGrid(p, q, outerGrid, ops)) return false;
    if (ops.n > MAX_GRID_EDGE_OPS) return false;
  }
  const strictlyInsideRing = (x: number, y: number) =>
    x >= ringGrid.minX && x <= ringGrid.maxX && y >= ringGrid.minY && y <= ringGrid.maxY
    && insideGrid(x, y, ringGrid, ops) && !onBoundaryGrid(x, y, ringGrid, ops);
  for (let k = 0; k < outer.length; k++) {
    const v = outer[k];
    const w = outer[(k + 1) % outer.length];
    if (strictlyInsideRing(v[0], v[1]) || strictlyInsideRing((v[0] + w[0]) / 2, (v[1] + w[1]) / 2)) return false;
    if (ops.n > MAX_GRID_EDGE_OPS) return false;
  }
  return true;
}

/**
 * The regions of a face written as `rings`, in file order of their outer rings. One ring is one
 * region. Rings are projected on the plane of the largest one; null when they do not share a plane
 * (or the largest has none), which no planar face does, so the caller keeps its single-polygon reading.
 */
export function faceRegionsOfOuterBounds(allRings: readonly Vec3[][]): FaceRegion[] | null {
  // A loop with no area (collinear points) bounds nothing; judged against its own extent, so a tiny loop is still a loop.
  const rings = allRings.filter((ring) => {
    if (ring.length < 3) return false;
    let lo0 = ring[0][0], lo1 = ring[0][1], lo2 = ring[0][2];
    let hi0 = lo0, hi1 = lo1, hi2 = lo2;
    for (let i = 1; i < ring.length; i++) {
      const [x, y, z] = ring[i];
      if (x < lo0) lo0 = x; if (x > hi0) hi0 = x;
      if (y < lo1) lo1 = y; if (y > hi1) hi1 = y;
      if (z < lo2) lo2 = z; if (z > hi2) hi2 = z;
    }
    return ringArea(ring) > 1e-9 * Math.hypot(hi0 - lo0, hi1 - lo1, hi2 - lo2) ** 2;
  });
  if (rings.length === 0) return null;
  if (rings.length < 2) return rings.map((polygon) => ({ polygon, innerBounds: [] }));
  const reference = rings.reduce((best, ring) => (ringArea(ring) > ringArea(best) ? ring : best), rings[0]);
  let normal: Vec3 | null = null;
  for (let i = 1; i + 1 < reference.length && !normal; i++) {
    normal = normalize(cross(sub(reference[i], reference[0]), sub(reference[i + 1], reference[0])));
  }
  // The x axis runs to the first vertex that differs from the origin (a repeated first vertex gives a zero edge).
  const x = normal && normalize(sub(reference.find((p) => p[0] !== reference[0][0] || p[1] !== reference[0][1] || p[2] !== reference[0][2]) ?? reference[0], reference[0]));
  if (!normal || !x) return null;
  // Every loop must lie in the plane of the reference loop; a loop in another plane would be projected onto it wrongly.
  let extent = 1e-9;
  for (let i = 1; i < reference.length; i++) {
    const d = Math.hypot(reference[i][0] - reference[0][0], reference[i][1] - reference[0][1], reference[i][2] - reference[0][2]);
    if (d > extent) extent = d;
  }
  if (rings.some((ring) => ring.some((p) => Math.abs(dot(sub(p, reference[0]), normal!)) > 1e-6 * extent + 1e-9))) return null;
  const y = cross(normal, x);
  const flat = rings.map((ring): Flat => ring.map((p) => [dot(sub(p, reference[0]), x), dot(sub(p, reference[0]), y)] as const));
  const areas = flat.map(area);
  const boxes = flat.map((ring) => {
    let minX = ring[0][0], maxX = minX, minY = ring[0][1], maxY = minY;
    for (let i = 1; i < ring.length; i++) {
      const [px, py] = ring[i];
      if (px < minX) minX = px; if (px > maxX) maxX = px;
      if (py < minY) minY = py; if (py > maxY) maxY = py;
    }
    return [minX, maxX, minY, maxY] as const;
  });
  const scales = boxes.map(([minX, maxX, minY, maxY]) =>
    Math.max(Math.abs(minX), Math.abs(maxX), Math.abs(minY), Math.abs(maxY), 1));
  const middle = flat.map(interiorPoint);
  const boxTol = 1e-6 * extent + 1e-9;
  const grids: Array<EdgeGrid | undefined> = new Array(flat.length);
  const gridOf = (idx: number): EdgeGrid => (grids[idx] ??= buildEdgeGrid(flat[idx], boxes[idx], scales[idx]));
  const containers: number[][] = [];
  for (let i = 0; i < flat.length; i++) {
    const ring = flat[i];
    const [iMinX, iMaxX, iMinY, iMaxY] = boxes[i];
    const parents: number[] = [];
    for (let j = 0; j < flat.length; j++) {
      if (j === i || !(areas[j] > areas[i])) continue;
      const [jMinX, jMaxX, jMinY, jMaxY] = boxes[j];
      if (iMinX < jMinX - boxTol || iMaxX > jMaxX + boxTol || iMinY < jMinY - boxTol || iMaxY > jMaxY + boxTol) continue;
      if (!inside(middle[i], flat[j])) continue;
      const contained = ring.length * flat[j].length > MAX_REGION_EDGE_PAIRS
        ? containsIndexed(ring, flat[j], gridOf(i), gridOf(j))
        : ring.every((p) => inside(p, flat[j]) || onBoundary(p, flat[j], scales[j]))
          && stays(ring, flat[j]) && clear(flat[j], ring);
      if (contained) parents.push(j);
    }
    containers.push(parents);
  }
  const regions = new Map<number, FaceRegion>();
  rings.forEach((polygon, i) => { if (containers[i].length % 2 === 0) regions.set(i, { polygon, innerBounds: [] }); });
  rings.forEach((polygon, i) => {
    if (containers[i].length % 2 === 0) return;
    // An opening belongs to the smallest loop around it.
    const owner = containers[i].reduce((best, j) => (areas[j] < areas[best] ? j : best));
    regions.get(owner)?.innerBounds.push(polygon);
  });
  return [...regions.values()];
}
