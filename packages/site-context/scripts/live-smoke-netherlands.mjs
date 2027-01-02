/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { DUTCH_TERRAIN_DATASET, loadDutchTerrain } from '../dist/providers/dutch-ahn.js';
import { validateContextSnapshot } from '../dist/snapshot-validate.js';

// The rasters name no AHN version; only the service description does. A new one needs a new label and new survey years.
const description = await fetch(`${DUTCH_TERRAIN_DATASET.endpoint.urls[0]}?SERVICE=WCS&VERSION=2.0.1&REQUEST=GetCapabilities`, { signal: AbortSignal.timeout(20_000) });
if (!description.ok) throw new Error(`PDOK service description: HTTP ${description.status}`);
const stated = /AHN is versie (\d+)/.exec(await description.text())?.[1];
if (`AHN${stated}` !== DUTCH_TERRAIN_DATASET.release) throw new Error(`PDOK serves AHN version ${stated ?? 'unknown'}, the catalogue says ${DUTCH_TERRAIN_DATASET.release}`);
console.log(JSON.stringify({ date: new Date(), release: DUTCH_TERRAIN_DATASET.release }));

for (const [name, bounds] of [
  ['Amsterdam canals, 200 m', [120_600, 487_100, 120_800, 487_300]],
  ['Delft, 1 km', [84_000, 447_000, 85_000, 448_000]],
  ['Vaals at the border, 1 km', [199_000, 307_800, 200_000, 308_800]],
  ['Scheveningen coast, 1 km', [78_000, 457_500, 79_000, 458_500]],
]) {
  const start = performance.now();
  const snapshot = await loadDutchTerrain({ bounds });
  const elapsedMs = Math.round(performance.now() - start);
  validateContextSnapshot(snapshot);
  const [layer] = snapshot.layers;
  console.log(JSON.stringify({ name, elapsedMs, coverage: layer.coverage.status, originHeight: snapshot.originHeight.terrainHeight, issues: layer.issues.map(issue => issue.message), ...layer.provenance }));
}
