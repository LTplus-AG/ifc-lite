/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { point2DCross, point2DLength, point2DSub } from './math.js';
import type { Point2D } from './types.js';

/**
 * How `map` carries the direction `dir` at `at`: the mapped anchor, the
 * mapped direction's angle in degrees, and the output length per drawing unit
 * along it and across it. `across` is mapped area over mapped base length, so
 * a non-uniform scale on a diagonal sizes text heights and hatch pitches by
 * the distance between mapped lines, not by how far one is stretched. A
 * direction that is zero or that `map` collapses gives `across = 0`.
 */
export function mappedFrame(at: Point2D, dir: Point2D, map: (p: Point2D) => Point2D): { from: Point2D; angleDeg: number; along: number; across: number } {
  const len = Math.hypot(dir.x, dir.y);
  const ux = len > 0 ? dir.x / len : 0;
  const uy = len > 0 ? dir.y / len : 0;
  const from = map(at);
  const base = point2DSub(map({ x: at.x + ux, y: at.y + uy }), from);
  const side = point2DSub(map({ x: at.x - uy, y: at.y + ux }), from);
  const along = point2DLength(base);
  return {
    from,
    along,
    angleDeg: along > 1e-12 ? (Math.atan2(base.y, base.x) * 180) / Math.PI : 0,
    across: along > 1e-12 ? Math.abs(point2DCross(base, side)) / along : 0,
  };
}
