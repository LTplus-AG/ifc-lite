/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * 2D segment/line geometry primitives for wall-axis snapping and crossing detection
 * in `auto-space-detect`. Pure math leaf module with zero internal dependencies.
 */

export type Vec2 = [number, number];

export interface Segment {
  a: Vec2;
  b: Vec2;
}

export const AUTO_SPACE_EPS = 1e-9;

/** Intersection of the two infinite lines through `a1→b1` and `a2→b2`; null if (near-)parallel. */
function lineIntersection(a1: Vec2, b1: Vec2, a2: Vec2, b2: Vec2): Vec2 | null {
  const d1x = b1[0] - a1[0], d1y = b1[1] - a1[1];
  const d2x = b2[0] - a2[0], d2y = b2[1] - a2[1];
  const denom = d1x * d2y - d1y * d2x;
  if (Math.abs(denom) < AUTO_SPACE_EPS) return null;
  const t = ((a2[0] - a1[0]) * d2y - (a2[1] - a1[1]) * d2x) / denom;
  return [a1[0] + t * d1x, a1[1] + t * d1y];
}

const MAX_GRID_CELLS_PER_SEG = 256;

function isSafeGridRange(x0: number, x1: number, y0: number, y1: number): boolean {
  if (
    !Number.isSafeInteger(x0) || !Number.isSafeInteger(x1)
    || !Number.isSafeInteger(y0) || !Number.isSafeInteger(y1)
    || !Number.isSafeInteger(x1 + 1) || !Number.isSafeInteger(y1 + 1)
  ) return false;
  const dx = x1 - x0 + 1;
  const dy = y1 - y0 + 1;
  return dx > 0 && dy > 0 && dx <= MAX_GRID_CELLS_PER_SEG && dy <= MAX_GRID_CELLS_PER_SEG && dx * dy <= MAX_GRID_CELLS_PER_SEG;
}

/**
 * Pull each wall-end onto the true line-intersection with the nearest crossing
 * wall within `tol`, so offset centrelines close into clean (e.g. rectangular)
 * rooms instead of trapezoids. Intersections use the original geometry; ends
 * with no crossing wall within `tol` are left as-is (leaks stay leaks).
 * Returns a fresh array — inputs untouched.
 */
export function snapCornersToIntersections(segments: Segment[], tol: number): Segment[] {
  const n = segments.length;
  if (n === 0) return [];
  const absTol = Math.abs(tol);
  if (n === 1 || !(absTol > 0)) return segments.map((s) => ({ a: s.a, b: s.b }));

  const tol2 = tol * tol;
  // By the triangle inequality, dist(e, p) < |tol| and dist(p, seg_j) <= |tol|
  // implies dist(e, seg_j) < 2 * |tol|. Add a 1e-9 IEEE-754 safety margin.
  const margin = 2 * absTol * (1 + 1e-9) + 1e-12;
  const minX = new Float64Array(n);
  const maxX = new Float64Array(n);
  const minY = new Float64Array(n);
  const maxY = new Float64Array(n);
  let lenSum = 0;
  for (let i = 0; i < n; i++) {
    const a = segments[i].a;
    const b = segments[i].b;
    const ax = a[0], ay = a[1], bx = b[0], by = b[1];
    minX[i] = ax < bx ? ax : bx;
    maxX[i] = ax > bx ? ax : bx;
    minY[i] = ay < by ? ay : by;
    maxY[i] = ay > by ? ay : by;
    lenSum += Math.hypot(bx - ax, by - ay);
  }

  const avgLen = lenSum / n;
  const cellSize = Math.max(margin, avgLen > 0 && Number.isFinite(avgLen) ? avgLen : margin);
  const invCell = 1 / cellSize;
  const cells = new Map<string, number[]>();
  const everywhere: number[] = [];

  for (let j = 0; j < n; j++) {
    const x0 = Math.floor((minX[j] - margin) * invCell);
    const x1 = Math.floor((maxX[j] + margin) * invCell);
    const y0 = Math.floor((minY[j] - margin) * invCell);
    const y1 = Math.floor((maxY[j] + margin) * invCell);
    if (!isSafeGridRange(x0, x1, y0, y1)) {
      everywhere.push(j);
      continue;
    }
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const key = `${cx},${cy}`;
        const bucket = cells.get(key);
        if (bucket) bucket.push(j);
        else cells.set(key, [j]);
      }
    }
  }

  const snapEnd = (e: Vec2, i: number): Vec2 => {
    const ex = e[0], ey = e[1];
    if (!Number.isFinite(ex) || !Number.isFinite(ey)) return e;
    const segI = segments[i];
    const ia = segI.a, ib = segI.b;
    const qx = Math.floor(ex * invCell);
    const qy = Math.floor(ey * invCell);
    const local = Number.isSafeInteger(qx) && Number.isSafeInteger(qy)
      ? cells.get(`${qx},${qy}`)
      : undefined;

    let best: Vec2 | null = null;
    let bestD2 = tol2;
    let bestJ = n;

    const testBucket = (bucket: readonly number[] | undefined): void => {
      if (!bucket) return;
      for (let k = 0; k < bucket.length; k++) {
        const j = bucket[k];
        if (j === i) continue;
        if (ex < minX[j] - margin || ex > maxX[j] + margin || ey < minY[j] - margin || ey > maxY[j] + margin) continue;
        const segJ = segments[j];
        const p = lineIntersection(ia, ib, segJ.a, segJ.b);
        if (!p) continue;
        // The intersection must lie near segment j's FINITE extent, not just its
        // infinite line — else a distant aligned wall could pull this end onto a
        // phantom corner and fabricate a room that was never there.
        const host = closestPointOnSegment(p, segJ.a, segJ.b);
        if (!host || (host.point[0] - p[0]) ** 2 + (host.point[1] - p[1]) ** 2 > tol2) continue;
        const d2 = (p[0] - ex) ** 2 + (p[1] - ey) ** 2;
        if (d2 < bestD2 || (best !== null && d2 === bestD2 && j < bestJ)) {
          bestD2 = d2;
          best = p;
          bestJ = j;
        }
      }
    };

    testBucket(local);
    if (everywhere.length > 0) testBucket(everywhere);
    return best ?? e;
  };

  const out: Segment[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const s = segments[i];
    out[i] = { a: snapEnd(s.a, i), b: snapEnd(s.b, i) };
  }
  return out;
}

/**
 * Closest point on segment ab to a query point q, plus the
 * parametric distance `t ∈ [0, 1]` along ab. Returns null for
 * zero-length segments.
 */
export function closestPointOnSegment(
  q: Vec2, a: Vec2, b: Vec2,
): { point: Vec2; t: number } | null {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-12) return null;
  let t = ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / len2;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  return { point: [a[0] + t * dx, a[1] + t * dy], t };
}

/**
 * Proper-segment intersection test in 2D. Returns the crossing point
 * plus the parametric positions on both segments when they cross
 * inside both (excluding shared endpoints at parameter 0 or 1, which
 * produce no new vertex). Uses a small parametric tolerance so two
 * near-coincident endpoints don't register as a fresh interior crossing.
 */
export function segmentIntersectionParam(
  p1: Vec2, p2: Vec2, p3: Vec2, p4: Vec2,
): { point: Vec2; t: number; u: number } | null {
  const x1 = p1[0], y1 = p1[1];
  const x2 = p2[0], y2 = p2[1];
  const x3 = p3[0], y3 = p3[1];
  const x4 = p4[0], y4 = p4[1];
  const denom = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
  if (Math.abs(denom) < AUTO_SPACE_EPS) return null; // parallel / coincident
  const t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / denom;
  const u = -((x1 - x2) * (y1 - y3) - (y1 - y2) * (x1 - x3)) / denom;
  // Allow exact endpoints (t == 0 / 1) so a T-junction registers and
  // splits the through-segment, but skip when both segments meet
  // *only* at a shared endpoint (no new vertex needed).
  const tol = 1e-7;
  if (t < -tol || t > 1 + tol) return null;
  if (u < -tol || u > 1 + tol) return null;
  if ((t < tol || t > 1 - tol) && (u < tol || u > 1 - tol)) return null;
  return { point: [x1 + t * (x2 - x1), y1 + t * (y2 - y1)], t, u };
}
