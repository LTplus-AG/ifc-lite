/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { readFile } from 'node:fs/promises';
import { encodeContextSnapshotGlb, prepareElevationSnapshot, SiteContextFormatError } from '@ifc-lite/site-context';
import { readBoundedContextFile } from './site-context-file.js';
import { writeFrozenContextPackage } from './site-context-frozen.js';
import { printJson } from '../output.js';

/** An explicit finite source request, never the incidental contents of a camera cache. */
export async function materializeElevation(input: string, directory: string, endpoint: string | undefined, json: boolean): Promise<void> {
  const bytes = await readBoundedContextFile(input, 1024 * 1024, '--materialize-elevation');
  const value: unknown = JSON.parse(bytes.toString('utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new SiteContextFormatError('Expected finite elevation request object');
  const request = value as Record<string, unknown>;
  if (request.version !== 1 || request.provider !== 'copernicus-pilot' || !Array.isArray(request.bounds)
    || request.bounds.length !== 4 || !request.bounds.every(n => typeof n === 'number' && Number.isFinite(n))
    || Object.keys(request).some(k => !['version', 'provider', 'bounds', 'imageIndex'].includes(k))) {
    throw new SiteContextFormatError('Elevation request requires version 1, provider copernicus-pilot and four bounds; only imageIndex is optional');
  }
  const imageIndex = request.imageIndex ?? 3;
  if (typeof imageIndex !== 'number' || !Number.isSafeInteger(imageIndex) || imageIndex < 0 || imageIndex > 8) throw new SiteContextFormatError('Invalid elevation imageIndex');
  const bounds: [number, number, number, number] = [request.bounds[0], request.bounds[1], request.bounds[2], request.bounds[3]];
  const wasm = await import('@ifc-lite/wasm');
  wasm.initSync({ module: await readFile(new URL('./ifc-lite_bg.wasm', import.meta.resolve('@ifc-lite/wasm'))) });
  await wasm.initExtras();
  const snapshot = await prepareElevationSnapshot({ query: { bounds, imageIndex, haloPixels: 1,
    ...(endpoint ? { catalog: 'service' as const, transport: { kind: 'service' as const, endpoint } } : {}) },
    decoderVersion: wasm.version(), buildHeightGrid(encoded) {
      const api = new wasm.IfcAPI();
      try { return JSON.parse(api.buildHeightGridBytes(encoded)); }
      finally { api.free(); }
    }, buildHeightGridSeam(encoded) {
      const api = new wasm.IfcAPI();
      try {
        const raw = typeof api.buildHeightGridSeamBytes === 'function' ? api.buildHeightGridSeamBytes(encoded) : undefined;
        return raw ? JSON.parse(raw) : null;
      } finally { api.free(); }
    } });
  snapshot.layers[0].provenance = { ...snapshot.layers[0].provenance,
    materializationRequest: { bounds, imageIndex, haloPixels: 1, selection: 'explicit-finite-request',
      rawTransformationReproducible: false } };
  const glb = await encodeContextSnapshotGlb(snapshot);
  const manifest = await writeFrozenContextPackage(glb, directory);
  const report = { directory, contentId: manifest.contentId, frame: manifest.frame,
    coverage: manifest.layers.map(layer => ({ kind: layer.kind, coverage: layer.coverage, complete: layer.complete })),
    sources: manifest.sources.length, bytes: glb.byteLength, rawTransformationReproducible: false };
  if (json) printJson(report);
  else process.stdout.write(`Materialized finite elevation snapshot into ${directory}\n`);
}
