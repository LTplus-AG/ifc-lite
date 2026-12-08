/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { withLevelMarkers, type Drawing2D } from '@ifc-lite/drawing-2d';
import type { GeometryResult } from '@ifc-lite/geometry';
import type { IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore, type ViewerState } from '@/store';
import { drawingFitBounds } from '@/lib/drawing/fit-bounds';
import { getIfcLengthUnitScale } from '@/lib/geo/effective-georef';
import { displayedTranslation } from '@/lib/model-placement/state';
import { toRenderTranslation } from '@/lib/model-placement/translation';
import { levelStoreys } from './levelStoreys.js';
import { drawingRenderShift } from './drawingRenderShift.js';

/**
 * `drawing` with storey level markers when it is a vertical section or
 * elevation (`withLevelMarkers` leaves plans and custom planes alone). Works
 * for both parsed and cache-reopened stores (`levelStoreys` falls back to
 * `IfcBuildingStorey` entities when `spatialHierarchy` is absent).
 */
export function drawingWithLevelMarkers(
  drawing: Drawing2D,
  store: IfcDataStore | null,
  geometryResult: Pick<GeometryResult, 'coordinateInfo'>,
  state: ViewerState = useViewerStore.getState(),
): Drawing2D {
  if (!store || drawing.config.plane.axis === 'y') return drawing;
  const ownerEntry = [...state.models].find(([, model]) => model.ifcDataStore === store);
  if (ownerEntry && ownerEntry[1].visible === false) return drawing;
  const owner = ownerEntry?.[0];
  const shiftY = drawingRenderShift(geometryResult.coordinateInfo).y;
  const displacementY = owner ? toRenderTranslation(displayedTranslation(state.modelPlacement, owner))[1] : 0;
  const mutationView = (owner ? state.mutationViews?.get(owner) : state.mutationViews?.get('legacy')) ?? null;
  const storeys = levelStoreys(store, shiftY, displacementY, mutationView);
  if (storeys.length === 0) return drawing;
  // Labels print in the project's length unit (metres per unit, `1` when undeclared).
  // Markers sit beside what Fit frames, so a detached far-off object on
  // either side neither stretches the datum lines nor drags Fit out to them.
  // The design grid (#12776) widens that frame, so markers sit clear of an axis outside the
  // building and the datum lines reach every axis.
  const { min, max } = drawingFitBounds(drawing);
  const anchorBounds = { min: { ...min }, max: { ...max } };
  for (const { bubbles } of drawing.gridSymbols ?? []) for (const { center, radius } of bubbles) {
    anchorBounds.min.x = Math.min(anchorBounds.min.x, center.x - radius);
    anchorBounds.max.x = Math.max(anchorBounds.max.x, center.x + radius);
  }
  return withLevelMarkers(drawing, storeys, { labelUnitScale: getIfcLengthUnitScale(store), anchorBounds });
}
