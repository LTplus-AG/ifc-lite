/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Whether two fills of a layered part lie over each other, for {@link LayerProof}. */

import type { Bounds2D, Point2D, Polygon2D } from './types.js';
import { point2DDistance } from './math.js';

/** Two edges no further apart than this part of the weld tolerance are one: the coordinates are no more exact than that. */
const SAME = 1e-3;

/** A fill, and how it lies along the part, in a box. `left`: whether a ring has the fill on its left. `kept`: whether it is there when each layer closes alone, once that was asked. */
export interface Fill { polygon: Polygon2D; turned: Polygon2D; rings: Array<{ ring: Point2D[]; left: boolean }>; layer: number; box: Bounds2D; kept?: boolean }

/** Whether two boxes lie over each other by more than this. */
export function over(a: Bounds2D, b: Bounds2D, least: number): boolean {
  return Math.min(a.max.x, b.max.x) - Math.max(a.min.x, b.min.x) > least && Math.min(a.max.y, b.max.y) - Math.max(a.min.y, b.min.y) > least;
}

/**
 * Infinity if an edge of one fill runs through another one. Otherwise the length of all pieces too short to look
 * at: one of them doesn't matter, but a whole border can consist of them.
 *
 * Every edge is cut where the other outline crosses it, comes near it or leaves it again. So a piece is inside or
 * outside as a whole, and its middle tells. Where both outlines run along one line, the fills lie over each other
 * if they are on the same side of it.
 * Whether they do is a local numerical test at the middle of a piece, not a bound on the whole overlap:
 * overlaps smaller than the weld tolerance are not looked for.
 *
 * `near`: the weld tolerance. `spent`: counts steps and tells whether too many were taken, then the answer is Infinity.
 * `inOther`: whether a place lies in the other fill.
 */
export function runsInto(one: Fill, other: Fill, near: number, spent: (steps: number) => boolean, inOther: (p: Point2D) => boolean): number {
  const exact = near * SAME, { min, max } = other.box;
  let unseen = 0;
  for (const { ring, left } of one.rings) for (let k = 0; k < ring.length; k++) {
    if (spent(1)) return Infinity;
    const p = ring[k], q = ring[(k + 1) % ring.length];
    if ((p.x < min.x && q.x < min.x) || (p.x > max.x && q.x > max.x) || (p.y < min.y && q.y < min.y) || (p.y > max.y && q.y > max.y)) continue;
    const length = point2DDistance(p, q);
    if (length <= exact) { unseen += length; continue; }
    const ux = (q.x - p.x) / length, uy = (q.y - p.y) / length, at = [0, length];
    const along = ({ x, y }: Point2D): number => ux * (x - p.x) + uy * (y - p.y), off = ({ x, y }: Point2D): number => ux * (y - p.y) - uy * (x - p.x);
    const put = (place: number): void => { if (place > 0 && place < length) at.push(place); };
    for (const { ring: points } of other.rings) {
      if (spent(points.length)) return Infinity;
      let a = points[points.length - 1];
      for (const b of points) {
        const from = off(a), to = off(b);
        for (const edge of [-near, 0, near]) if (from > edge !== to > edge) put(along(a) + (along(b) - along(a)) * (edge - from) / (to - from));
        if (Math.abs(to) <= near) put(along(b));
        a = b;
      }
    }
    if (spent(at.length * 16)) return Infinity;
    at.sort((a, b) => a - b);
    for (let e = 1; e < at.length; e++) {
      if (at[e] - at[e - 1] <= exact) { unseen += at[e] - at[e - 1]; continue; }
      const middle = (at[e] + at[e - 1]) / 2;
      let nearest = Infinity, together = true;
      for (const { ring: points, left: its } of other.rings) {
        if (spent(points.length)) return Infinity;
        let a = points[points.length - 1];
        for (const b of points) {
          const start = along(a), end = along(b);
          if (start > middle !== end > middle) {
            const far = Math.abs(off(a) + (off(b) - off(a)) * (middle - start) / (end - start)), same = (end > start ? its : !its) === left;
            if (far <= near && (far < nearest || (same && far === nearest))) { nearest = far; together = same; }
          }
          a = b;
        }
      }
      if (nearest <= exact ? together : inOther({ x: p.x + middle * ux, y: p.y + middle * uy })) return Infinity;
    }
  }
  return spent(0) ? Infinity : unseen;
}
