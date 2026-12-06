/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Type guard for an `EffectiveGeoreference` that carries a usable map
 * conversion + projected CRS. Kept out of `pick-to-geo.ts` so anchor selection
 * does not pull `cesium-placement` / `reproject` / `@ifc-lite/geo/proj4` into
 * the boot bundle.
 */

import type { MapConversion, ProjectedCRS } from '@ifc-lite/parser';
import { hasStandardGeoreferencing, type EffectiveGeoreference } from './effective-georef';

export type MapGeoreference = EffectiveGeoreference & {
  mapConversion: MapConversion;
  projectedCRS: ProjectedCRS;
};

export function hasUsableMapGeoref(
  eff: EffectiveGeoreference | null | undefined,
): eff is MapGeoreference {
  return hasStandardGeoreferencing(eff ?? null);
}
