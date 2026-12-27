/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mapAxisPair, type MapConversion } from '@ifc-lite/parser';

// The viewport reads the draft before the optional projection tools load.
export interface PlacementTransform {
  eastings: number;
  northings: number;
  orthogonalHeight: number;
  xAxisAbscissa: number;
  xAxisOrdinate: number;
}

export function placementDraftConversion(base: MapConversion, draft: PlacementTransform): MapConversion {
  const { eastings, northings, orthogonalHeight, xAxisAbscissa, xAxisOrdinate } = draft;
  return { ...base, eastings, northings, orthogonalHeight, xAxisAbscissa, xAxisOrdinate };
}

/** The transform a draft starts from. MapConversion's cos/sin pair is optional; without both, no rotation. */
export function placementTransformOf(conversion: Pick<MapConversion, 'eastings' | 'northings' | 'orthogonalHeight' | 'xAxisAbscissa' | 'xAxisOrdinate'>): PlacementTransform {
  const { eastings, northings, orthogonalHeight } = conversion;
  const [xAxisAbscissa, xAxisOrdinate] = mapAxisPair(conversion.xAxisAbscissa, conversion.xAxisOrdinate);
  return { eastings, northings, orthogonalHeight, xAxisAbscissa, xAxisOrdinate };
}

export function samePlacementTransform(a: PlacementTransform, b: PlacementTransform): boolean {
  return a.eastings === b.eastings && a.northings === b.northings && a.orthogonalHeight === b.orthogonalHeight
    && a.xAxisAbscissa === b.xAxisAbscissa && a.xAxisOrdinate === b.xAxisOrdinate;
}
