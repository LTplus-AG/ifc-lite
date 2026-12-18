/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createHash } from 'node:crypto';
import { availableParallelism, arch, platform, release } from 'node:os';
import { isMainThread, parentPort, Worker } from 'node:worker_threads';
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

if (isMainThread) {
  console.log(JSON.stringify({ node: process.version, platform: platform(), release: release(), arch: arch(), logicalCpus: availableParallelism() }));
  const worker = new Worker(new URL(import.meta.url));
  const run = request => new Promise((accept, reject) => {
    const onError = error => { worker.off('message', onMessage); reject(error); };
    const onMessage = value => { worker.off('error', onError); accept(value); };
    worker.once('error', onError);
    worker.once('message', onMessage);
    worker.postMessage(request);
  });
  try {
    for (const [site, bounds] of [
      ['Rathausbrücke / Nikolaiviertel', [391700, 5819660, 391860, 5819790]],
      ['Mühlendamm Spree crossing', [391790, 5819255, 392150, 5819615]],
      ['Dense Mitte courtyard blocks', [390830, 5819390, 391830, 5820390]],
    ]) {
      for (const warm of [false, true]) {
        for (const layer of ['buildings', 'terrain']) console.log(JSON.stringify(await run({ site, bounds, warm, layer })));
      }
    }
    console.log(JSON.stringify(await run({ site: 'Rathausbrücke cancellation', bounds: [391700, 5819660, 391860, 5819790], layer: 'buildings', cancel: true })));
    console.log(JSON.stringify(await run({ site: 'Rathausbrücke archive fallback', bounds: [391700, 5819660, 391860, 5819790], layer: 'terrain', archive: true })));
  } finally {
    await worker.terminate();
  }
} else {
  const { berlinLod2Snapshot, contextSnapshotFromCityModel, decodeContextSnapshotGlb, encodeContextSnapshotGlb, fetchBerlinDgm1, fetchBerlinLod2 } = await import('../dist/index.js');
  let parser;
  if (process.env.BERLIN_WASM_JS && process.env.BERLIN_WASM_BINARY) {
    const wasm = await import(pathToFileURL(resolve(process.env.BERLIN_WASM_JS)));
    await wasm.default({ module_or_path: await readFile(process.env.BERLIN_WASM_BINARY) });
    parser = new wasm.IfcAPI();
  }
  const geometryUse = process.env.BERLIN_SMOKE_GEOMETRY === 'display-only' ? 'display-only' : 'strict';
  if (geometryUse === 'display-only' && typeof parser?.parseCityGmlDisplayBytes !== 'function') {
    throw new Error('Berlin display smoke requires WASM with parseCityGmlDisplayBytes');
  }
  const cache = new Map();
  let smallBuildings;
  parentPort.on('message', async ({ site, bounds, warm, layer, cancel, archive }) => {
    if (warm === false && layer === 'buildings') cache.clear();
    const controller = new AbortController();
    let transferred = 0;
    let peakRss = process.memoryUsage.rss();
    const started = performance.now();
    let abortAfterCatalogue;
    const fetch = async (input, init) => {
      const url = String(input);
      if (cancel && url.endsWith('.zip') && abortAfterCatalogue === undefined) {
        abortAfterCatalogue = setTimeout(() => controller.abort(new Error('smoke cancellation')), 75);
      }
      if (archive && url.includes('GetCoverage')) return new Response(null, { status: 503 });
      const cached = warm ? cache.get(url) : undefined;
      const response = await globalThis.fetch(url, {
        ...init, headers: { Origin: 'https://ifclite.dev', ...(cached ? { 'If-Modified-Since': cached.modified } : {}) },
      });
      if (response.headers.get('access-control-allow-origin') !== '*') throw new Error('Expected public browser CORS');
      if (response.status === 304 && cached) return new Response(cached.body);
      if (!response.ok) return response;
      // The smoke harness retains raw immutable copies only to reproduce conditional HTTP revalidation in Node.
      const chunks = [];
      const modified = response.headers.get('last-modified');
      const stream = response.body.pipeThrough(new TransformStream({
        transform(chunk, output) {
          transferred += chunk.length;
          peakRss = Math.max(peakRss, process.memoryUsage.rss());
          if (modified && init.cache === 'no-cache') chunks.push(chunk);
          output.enqueue(chunk);
        },
        flush() {
          if (chunks.length) cache.set(url, { modified, body: Buffer.concat(chunks) });
        },
      }));
      return new Response(stream);
    };
    const observePeak = setInterval(() => { peakRss = Math.max(peakRss, process.memoryUsage.rss()); }, 20);
    try {
      const options = { bounds, fetch, signal: controller.signal };
      const result = layer === 'buildings' ? await fetchBerlinLod2(options) : await fetchBerlinDgm1(options);
      const payloads = result.pages ?? (result.bytes ? [result.bytes] : []);
      const digest = createHash('sha256');
      let interiors = 0;
      for (const payload of payloads) {
        digest.update(payload);
        if (layer === 'buildings') interiors += [...new TextDecoder().decode(payload).matchAll(/<gml:interior>/g)].length;
      }
      const preparationMs = Math.round(performance.now() - started);
      let snapshot;
      if (parser) {
        if (layer === 'buildings') {
          snapshot = await berlinLod2Snapshot(result, bytes => JSON.parse(geometryUse === 'display-only'
            ? parser.parseCityGmlDisplayBytes(bytes, 'berlin-lod2', '2')
            : parser.parseCityGmlBytes(bytes, '2')), { geometryUse, signal: controller.signal });
        }
        else if (result.bytes) snapshot = await contextSnapshotFromCityModel(JSON.parse(parser.buildHeightGridBytes(result.bytes)), result.source);
      }
      if (snapshot && layer === 'terrain') {
        snapshot.layers[0].coverage = result.coverage;
        snapshot.layers[0].complete &&= result.coverage.status === 'complete';
      }
      if (snapshot && warm === false && site.startsWith('Rathausbrücke') && process.env.BERLIN_SMOKE_GLB) {
        if (layer === 'buildings') smallBuildings = snapshot;
        else if (smallBuildings) {
          const merged = {
            ...smallBuildings,
            frame: { ...smallBuildings.frame, origin: [391846.5, 5819714.5, 35.30] },
            sources: [...smallBuildings.sources, ...snapshot.sources],
            layers: [...smallBuildings.layers, ...snapshot.layers],
          };
          const glb = await encodeContextSnapshotGlb(merged);
          const roundTrip = await decodeContextSnapshotGlb(glb);
          if (roundTrip.layers.length !== 2) throw new Error('Berlin GLB round trip lost a layer');
          await writeFile(process.env.BERLIN_SMOKE_GLB, glb);
        }
      }
      const features = snapshot?.layers.flatMap(layer => layer.features) ?? [];
      const triangles = features.reduce((sum, f) => sum + (f.mesh?.indices.length ?? 0) / 3, 0);
      const roofTriangles = features.reduce((sum, feature) => sum
        + (feature.mesh?.parts?.filter(part => part.name === 'roof').reduce((total, part) => total + part.indexCount / 3, 0) ?? 0), 0);
      parentPort.postMessage({ site, bounds, layer, warm, geometryUse: layer === 'buildings' ? geometryUse : undefined, transferred, preparationMs, totalMs: Math.round(performance.now() - started),
        peakRssMiB: Math.round(Math.max(peakRss, process.memoryUsage.rss()) / (1024 * 1024)), usage: result.usage,
        coverage: snapshot?.layers[0]?.coverage ?? result.coverage, payloadBytes: payloads.reduce((total, page) => total + page.length, 0), sha256: digest.digest('hex'), interiors, source: result.source.provenance, decoded: !!snapshot, features: features.length, triangles, roofTriangles, decoderDiagnostics: snapshot?.layers[0].provenance?.decoderDiagnostics });
    } catch (error) {
      parentPort.postMessage({ site, layer, transferred, elapsedMs: Math.round(performance.now() - started), error: String(error) });
    } finally {
      clearInterval(observePeak);
      clearTimeout(abortAfterCatalogue);
    }
  });
}
