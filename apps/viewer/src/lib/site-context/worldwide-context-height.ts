/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { WORLDWIDE_CONTEXT_CATALOG } from '@ifc-lite/site-context';

/** Candidate declarations depend on catalog coverage and supported terrain adapters. */
export function worldwideHeightReferences(
  [west, south, east, north]: readonly [number, number, number, number],
  adapters: readonly string[],
  frameDatum: string | undefined,
): string[] {
  const datums = new Set<string>();
  for (const dataset of WORLDWIDE_CONTEXT_CATALOG.datasets) {
    const datum = dataset.frame.verticalCrs;
    if (datum && (!frameDatum || datum === frameDatum) && dataset.layers.includes('terrain') &&
      adapters.includes(dataset.adapterId) && dataset.status !== 'retired' && dataset.health !== 'unavailable' &&
      dataset.coverage.confidence !== 'no-data' && !Object.values(dataset.rights).includes('deny') &&
      dataset.coverage.bounds.some(([w, s, e, n]) => w <= west && s <= south && e >= east && n >= north)) {
      datums.add(datum);
    }
  }
  return [...datums];
}
