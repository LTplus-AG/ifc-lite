/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */


import assert from 'node:assert/strict';
import { arch, cpus, platform, release } from 'node:os';
import { readOsmStreetscape } from '../dist/index.js';

const areas = [
  ['Amsterdam', 4.892, 52.370], ['Paris', 2.347, 48.852], ['London', -0.096, 51.507],
  ['Berlin', 13.408, 52.517], ['Vienna', 16.375, 48.212], ['Helsinki', 24.952, 60.167],
];
const upstream = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const response = await upstream(url, { ...init, headers: { Origin: 'https://ifclite.dev' } });
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
  return response;
};
const round = start => Math.round(performance.now() - start);
try {
  console.log(JSON.stringify({ node: process.version, platform: platform(), release: release(),
    arch: arch(), cpu: cpus()[0]?.model, utc: new Date().toISOString() }));
  for (const [city, longitude, latitude] of areas) {
    const bounds = [longitude - 0.002, latitude - 0.0014, longitude + 0.002, latitude + 0.0014];
    for (const phase of ['cold', 'warm']) {
      const start = performance.now();
      const result = await readOsmStreetscape({ bounds });
      assert(result.features.some(feature => feature.kind === 'road'), JSON.stringify(result.gaps));
      assert(!result.gaps.some(gap => gap.code === 'source-unavailable'), JSON.stringify(result.gaps));
      assert(result.features.every(feature => feature.elevation === null && feature.castsShadow === false));
      assert.equal(result.transport.cacheHits > 0, phase === 'warm');
      console.log(JSON.stringify({ city, phase, ms: round(start), bounds, release: result.source.release,
        coverage: result.coverage, gaps: result.gaps, transport: result.transport }));
    }
  }
  const signal = new AbortController();
  const cancel = setTimeout(() => signal.abort(), 10);
  const start = performance.now();
  try {
    const result = await readOsmStreetscape({ bounds: [17.001, 48.000, 17.005, 48.002], signal: signal.signal });
    assert(result.gaps.some(gap => gap.code === 'cancelled'), JSON.stringify(result.gaps));
    console.log(JSON.stringify({ cancellationMs: round(start), transport: result.transport }));
  } finally { clearTimeout(cancel); }
} finally { globalThis.fetch = upstream; }
