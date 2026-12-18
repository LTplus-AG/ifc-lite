/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { resolveTransformOperation } from '@ifc-lite/geo';
import { describe, expect, it } from 'vitest';
import { planContext } from '../planning/plan.js';
import { buildTerrainMeshes } from '../terrain-mesh.js';
import { WORLDWIDE_CONTEXT_CATALOG } from './worldwide-catalog.js';
import { ENGLAND_TERRAIN_ENDPOINT, englandTerrainDataset } from './england-terrain-catalog.js';
import { loadEnglandTerrain, type EnglandTerrainBounds } from './england-terrain.js';

const thames = readFileSync(new URL('./__fixtures__/england/tower-thames.tif', import.meta.url));
const lambeth = readFileSync(new URL('./__fixtures__/england/lambeth.tif', import.meta.url));
const bounds = [533725.5, 180375.5, 533756.5, 180406.5] as const;
const headers = { 'Content-Type': 'image/tiff' };
const rasterResponse = (file: Uint8Array = thames) => new Response(Uint8Array.from(file), { headers });
const refuseNetwork: typeof fetch = () => { throw new Error('Network was not expected'); };

describe('Environment Agency England DTM', () => {
  it.each([
    { file: thames, area: bounds, side: 32, first: 4.024, last: 5.347 },
    { file: lambeth, area: [530376.5, 178876.5, 530423.5, 178923.5] as const, side: 48, first: 3.785, last: 3.700 },
  ])('preserves native heights and pixel centres in a genuine $side m crop', async ({ file, area, side, first, last }) => {
    const result = await loadEnglandTerrain({ bounds: area, fetch: async (request, init) => {
      const url = new URL(String(request));
      expect(`${url.origin}${url.pathname}`).toBe(ENGLAND_TERRAIN_ENDPOINT);
      expect(url.searchParams.getAll('subset')).toEqual([`E(${area[0]},${area[2]})`, `N(${area[1]},${area[3]})`]);
      expect(init).toMatchObject({ credentials: 'omit', mode: 'cors', redirect: 'error' });
      expect(url.searchParams.has('subsettingCRS')).toBe(false);
      expect(url.searchParams.has('scaleFactor')).toBe(false);
      return rasterResponse(file);
    } });
    expect(result.kind).toBe('grid');
    if (result.kind !== 'grid') return;
    expect(result.grid).toMatchObject({ origin: [area[0], area[3]], spacing: [1, -1], width: side, height: side, missingSamples: 0 });
    expect(result.grid.elevations[0]).toBeCloseTo(first, 5);
    expect(result.grid.elevations.at(-1)).toBeCloseTo(last, 5);
    expect(result.source.frame).toEqual(englandTerrainDataset.frame);
    expect(result.coverage.status).toBe('complete');
    expect(result.transport).toEqual({ requests: 1, bytes: file.byteLength });
  });

  it('preserves gaps instead of interpolating source NoData or treating it as zero', async () => {
    const file = Uint8Array.from(thames);
    const offset = file.length - 32 * 32 * 4;
    const samples = new DataView(file.buffer);
    expect(samples.getFloat32(offset, true)).toBeCloseTo(4.024, 5);
    samples.setFloat32(offset, -3.4028234663852886e38, true);
    const result = await loadEnglandTerrain({ bounds, fetch: async () => rasterResponse(file) });
    expect(result.kind).toBe('grid');
    if (result.kind !== 'grid') return;
    expect(result.coverage.status).toBe('partial');
    expect(result.grid.missingSamples).toBe(1);
    expect(result.grid.elevations[0]).toBeNaN();
    expect(result.grid.nodata[0]).toBe(1);
    expect(result.grid.nodata[1]).toBe(0);
    const grid = result.grid;
    const meshes = buildTerrainMeshes({
      origin: { x: grid.origin[0], y: grid.origin[1] }, width: grid.width, height: grid.height,
      resolution: 1, values: grid.elevations,
    }, 4);
    expect(meshes.droppedCells).toBe(1);
    const chunk = meshes.chunks[0];
    expect(chunk.origin).toEqual([533725.5, 180375.5, 4]);
    // Last sample is at the southeast edge, 31 m east and 1.347 m up in the local frame.
    const local = chunk.mesh.positions;
    expect(Array.from({ length: local.length / 3 }, (_, i) => i * 3).some(i =>
      local[i] === 31 && local[i + 1] === 0 && Math.abs(local[i + 2] - 1.347) < 1e-5)).toBe(true);

    for (let i = offset; i < file.length; i += 4) samples.setFloat32(i, -3.4028234663852886e38, true);
    expect(await loadEnglandTerrain({ bounds, fetch: async () => rasterResponse(file) })).toMatchObject({ kind: 'gap', code: 'no-data' });
  });

  it.each([
    { area: [534350, 180318, 535352, 180350], code: 'budget-exceeded' },
    { area: [1, 1, 10, 10], code: 'outside-source' },
    { area: [NaN, 180318, 534381, 180350], code: 'invalid-request' },
  ] as const)('rejects $code AOIs before transport', async ({ area, code }) => {
    const result = await loadEnglandTerrain({ bounds: area, fetch: refuseNetwork });
    expect(result).toMatchObject({ kind: 'gap', code, transport: { requests: 0, bytes: 0 } });
  });

  it('returns a fallback-ready gap on throttling or an unexpected response grid', async () => {
    const unavailable = await loadEnglandTerrain({ bounds, fetch: async () => new Response('rate limited', { status: 429 }) });
    expect(unavailable).toMatchObject({ kind: 'gap', code: 'unavailable', transport: { requests: 1, bytes: 0 } });
    const wrongBounds: EnglandTerrainBounds = [bounds[0] + 1, bounds[1], bounds[2] + 1, bounds[3]];
    expect(await loadEnglandTerrain({ bounds: wrongBounds, fetch: async () => rasterResponse() })).toMatchObject({ kind: 'gap', code: 'unsupported-raster' });
  });

  it('retains independent worldwide fallback and building choices without asserting England coverage', () => {
    const catalog = { ...WORLDWIDE_CONTEXT_CATALOG, datasets: [...WORLDWIDE_CONTEXT_CATALOG.datasets, englandTerrainDataset] };
    const plan = planContext({
      bounds: [-0.13, 51.49, -0.11, 51.50], layers: ['terrain', 'buildings'],
      availableCapabilities: ['ea-dtm-wcs', 'elevation-relay', 'footprint-service'],
      availableAdapters: ['ea-dtm-wcs', 'copernicus-elevation-v1', 'footprint-preview-v1'],
    }, catalog);
    const [terrain, buildings] = plan.layers;
    expect(terrain.patches[0].choices.map(choice => choice.frame.verticalCrs)).toEqual(['EPSG:5701', 'EPSG:3855']);
    expect(terrain.gaps.map(gap => gap.reason)).toContain('coverage-hint');
    expect(buildings.patches[0].choices.map(choice => choice.adapterId)).toEqual(['footprint-preview-v1']);
  });

  it('stops an oversized stream without accepting the rest of the response', async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array(2 * 1024 * 1024)); },
      cancel() { cancelled = true; },
    });
    const result = await loadEnglandTerrain({ bounds, fetch: async () => new Response(body, { headers }) });
    expect(result).toMatchObject({ kind: 'gap', code: 'budget-exceeded', transport: { requests: 1 } });
    expect(cancelled).toBe(true);
  });

  it('cancels an in-flight body and delivers no stale grid', async () => {
    const controller = new AbortController();
    let cancel = () => {};
    // The stream stalls after its first four TIFF bytes. Abort the worker as soon
    // as the stream is waiting for more data.
    const body = new ReadableStream<Uint8Array>({
      start(stream) { stream.enqueue(thames.subarray(0, 4)); },
      pull() { controller.abort(); },
      cancel() { cancel(); },
    });
    const didCancel = new Promise<void>(resolve => { cancel = resolve; });
    const result = await loadEnglandTerrain({ bounds, signal: controller.signal, fetch: async () => new Response(body, { headers }) });
    expect(result).toMatchObject({ kind: 'gap', code: 'cancelled' });
    await didCancel;
  });

  it('preserves the independent OS London control in native BNG/ODN and rejects a different height datum', async () => {
    // Ordnance Survey OSTN15/OSGM15 Developer Pack, test point TP09.
    const source = { crs: { name: 'EPSG:27700' }, vertical: { datum: 'EPSG:5701', unitToMetres: 1 } };
    const request = { source, target: source, requestedToleranceMetres: 0 };
    const operation = await resolveTransformOperation(request);
    expect(operation.kind).toBe('supported');
    if (operation.kind !== 'supported') return;
    expect(operation.operation.verticalStatus).toBe('unchanged-compatible');
    expect(operation.transform([530624.974, 178388.464, 20.544])).toEqual([530624.974, 178388.464, 20.544]);
    const mismatch = await resolveTransformOperation({ ...request, target: { ...source, vertical: { datum: 'EPSG:3855', unitToMetres: 1 } } });
    expect(mismatch).toEqual({ kind: 'refused', reason: 'vertical-mismatch' });
  });
});
