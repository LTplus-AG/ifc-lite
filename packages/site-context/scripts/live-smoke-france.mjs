/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { fetchFranceContext } from '../dist/providers/france.js';
import { validateContextSnapshot } from '../dist/snapshot-validate.js';

const sites = [
  ['Paris Marais, 260 m', [653080, 6861880, 653340, 6862140]],
  ['Vincennes, 800 m', [658283, 6860520, 659083, 6861320]],
  ['Paris dense, 2 km', [652210, 6861010, 654210, 6863010]],
  ['Toulouse Capitole, 740 m', [574000, 6279280, 574700, 6280020]],
];
console.log(JSON.stringify({ date: new Date(), node: process.version, platform: process.platform, arch: process.arch }));
for (const [name, bounds] of sites) {
  const passes = [{ pass: 'cold', window: bounds }, { pass: 'warm', window: bounds }];
  if (name === 'Paris dense, 2 km') passes.push({ pass: 'pan 10 m east/north', window: bounds.map(n => n + 10) });
  for (const { pass, window } of passes) {
    const start = performance.now();
    const snapshot = await fetchFranceContext({ bounds: window });
    const elapsedMs = Math.round(performance.now() - start);
    validateContextSnapshot(snapshot);
    console.log(JSON.stringify({ name, pass, elapsedMs, layers: snapshot.layers.map(layer => ({
      kind: layer.kind, features: layer.features.length, meshes: layer.features.filter(f => f.mesh).length,
      triangles: layer.features.reduce((n, f) => n + ((f.mesh?.indices.length ?? 0) / 3), 0),
      coverage: layer.coverage.status, issues: layer.issues, ...layer.provenance,
    })) }));
  }
}
const abort = new AbortController();
const start = performance.now();
const timer = setTimeout(() => abort.abort(), 25);
try {
  await fetchFranceContext({ bounds: sites[2][1], signal: abort.signal, cache: 'bypass' });
  throw new Error('Cancellation was not observed');
} catch (err) {
  if (err?.name !== 'AbortError') throw err;
  console.log(JSON.stringify({ cancellationMs: Math.round(performance.now() - start), requestedAfterMs: 25 }));
} finally {
  clearTimeout(timer);
}
