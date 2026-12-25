/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The plan outline of a wall's body. Its bounds are not enough to say a point is
 * IN the wall: a mitred end leaves a triangle of them empty, where the
 * neighbouring wall is (#15206).
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { pointInPolygon } from '@ifc-lite/create';
import { localBodyPlan } from '../../../../../../../packages/create/src/in-store/resolve-host.js';
import type { Vec2 } from '@/lib/snap/types';
import { convexHull } from '@/lib/wall-rects-from-meshes';

/** How deep in the outline a body point must be to make the body not convex, metres. */
const INSIDE = 1e-3;
/** Leaves this close across a multi-leaf wall share a cavity that counts as wall, metres (`wall-section.ts` MAX_CAVITY). */
const MAX_CAVITY = 0.5 + 1e-6;

export type WallOutlineRings = readonly (readonly Vec2[])[];

/**
 * The plan outline ring(s) of `wallId`'s body in its own frame, scaled by `scale`
 * to metres. Uses the shared body plan reader (`localBodyPlan`, which derives plan
 * outlines from both vertical extrusions and verified mesh face sets, #15254).
 * When no safe plan outline can be read (e.g. open, slanted or broken mesh, or an
 * elevation-extruded solid), falls back to the point-only convex hull if no body
 * point lies strictly inside it; otherwise null.
 */
export function wallOutline(store: IfcDataStore, view: MutablePropertyView | null, wallId: number, scale: number): WallOutlineRings | null {
  const body = localBodyPlan(store, wallId, view);
  if (!body) return null;
  if (body.outlines) return body.outlines.map((ring) => ring.map(([x, y]): Vec2 => [x * scale, y * scale]));
  const points = body.points.map(([x, y]): Vec2 => [x * scale, y * scale]);
  const hull = convexHull(points.map(([x, y]) => [x, y]));
  return hull.length >= 3 && !points.some((p) => inConvexOutline(hull, p, -INSIDE)) ? [hull] : null;
}

/** Whether `p` lies in a cavity (`<= MAX_CAVITY`) between two distinct leaves at `x = p[0]`. */
function inLeafCavity(outlines: WallOutlineRings, p: Vec2, eps: number): boolean {
  const intervals: Array<[lo: number, hi: number, ringIdx: number]> = [];
  for (let ringIdx = 0; ringIdx < outlines.length; ringIdx++) {
    const ring = outlines[ringIdx]!;
    if (ring.length < 3) continue;
    let minX = Infinity, maxX = -Infinity;
    for (const [rx] of ring) { if (rx < minX) minX = rx; if (rx > maxX) maxX = rx; }
    if (p[0] < minX - eps || p[0] > maxX + eps || maxX <= minX) continue;
    const x = Math.min(maxX - 1e-9, Math.max(minX + 1e-9, p[0]));
    const ys: number[] = [];
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]!, b = ring[(i + 1) % ring.length]!;
      if ((a[0] <= x && b[0] > x) || (b[0] <= x && a[0] > x)) {
        ys.push(a[1] + ((x - a[0]) / (b[0] - a[0])) * (b[1] - a[1]));
      }
    }
    ys.sort((a, b) => a - b);
    for (let i = 0; i + 1 < ys.length; i += 2) intervals.push([ys[i]!, ys[i + 1]!, ringIdx]);
  }
  if (intervals.length < 2) return false;
  intervals.sort((a, b) => a[0] - b[0]);
  let hi = intervals[0]![1], hiRing = intervals[0]![2];
  for (let i = 1; i < intervals.length; i++) {
    const [lo, nextHi, ringIdx] = intervals[i]!;
    if (lo > hi && ringIdx !== hiRing && p[1] >= hi - eps && p[1] <= lo + eps && lo - hi <= MAX_CAVITY + eps) {
      return true;
    }
    if (nextHi > hi) { hi = nextHi; hiRing = ringIdx; }
  }
  return false;
}

/** Whether `p` is in any ring of `outlines`, within `eps` metres of its boundary, or in a cavity between leaves. */
export function inWallOutline(outlines: WallOutlineRings, p: Vec2, eps: number): boolean {
  const eps2 = eps * eps;
  const hitLeaf = outlines.some((ring) => {
    if (ring.length < 3) return false;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]!, b = ring[(i + 1) % ring.length]!;
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const len2 = dx * dx + dy * dy;
      const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
      const ex = a[0] + t * dx - p[0], ey = a[1] + t * dy - p[1];
      if (ex * ex + ey * ey <= eps2) return true;
    }
    return pointInPolygon(p[0], p[1], ring);
  });
  return hitLeaf || (outlines.length > 1 && inLeafCavity(outlines, p, eps));
}

/** Whether `p` is in the convex, counter-clockwise `outline`, or within `eps` metres of it; a negative `eps` asks for that far inside. */
export function inConvexOutline(outline: readonly Vec2[], p: Vec2, eps: number): boolean {
  return outline.every((a, i) => {
    const b = outline[(i + 1) % outline.length];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    return dx * (p[1] - a[1]) - dy * (p[0] - a[0]) >= -eps * Math.hypot(dx, dy);
  });
}
