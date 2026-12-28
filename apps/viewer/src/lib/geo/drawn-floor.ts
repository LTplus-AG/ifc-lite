/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The height a storey floor is drawn at (#15348). World heights order the
 * storeys of one model; two models can be drawn in different frames, so
 * between models only the drawn height compares.
 */

import { localViewerToProjected, projectedToLocalViewer, type CoordinateInfo } from '@ifc-lite/geometry';
import type { ViewerState } from '@/store';
import { displayedTranslation } from '@/lib/model-placement/state';
import { totalYupOffset } from './coordinate-frame';

/**
 * Render Y of a floor in the frame the model was loaded in. Render = world −
 * (originShift + RTC). An Elevation for which nothing gives a world height is
 * read as already net of the RTC height, so only the origin shift comes off.
 */
export function loadedFloorY(
  info: Pick<CoordinateInfo, 'originShift' | 'wasmRtcOffset'> | undefined, elevation: number, placedHeight: number | undefined,
): number {
  return placedHeight !== undefined ? placedHeight - totalYupOffset(info).y : elevation - (info?.originShift?.y ?? 0);
}

/**
 * Render Y the floor is seen at: aligned with the federation as the model's
 * meshes were, and moved as the model is. It follows the record of that
 * alignment, not the meshes, which can hold an Exploded lift. Turning a model
 * keeps its heights, and so does a map projection.
 */
export function drawnFloorY(
  s: Pick<ViewerState, 'models' | 'modelPlacement'>, modelId: string, elevation: number, placedHeight: number | undefined,
): number {
  const model = s.models.get(modelId), source = model?.alignmentSource, reference = model?.alignmentReference;
  const info = model?.preAlignment?.coordinateInfo ?? model?.geometryResult?.coordinateInfo;
  let y = loadedFloorY(info, elevation, placedHeight);
  if (source && reference) {
    const projected = localViewerToProjected(source, [0, y, 0], totalYupOffset(info));
    const aligned = projected && projectedToLocalViewer(reference.spatialReference, projected, totalYupOffset(reference.coordinateInfo));
    if (aligned) y = aligned[1];
  }
  return y + displayedTranslation(s.modelPlacement, modelId)[2];
}
