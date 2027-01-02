/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * 2D polygon half-plane clipping. Used by slab / roof / plate /
 * space split to divide a footprint polygon into two halves by a
 * cut line.
 *
 * The cut line is defined by two points in the polygon's local
 * plane. We derive the line's normal (rotated 90° CCW from the
 * direction) and use it to assign each polygon vertex to one of
 * the two half-planes. Sutherland-Hodgman-style edge walk
 * produces the clipped polygon for each side; the union of the
 * two output polygons reconstructs the input (minus any sliver
 * vertices that landed exactly on the cut line, which both halves
 * include as boundary).
 *
 * Returns:
 *
 *   - `{ ok: true, left, right }` when the cut intersects the
 *     polygon and both halves have ≥ 3 vertices (a valid polygon).
 *   - `{ ok: false, reason }` when the cut misses the polygon, is
 *     tangent to a single vertex, or produces a degenerate sliver
 *     (< 3 vertices on either side).
 *
 * "Left" / "right" naming follows the cut-line direction: walking
 * from A to B, "left" is the half-plane on the user's left
 * (positive cross product of (B-A) with (vertex-A)).
 */

export type Point2D = [number, number];

export type PolygonClipResult =
  | { ok: true; left: Point2D[]; right: Point2D[] }
  | { ok: false; reason: string };

const EPS = 1e-9;

/**
 * Signed perpendicular distance of `p` to the directed line through
 * `a → b`. Positive means `p` is to the LEFT of A→B in standard
 * math coords (y-up) — i.e. the side reached by rotating the A→B
 * direction 90° counter-clockwise.
 */
function signedDistance(a: Point2D, b: Point2D, p: Point2D): number {
  // Standard 2D cross product (b - a) × (p - a).
  return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
}

/**
 * Linear interpolation between two polygon vertices at the cut line.
 * `da`, `db` are signed distances of `a` and `b` from the line; the
 * intersection sits where the signed distance crosses zero.
 */
function intersectEdge(a: Point2D, b: Point2D, da: number, db: number): Point2D {
  const t = da / (da - db); // never 0/0 because callers ensure signs differ
  return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
}

/**
 * Clip a polygon to one side of the cut line. `keep` selects which
 * side to retain: `'positive'` keeps vertices with signed distance
 * > 0 (left of A→B); `'negative'` keeps vertices with signed
 * distance < 0 (right). On-line vertices (|d| < EPS) belong to
 * both halves and are emitted unchanged.
 *
 * Standard Sutherland-Hodgman: walk each edge of the input polygon,
 * decide whether to emit the current vertex and/or an intersection
 * with the cut line based on which side current and previous
 * vertices are on.
 */
function clipPolygonHalfPlane(
  polygon: Point2D[],
  a: Point2D,
  b: Point2D,
  keep: 'positive' | 'negative',
): Point2D[] {
  if (polygon.length === 0) return [];
  const out: Point2D[] = [];
  const sign = keep === 'positive' ? 1 : -1;
  const pushUnique = (p: Point2D) => {
    // Skip duplicate emits — the on-line edge case (prev outside,
    // curr on the line) would otherwise emit the intersection AND
    // curr, which are the same point. Cheap O(1) check against the
    // most recent vertex; the polygon body itself is allowed to
    // have repeated adjacent vertices in pathological input but we
    // don't want to manufacture them.
    if (out.length > 0) {
      const last = out[out.length - 1];
      if (Math.abs(last[0] - p[0]) < EPS && Math.abs(last[1] - p[1]) < EPS) return;
    }
    out.push(p);
  };

  let prev = polygon[polygon.length - 1];
  let prevD = signedDistance(a, b, prev) * sign;
  for (const curr of polygon) {
    const currD = signedDistance(a, b, curr) * sign;
    if (currD >= -EPS) {
      // Current vertex is inside (or on the line).
      if (prevD < -EPS) {
        // Crossing into the half-plane — emit the intersection.
        pushUnique(intersectEdge(prev, curr, prevD, currD));
      }
      pushUnique(curr);
    } else if (prevD >= -EPS) {
      // Crossing out of the half-plane — emit the intersection.
      pushUnique(intersectEdge(prev, curr, prevD, currD));
    }
    // Else both outside — skip.
    prev = curr;
    prevD = currD;
  }
  // The pushUnique guard runs against the previous push; the
  // wrap-around (last vs first) can also produce a dup when the
  // polygon closes on a near-coincident pair. Trim once.
  if (out.length > 1) {
    const first = out[0];
    const last = out[out.length - 1];
    if (Math.abs(last[0] - first[0]) < EPS && Math.abs(last[1] - first[1]) < EPS) {
      out.pop();
    }
  }
  return out;
}

/**
 * Split a polygon into two halves by a cut line.
 *
 * Inputs:
 *   - `polygon` — outer curve as an ordered list of 2D vertices
 *     (CW or CCW; the algorithm is orientation-independent).
 *     First vertex should NOT repeat at the end.
 *   - `a`, `b` — two points defining the cut line. The line
 *     extends infinitely in both directions through these points,
 *     so the user-clicked endpoints don't need to lie on the
 *     polygon edge.
 *
 * Returns `{ ok: true, left, right }` when both halves are valid
 * polygons (≥ 3 vertices). Otherwise returns `{ ok: false, reason }`.
 */
export function clipPolygonByLine(
  polygon: Point2D[],
  a: Point2D,
  b: Point2D,
): PolygonClipResult {
  if (polygon.length < 3) {
    return { ok: false, reason: 'Polygon must have at least 3 vertices' };
  }
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  if (Math.hypot(dx, dy) < EPS) {
    return { ok: false, reason: 'Cut endpoints are coincident' };
  }

  // Count how many vertices land strictly on each side. If all
  // vertices are on one side, the cut line misses the polygon.
  let pos = 0;
  let neg = 0;
  for (const p of polygon) {
    const d = signedDistance(a, b, p);
    if (d > EPS) pos++;
    else if (d < -EPS) neg++;
  }
  if (pos === 0 || neg === 0) {
    return { ok: false, reason: 'Cut line does not cross the polygon' };
  }

  const left = pruneFoldbackSpikes(clipPolygonHalfPlane(polygon, a, b, 'positive'));
  const right = pruneFoldbackSpikes(clipPolygonHalfPlane(polygon, a, b, 'negative'));

  if (left.length < 3 || right.length < 3) {
    return { ok: false, reason: 'Cut produces a degenerate half (< 3 vertices)' };
  }
  if (!isSimplePolygon(left) || !isSimplePolygon(right)) {
    return { ok: false, reason: 'Cut line splits the polygon into disconnected pieces' };
  }
  const origin = polygon[0];
  const sourceArea = absArea(polygon, origin);
  const splitArea = absArea(left, origin) + absArea(right, origin);
  if (sourceArea <= EPS * EPS || Math.abs(splitArea - sourceArea) > 1e-6 * sourceArea + 1e-12) {
    return { ok: false, reason: 'Cut line splits the polygon into disconnected pieces' };
  }

  return { ok: true, left, right };
}

/**
 * Remove zero-area 180° foldback spikes (for example when a cut line runs
 * collinear with a concave step edge) and adjacent duplicate vertices without
 * altering any genuine polygon turn.
 */
function pruneFoldbackSpikes(polygon: Point2D[]): Point2D[] {
  const pts = polygon.slice();
  let changed = true;
  while (changed && pts.length >= 3) {
    changed = false;
    for (let i = 0; i < pts.length; i++) {
      const n = pts.length;
      if (n < 3) break;
      const prev = pts[(i - 1 + n) % n];
      const curr = pts[i];
      const next = pts[(i + 1) % n];
      const e1x = curr[0] - prev[0];
      const e1y = curr[1] - prev[1];
      const e2x = next[0] - curr[0];
      const e2y = next[1] - curr[1];
      const l1 = Math.hypot(e1x, e1y);
      const l2 = Math.hypot(e2x, e2y);
      if (l1 < EPS || l2 < EPS) {
        pts.splice(i, 1);
        changed = true;
        break;
      }
      const sin = Math.abs(e1x * e2y - e1y * e2x) / (l1 * l2);
      if (sin <= 1e-9 && e1x * e2x + e1y * e2y < 0) {
        pts.splice(i, 1);
        changed = true;
        break;
      }
    }
  }
  return pts;
}

function absArea(polygon: readonly Point2D[], origin: Point2D = polygon[0]): number {
  if (polygon.length < 3) return 0;
  const [ox, oy] = origin;
  let sum = 0;
  for (let i = 0; i < polygon.length; i++) {
    const p = polygon[i];
    const q = polygon[(i + 1) % polygon.length];
    sum += (p[0] - ox) * (q[1] - oy) - (q[0] - ox) * (p[1] - oy);
  }
  return Math.abs(sum) / 2;
}

function pointOnSegment(p: Point2D, a: Point2D, b: Point2D, tol: number): boolean {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len < EPS) return Math.hypot(p[0] - a[0], p[1] - a[1]) <= tol;
  const perp = Math.abs(dx * (p[1] - a[1]) - dy * (p[0] - a[0])) / len;
  if (perp > tol) return false;
  const proj = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len;
  return proj >= -tol && proj <= len + tol;
}

function segmentsIntersectOrTouch(
  a1: Point2D,
  a2: Point2D,
  b1: Point2D,
  b2: Point2D,
  tol: number,
): boolean {
  if (
    Math.max(a1[0], a2[0]) < Math.min(b1[0], b2[0]) - tol ||
    Math.max(b1[0], b2[0]) < Math.min(a1[0], a2[0]) - tol ||
    Math.max(a1[1], a2[1]) < Math.min(b1[1], b2[1]) - tol ||
    Math.max(b1[1], b2[1]) < Math.min(a1[1], a2[1]) - tol
  ) {
    return false;
  }
  if (
    pointOnSegment(b1, a1, a2, tol) ||
    pointOnSegment(b2, a1, a2, tol) ||
    pointOnSegment(a1, b1, b2, tol) ||
    pointOnSegment(a2, b1, b2, tol)
  ) {
    return true;
  }
  const lenA = Math.hypot(a2[0] - a1[0], a2[1] - a1[1]);
  const lenB = Math.hypot(b2[0] - b1[0], b2[1] - b1[1]);
  if (lenA < EPS || lenB < EPS) return false;
  const d1 = signedDistance(a1, a2, b1) / lenA;
  const d2 = signedDistance(a1, a2, b2) / lenA;
  const d3 = signedDistance(b1, b2, a1) / lenB;
  const d4 = signedDistance(b1, b2, a2) / lenB;
  return ((d1 > tol && d2 < -tol) || (d1 < -tol && d2 > tol))
    && ((d3 > tol && d4 < -tol) || (d3 < -tol && d4 > tol));
}

/**
 * Verify that a clipped ring is a strictly simple closed polygon with positive
 * area. Rejects cut-line bridges across concave notches, pinch vertices on the
 * cut line, 180° foldbacks, and self-intersecting loops (#15601).
 */
function isSimplePolygon(polygon: readonly Point2D[]): boolean {
  const n = polygon.length;
  if (n < 3) return false;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of polygon) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const scale = Math.max(1, maxX - minX, maxY - minY);
  const tol = EPS * scale;
  if (absArea(polygon, polygon[0]) <= tol * tol) return false;

  for (let i = 0; i < n; i++) {
    const prev = polygon[(i - 1 + n) % n];
    const curr = polygon[i];
    const next = polygon[(i + 1) % n];
    const e1x = curr[0] - prev[0];
    const e1y = curr[1] - prev[1];
    const e2x = next[0] - curr[0];
    const e2y = next[1] - curr[1];
    const l1 = Math.hypot(e1x, e1y);
    const l2 = Math.hypot(e2x, e2y);
    if (l1 <= tol || l2 <= tol) return false;
    const sin = Math.abs(e1x * e2y - e1y * e2x) / (l1 * l2);
    if (sin <= 1e-9 && e1x * e2x + e1y * e2y < 0) return false;
  }

  for (let i = 0; i < n; i++) {
    const a1 = polygon[i];
    const a2 = polygon[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const b1 = polygon[j];
      const b2 = polygon[(j + 1) % n];
      if (segmentsIntersectOrTouch(a1, a2, b1, b2, tol)) return false;
    }
  }
  return true;
}
