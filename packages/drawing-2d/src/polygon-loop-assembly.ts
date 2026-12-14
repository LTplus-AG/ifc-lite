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

/**
 * Build a single loop starting from a segment.
 *
 * BIDIRECTIONAL: the chain is extended from BOTH ends (append at the tail,
 * prepend at the head) until neither end finds a connecting segment. A purely
 * forward walk strands segments when it starts mid-chain — fatal for an OPEN
 * contour, which is exactly what a material-layer band is now that the slicer
 * no longer caps the interface planes (the cap was a doubled, non-watertight
 * 3D sheet). A cap-free band's section is a U (outer face + the two end
 * strips); extending from both ends assembles all of it, and the implicit
 * head→tail closing chord of the returned ring IS the interface line the cap
 * used to draw — so per-layer section fills are unchanged. Genuinely closed
 * cross-sections still close here (tail meets head) and return identically.
 */
export function buildSingleLoop(
  segments: Segment2D[],
  startIdx: number,
  tolerance: number,
): { points: Point2D[]; closed: boolean } | null {
  const startSeg = segments[startIdx];
  startSeg.used = true;

  const points: Point2D[] = [startSeg.start, startSeg.end];

  const maxIterations = segments.length;
  let iterations = 0;

  while (iterations < maxIterations) {
    iterations++;

    const head = points[0];
    const tail = points[points.length - 1];

    // Closed ring: the tail has come back to the head. Drop the duplicate
    // endpoint and return the closed loop (the pre-existing behaviour).
    if (points.length >= 3 && point2DDistance(tail, head) < tolerance) {
      points.pop();
      return { points, closed: true };
    }

    // Prefer extending the tail forward.
    const tailIdx = findConnectingSegment(segments, tail, tolerance);
    if (tailIdx !== -1) {
      const seg = segments[tailIdx];
      seg.used = true;
      const next =
        point2DDistance(seg.start, tail) < tolerance ? seg.end : seg.start;
      points.push(next);
      continue;
    }

    // Otherwise extend the head backward.
    const headIdx = findConnectingSegment(segments, head, tolerance);
    if (headIdx !== -1) {
      const seg = segments[headIdx];
      seg.used = true;
      const prev =
        point2DDistance(seg.start, head) < tolerance ? seg.end : seg.start;
      points.unshift(prev);
      continue;
    }

    // Neither end extends: an OPEN contour (a cap-free layer band, or genuinely
    // open geometry).
    break;
  }

  return points.length >= 2 ? { points, closed: false } : null;
}

/**
 * Find an unused segment that connects to the given point
 */
function findConnectingSegment(segments: Segment2D[], point: Point2D, tolerance: number): number {
  let bestIdx = -1;
  let bestDist = tolerance;

  for (let i = 0; i < segments.length; i++) {
    if (segments[i].used) continue;

    const seg = segments[i];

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
  if (loops.length === 0) return [];

  // Sort by absolute area (largest first). The parent search below only
  // considers EARLIER (larger-or-equal-area) loops as containers: a genuine
  // container can never be smaller than what it contains, and restricting
  // parents to earlier indices keeps the relation acyclic even when
  // overlapping or duplicate loops make the single-point containment test
  // mutual (A "contains" B's start point and B "contains" A's) — without it
  // the ancestor walk below would spin forever on such input.
  const sorted = [...loops].sort((a, b) => Math.abs(b.area) - Math.abs(a.area));
  const n = sorted.length;

  // Nearest containing ancestor: walking earlier loops from smallest area
  // upward, the first one that contains this loop. -1 = top-level.
  const parent: number[] = new Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    for (let j = i - 1; j >= 0; j--) {
      if (isLoopContainedIn(sorted[i].points, sorted[j].points)) {
        parent[i] = j;
        break;
      }
    }
  }

  // Nesting depth = length of the ancestor chain to the top level.
  const depth: number[] = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    let d = 0;
    let p = parent[i];
    while (p !== -1) {
      d++;
      p = parent[p];
    }
    depth[i] = d;
  }

  const result: Array<{ outer: Point2D[]; holes: Point2D[][] }> = [];

  for (let i = 0; i < n; i++) {
    if (depth[i] % 2 !== 0) continue; // holes are emitted as part of their parent below

    const outerPoints = ensureCCW(sorted[i].points);
    const holes: Point2D[][] = [];

    for (let j = 0; j < n; j++) {
      if (parent[j] === i && depth[j] % 2 === 1) {
        holes.push(ensureCW(sorted[j].points));
      }
    }

    result.push({ outer: outerPoints, holes });
  }

  return result;
}

/**
 * Check if a loop is contained within another loop
 * Uses point-in-polygon test on the first point
 */
function isLoopContainedIn(inner: Point2D[], outer: Point2D[]): boolean {
  // Test the first point of inner against outer
  const testPoint = inner[0];
  return pointInPolygon(testPoint, outer);
}

/**
 * Ray casting point-in-polygon test
 */
function pointInPolygon(point: Point2D, polygon: Point2D[]): boolean {
  let inside = false;
  const n = polygon.length;

  for (let i = 0, j = n - 1; i < n; j = i++) {
    const pi = polygon[i];
    const pj = polygon[j];

    if (
      pi.y > point.y !== pj.y > point.y &&
      point.x < ((pj.x - pi.x) * (point.y - pi.y)) / (pj.y - pi.y) + pi.x
    ) {
      inside = !inside;
    }
  }

  return inside;
}
