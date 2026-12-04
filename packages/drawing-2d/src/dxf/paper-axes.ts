/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Point2D, SectionPlaneConfig } from '../types.js';
import { dxfSheetFlips } from '../svg-transform.js';

/**
 * Paper axes in drawing space for a DXF written by `exportToDXF` with this
 * `coordinateTransform`, to lay out paper-relative content (a note box, a
 * legend). `right` is the drawing X direction that reads left to right in the
 * output (bottom to top when vertical), `down` the drawing Y direction a
 * quarter turn clockwise from it, whatever the transform rotates or mirrors.
 * `rightScale` and `downScale` are the output lengths of one drawing unit
 * along each: glyph heights follow `downScale`, so a glyph's width in drawing
 * units is its output width over `rightScale`.
 */
export function dxfPaperAxes(plane: SectionPlaneConfig, coordinateTransform: (p: Point2D) => Point2D): { right: Point2D; down: Point2D; rightScale: number; downScale: number } {
  const { flipX, flipY } = dxfSheetFlips(plane);
  const o = coordinateTransform({ x: 0, y: 0 });
  const out = (x: number, y: number): Point2D => {
    const p = coordinateTransform({ x: flipX ? -x : x, y: flipY ? -y : y });
    return { x: p.x - o.x, y: p.y - o.y };
  };
  const ex = out(1, 0);
  const ey = out(0, 1);
  const rightScale = Math.hypot(ex.x, ex.y);
  const eps = 1e-9 * rightScale;
  // Upright like keepUpright text: rightwards, or upwards when vertical.
  const sx = ex.x < -eps || (Math.abs(ex.x) <= eps && ex.y < 0) ? -1 : 1;
  // Down is clockwise of right in the Y-up output: a negative cross product.
  const sy = sx * (ex.x * ey.y - ex.y * ey.x) > 0 ? -1 : 1;
  return { right: { x: sx, y: 0 }, down: { x: 0, y: sy }, rightScale, downScale: Math.hypot(ey.x, ey.y) };
}
