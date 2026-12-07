/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Drawing2D, Point2D } from '@ifc-lite/drawing-2d';

/**
 * `drawing` with `bounds` grown to cover `points`. The direct SVG and PDF
 * exports size their viewport from `bounds`, which only the cut and projection
 * geometry fill in, so an annotation label or fill beyond that geometry would
 * be written outside the viewBox and not show. A drawing without any geometry
 * takes the points' extent alone. The same object when `points` adds nothing.
 */
export function drawingCoveringPoints(drawing: Drawing2D, points: Iterable<Point2D>): Drawing2D {
  const hasExtent =
    drawing.lines.length > 0
    || (drawing.cutPolygons?.length ?? 0) > 0
    || (drawing.projectionPolygons?.length ?? 0) > 0
    || (drawing.planSymbols?.length ?? 0) > 0
    || (drawing.annotationTexts?.length ?? 0) > 0
    || (drawing.annotationFills?.length ?? 0) > 0;
  const hasValidBounds =
    hasExtent
    && drawing.bounds !== undefined
    && Number.isFinite(drawing.bounds.min.x)
    && Number.isFinite(drawing.bounds.min.y)
    && Number.isFinite(drawing.bounds.max.x)
    && Number.isFinite(drawing.bounds.max.y);
  const min = hasValidBounds ? { ...drawing.bounds.min } : { x: Infinity, y: Infinity };
  const max = hasValidBounds ? { ...drawing.bounds.max } : { x: -Infinity, y: -Infinity };
  let changed = !hasValidBounds;
  for (const p of points) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    if (p.x < min.x) { min.x = p.x; changed = true; }
    if (p.y < min.y) { min.y = p.y; changed = true; }
    if (p.x > max.x) { max.x = p.x; changed = true; }
    if (p.y > max.y) { max.y = p.y; changed = true; }
  }
  return changed && Number.isFinite(min.x) ? { ...drawing, bounds: { min, max } } : drawing;
}
