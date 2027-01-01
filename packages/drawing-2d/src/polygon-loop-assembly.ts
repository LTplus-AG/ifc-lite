/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Loop assembly and outer/hole classification helpers for {@link PolygonBuilder}.
 */

import type { Point2D } from './types.js';
import type { PolygonLoop } from './polygon-open-bands.js';
import { point2DDistance, ensureCCW, ensureCW } from './math.js';

/** 2D cut segment tracked during greedy loop construction. */
export interface Segment2D {
  start: Point2D;
  end: Point2D;
  used: boolean;
}

/** Segments joined end to end: a closed ring, or open at both ends. */
export interface SegmentChain {
  points: Point2D[];
  closed: boolean;
}

/** Spatial hash grid threshold — below this segment count a direct scan is faster. */
const GRID_THRESHOLD = 16;
/** Max safe cell coordinate before falling back to linear scan to avoid integer precision loss. */
const MAX_CELL_COORD = 1e15;

function hashCell(cx: number, cy: number): number {
  return Math.imul(cx | 0, 73856093) ^ Math.imul(cy | 0, 19349663);
}

/**
 * Uniform spatial hash grid over segment endpoints with cell size = `tolerance`.
 * Any endpoint within `< tolerance` of a query point must lie in its 3×3 cell
 * neighbourhood. Lazily compacts used entries so each segment is visited O(1)
 * times overall while preserving exact distance + lowest-index tie-breaking.
 */
class SegmentEndpointGrid {
  private readonly buckets = new Map<number, number[]>();
  private readonly cellSize: number;

  constructor(
    private readonly segments: Segment2D[],
    private readonly tolerance: number,
  ) {
    // Cell width 2 * tolerance guarantees any two endpoints within `< tolerance`
    // fall within ±1 cell even under floating-point division rounding.
    this.cellSize = tolerance * 2;
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      if (seg.used) continue;
      this.insert(seg.start, i * 2);
      this.insert(seg.end, i * 2 + 1);
    }
  }

  private insert(pt: Point2D, entry: number): void {
    const cx = Math.floor(pt.x / this.cellSize);
    const cy = Math.floor(pt.y / this.cellSize);
    const key = hashCell(cx, cy);
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = [entry];
      this.buckets.set(key, bucket);
    } else {
      bucket.push(entry);
    }
  }

  findConnecting(point: Point2D): number {
    const tol = this.tolerance;
    const cx = Math.floor(point.x / this.cellSize);
    const cy = Math.floor(point.y / this.cellSize);
    let bestIdx = -1;
    let bestDist = tol;

    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const bucket = this.buckets.get(hashCell(cx + dx, cy + dy));
        if (!bucket) continue;
        for (let k = 0; k < bucket.length; ) {
          const entry = bucket[k];
          const segIdx = (entry - (entry & 1)) / 2;
          const seg = this.segments[segIdx];
          if (seg.used) {
            const last = bucket.length - 1;
            if (k < last) bucket[k] = bucket[last];
            bucket.pop();
            continue;
          }
          k++;
          const pt = (entry & 1) === 0 ? seg.start : seg.end;
          const dist = point2DDistance(pt, point);
          if (dist < bestDist || (bestIdx !== -1 && dist === bestDist && segIdx < bestIdx)) {
            bestDist = dist;
            bestIdx = segIdx;
          }
        }
      }
    }
    return bestIdx;
  }
}

function canUseGrid(segments: Segment2D[], tolerance: number): boolean {
  const cellSize = tolerance * 2;
  if (segments.length < GRID_THRESHOLD || !(tolerance > 0) || !Number.isFinite(cellSize)) return false;
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    const sx = s.start.x / cellSize;
    const sy = s.start.y / cellSize;
    const ex = s.end.x / cellSize;
    const ey = s.end.y / cellSize;
    if (
      !Number.isFinite(sx) || !Number.isFinite(sy) ||
      !Number.isFinite(ex) || !Number.isFinite(ey) ||
      Math.abs(sx) > MAX_CELL_COORD || Math.abs(sy) > MAX_CELL_COORD ||
      Math.abs(ex) > MAX_CELL_COORD || Math.abs(ey) > MAX_CELL_COORD
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Assemble all chains from `segments` using a monotonic unused-segment cursor
 * and an endpoint spatial hash grid (O(M) instead of O(M²)).
 *
 * `nearerEnd` is for segments shorter than the weld tolerance, both ends of which are within
 * reach of the chain: each is entered by its nearer end, a chain goes on where the next segment
 * is nearest, and it only closes once it has been farther away than the tolerance. Otherwise such
 * a segment is entered by its start, which can lead the chain back to where it came from, a few
 * of them in a row close on the spot, and a real corner next to one is passed by.
 */
export function assembleSegmentChains(
  segments: Segment2D[],
  tolerance: number,
  nearerEnd = false,
): SegmentChain[] {
  const chains: SegmentChain[] = [];
  const grid = canUseGrid(segments, tolerance)
    ? new SegmentEndpointGrid(segments, tolerance)
    : null;

  for (let startIdx = 0; startIdx < segments.length; startIdx++) {
    if (segments[startIdx].used) continue;
    const chain = buildSingleChain(segments, startIdx, tolerance, grid, nearerEnd);
    if (chain) chains.push(chain);
  }

  return chains;
}

/**
 * Build a single loop starting from a segment.
 *
 * BIDIRECTIONAL: the chain is extended from BOTH ends (append at the tail,
 * prepend at the head) until neither end finds a connecting segment. Head
 * extensions accumulate into a separate reversed stack so prepending is O(1)
 * instead of O(L) array shifts.
 */
function buildSingleChain(
  segments: Segment2D[],
  startIdx: number,
  tolerance: number,
  grid: SegmentEndpointGrid | null,
  nearerEnd: boolean,
): SegmentChain | null {
  const startSeg = segments[startIdx];
  startSeg.used = true;

  const headPoints: Point2D[] = [];
  const tailPoints: Point2D[] = [startSeg.start, startSeg.end];

  let hasLeft = !nearerEnd || point2DDistance(startSeg.start, startSeg.end) >= tolerance;

  const connecting = (point: Point2D): number => (grid ? grid.findConnecting(point) : findConnectingSegment(segments, point, tolerance));

  const maxIterations = segments.length;
  let iterations = 0;

  while (iterations < maxIterations) {
    iterations++;

    const head = headPoints.length > 0 ? headPoints[headPoints.length - 1] : tailPoints[0];
    const tail = tailPoints[tailPoints.length - 1];
    const totalLen = headPoints.length + tailPoints.length;

    // Closed ring: the tail has come back to the head. Drop the duplicate
    // endpoint and return the closed loop (the pre-existing behaviour).
    if (hasLeft && totalLen >= 3 && point2DDistance(tail, head) < tolerance) {
      tailPoints.pop();
      return { points: combineEndpoints(headPoints, tailPoints), closed: true };
    }

    // Prefer extending the tail forward, otherwise the head backward.
    let found = connecting(tail), atTail = found !== -1;
    if (found === -1 || (nearerEnd && gap(segments[found], tail) > 0)) {
      const atHead = connecting(head);
      if (atHead !== -1 && (found === -1 || gap(segments[atHead], head) < gap(segments[found], tail))) {
        found = atHead;
        atTail = false;
      }
    }
    if (found !== -1) {
      const seg = segments[found];
      seg.used = true;
      const next = farEnd(seg, atTail ? tail : head, tolerance, nearerEnd);
      (atTail ? tailPoints : headPoints).push(next);
      hasLeft ||= point2DDistance(next, atTail ? head : tail) >= tolerance;
      continue;
    }

    // Neither end extends: an OPEN contour (a cap-free layer band, or genuinely
    // open geometry).
    break;
  }

  const points = combineEndpoints(headPoints, tailPoints);
  return points.length >= 2 ? { points, closed: false } : null;
}

/** How far the nearer end of `seg` is from `point`. */
const gap = (seg: Segment2D, point: Point2D): number => Math.min(point2DDistance(seg.start, point), point2DDistance(seg.end, point));

/** The end of `seg` that a chain arriving at `from` leaves by (`nearerEnd`: see {@link assembleSegmentChains}). */
function farEnd(seg: Segment2D, from: Point2D, tolerance: number, nearerEnd: boolean): Point2D {
  const toStart = point2DDistance(seg.start, from);
  const byStart = nearerEnd ? toStart <= point2DDistance(seg.end, from) : toStart < tolerance;
  return byStart ? seg.end : seg.start;
}

function combineEndpoints(headPoints: Point2D[], tailPoints: Point2D[]): Point2D[] {
  if (headPoints.length === 0) return tailPoints;
  headPoints.reverse();
  for (let i = 0; i < tailPoints.length; i++) {
    headPoints.push(tailPoints[i]);
  }
  return headPoints;
}

/**
 * Find an unused segment that connects to the given point (small-input fallback).
 */
function findConnectingSegment(segments: Segment2D[], point: Point2D, tolerance: number): number {
  let bestIdx = -1;
  let bestDist = tolerance;

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (seg.used) continue;

    // Check start point
    const distStart = point2DDistance(seg.start, point);
    if (distStart < bestDist) {
      bestDist = distStart;
      bestIdx = i;
    }

    // Check end point
    const distEnd = point2DDistance(seg.end, point);
    if (distEnd < bestDist) {
      bestDist = distEnd;
      bestIdx = i;
    }
  }

  return bestIdx;
}

/**
 * Classify loops as outer boundaries or holes.
 *
 * Nesting can go more than one level deep — an island (e.g. a mullion
 * cross-section, or a column stub) fully inside a hole (a window opening,
 * a shaft) must become its OWN solid outer polygon, not a second hole of
 * the outermost boundary. Each loop's classification is therefore relative
 * to its NEAREST containing ancestor (the smallest-area loop that still
 * contains it), not the top-level outer: walk the ancestor chain to get a
 * nesting depth, then even depth (0, 2, 4, …) = solid outer boundary, odd
 * depth (1, 3, …) = hole of its immediate (even-depth) parent.
 */
export function classifyLoops(loops: PolygonLoop[]): Array<{ outer: Point2D[]; holes: Point2D[][] }> {
  const n = loops.length;
  if (n === 0) return [];

  // Sort by absolute area (largest first). The parent search below only
  // considers EARLIER (larger-or-equal-area) loops as containers.
  const sorted = [...loops].sort((a, b) => Math.abs(b.area) - Math.abs(a.area));

  // Precompute per-loop AABBs to reject disjoint containment checks in O(1).
  const minX = new Float64Array(n);
  const minY = new Float64Array(n);
  const maxX = new Float64Array(n);
  const maxY = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const pts = sorted[i].points;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (let k = 0; k < pts.length; k++) {
      const p = pts[k];
      if (p.x < x0) x0 = p.x;
      if (p.y < y0) y0 = p.y;
      if (p.x > x1) x1 = p.x;
      if (p.y > y1) y1 = p.y;
    }
    minX[i] = x0;
    minY[i] = y0;
    maxX[i] = x1;
    maxY[i] = y1;
  }

  // Nearest containing ancestor: walking earlier loops from smallest area
  // upward, the first one that contains this loop. -1 = top-level.
  const parent = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    const testPoint = sorted[i].points[0];
    const px = testPoint.x;
    const py = testPoint.y;
    for (let j = i - 1; j >= 0; j--) {
      if (px > maxX[j] || py < minY[j] || py > maxY[j] || px < minX[j] - 1e-9) {
        continue;
      }
      if (pointInPolygon(testPoint, sorted[j].points)) {
        parent[i] = j;
        break;
      }
    }
  }

  // Nesting depth = length of the ancestor chain to the top level.
  const depth = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    let d = 0;
    let p = parent[i];
    while (p !== -1) {
      d++;
      p = parent[p];
    }
    depth[i] = d;
  }

  // Group direct holes by their immediate even-depth parent in a single O(N) pass.
  const holesByParent: Array<Point2D[][] | null> = new Array(n).fill(null);
  for (let j = 0; j < n; j++) {
    if (depth[j] % 2 === 1) {
      const p = parent[j];
      let holes = holesByParent[p];
      if (!holes) {
        holes = [];
        holesByParent[p] = holes;
      }
      holes.push(ensureCW(sorted[j].points));
    }
  }

  const result: Array<{ outer: Point2D[]; holes: Point2D[][] }> = [];
  for (let i = 0; i < n; i++) {
    if (depth[i] % 2 !== 0) continue; // holes are emitted as part of their parent
    result.push({
      outer: ensureCCW(sorted[i].points),
      holes: holesByParent[i] ?? [],
    });
  }

  return result;
}

/**
 * Ray casting point-in-polygon test
 */
export function pointInPolygon(point: Point2D, polygon: Point2D[]): boolean {
  let inside = false;
  const n = polygon.length;
  const px = point.x;
  const py = point.y;

  for (let i = 0, j = n - 1; i < n; j = i++) {
    const pi = polygon[i];
    const pj = polygon[j];

    if (
      pi.y > py !== pj.y > py &&
      px < ((pj.x - pi.x) * (py - pi.y)) / (pj.y - pi.y) + pi.x
    ) {
      inside = !inside;
    }
  }

  return inside;
}
