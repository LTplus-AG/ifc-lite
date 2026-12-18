/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { loadEnglandTerrain } from '../dist/providers/england-terrain.js';

const [file, ...edges] = process.argv.slice(2);
if (!file || edges.length !== 4 || edges.some(edge => !Number.isInteger(Number(edge)))) {
  throw new Error('Usage: node packages/site-context/scripts/replay-england-terrain.mjs <uncompressed-dtm-crop.tif> <west> <south> <east> <north>');
}
const [west, south, east, north] = edges.map(Number);
const bounds = [west + 0.5, south + 0.5, east - 0.5, north - 0.5];

let replayBytes;
for (const mode of ['disk-and-cold-decode', 'memory-and-warm-decode', 'memory-and-warm-decode']) {
  const before = performance.now();
  const result = await loadEnglandTerrain({ bounds, fetch: async () => {
    replayBytes ??= await readFile(file);
    return new Response(replayBytes, { headers: { 'Content-Type': 'image/tiff' } });
  } });
  const durationMs = performance.now() - before;
  if (result.kind !== 'grid') throw new Error(JSON.stringify(result));
  const { width, height, missingSamples, elevations, nodata } = result.grid;
  const digest = createHash('sha256')
    .update(new Uint8Array(elevations.buffer, elevations.byteOffset, elevations.byteLength))
    .update(nodata)
    .digest('hex');
  console.log(JSON.stringify({
    mode, file, width, height, missingSamples, digest,
    replayBytes: result.transport.bytes, networkBytes: 0, decodedBytes: result.decodedBytes,
    durationMs: Math.round(durationMs * 10) / 10, processPeakRssKiB: process.resourceUsage().maxRSS,
  }));
}
