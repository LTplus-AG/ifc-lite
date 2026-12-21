/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createCrsEngine } from '@ifc-lite/geo';
import { planContext } from '../planning/plan.js';
import { assertInCoverage } from '../frame.js';
import type { SiteContextLayerKind } from '../types.js';

/** The Swiss adapter owns LV95 query bounds; generic planning only sees WGS84. */
export async function planSwissContextAtSite(centre: { x: number; y: number }, radius: number, layers: SiteContextLayerKind[]) {
  if (![centre.x, centre.y, radius].every(Number.isFinite) || radius <= 0 || radius > 5000) throw new RangeError('A finite Swiss site radius in (0, 5000] metres is required');
  assertInCoverage(centre);
  const crs = await createCrsEngine().resolveCrs({ epsg: 2056 });
  if (!crs) throw new RangeError('Swiss planning CRS is unavailable');
  const corners = [[-1, -1], [-1, 1], [1, -1], [1, 1]].map(([x, y]) => crs.toWgs84([centre.x + x * radius, centre.y + y * radius]));
  if (corners.some(point => !point)) throw new RangeError('Swiss site bounds could not be projected');
  const points = corners.filter(point => point !== null);
  return planContext({ bounds: [Math.min(...points.map(p => p[0])), Math.min(...points.map(p => p[1])), Math.max(...points.map(p => p[0])), Math.max(...points.map(p => p[1]))], layers });
}
