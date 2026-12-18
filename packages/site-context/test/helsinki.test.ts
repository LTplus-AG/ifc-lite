/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, it, vi } from 'vitest';
import * as siteContext from '../src/index.js';

const { HELSINKI_CONTEXT_CATALOG, planContext, WORLDWIDE_CONTEXT_CATALOG } = siteContext;
// The revert oracle can load the existing package entry point on either revision.
const loadHelsinkiTerrain: typeof siteContext.loadHelsinkiTerrain = (...args) => {
  expect(siteContext.loadHelsinkiTerrain).toBeTypeOf('function');
  return siteContext.loadHelsinkiTerrain(...args);
};
const loadHelsinkiBuildings: typeof siteContext.loadHelsinkiBuildings = (...args) => {
  expect(siteContext.loadHelsinkiBuildings).toBeTypeOf('function');
  return siteContext.loadHelsinkiBuildings(...args);
};

const island = [25499165, 6670226, 25499168, 6670229] as const;
const crop = readFileSync(new URL('./fixtures/helsinki-suomenlinna.tif', import.meta.url));
const rasterResponse = () => new Response(Uint8Array.from(crop), { headers: { 'Content-Type': 'image/tiff' } });

it('places the real Suomenlinna WCS crop on east/north pixel centres in N2000', async () => {
  const fetchCrop = vi.fn<typeof fetch>(async () => rasterResponse());
  const result = await loadHelsinkiTerrain(island, undefined, fetchCrop);
  expect(result.kind).toBe('grid');
  if (result.kind !== 'grid') throw new Error(result.code);
  expect(result.frame).toMatchObject({ crs: 'EPSG:3879', verticalCrs: 'EPSG:3900', axes: ['east', 'north', 'up'] });
  expect(result.origin).toEqual([25499164.5, 6670229.5]);
  expect(result.spacing).toEqual([1, -1]);
  expect(result.receivedBounds).toEqual([25499164.5, 6670225.5, 25499168.5, 6670229.5]);
  expect(result.elevations).toHaveLength(25);
  expect(result.nodata.every(value => value === 0)).toBe(true);
  expect(result.complete).toBe(true);
  expect(fetchCrop).toHaveBeenCalledTimes(1);
  const [url, init] = fetchCrop.mock.calls[0];
  expect(String(url)).toContain('bbox=25499164%2C6670225%2C25499169%2C6670230');
  expect(init).toMatchObject({ cache: 'no-store', redirect: 'error', credentials: 'omit' });
});

it('rejects a valid WCS raster at the wrong location and refuses non-raster responses', async () => {
  const response = async () => rasterResponse();
  expect(await loadHelsinkiTerrain([25499166, 6670226, 25499169, 6670229], undefined, response))
    .toMatchObject({ kind: 'gap', code: 'unsupported-raster' });
  expect(await loadHelsinkiTerrain(island, undefined, async () => new Response('<ExceptionReport/>')))
    .toMatchObject({ kind: 'gap', code: 'source-unavailable' });
});

it('keeps the discovery fallback when the Helsinki tile capability is absent', () => {
  expect(HELSINKI_CONTEXT_CATALOG).toBeDefined();
  const plan = planContext({
    bounds: [24.984, 60.144, 24.986, 60.146], layers: ['buildings', 'terrain'],
    availableAdapters: ['helsinki-v1', ...WORLDWIDE_CONTEXT_CATALOG.datasets.map(dataset => dataset.adapterId)],
    availableCapabilities: ['elevation-relay', 'footprint-service'],
    preferredDatasetIds: ['helsinki/elevation-model'],
  }, WORLDWIDE_CONTEXT_CATALOG);
  expect(plan.layers.find(layer => layer.kind === 'terrain')?.patches[0].choices[0].datasetId).toBe('elevation-model');
  const buildings = plan.layers.find(layer => layer.kind === 'buildings')?.patches.flatMap(patch => patch.choices);
  expect(buildings?.length).toBeGreaterThan(0);
  expect(buildings?.every(choice => choice.providerId !== 'helsinki')).toBe(true);
});

it('rejects out-of-coverage and over-budget work before fetching', async () => {
  const neverFetch = vi.fn<typeof fetch>();
  expect(await loadHelsinkiTerrain([0, 0, 100, 100], undefined, neverFetch)).toMatchObject({ code: 'outside-source' });
  expect(await loadHelsinkiTerrain([25499100, 6670200, 25500101, 6670300], undefined, neverFetch)).toMatchObject({ code: 'budget-exceeded' });
  expect(neverFetch).not.toHaveBeenCalled();
});

it('cancels the in-flight transfer and bounds an unannounced response size', async () => {
  const abort = new AbortController();
  const fetchUntilAbort: typeof fetch = async (_url, init) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
  });
  const read = loadHelsinkiTerrain(island, abort.signal, fetchUntilAbort);
  abort.abort();
  expect(await read).toMatchObject({ code: 'cancelled' });

  const cancel = vi.fn();
  const response = () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(8 * 1024 * 1024 + 1)); }, cancel,
  }), { headers: { 'Content-Type': 'image/tiff' } });
  expect(await loadHelsinkiTerrain(island, undefined, async () => response())).toMatchObject({ code: 'budget-exceeded' });
  expect(cancel).toHaveBeenCalledOnce();
});

it('keeps missing samples in a partial grid and reports a fully missing crop as a gap', async () => {
  const withMissingSamples = (full: boolean) => {
    const bytes = Uint8Array.from(crop);
    const view = new DataView(bytes.buffer);
    // This crop stores one 16 × 16 big-endian float tile at TIFF offset 405.
    for (let row = 0; row < (full ? 5 : 1); row++) {
      for (let col = 0; col < 5; col++) view.setFloat32(405 + 4 * (row * 16 + col), -32767);
    }
    return new Response(bytes, { headers: { 'Content-Type': 'image/tiff' } });
  };
  const partial = await loadHelsinkiTerrain(island, undefined, async () => withMissingSamples(false));
  expect(partial).toMatchObject({ kind: 'grid', complete: false, reasons: ['WCS returned missing terrain samples.'] });
  if (partial.kind !== 'grid') throw new Error(partial.code);
  expect(partial.nodata.slice(0, 6)).toEqual(new Uint8Array([1, 1, 1, 1, 1, 0]));
  expect(await loadHelsinkiTerrain(island, undefined, async () => withMissingSamples(true)))
    .toMatchObject({ kind: 'gap', code: 'no-data' });
});

it('places a real LoD2 building and reports a missing tile without claiming coverage', async () => {
  const fixture = new URL('./fixtures/helsinki-suomenlinna-tiles.json.gz', import.meta.url);
  const tiles: Record<string, string> = JSON.parse(gunzipSync(readFileSync(fixture)).toString('utf8'));
  const bounds = [25499138, 6670266, 25499140, 6670268] as const;
  const recordedFetch = (omitMesh: boolean): typeof fetch => async url => {
    const path = new URL(String(url)).pathname.split('/16fc3fd5-df6d-4f48-bfd5-9aeee430a02f/')[1];
    return tiles[path] && !(omitMesh && path.endsWith('.glb'))
      ? new Response(Uint8Array.from(Buffer.from(tiles[path], 'base64'))) : new Response(null, { status: 404 });
  };
  const result = await loadHelsinkiBuildings(bounds, undefined, recordedFetch(false));
  expect(result).toMatchObject({ kind: 'buildings', complete: true, frame: { verticalCrs: null }, heightInterpretation: 'unqualified-ecef-height-slot' });
  if (result.kind !== 'buildings') throw new Error(result.code);
  expect(result.features).toHaveLength(1);
  const [{ id, positions, indices }] = result.features;
  expect(id).toBe('BID_e82f776b-caaf-45a0-9773-2f50619eced1');
  expect(indices.length).toBeGreaterThan(0);
  let lowest = 2;
  for (let index = 5; index < positions.length; index += 3) {
    if (positions[index] < positions[lowest]) lowest = index;
  }
  expect(positions[lowest - 2]).toBeCloseTo(25499139.04, 1);
  expect(positions[lowest - 1]).toBeCloseTo(6670267.30, 1);
  expect(positions[lowest]).toBeCloseTo(1.04, 1);

  expect(await loadHelsinkiBuildings(bounds, undefined, recordedFetch(true))).toMatchObject({
    kind: 'buildings', complete: false, features: [], reasons: [expect.stringContaining('404')],
  });
});


const footprintBounds = [25499117, 6670178, 25499217, 6670278] as const;
function recordedMunicipalFetch(matched?: number): typeof fetch {
  return async url => {
    const request = new URL(String(url));
    if (request.pathname.endsWith('/wcs')) {
      const bytes = gunzipSync(readFileSync(new URL('./fixtures/helsinki-suomenlinna-massing.tif.gz', import.meta.url)));
      return new Response(Uint8Array.from(bytes), { headers: { 'Content-Type': 'image/tiff' } });
    }
    const bytes = gunzipSync(readFileSync(new URL('./fixtures/helsinki-suomenlinna-footprints.json.gz', import.meta.url)));
    const collection = JSON.parse(bytes.toString('utf8'));
    if (matched !== undefined) collection.numberMatched = matched;
    return Response.json(collection);
  };
}

it('retains native register footprint IDs and reports clipped WFS results as partial', async () => {
  expect(siteContext.loadHelsinkiVectors).toBeTypeOf('function');
  const result = await siteContext.loadHelsinkiVectors('buildings', footprintBounds, undefined, recordedMunicipalFetch(401));
  expect(result).toMatchObject({ kind: 'vectors', horizontalCrs: 'EPSG:3879', verticalCrs: null, complete: false });
  if (result.kind !== 'vectors') throw new Error(result.code);
  expect(result.features).toHaveLength(7);
  expect(new Set(result.features.map(feature => feature.id)).size).toBe(7);
  expect(result.features.filter(feature => feature.storeys !== null)).toHaveLength(2);
});

it('accepts a GeoServer confirmed empty offshore response without a CRS tag', async () => {
  expect(siteContext.loadHelsinkiVectors).toBeTypeOf('function');
  const result = await siteContext.loadHelsinkiVectors('buildings', footprintBounds, undefined,
    async () => Response.json({ type: 'FeatureCollection', features: [], numberMatched: 0, crs: null }));
  expect(result).toMatchObject({ kind: 'vectors', complete: true, features: [] });
});

const hasMassingRuntime = existsSync(new URL('../../tiles3d/dist/metadata-wasm/ifc_lite_context_bg.wasm', import.meta.url));
it.skipIf(!hasMassingRuntime)('derives estimated roofs above real WCS N2000 bases and round-trips the resulting snapshot', async () => {
  expect(siteContext.loadHelsinkiBuildingMassing).toBeTypeOf('function');
  const snapshot = await siteContext.loadHelsinkiBuildingMassing(footprintBounds, { fetch: recordedMunicipalFetch(), defaultHeightMetres: 9 });
  const roundTrip = await siteContext.decodeContextSnapshotGlb(await siteContext.encodeContextSnapshotGlb(snapshot));
  expect(roundTrip.frame).toMatchObject({ crs: 'EPSG:3879', verticalCrs: 'EPSG:3900' });
  expect(roundTrip.sources.map(source => [source.datasetId, source.operation.kind])).toEqual([
    ['building-register-massing', 'converted'], ['elevation-model', 'identity'],
  ]);
  expect(roundTrip.layers[0].features).toHaveLength(7);
  for (const feature of roundTrip.layers[0].features) {
    expect(feature.provenance).toMatchObject({ estimated: true, visibilityOnly: true, groundElevationMetres: feature.origin[2] });
    expect(feature.mesh?.indices.length).toBeGreaterThan(0);
    expect(feature.origin[2]).toBeGreaterThan(-6);
    expect(feature.origin[2]).toBeLessThan(10);
  }
});
