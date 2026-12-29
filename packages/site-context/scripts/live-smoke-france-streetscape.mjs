/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { writeFile } from 'node:fs/promises';
import { fetchFranceStreetscape } from '../dist/providers/france-streetscape.js';

const sites = [
  ['Île de la Cité, Paris', [652380, 6861450, 652890, 6861930]],
  ['Rhône / Guillotière, Lyon', [842300, 6519200, 842900, 6519800]],
];
const captures = [];
for (const [name, bounds] of sites) {
  for (const pass of ['cold', 'warm']) {
    const start = performance.now();
    const result = await fetchFranceStreetscape({ bounds });
    const elapsedMs = Math.round(performance.now() - start);
    if (pass === 'warm') captures.push({ name, bounds, result });
    console.log(JSON.stringify({ name, pass, elapsedMs, layers: result.layers.map(({ kind, features, coverage, fallback, transport, matched, cacheHit }) => ({
      kind, features: features.length, inventoryHeights: features.filter(feature => feature.heightMetres !== null).length,
      coverage, fallback, transport, matched, cacheHit,
    })) }));
  }
}
if (process.argv[2]) await writeFile(process.argv[2], JSON.stringify(captures, null, 2) + '\n');
