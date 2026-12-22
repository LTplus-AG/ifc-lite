/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createCrsEngine, projCdnGridLoader, type CrsEngine } from '@ifc-lite/geo';

/**
 * The projection engine for one site-context worker request. A worker has neither the loaders of
 * `crs-network.ts` nor the page's settings, and without a loader a CRS that needs a datum grid is
 * only known to within 170 m. The page checks `privacy.third-party` before it starts a worker.
 */
export function createContextCrsEngine(): CrsEngine {
  return createCrsEngine({ loaders: { gridFile: projCdnGridLoader() } });
}
