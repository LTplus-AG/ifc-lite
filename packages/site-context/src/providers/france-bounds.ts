/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { resolveCrs } from '@ifc-lite/geo';
import type { ContextBounds } from '../catalog/types.js';
import { FRANCE_MAINLAND } from './france-catalog.js';

export async function resolveFranceBounds(bounds: ContextBounds) {
  if (!Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(Number.isFinite)) throw new RangeError('Expected four finite Lambert-93 bounds');
  const [w, s, e, n] = bounds;
  if (e - w < 4 || e - w > 2000 || n - s < 4 || n - s > 2000) throw new RangeError('France context requires a 4–2000 m extent per axis');
  const crs = await resolveCrs({ epsg: 2154 });
  if (!crs) throw new Error('Lambert-93 is unavailable');
  const [west, south, east, north] = FRANCE_MAINLAND;
  for (const p of [[w, s], [w, n], [e, s], [e, n]] as const) {
    const ll = crs.toWgs84(p);
    if (!ll || ll[0] < west || ll[0] > east || ll[1] < south || ll[1] > north) {
      throw new RangeError('France context requires mainland IGN69 applicability (EPSG:5720)');
    }
  }
  return crs;
}
