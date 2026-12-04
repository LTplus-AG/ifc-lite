/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Point2D, SectionPlaneConfig } from '../types.js';
import { dxfSheetFlips } from '../svg-transform.js';

/**
 * Paper right and down, as unit vectors in drawing space, for a DXF written by
 * `exportToDXF` with this `coordinateTransform`: lay out paper-relative content
 * (a note box, a legend) along them and it reads as it does on the SVG sheet.
 * A transform that mirrors (a flipped plan in world coordinates) turns right
 * back, so text still runs left to right. Right stays a drawing axis, so a
 * rotating transform turns the layout with the drawing, as it does the cut.
 */
export function dxfPaperAxes(plane: SectionPlaneConfig, coordinateTransform: (p: Point2D) => Point2D): { right: Point2D; down: Point2D } {
  const { flipX, flipY } = dxfSheetFlips(plane);
  const o = coordinateTransform({ x: 0, y: 0 });
  const ex = coordinateTransform({ x: 1, y: 0 });
  const ey = coordinateTransform({ x: 0, y: 1 });
  const mirrored = (ex.x - o.x) * (ey.y - o.y) - (ex.y - o.y) * (ey.x - o.x) < 0;
  // DXF is y-up, so paper down is -y after the sheet flip.
  return { right: { x: flipX !== mirrored ? -1 : 1, y: 0 }, down: { x: 0, y: flipY ? 1 : -1 } };
}
