/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { boundsExtendPoint } from './math.js';
import type { Bounds2D, Drawing2D, Point2D } from './types.js';

/** Expand the pre-marker bounds before the sheet fitter adds marker padding. */
export function annotationFitBounds(drawing: Drawing2D): Bounds2D {
  let bounds = drawing.geometryBounds ?? drawing.bounds;
  const include = (point: Point2D) => {
    if (Number.isFinite(point.x) && Number.isFinite(point.y)) bounds = boundsExtendPoint(bounds, point);
  };

  for (const fill of drawing.annotationFills ?? []) {
    for (const point of fill.polygon.outer) include(point);
  }
  for (const text of drawing.annotationTexts ?? []) {
    if (!text.value.trim() || !(text.height > 0)) continue;
    const length = Math.hypot(text.direction.x, text.direction.y);
    if (!(length > 0)) continue;
    const x = Math.abs(text.direction.x / length);
    const y = Math.abs(text.direction.y / length);
    // Reserve one em per character along the baseline and one em across it.
    const dx = text.height * (text.value.length * x + y);
    const dy = text.height * (text.value.length * y + x);
    include({ x: text.at.x - dx, y: text.at.y - dy });
    include({ x: text.at.x + dx, y: text.at.y + dy });
  }
  return bounds;
}
