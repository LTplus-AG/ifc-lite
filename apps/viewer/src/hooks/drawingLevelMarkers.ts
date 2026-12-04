/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { withLevelMarkers, type Drawing2D } from '@ifc-lite/drawing-2d';
import type { GeometryResult } from '@ifc-lite/geometry';
import type { IfcDataStore } from '@ifc-lite/parser';
import { ifcToViewerAxes } from '@/lib/geo/coordinate-frame';
import { useViewerStore, type ViewerState } from '@/store';
import { displayedTranslation } from '@/lib/model-placement/state';
import { toRenderTranslation } from '@/lib/model-placement/translation';
import { levelStoreys } from './levelStoreys.js';

/**
 * `drawing` with storey level markers when it is a vertical section or
 * elevation (`withLevelMarkers` leaves plans and custom planes alone).
 */
export function drawingWithLevelMarkers(
  drawing: Drawing2D,
  store: IfcDataStore | null,
  geometryResult: Pick<GeometryResult, 'coordinateInfo'>,
  state: ViewerState = useViewerStore.getState(),
): Drawing2D {
  if (!store?.spatialHierarchy || drawing.config.plane.axis === 'y') return drawing;
  const ci = geometryResult.coordinateInfo;
  const shiftY = ci.wasmRtcOffset ? ifcToViewerAxes(ci.wasmRtcOffset).y : ci.originShift.y;
  const owner = [...state.models].find(([, model]) => model.ifcDataStore === store)?.[0];
  const displacementY = owner ? toRenderTranslation(displayedTranslation(state.modelPlacement, owner))[1] : 0;
  return withLevelMarkers(drawing, levelStoreys(store, shiftY, displacementY));
}
