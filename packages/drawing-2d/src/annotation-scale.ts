/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Point2D } from './types.js';

/**
 * How `map` carries the unit direction `(ux, uy)` at `at`: the mapped point
 * a unit along it (`tip`, for the angle) and the output length per drawing
 * unit across it (`across`). `across` is mapped area over mapped base length,
 * so a non-uniform scale on a diagonal sizes text heights and hatch pitches
 * by the distance between mapped lines, not by how far one is stretched.
 */
export function mappedFrame(at: Point2D, ux: number, uy: number, map: (p: Point2D) => Point2D): { from: Point2D; tip: Point2D; along: number; across: number } {
  const from = map(at);
  const tip = map({ x: at.x + ux, y: at.y + uy });
  const side = map({ x: at.x - uy, y: at.y + ux });
  const bx = tip.x - from.x;
  const by = tip.y - from.y;
  const ax = side.x - from.x;
  const ay = side.y - from.y;
  const along = Math.hypot(bx, by);
  return { from, tip, along, across: along > 1e-12 ? Math.abs(bx * ay - by * ax) / along : Math.hypot(ax, ay) };
}
