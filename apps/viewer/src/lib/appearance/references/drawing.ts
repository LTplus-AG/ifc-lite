/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { boundsEmpty, boundsWithLevelMarkerExtents, projectTo2D, projectTo2DBasis, type Bounds2D, type Drawing2D, type Point2D, type SectionPlaneConfig } from '@ifc-lite/drawing-2d';
import type { ViewerState } from '@/store';
import { referenceRenderCorners } from '../reference-runtime/frame';
import type { RegisteredAppearanceReference } from './types';

export interface DrawingReferenceImage {
  id: string;
  image: ImageBitmap;
  corners: readonly [Point2D, Point2D, Point2D, Point2D];
  opacity: number;
}

/** Use the exact renderer rebase and the section cutter's projection, once.
 * References are underlays, not section-cut geometry: elevation does not hide
 * a plan reference. Edge-on planes naturally have zero projected area. */
export function referenceDrawingCorners(record: RegisteredAppearanceReference, state: ViewerState,
  plane: SectionPlaneConfig): DrawingReferenceImage['corners'] | null {
  if (!record.visible || record.opacity <= 0) return null;
  const corners = referenceRenderCorners(record, state);
  if (!corners) return null;
  const project = (p: readonly [number, number, number]) => {
    const point = { x: p[0], y: p[1], z: p[2] }, custom = plane.customPlane;
    return custom ? projectTo2DBasis(point, custom.origin, custom.tangent, custom.bitangent)
      : projectTo2D(point, plane.axis, plane.flipped);
  };
  const points = [project(corners[0]), project(corners[1]), project(corners[2]), project(corners[3])] as const;
  const [a,b,,d] = points;
  const area = (b.x-a.x)*(d.y-a.y)-(b.y-a.y)*(d.x-a.x);
  return Number.isFinite(area) && Math.abs(area) > 1e-12 ? points : null;
}

export const hasGeneratedGeometry = (drawing: Drawing2D): boolean =>
  drawing.lines.length > 0 || drawing.cutPolygons.length > 0 || drawing.projectionPolygons.length > 0;

/** Grows a drawing's frame to hold reference points. A marked drawing grows
 * its pre-marker `geometryBounds`, which sheet and export fits read, and
 * re-derives `bounds` from it, so the two stay in step. The frame starts
 * empty when there is no generated geometry to keep. `drawing()` is null when
 * nothing finite was framed. */
export function referenceBoundsGrower(drawing: Drawing2D, keepGenerated: boolean) {
  const base = drawing.geometryBounds ?? drawing.bounds;
  const frame: Bounds2D = keepGenerated ? {min:{...base.min},max:{...base.max}} : boundsEmpty();
  return {
    include(point: Point2D): void {
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return;
      frame.min.x=Math.min(frame.min.x,point.x); frame.min.y=Math.min(frame.min.y,point.y);
      frame.max.x=Math.max(frame.max.x,point.x); frame.max.y=Math.max(frame.max.y,point.y);
    },
    drawing(): Drawing2D | null {
      if (!Number.isFinite(frame.min.x)) return null;
      return drawing.geometryBounds
        ? { ...drawing, geometryBounds: frame, bounds: boundsWithLevelMarkerExtents(frame, drawing.levelMarkers ?? []) }
        : { ...drawing, bounds: frame };
    },
  };
}

export function drawingWithReferenceBounds(drawing: Drawing2D, references: readonly DrawingReferenceImage['corners'][]): Drawing2D {
  if (!references.length) return drawing;
  const grower = referenceBoundsGrower(drawing, hasGeneratedGeometry(drawing));
  for (const corners of references) for (const point of corners) grower.include(point);
  return grower.drawing() ?? drawing;
}
