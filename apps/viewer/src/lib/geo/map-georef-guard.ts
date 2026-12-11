/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Pure map-georef guard kept separate from `pick-to-geo` / `proj4`. */

import type { MapConversion, ProjectedCRS } from '@ifc-lite/parser';
import { hasStandardGeoreferencing, type EffectiveGeoreference } from './effective-georef';

export type MapGeoreference = EffectiveGeoreference & {
  mapConversion: MapConversion;
  projectedCRS: ProjectedCRS;
};

export function hasUsableMapGeoref(eff: EffectiveGeoreference | null | undefined): eff is MapGeoreference {
  return hasStandardGeoreferencing(eff ?? null);
}
