/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, it, vi } from 'vitest';
import * as siteContext from '../src/index.js';

const { HELSINKI_CONTEXT_CATALOG, planContext, WORLDWIDE_CONTEXT_CATALOG } = siteContext;
// The revert oracle can load the existing package entry point on either revision.
const loadHelsinkiTerrain: typeof siteContext.loadHelsinkiTerrain = (...args) => {
  expect(siteContext.loadHelsinkiTerrain).toBeTypeOf('function');
  return siteContext.loadHelsinkiTerrain(...args);
};

const island = [25499164, 6670225, 25499169, 6670230] as const;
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
  expect(result.receivedBounds).toEqual(island);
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
  expect(await loadHelsinkiTerrain([25499165, 6670225, 25499170, 6670230], undefined, response))
    .toMatchObject({ kind: 'gap', code: 'unsupported-raster' });
  expect(await loadHelsinkiTerrain(island, undefined, async () => new Response('<ExceptionReport/>')))
    .toMatchObject({ kind: 'gap', code: 'source-unavailable' });
});

it('offers the elevation model and leaves buildings to the worldwide source', () => {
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

it('requests one metre samples for a 500 m square', async () => {
  const fetchStub = vi.fn<typeof fetch>(async () => new Response(null, { status: 503 }));
  expect(await loadHelsinkiTerrain([25499000, 6670000, 25499500, 6670500], undefined, fetchStub))
    .toMatchObject({ kind: 'gap', code: 'source-unavailable' });
  expect(fetchStub.mock.calls[0][1]).toMatchObject({ referrerPolicy: 'no-referrer' });
  const params = new URL(String(fetchStub.mock.calls[0][0])).searchParams;
  const [west, south, east, north] = (params.get('bbox') ?? '').split(',').map(Number);
  expect([west, south, east, north]).toEqual([25499000, 6670000, 25499500, 6670500]);
  expect([Number(params.get('width')), Number(params.get('height'))]).toEqual([500, 500]);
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

const footprintBounds = [25499117, 6670178, 25499217, 6670278] as const;
function recordedMunicipalFetch(matched?: number): typeof fetch {
  return async url => {
    expect(new URL(String(url)).pathname).toMatch(/\/wfs$/);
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
});

it('accepts a GeoServer confirmed empty offshore response without a CRS tag', async () => {
  expect(siteContext.loadHelsinkiVectors).toBeTypeOf('function');
  const result = await siteContext.loadHelsinkiVectors('buildings', footprintBounds, undefined,
    async () => Response.json({ type: 'FeatureCollection', features: [], numberMatched: 0, crs: null }));
  expect(result).toMatchObject({ kind: 'vectors', complete: true, features: [] });
});
