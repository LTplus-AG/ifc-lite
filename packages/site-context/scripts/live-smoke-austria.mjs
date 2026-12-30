/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Reads real terrain from the BEV: a few MB in ranges, never a whole terrain file. The height grid has 1.4 MB and is read whole. */

import { AUSTRIA_TERRAIN_DATASET, loadAustriaTerrain } from '../dist/providers/austria-bev.js';
import { HEIGHT_GRID_URL } from '../dist/providers/austria-heights.js';
import { validateContextSnapshot } from '../dist/snapshot-validate.js';

// What a browser is allowed to do. A header of its own besides `Range` would be refused.
const file = `${AUSTRIA_TERRAIN_DATASET.endpoint.urls[0]}ALS_DTM_CRS3035RES50000mN2800000E4750000.tif`;
const preflight = await fetch(file, { method: 'OPTIONS', headers: { Origin: 'https://example.org', 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'range' }, signal: AbortSignal.timeout(20_000) });
const cors = name => preflight.headers.get(`access-control-${name}`) ?? '';
if (cors('allow-origin') !== '*' || !/range/i.test(cors('allow-headers')) || !['content-range', 'content-length', 'etag'].every(name => cors('expose-headers').toLowerCase().includes(name))) {
  throw new Error('The BEV no longer lets a browser read ranges of its files');
}
const grid = await fetch(HEIGHT_GRID_URL, { method: 'HEAD', headers: { Origin: 'https://example.org' }, signal: AbortSignal.timeout(20_000) });
if (!grid.ok || grid.headers.get('access-control-allow-origin') !== '*') throw new Error('The BEV no longer lets a browser read its height grid');
console.log(JSON.stringify({ date: new Date(), release: AUSTRIA_TERRAIN_DATASET.release }));

// Centres in EPSG:3035. The box is the radius around a 100 m cell, as the panel asks for it.
for (const [name, e, n, radius] of [
  ['Vienna, Stephansplatz, 100 m', 4794226, 2808768, 100],
  ['Vienna, Stephansplatz, 500 m', 4794226, 2808768, 500],
  ['Vienna, between two files, 200 m', 4800000, 2811400, 200],
  ['Kittsee at the border, 500 m', 4848407, 2801609, 500],
]) {
  const reach = radius + 60;
  const start = performance.now();
  const snapshot = await loadAustriaTerrain({ bounds: [e - reach, n - reach, e + reach, n + reach] });
  const elapsedMs = Math.round(performance.now() - start);
  validateContextSnapshot(snapshot);
  const [layer] = snapshot.layers;
  console.log(JSON.stringify({ name, elapsedMs, at: [e, n], originHeight: snapshot.originHeight.terrainHeight, coverage: layer.coverage.status,
    issues: layer.issues.map(issue => issue.message), files: snapshot.sources[0].provenance.files.length, ...layer.provenance }));
}

// What PROJ 9.3 takes from an EVRF2000 height, EPSG:3035+9274 to EPSG:3035+5778. Both signs.
for (const [name, e, n, shift] of [['Vienna', 4794281, 2808739, -0.47115], ['Kaunergrat', 4379750, 2633032, 0.19821]]) {
  const bounds = [e - 10, n - 10, e + 10, n + 10];
  const [published, trieste] = await Promise.all(['EPSG:9274', 'EPSG:5778'].map(async heights => (await loadAustriaTerrain({ bounds, heights })).originHeight.terrainHeight));
  if (!(Math.abs(published - trieste - shift) < 0.001)) throw new Error(`${name}: ${published} m became ${trieste} m`);
  console.log(JSON.stringify({ name, evrf2000: published, trieste }));
}
