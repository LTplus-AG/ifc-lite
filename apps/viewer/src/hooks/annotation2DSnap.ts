/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Drawing2D } from '@ifc-lite/drawing-2d';
import type { Point2D } from '@/store/slices/drawing2DSlice';
import { nearestPointOnSegment } from '@/hooks/annotation2DHitTest';

const SNAP_THRESHOLD_PX = 10;
const VERTEX_SNAP_RATIO = 0.7;

export function applyShiftConstraint(anchor: Point2D, point: Point2D): Point2D {
  const dx = Math.abs(point.x - anchor.x);
  const dy = Math.abs(point.y - anchor.y);
  return dx > dy ? { x: point.x, y: anchor.y } : { x: anchor.x, y: point.y };
}

export function findSnapPoint(
  drawing: Drawing2D | null,
  drawingCoord: Point2D,
  pxPerMetre: number,
): Point2D | null {
  if (!drawing || !(pxPerMetre > 0 && Number.isFinite(pxPerMetre))) return null;
  const snapThreshold = SNAP_THRESHOLD_PX / pxPerMetre;
  let bestSnap: Point2D | null = null;
  let bestDist = snapThreshold;

  // Check vertices first (early return on close match)
  for (const polygon of drawing.cutPolygons) {
    for (const pt of polygon.polygon.outer) {
      const dist = Math.sqrt((pt.x - drawingCoord.x) ** 2 + (pt.y - drawingCoord.y) ** 2);
      if (dist < bestDist * VERTEX_SNAP_RATIO) return { x: pt.x, y: pt.y };
    }
    for (const hole of polygon.polygon.holes) {
      for (const pt of hole) {
        const dist = Math.sqrt((pt.x - drawingCoord.x) ** 2 + (pt.y - drawingCoord.y) ** 2);
        if (dist < bestDist * VERTEX_SNAP_RATIO) return { x: pt.x, y: pt.y };
      }
    }
  }
  for (const line of drawing.lines) {
    for (const pt of [line.line.start, line.line.end]) {
      const dist = Math.sqrt((pt.x - drawingCoord.x) ** 2 + (pt.y - drawingCoord.y) ** 2);
      if (dist < bestDist * VERTEX_SNAP_RATIO) return { x: pt.x, y: pt.y };
    }
  }

  // Then check edge proximity
  for (const polygon of drawing.cutPolygons) {
    const outer = polygon.polygon.outer;
    for (let i = 0; i < outer.length; i++) {
      const { point, dist } = nearestPointOnSegment(drawingCoord, outer[i], outer[(i + 1) % outer.length]);
      if (dist < bestDist) { bestDist = dist; bestSnap = point; }
    }
    for (const hole of polygon.polygon.holes) {
      for (let i = 0; i < hole.length; i++) {
        const { point, dist } = nearestPointOnSegment(drawingCoord, hole[i], hole[(i + 1) % hole.length]);
        if (dist < bestDist) { bestDist = dist; bestSnap = point; }
      }
    }
  }
  for (const line of drawing.lines) {
    const { point, dist } = nearestPointOnSegment(drawingCoord, line.line.start, line.line.end);
    if (dist < bestDist) { bestDist = dist; bestSnap = point; }
  }

  return bestSnap;
}
