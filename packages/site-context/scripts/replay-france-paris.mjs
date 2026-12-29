/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFile, writeFile } from 'node:fs/promises';
import { fetchFranceContext } from '../dist/providers/france.js';
import { encodeContextSnapshotGlb } from '../dist/snapshot-glb.js';

const output = process.argv[2];
if (!output) throw new Error('Usage: node packages/site-context/scripts/replay-france-paris.mjs <output.glb>');
const bounds = [653080, 6861880, 653340, 6862140];
const fixtures = new URL('../test/fixtures/france-paris/', import.meta.url);
const snapshot = await fetchFranceContext({ bounds, fetch: async (input) => {
  const url = new URL(String(input));
  if (url.pathname === '/wfs/ows' && url.searchParams.get('BBOX') === `${bounds.join(',')},EPSG:2154`
    && !url.searchParams.has('STARTINDEX')) {
    return new Response(await readFile(new URL('buildings.json', fixtures)), { headers: { 'Content-Type': 'application/json' } });
  }
  if (url.pathname === '/wms-r/wms' && url.searchParams.get('BBOX') === '653079,6861879,653341,6862141'
    && url.searchParams.get('WIDTH') === '131' && url.searchParams.get('HEIGHT') === '131') {
    return new Response(await readFile(new URL('terrain.bil', fixtures)), { headers: { 'Content-Type': 'image/x-bil;bits=32' } });
  }
  throw new Error(`France replay has no capture for ${url}`);
} });
if (!snapshot.layers.every(layer => layer.features.some(feature => feature.mesh))) throw new Error('Incomplete Paris replay');
for (const source of snapshot.sources) {
  source.provenance.retrievedOn = source.datasetId === 'rge-alti' ? '2026-12-16T09:42:41Z' : '2026-12-16T09:42:31Z';
}
const bytes = await encodeContextSnapshotGlb(snapshot);
await writeFile(output, bytes);
console.log(JSON.stringify({ output, bytes: bytes.length, frame: snapshot.frame,
  layers: snapshot.layers.map(layer => ({ kind: layer.kind,
    features: layer.features.length, meshed: layer.features.filter(feature => feature.mesh).length,
    coverage: layer.coverage.status, issues: layer.issues })) }, null, 2));
