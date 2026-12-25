/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Where a hole's bridge edge attaches to the boundary it is being spliced into
 * (see `joinHoles` in `fill-triangulate.ts`).
 *
 * "Nearest vertex to the right" alone is not enough. The bridge has to be a
 * segment that stays inside the material — if it crosses a boundary edge, an
 * already-spliced hole, or an earlier bridge, the merged ring is no longer a
 * simple polygon and ear clipping is entitled to emit nonsense. Ranking by
 * distance lands on a visible vertex in nearly every case, because a wall's own
 * corner is nearer than anything behind it; the exception is a long blocking
 * edge whose endpoints are both far away, which leaves a vertex on its far side
 * as the nearest candidate.
 *
 * So candidates are ranked exactly as before (to the right first, then by
 * distance) and the first one whose bridge crosses nothing wins. The ranking is
 * unchanged for the common convex case, which is why simple profiles produce
 * byte-identical rings to before.
 */

import { pointOnSegment, properlyCross, type Pt } from './fill-predicates.js';

const AABB_MAX_ABS = 1e140;
const AABB_MIN_SPAN = 1e-140;
const AABB_PAD_REL = 1e-11;

function ringIsAabbSafe(ring: readonly Pt[]): boolean {
  for (let i = 0; i < ring.length; i++) {
    const x = ring[i].x;
    const z = ring[i].z;
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(z) ||
      Math.abs(x) > AABB_MAX_ABS ||
      Math.abs(z) > AABB_MAX_ABS
    ) {
      return false;
    }
  }
  return true;
}

/**
 * True when the segment `boundary[anchorIdx]` → `hole[startIdx]` crosses
 * nothing. Edges incident to either endpoint are skipped: they share that
 * endpoint by construction and can never be a genuine crossing.
 */
function bridgeIsClear(
  boundary: readonly Pt[],
  hole: readonly Pt[],
  anchorIdx: number,
  startIdx: number,
  aabbSafe: boolean,
): boolean {
  const a = boundary[anchorIdx];
  const b = hole[startIdx];
  const ax = a.x;
  const az = a.z;
  const bx = b.x;
  const bz = b.z;
  const abMinX = ax < bx ? ax : bx;
  const abMaxX = ax > bx ? ax : bx;
  const abMinZ = az < bz ? az : bz;
  const abMaxZ = az > bz ? az : bz;
  const abSpan = (abMaxX - abMinX) + (abMaxZ - abMinZ);
  const useAabb = aabbSafe && abSpan >= AABB_MIN_SPAN;
  const pad = AABB_PAD_REL * abSpan;
  const loX = abMinX - pad;
  const hiX = abMaxX + pad;
  const loZ = abMinZ - pad;
  const hiZ = abMaxZ + pad;

  const bLen = boundary.length;
  for (let i = 0; i < bLen; i++) {
    const j = i + 1 < bLen ? i + 1 : 0;
    const pi = boundary[i];
    const pj = boundary[j];
    if (useAabb) {
      const ix = pi.x;
      const iz = pi.z;
      const jx = pj.x;
      const jz = pj.z;
      const edgeMayHit =
        !((ix < loX && jx < loX) || (ix > hiX && jx > hiX) || (iz < loZ && jz < loZ) || (iz > hiZ && jz > hiZ));
      if (edgeMayHit && i !== anchorIdx && j !== anchorIdx && properlyCross(a, b, pi, pj)) {
        return false;
      }
      if (
        i !== anchorIdx &&
        ix >= loX &&
        ix <= hiX &&
        iz >= loZ &&
        iz <= hiZ &&
        pointOnSegment(pi, a, b, false)
      ) {
        return false;
      }
    } else {
      if (i !== anchorIdx && j !== anchorIdx && properlyCross(a, b, pi, pj)) {
        return false;
      }
      if (i !== anchorIdx && pointOnSegment(pi, a, b, false)) return false;
    }
  }

  const hLen = hole.length;
  for (let i = 0; i < hLen; i++) {
    const j = i + 1 < hLen ? i + 1 : 0;
    const pi = hole[i];
    const pj = hole[j];
    if (useAabb) {
      const ix = pi.x;
      const iz = pi.z;
      const jx = pj.x;
      const jz = pj.z;
      const edgeMayHit =
        !((ix < loX && jx < loX) || (ix > hiX && jx > hiX) || (iz < loZ && jz < loZ) || (iz > hiZ && jz > hiZ));
      if (edgeMayHit && i !== startIdx && j !== startIdx && properlyCross(a, b, pi, pj)) {
        return false;
      }
      if (
        i !== startIdx &&
        ix >= loX &&
        ix <= hiX &&
        iz >= loZ &&
        iz <= hiZ &&
        pointOnSegment(pi, a, b, false)
      ) {
        return false;
      }
    } else {
      if (i !== startIdx && j !== startIdx && properlyCross(a, b, pi, pj)) {
        return false;
      }
      if (i !== startIdx && pointOnSegment(pi, a, b, false)) return false;
    }
  }

  return true;
}

/**
 * Pick the boundary vertex the hole's bridge should attach to, or -1 when the
 * boundary has no vertices at all.
 *
 * Candidates to the right of the bridge start come first (the direction the
 * hole's rightmost vertex looks in), then everything else, each group ordered
 * by distance. The first candidate with a clear bridge wins. If none is clear —
 * only reachable on malformed input such as a hole that pokes outside its
 * boundary — the nearest candidate is used anyway, which is what this did
 * before any visibility check existed.
 */
export function chooseBridgeAnchor(
  boundary: readonly Pt[],
  hole: readonly Pt[],
  startIdx: number,
): number {
  if (boundary.length === 0) return -1;
  const start = hole[startIdx];
  // No bridge start means no bridge. Reachable only through the exported
  // entry point, but returning -1 is what `joinHoles` already handles, and a
  // TypeError on the render thread is not.
  if (start === undefined) return -1;

  const aabbSafe = ringIsAabbSafe(boundary) && ringIsAabbSafe(hole);

  // Fast path: in almost all well-formed profiles the highest-ranked candidate
  // (nearest to the right, or nearest overall if none lies to the right) is
  // clear, so test it in one O(B) pass without allocating and sorting `ranked`.
  // Guarded on `aabbSafe` so squared distances never overflow or produce NaN.
  let testedFirst = -1;
  if (aabbSafe) {
    const sx = start.x;
    const sz = start.z;
    let bestRight = false;
    let bestD = Infinity;
    let bestIdx = 0;
    for (let i = 0; i < boundary.length; i++) {
      const p = boundary[i];
      const right = p.x > sx;
      const dx = p.x - sx;
      const dz = p.z - sz;
      const d = dx * dx + dz * dz;
      if (i === 0 || (right !== bestRight ? right : d < bestD)) {
        bestRight = right;
        bestD = d;
        bestIdx = i;
      }
    }
    if (bridgeIsClear(boundary, hole, bestIdx, startIdx, true)) return bestIdx;
    testedFirst = bestIdx;
  }

  const ranked = boundary
    .map((p, i) => ({
      i,
      right: p.x > start.x,
      d: (p.x - start.x) ** 2 + (p.z - start.z) ** 2,
    }))
    .sort((a, b) => (a.right === b.right ? a.d - b.d : a.right ? -1 : 1));

  for (const candidate of ranked) {
    if (candidate.i === testedFirst) continue;
    if (bridgeIsClear(boundary, hole, candidate.i, startIdx, aabbSafe)) return candidate.i;
  }
  return ranked[0].i;
}
