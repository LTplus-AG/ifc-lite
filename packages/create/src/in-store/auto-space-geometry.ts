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
export function lineIntersection(a1: Vec2, b1: Vec2, a2: Vec2, b2: Vec2): Vec2 | null {
  const d1x = b1[0] - a1[0], d1y = b1[1] - a1[1];
  const d2x = b2[0] - a2[0], d2y = b2[1] - a2[1];
  const denom = d1x * d2y - d1y * d2x;
  if (Math.abs(denom) < AUTO_SPACE_EPS) return null;
  const t = ((a2[0] - a1[0]) * d2y - (a2[1] - a1[1]) * d2x) / denom;
  return [a1[0] + t * d1x, a1[1] + t * d1y];
}

/**
 * Pull each wall-end onto the true line-intersection with the nearest crossing
 * wall within `tol`, so offset centrelines close into clean (e.g. rectangular)
 * rooms instead of trapezoids. Intersections use the original geometry; ends
 * with no crossing wall within `tol` are left as-is (leaks stay leaks).
 * Returns a fresh array — inputs untouched.
 */
export function snapCornersToIntersections(segments: Segment[], tol: number): Segment[] {
  const lines = segments.map((s) => [s.a, s.b] as const);
  const n = segments.length;
  const tol2 = tol * tol;
  const snapEnd = (e: Vec2, i: number): Vec2 => {
    let best: Vec2 | null = null;
    let bestD2 = tol2;
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      const p = lineIntersection(lines[i][0], lines[i][1], lines[j][0], lines[j][1]);
      if (!p) continue;
      // The intersection must lie near segment j's FINITE extent, not just its
      // infinite line — else a distant aligned wall could pull this end onto a
      // phantom corner and fabricate a room that was never there.
      const host = closestPointOnSegment(p, lines[j][0], lines[j][1]);
      if (!host || (host.point[0] - p[0]) ** 2 + (host.point[1] - p[1]) ** 2 > tol2) continue;
      const d2 = (p[0] - e[0]) ** 2 + (p[1] - e[1]) ** 2;
      if (d2 < bestD2) { bestD2 = d2; best = p; }
    }
    return best ?? e;
  };
  return segments.map((s, i) => ({ a: snapEnd(s.a, i), b: snapEnd(s.b, i) }));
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
