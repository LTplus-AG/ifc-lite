/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MapConversion } from '@ifc-lite/parser';

/**
 * The rotation in radians that a map conversion states. The reader takes one
 * axis value without the other as no rotation, so the two say nothing on their
 * own: the ordinate 0 turns the model by 180 degrees where the file states only
 * the abscissa -1.
 */
export function mapConversionRotation(conversion: Partial<Pick<MapConversion, 'xAxisAbscissa' | 'xAxisOrdinate'>> | undefined): number {
  const { xAxisAbscissa, xAxisOrdinate } = conversion ?? {};
  return xAxisAbscissa === undefined || xAxisOrdinate === undefined ? 0 : Math.atan2(xAxisOrdinate, xAxisAbscissa);
}
