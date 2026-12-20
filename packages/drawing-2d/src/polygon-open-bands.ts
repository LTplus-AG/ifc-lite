/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Open layer-band closure helpers for {@link PolygonBuilder}.
 */

import type { Point2D } from './types.js';
import { EPSILON, point2DDistance, polygonSignedArea } from './math.js';

/** Closed 2D ring paired with its signed area. */
export interface PolygonLoop {
  points: Point2D[];
  area: number;
}

/**
 * Close disconnected open layer-band fragments into per-layer fill loops.
 *
 * Prefers the interface-aware closure ({@link closeAlongInterfaces}): a layer
 * band is bounded on its non-face sides by the planes it shares with adjacent
 * layers, so every open endpoint lies on one of (at most) two parallel
 * INTERFACE lines. Pairing endpoints CONSECUTIVELY along each line (a scanline
 * rule) closes each solid chunk and leaves any opening BETWEEN chunks empty.
 * Falls back to the legacy nearest-endpoint stitch only when the geometry is
 * too ambiguous to resolve that way (a near-square endpoint cloud), so a wall
 * we cannot disambiguate is no worse than before, never worse.
 */
export function closeOpenBands(fragments: Point2D[][], tolerance: number): PolygonLoop[] {
  const viaInterface = closeAlongInterfaces(fragments, tolerance);
  return viaInterface ?? stitchOpenChains(fragments, tolerance);
}

/**
 * Interface-aware closure of open band fragments. Returns `null` (caller falls
 * back) when the layout is ambiguous: a near-isotropic endpoint cloud, an
 * odd number of crossings on an interface line, or a chain that fails to close.
 *
 * Why this beats {@link stitchOpenChains}: a 3+ layer wall's INTERIOR layer has
 * no broad face, so under an opening its section is four+ disconnected vertical
 * strips. The greedy "attach the nearest endpoint" rule hops one strip to the
 * strip across the opening and emits one self-overlapping polygon that bridges
 * the void — the 3D section cap then reads hollow. Closing along the interface
 * lines instead pairs (strip, strip) within each solid chunk and never spans
 * the opening.
 */
function closeAlongInterfaces(fragments: Point2D[][], tolerance: number): PolygonLoop[] | null {
  const polylines = fragments.filter((f) => f.length >= 2);
  if (polylines.length < 2) return null;

  // Two open endpoints per polyline. endIndex = poly*2 + which (0 head, 1 tail).
  const endCount = polylines.length * 2;
  const endPoint = (idx: number): Point2D => {
    const poly = polylines[idx >> 1];
    return (idx & 1) === 0 ? poly[0] : poly[poly.length - 1];
  };

  // Interface lines run along the band's LENGTH — the principal axis of the
  // endpoint cloud (robust to a rotated wall). `P` is the perpendicular along
  // which the (≤2) interface lines are offset.
  const cloud: Point2D[] = [];
  for (let i = 0; i < endCount; i++) cloud.push(endPoint(i));
  const axis = principalAxis(cloud);
  if (!axis) return null;
  const { L, P } = axis;
  const along = (p: Point2D, a: Point2D) => p.x * a.x + p.y * a.y;

  // Cluster endpoints onto interface lines (≤2) by splitting the sorted P
  // coordinates at their single dominant gap (the layer thickness).
  const order = [...Array(endCount).keys()].sort(
    (a, b) => along(endPoint(a), P) - along(endPoint(b), P),
  );
  const pOf = (i: number) => along(endPoint(i), P);
  const span = pOf(order[order.length - 1]) - pOf(order[0]);
  let splitAt = -1;
  if (span > tolerance) {
    let gap = -Infinity;
    for (let k = 1; k < order.length; k++) {
      const g = pOf(order[k]) - pOf(order[k - 1]);
      if (g > gap) { gap = g; splitAt = k; }
    }
    if (gap < span * 0.25) splitAt = -1; // not clearly bimodal ⇒ one line
  }
  const clusters: number[][] =
    splitAt > 0 ? [order.slice(0, splitAt), order.slice(splitAt)] : [order];

  // Pair endpoints consecutively along each interface line.
  const pair = new Int32Array(endCount).fill(-1);
  for (const cluster of clusters) {
    if (cluster.length % 2 !== 0) return null; // unpaired crossing ⇒ ambiguous
    cluster.sort((a, b) => along(endPoint(a), L) - along(endPoint(b), L));
    for (let k = 0; k + 1 < cluster.length; k += 2) {
      pair[cluster[k]] = cluster[k + 1];
      pair[cluster[k + 1]] = cluster[k];
    }
  }
  for (let i = 0; i < endCount; i++) if (pair[i] < 0) return null;

  // Walk polylines, hopping across the interface chords, into closed loops.
  const loops: PolygonLoop[] = [];
  const usedPoly = new Array(polylines.length).fill(false);
  for (let start = 0; start < polylines.length; start++) {
    if (usedPoly[start]) continue;
    const ring: Point2D[] = [];
    let poly = start;
    let enterWhich = 0; // enter at head, walk to tail
    let closed = false;
    for (let guard = 0; guard <= polylines.length; guard++) {
      usedPoly[poly] = true;
      const line = polylines[poly];
      const ordered = enterWhich === 0 ? line : [...line].reverse();
      for (const q of ordered) {
        if (ring.length === 0 || point2DDistance(ring[ring.length - 1], q) > tolerance) {
          ring.push(q);
        }
      }
      const exit = poly * 2 + (enterWhich === 0 ? 1 : 0);
      const next = pair[exit];
      if (next === start * 2) { closed = true; break; }
      const nextPoly = next >> 1;
      if (usedPoly[nextPoly]) break;
      poly = nextPoly;
      enterWhich = next & 1;
    }
    // A half-open ring would render as a bad cap — bail and let the caller fall
    // back rather than emit it.
    if (!closed) return null;
    if (ring.length >= 3 && Math.abs(polygonSignedArea(ring)) > 1e-9) {
      loops.push({ points: ring, area: polygonSignedArea(ring) });
    }
  }
  return loops.length > 0 ? loops : null;
}

/**
 * Principal (major) axis `L` and its perpendicular `P` of a 2D point cloud,
 * via the covariance eigenvectors. Returns `null` when the cloud is
 * near-isotropic (no dominant direction), so the interface closure can defer
 * to the fallback instead of trusting a meaningless axis.
 */
function principalAxis(pts: Point2D[]): { L: Point2D; P: Point2D } | null {
  const n = pts.length;
  if (n < 2) return null;
  let mx = 0, my = 0;
  for (const p of pts) { mx += p.x; my += p.y; }
  mx /= n; my /= n;
  let sxx = 0, syy = 0, sxy = 0;
  for (const p of pts) {
    const dx = p.x - mx, dy = p.y - my;
    sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
  }
  const tr = sxx + syy;
  if (tr < EPSILON) return null;
  const disc = Math.sqrt(Math.max(0, (tr * tr) / 4 - (sxx * syy - sxy * sxy)));
  const l1 = tr / 2 + disc; // major eigenvalue
  const l2 = tr / 2 - disc; // minor eigenvalue
  if (l1 < EPSILON || l2 / l1 > 0.7) return null; // near-isotropic ⇒ ambiguous
  let lx: number, ly: number;
  if (Math.abs(sxy) > EPSILON) {
    lx = l1 - syy; ly = sxy;
  } else {
    lx = sxx >= syy ? 1 : 0; ly = sxx >= syy ? 0 : 1;
  }
  const len = Math.hypot(lx, ly) || 1;
  const L = { x: lx / len, y: ly / len };
  return { L, P: { x: -L.y, y: L.x } };
}

/**
 * Stitch open band fragments (each a polyline) into closed loops by joining the
 * nearest endpoints ACROSS fragments, only closing a chain on itself once no
 * other fragment is left to attach. Merging across-first is essential: an
 * interior band is thin, so its interface chord (along the wall length) is
 * longer than the band thickness — a naive "close the nearest endpoints" rule
 * would collapse the band instead of spanning it.
 */
function stitchOpenChains(fragments: Point2D[][], tolerance: number): PolygonLoop[] {
  const loops: PolygonLoop[] = [];
  const used = new Array(fragments.length).fill(false);

  for (let s = 0; s < fragments.length; s++) {
    if (used[s]) continue;
    let chain = fragments[s].slice();
    used[s] = true;

    // Attach the nearest remaining fragment to the tail until none are left.
    for (;;) {
      const tail = chain[chain.length - 1];
      let best = -1;
      let reverse = false;
      let bestDist = Infinity;
      for (let i = 0; i < fragments.length; i++) {
        if (used[i]) continue;
        const f = fragments[i];
        const dStart = point2DDistance(f[0], tail);
        const dEnd = point2DDistance(f[f.length - 1], tail);
        if (dStart < bestDist) {
          bestDist = dStart;
          best = i;
          reverse = false;
        }
        if (dEnd < bestDist) {
          bestDist = dEnd;
          best = i;
          reverse = true;
        }
      }
      if (best === -1) break;
      used[best] = true;
      const next = reverse ? fragments[best].slice().reverse() : fragments[best].slice();
      if (point2DDistance(chain[chain.length - 1], next[0]) < tolerance) next.shift();
      chain = chain.concat(next);
    }

    if (chain.length >= 3 && Math.abs(polygonSignedArea(chain)) > 1e-9) {
      loops.push({ points: chain, area: polygonSignedArea(chain) });
    }
  }

  return loops;
}
