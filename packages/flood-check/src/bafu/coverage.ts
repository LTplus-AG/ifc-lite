/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Where the BAFU map has data: Switzerland and Liechtenstein. Outside that
 * perimeter the WMS answers transparent pixels too, which must read as "no
 * data", not as "no runoff". The perimeter is a simplified copy of the
 * national boundary (see `coverage-data.ts` and `scripts/build-coverage.mjs`)
 * known to {@link BAFU_COVERAGE_TOLERANCE} metres, so a point within that
 * distance of it is answered `null` (too close to tell) and treated as
 * outside by the check.
 */

import { closestOnSegment, rayCrossesEdge } from '../edge.js';
import type { CoverageTest, MapPoint } from '../types.js';
import { BAFU_COVERAGE_RINGS, BAFU_COVERAGE_TOLERANCE } from './coverage-data.js';

// Only the bundled, immutable national boundary is indexed. An edge can
// affect a horizontal ray at its own latitudes, or clearance within 51 m.
const BAND = 1024;
let decoded: Map<number, MapPoint[]> | undefined;

function bands(): Map<number, MapPoint[]> {
  if (decoded) return decoded;
  const index = new Map<number, MapPoint[]>();
  for (const encoded of BAFU_COVERAGE_RINGS) {
    const v = encoded.split(',').map(Number);
    const ring: MapPoint[] = [];
    let x = 0;
    let y = 0;
    for (let i = 0; i < v.length; i += 2) {
      x = i === 0 ? v[0] : x + v[i];
      y = i === 0 ? v[1] : y + v[i + 1];
      ring.push({ x, y });
    }
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      // Whole-metre coordinates. Pad by another metre for projection rounding.
      const pad = BAFU_COVERAGE_TOLERANCE + 1;
      const first = Math.floor((Math.min(a.y, b.y) - pad) / BAND);
      const last = Math.floor((Math.max(a.y, b.y) + pad) / BAND);
      for (let k = first; k <= last; k++) {
        let edges = index.get(k);
        if (!edges) index.set(k, edges = []);
        edges.push(a, b);
      }
    }
  }
  decoded = index;
  return index;
}

/** `true` inside Switzerland or Liechtenstein, `false` outside, `null` within the tolerance of the border. */
export const bafuCovers: CoverageTest = (p: MapPoint) => {
  const edges = bands().get(Math.floor(p.y / BAND));
  if (!edges) return false;
  const q = { x: 0, y: 0 };
  let inside = false;
  for (let i = 0; i < edges.length; i += 2) {
    const a = edges[i], b = edges[i + 1];
    closestOnSegment(p, a, b, q);
    if (Math.hypot(q.x - p.x, q.y - p.y) <= BAFU_COVERAGE_TOLERANCE) return null;
    // insideRing traverses each edge in the opposite direction to projection.
    if (rayCrossesEdge(p, b, a)) inside = !inside;
  }
  return inside;
};
