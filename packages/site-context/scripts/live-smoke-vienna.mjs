/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Opt-in smoke against Stadt Wien and the locally built browser WASM decoder.
// Run from the repository root after building site-context and WASM.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { cpus, release } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createViennaSameOriginFetch, decodeContextSnapshotGlb, encodeContextSnapshotGlb, fetchViennaBuildings, fetchViennaTerrain } from '../dist/index.js';

const wasmModule = process.env.VIENNA_SMOKE_WASM_DIR
  ? pathToFileURL(join(resolve(process.env.VIENNA_SMOKE_WASM_DIR), 'ifc-lite.js'))
  : new URL('../../wasm/pkg/ifc-lite.js', import.meta.url);
const { default: init, IfcAPI } = await import(wasmModule.href);
await init({ module_or_path: await readFile(new URL('ifc-lite_bg.wasm', wasmModule)) });
const output = process.env.VIENNA_SMOKE_OUTPUT_DIR;
if (output) await mkdir(output, { recursive: true });
const api = new IfcAPI();
const relay = process.env.VIENNA_SMOKE_RELAY_ORIGIN;
const transport = relay ? createViennaSameOriginFetch(relay) : globalThis.fetch;
const display = process.env.VIENNA_SMOKE_DISPLAY === '1';
if (display && typeof api.parseCityGmlDisplayBytes !== 'function') throw new Error('Vienna display smoke requires shared display WASM');
const allSites = [
  ['Kahlenberg', [285, 348470, 385, 348570]],
  ['Reichsbrücke', [6090, 343200, 6600, 343710]],
  ['Innere Stadt', [2540, 340620, 3540, 341620]],
];
const sites = process.env.VIENNA_SMOKE_SITE ? allSites.filter(([site]) => site === process.env.VIENNA_SMOKE_SITE) : allSites;
if (!sites.length) throw new Error('Unknown Vienna smoke site');
console.log(JSON.stringify({ transport: relay ? 'relay' : 'direct', display, node: process.version, platform: process.platform, arch: process.arch, release: release(), cpu: cpus()[0].model }));

let decodeMs = 0;
function decode(fn) {
  const start = performance.now();
  try {
    return JSON.parse(fn());
  } finally {
    decodeMs += performance.now() - start;
  }
}

const layers = [
  ['buildings', fetchViennaBuildings, { parseCityGml: (bytes, lod) => decode(() => display ? api.parseCityGmlDisplayBytes(bytes, 'vienna-lod21', lod) : api.parseCityGmlBytes(bytes, lod)) }],
  ['terrain', fetchViennaTerrain, { buildHeightGrid: bytes => decode(() => api.buildHeightGridBytes(bytes)) }],
];
for (const [site, bounds] of sites) {
  const snapshots = [];
  for (const [layer, load, decoder] of layers) {
    for (const run of ['cold', 'warm']) {
      decodeMs = 0;
      const start = performance.now();
      const result = await load({ bounds, fetch: transport, ...decoder });
      if (run === 'cold' && result.snapshot) snapshots.push(result.snapshot);
      const features = result.snapshot?.layers[0]?.features ?? [];
      console.log(JSON.stringify({
        site, bounds, layer, run, elapsedMs: Math.round(performance.now() - start), decodeMs: Math.round(decodeMs),
        peakRssKiB: process.resourceUsage().maxRSS, ...result.transport, coverage: result.coverage,
        features: features.length, triangles: features.reduce((sum, feature) => sum + (feature.mesh?.indices.length ?? 0) / 3, 0),
      }));
    }
  }
  if (output && snapshots.length) {
    const snapshot = {
      ...snapshots[0],
      sources: snapshots.flatMap(value => value.sources),
      layers: snapshots.flatMap(value => value.layers),
    };
    const glb = await encodeContextSnapshotGlb(snapshot);
    const decoded = await decodeContextSnapshotGlb(glb);
    if (decoded.layers.length !== snapshot.layers.length) throw new Error('Vienna loss of layers on GLB round trip');
    const path = join(output, `vienna-${site.toLowerCase().replace('ü', 'u').replace(' ', '-')}.glb`);
    await writeFile(path, glb);
    console.log(JSON.stringify({ path, bytes: glb.byteLength, frame: decoded.frame, layers: decoded.layers.map(layer => layer.kind) }));
  }
}

const controller = new AbortController();
const start = performance.now();
let requests = 0;
const timeout = setTimeout(() => controller.abort(new DOMException('Vienna smoke cancellation', 'AbortError')), 150);
try {
  await fetchViennaBuildings({
    bounds: sites.at(-1)[1], signal: controller.signal, ...layers[0][2],
    fetch: (url, init) => { requests++; return transport(url, init); },
  });
  throw new Error('Live cancellation returned normally');
} catch (error) {
  if (error !== controller.signal.reason) throw error;
  console.log(JSON.stringify({ cancellationMs: Math.round(performance.now() - start), requests }));
} finally {
  clearTimeout(timeout);
  api.free();
}
