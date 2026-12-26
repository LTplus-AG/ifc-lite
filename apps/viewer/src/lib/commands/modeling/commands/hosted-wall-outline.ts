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
import { localBodyPoints } from '../../../../../../../packages/create/src/in-store/resolve-host.js';
import type { Vec2 } from '@/lib/snap/types';
import { convexHull } from '@/lib/wall-rects-from-meshes';

/** How deep in the outline a body point must be to make the body not convex, metres. */
const INSIDE = 1e-3;

/**
 * The convex outline of `wallId`'s body in its own frame, counter-clockwise,
 * scaled by `scale` to metres: the same points its bounds are taken from. A
 * clipped body counts as unclipped. Null where the body cannot be read, or where
 * a point of it lies inside the outline: an L-shaped or curved wall does not fill
 * its convex outline, so being in that says nothing about being in the wall.
 */
export function wallOutline(store: IfcDataStore, view: MutablePropertyView | null, wallId: number, scale: number): readonly Vec2[] | null {
  const points = localBodyPoints(store, wallId, view)?.map(([x, y]): Vec2 => [x * scale, y * scale]) ?? [];
  const hull = convexHull(points.map(([x, y]) => [x, y]));
  return hull.length >= 3 && !points.some((p) => inConvexOutline(hull, p, -INSIDE)) ? hull : null;
}

/** Whether `p` is in the convex, counter-clockwise `outline`, or within `eps` metres of it; a negative `eps` asks for that far inside. */
export function inConvexOutline(outline: readonly Vec2[], p: Vec2, eps: number): boolean {
  return outline.every((a, i) => {
    const b = outline[(i + 1) % outline.length];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    return dx * (p[1] - a[1]) - dy * (p[0] - a[0]) >= -eps * Math.hypot(dx, dy);
  });
}
