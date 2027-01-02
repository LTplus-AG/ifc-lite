/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { egm96Undulation } from '@ifc-lite/geo';
import { shouldApplyGeoidUndulation } from './cesium-placement';

/**
 * A ground height in the frame the model's OrthogonalHeight is written in, to
 * pass as `targetBaseAltitude` to `computeOrthogonalHeightForBaseAltitude`.
 *
 * The ground height is orthometric, as OrthogonalHeight is by default, so it is
 * used as it is. Only a file whose heights are ellipsoidal gets the geoid
 * undulation N added: the read path then adds none (#1355, #1456).
 *
 * Kept in its own module so pure unit/scale helpers in `cesium-placement.ts`
 * (read by hierarchy storey elevations, placement rotation, and georef editing)
 * never pull the 174 KB EGM96 undulation grid on first model open.
 */
export function groundInModelFrame(
  groundHeight: number,
  { lat, lon }: { lat: number; lon: number },
  heightsAreEllipsoidal: boolean | undefined,
): number {
  return shouldApplyGeoidUndulation(heightsAreEllipsoidal) ? groundHeight : groundHeight + egm96Undulation(lat, lon);
}
