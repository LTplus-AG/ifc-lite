/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The plain ear-clipping loop, for small rings.
 *
 * A cut face usually has four corners. For those the loop is cheaper than
 * setting up the typed arrays of `earClipExact` (`fill-ear-clip.ts`), which
 * returns the same triangles in the same order. `earClip` in
 * `fill-triangulate.ts` picks between the two and documents the ear rules.
 */

import { pointInTriangleCoords } from './fill-ear-clip.js';
import { orient, ringScale, samePoint, type Pt } from './fill-predicates.js';

export function earClipSmall(ring: ReadonlyArray<Pt>): number[][] {
  const n = ring.length;
  if (n < 3) return [];
  // No 3-vertex fast path: it returned the caller's index order unnormalised,
  // so a clockwise TRIANGLE came back clockwise while a clockwise quad came
  // back counter-clockwise. The winding-normalisation below costs nothing at
  // n = 3 and makes every emitted triangle agree.

  // Coordinate comparisons are measured against the ring's own extent, so the
  // same ring triangulates identically whether it is stated in metres or in
  // millimetres.
  const scale = ringScale(ring);

  // Walk the ring counter-clockwise so the ear test below has a fixed sign.
  let area2 = 0;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    area2 += a.x * b.z - b.x * a.z;
  }
  const indices: number[] = [];
  for (let i = 0; i < n; i++) indices.push(area2 > 0 ? i : n - 1 - i);

  const triangles: number[][] = [];
  let safety = indices.length * indices.length;

  while (indices.length > 3 && safety-- > 0) {
    let found = false;
    for (let i = 0; i < indices.length; i++) {
      if (!isEar(ring, indices, i, scale)) continue;
      const m = indices.length;
      triangles.push([indices[(i + m - 1) % m], indices[i], indices[(i + 1) % m]]);
      indices.splice(i, 1);
      found = true;
      break;
    }
    if (found) continue;

    const degenerate = findZeroAreaVertex(ring, indices);
    if (degenerate < 0) break; // see `earClip` on partial output
    indices.splice(degenerate, 1);
  }

  if (indices.length === 3) {
    triangles.push([indices[0], indices[1], indices[2]]);
  }
  return triangles;
}

function isEar(
  ring: ReadonlyArray<Pt>,
  indices: readonly number[],
  i: number,
  scale: number,
): boolean {
  const m = indices.length;
  const ia = indices[(i + m - 1) % m];
  const ib = indices[i];
  const ic = indices[(i + 1) % m];
  const a = ring[ia];
  const b = ring[ib];
  const c = ring[ic];

  if (orient(a, b, c) <= 0) return false; // reflex or degenerate corner

  for (let j = 0; j < m; j++) {
    const ij = indices[j];
    if (ij === ia || ij === ib || ij === ic) continue;
    const p = ring[ij];
    if (samePoint(p, a, scale) || samePoint(p, b, scale) || samePoint(p, c, scale)) continue;

    const prev = ring[indices[(j + m - 1) % m]];
    const next = ring[indices[(j + 1) % m]];
    if (orient(prev, p, next) > 0) continue; // strictly convex — cannot obstruct

    if (pointInTriangleCoords(p.x, p.z, a.x, a.z, b.x, b.z, c.x, c.z)) return false;
  }
  return true;
}

function findZeroAreaVertex(ring: ReadonlyArray<Pt>, indices: readonly number[]): number {
  const m = indices.length;
  for (let i = 0; i < m; i++) {
    const a = ring[indices[(i + m - 1) % m]];
    const b = ring[indices[i]];
    const c = ring[indices[(i + 1) % m]];
    if (orient(a, b, c) === 0) return i;
  }
  return -1;
}
