/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { PRECISION_GRIDS } from '@ifc-lite/geo/proj4';

type GridCredit = (typeof PRECISION_GRIDS)[string]['attribution'];

/** The credits of the datum grids that positions in these coordinate systems rely on, each once. */
export function datumGridCredits(systems: Iterable<string | null | undefined>): GridCredit[] {
  const credits = new Map<string, GridCredit>();
  for (const crs of systems) {
    const grid = PRECISION_GRIDS[crs?.replace(/^EPSG:/, '') ?? ''];
    if (grid) credits.set(grid.filename, grid.attribution);
  }
  return [...credits.values()];
}
