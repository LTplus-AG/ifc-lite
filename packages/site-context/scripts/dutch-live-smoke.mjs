/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */


import assert from 'node:assert/strict';
import { arch, cpus, platform, release } from 'node:os';
import { createDutchAhnRelay } from '../../../server/sources/dutch-ahn-relay.ts';
import { readBgtContext, readDutchTerrain } from '../src/index.ts';

const upstream = globalThis.fetch;
const relay = createDutchAhnRelay(upstream);
globalThis.fetch = (input, init) => typeof input === 'string' && input.startsWith('/api/context/dutch-ahn?')
  ? relay(new Request(new URL(input, 'http://localhost'), init))
  : upstream(input, init);

const sites = [
  { name: 'Amsterdam small canal', terrain: [120670, 487170, 120730, 487230], bgt: [120670, 487170, 120730, 487230] },
  { name: 'Utrecht medium centre', terrain: [136600, 455700, 136800, 455900], bgt: [136600, 455700, 136800, 455900] },
  { name: 'Rotterdam dense centre', terrain: [92400, 437100, 92650, 437350], bgt: [92100, 436800, 93000, 437700] },
  { name: 'Four sheets east of Amsterdam', terrain: [124900, 487400, 125100, 487600] },
];

console.log(JSON.stringify({ node: process.version, platform: platform(), release: release(), arch: arch(),
  cpu: cpus()[0]?.model, date: new Date().toISOString(), transport: 'Node Fetch, in-process Edge handler with live upstream HTTPS' }));
for (const site of sites) {
  for (const phase of ['cold', 'warm']) {
    const start = performance.now();
    const terrain = await readDutchTerrain({ bounds: site.terrain });
    const { grid, sources, gaps, transport } = terrain;
    console.log(JSON.stringify({ site: site.name, layer: 'AHN', phase, ms: Math.round(performance.now() - start),
      sheets: sources.map(source => source.id), dimensions: grid && [grid.width, grid.height], valid: grid?.validSamples, gaps, transport }));
    assert(grid, `${site.name}: ${JSON.stringify(gaps)}`);
    assert.equal(transport.cacheHit, phase === 'warm');
    if (site.bgt) {
      const bgtStart = performance.now();
      const result = await readBgtContext({ bounds: site.bgt });
      console.log(JSON.stringify({ site: site.name, layer: 'BGT', phase, ms: Math.round(performance.now() - bgtStart),
        features: result.features.length, excluded: result.excluded, pages: result.source.pages.length,
        gaps: result.gaps, ...result.transport }));
      assert(result.features.length > 0);
    }
  }
}

const started = performance.now();
const controller = new AbortController();
const stop = setTimeout(() => controller.abort(), 10);
try {
  const [terrain, bgt] = await Promise.all([
    readDutchTerrain({ bounds: sites[0].terrain, signal: controller.signal }),
    readBgtContext({ bounds: sites[2].bgt, signal: controller.signal }),
  ]);
  assert.equal(terrain.grid, null);
  assert(terrain.gaps.some(gap => gap.code === 'cancelled'));
  assert(bgt.gaps.length > 0);
  console.log(JSON.stringify({ cancelledAfterMs: 10, settledMs: Math.round(performance.now() - started),
    ahn: terrain.transport, bgt: bgt.transport }));
} finally { clearTimeout(stop); }
