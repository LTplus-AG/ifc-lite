/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { gridSymbolPath, withLevelMarkers, type Drawing2D } from '@ifc-lite/drawing-2d';
import type { GeometryResult } from '@ifc-lite/geometry';
import type { IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore, type ViewerState } from '@/store';
import { drawingFitBounds, FIT_NEIGHBOURHOOD_RATIO } from '@/lib/drawing/fit-bounds';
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
  // A design-grid axis (#12776) within Fit's reach of that frame widens it, so markers sit
  // clear of an axis just outside the building and the datum lines reach it; a far site axis
  // stays out, like any detached object. The frame is Fit's before the grid joins (#13210), so
  // one axis never chains in the next, and an axis whose bubble sits at a taller scene's top,
  // out of Fit's reach, still counts by its x.
  const { min, max } = drawingFitBounds({ ...drawing, gridSymbols: [] });
  const anchorBounds = { min: { ...min }, max: { ...max } };
  const reach = FIT_NEIGHBOURHOOD_RATIO * Math.max(max.x - min.x, max.y - min.y);
  for (const symbol of drawing.gridSymbols ?? []) {
    const xs = [...gridSymbolPath(symbol).map((p) => p.x), ...symbol.bubbles.flatMap(({ center, radius }) => [center.x - radius, center.x + radius])];
    const lo = Math.min(...xs);
    const hi = Math.max(...xs);
    if (lo - max.x > reach || min.x - hi > reach) continue;
    anchorBounds.min.x = Math.min(anchorBounds.min.x, lo);
    anchorBounds.max.x = Math.max(anchorBounds.max.x, hi);
  }
  return withLevelMarkers(drawing, storeys, { labelUnitScale: getIfcLengthUnitScale(store), anchorBounds });
}
