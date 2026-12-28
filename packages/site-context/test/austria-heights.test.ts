/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The Austrian terrain in the heights that Austrian projects use: EVRF2000 minus the BEV's Höhen-Grid. */

import { describe, expect, it } from 'vitest';
import { loadAustriaTerrain, planContext, WORLDWIDE_CONTEXT_CATALOG, type ContextSnapshot } from '../src/index.js';
import { heightArchive, heightRaster, serveBev, zip, type Ground } from './bev-files.js';

type Heights = 'EPSG:5778' | 'EPSG:8881' | 'EPSG:9274';
const STEPHANSPLATZ = [4_794_226, 2_808_768] as const;
const around = ([e, n]: readonly [number, number], half: number) => [e - half, n - half, e + half, n + half] as const;
const load = (at: readonly [number, number], heights: Heights, fetch: typeof globalThis.fetch, half = 4): Promise<ContextSnapshot> =>
  loadAustriaTerrain({ bounds: around(at, half), heights, fetch });

/**
 * Four samples of the Höhen-Grid around each place, row and column of the north-western one first (BEV, CC BY 4.0), and
 * what PROJ 9.3 takes from an EVRF2000 height there: `EPSG:3035+9274` to `EPSG:3035+5778` with its own copy of the grid
 * and the national grid for MGI.
 */
const PLACES: Array<[place: string, east: number, north: number, row: number, col: number, samples: number[], proj: number]> = [
  ['Vienna', 4794281, 2808739, 201, 1100, [-0.4709, -0.4713, -0.4712, -0.4714], -0.4711],
  ['Graz', 4734080, 2677070, 474, 950, [-0.327, -0.3272, -0.3269, -0.3273], -0.3271],
  ['Innsbruck', 4427326, 2684965, 427, 304, [-0.181, -0.1816, -0.1804, -0.1805], -0.1812],
  ['Bregenz', 4301934, 2709976, 371, 39, [-0.2194, -0.2182, -0.218, -0.2184], -0.2187],
  ['Salzburg', 4549879, 2748716, 297, 568, [-0.2243, -0.2247, -0.2245, -0.2245], -0.2246],
  ['Klagenfurt', 4650848, 2621937, 581, 768, [-0.3087, -0.3082, -0.3092, -0.309], -0.3089],
  ['the Kaunergrat', 4379750, 2633032, 537, 203, [0.1931, 0.1981, 0.1985, 0.198], 0.1982],
  ['Eisenstadt', 4809168, 2769570, 288, 1124, [-0.4405, -0.4408, -0.4405, -0.4406], -0.4406],
];
const samples = new Map(PLACES.flatMap(([, , , row, col, values]) => values.map((value, i) => [`${row + (i >> 1)}/${col + i % 2}`, value])));
const published = heightArchive((row, col) => samples.get(`${row}/${col}`) ?? null);
const level = (height: number): Ground => () => height;

describe('Austrian terrain in the heights of the project', () => {
  it.each(PLACES)('agrees with PROJ in %s', async (_place, east, north, _row, _col, _samples, proj) => {
    const { fetch } = serveBev(level(600), { heights: () => new Response(published) });
    const [trieste, vienna] = [await load([east, north], 'EPSG:5778', fetch), await load([east, north], 'EPSG:8881', fetch)];
    expect(trieste.frame).toMatchObject({ crs: 'EPSG:3035', verticalCrs: 'EPSG:5778' });
    expect(trieste.originHeight?.terrainHeight).toBeCloseTo(600 - proj, 3);
    expect(vienna.frame.verticalCrs).toBe('EPSG:8881');
    expect(vienna.originHeight?.terrainHeight).toBeCloseTo(600 - proj - 156.68, 3);
  });

  it('gives the heights of the worked example that the BEV and EPSG publish, which a wrong sign would miss by 0.93 m', async () => {
    const { fetch } = serveBev(level(558.15), { heights: () => new Response(heightArchive(() => -0.463)) });
    const snapshot = await load(STEPHANSPLATZ, 'EPSG:5778', fetch, 100);
    expect(snapshot.originHeight?.terrainHeight).toBeCloseTo(558.613, 3);
    for (const { origin, mesh } of snapshot.layers[0].features) mesh?.positions.forEach((value, i) => { if (i % 3 === 2) expect(origin[2] + value).toBeCloseTo(558.613, 3); });
  });

  it('says what was converted, how well and with what, and credits both products', async () => {
    const { fetch } = serveBev(level(600), { heights: () => new Response(published, { headers: { etag: '"h"' } }) });
    const { layers: [layer], sources: [source] } = await load([4734080, 2677070], 'EPSG:5778', fetch);
    expect(source.frame.verticalCrs).toBe('EPSG:5778');
    expect(source.operation).toMatchObject({ kind: 'converted', accuracyMetres: 0.05, description: expect.stringContaining('EPSG:9274') });
    expect(source.provenance).toMatchObject({ heightGrid: { url: 'https://data.bev.gv.at/download/Hoehen_Grid/Hoehen_Grid_GeoTIFF.zip', etag: '"h"' } });
    expect(layer).toMatchObject({ complete: true, issues: [{ code: 'bev-heights-converted', severity: 'info', message: expect.stringMatching(/converted to EPSG:5778 .*5 cm/) }] });
    expect(layer.attribution.map(({ text, licence }) => [text, licence])).toEqual([
      ['Bundesamt für Eich- und Vermessungswesen (BEV), ALS DTM 15.09.2025', 'CC BY 4.0'], ['Bundesamt für Eich- und Vermessungswesen (BEV), Höhen-Grid 07.02.2012', 'CC BY 4.0'],
    ]);
  });

  it('asks for one and the same small file wherever the site lies, and for none when the published heights will do', async () => {
    const { fetch, heightRequests } = serveBev(level(600), { heights: () => new Response(published) });
    await load(STEPHANSPLATZ, 'EPSG:9274', fetch);
    expect(heightRequests).toEqual([]);
    for (const [, east, north] of [PLACES[1], PLACES[3]]) await load([east, north], 'EPSG:5778', fetch);
    const request = { url: 'https://data.bev.gv.at/download/Hoehen_Grid/Hoehen_Grid_GeoTIFF.zip', headers: [], method: 'GET' };
    expect(heightRequests).toEqual([request, request]);
  });

  it('leaves ground open where the grid has no value, and does not stand in for the grid with the published heights', async () => {
    // The sample at 16.375 degrees east lies in this area; the cells east of it miss a value.
    const { fetch } = serveBev(level(600), { heights: () => new Response(heightArchive((_row, col) => col > 1100 ? null : -0.471)) });
    const [layer] = (await load(STEPHANSPLATZ, 'EPSG:5778', fetch, 200)).layers;
    const heights = layer.features.flatMap(({ origin, mesh }) => [...new Set(mesh?.indices)].map(i => origin[2] + (mesh?.positions[i * 3 + 2] ?? NaN)));
    for (const height of heights) expect(height).toBeCloseTo(600.471, 3);
    expect(layer).toMatchObject({ complete: false, coverage: { status: 'partial', receivedExtent: null } });
    expect(layer.issues.map(issue => issue.code)).toEqual(['bev-ground-missing', 'bev-heights-converted']);
    expect(layer.issues[0].message).toMatch(/^\d+ % of this area lies outside the height grid of the BEV and stays open\.$/);
    expect(layer.issues[0].count).toBe(401 * 401 - new Set(layer.features.flatMap(({ origin, mesh }) => [...new Set(mesh?.indices)]
      .map(i => `${origin[0] + (mesh?.positions[i * 3] ?? NaN)},${origin[1] + (mesh?.positions[i * 3 + 1] ?? NaN)}`))).size);

    const none = serveBev(level(600), { heights: () => new Response(heightArchive(() => null)) });
    await expect(load(STEPHANSPLATZ, 'EPSG:5778', none.fetch)).rejects.toThrow('The height grid of the BEV has no value for this area, so its terrain cannot be converted.');
  });

  it('gives no terrain without the grid, or with another file in its place', async () => {
    const lost = 'The Austrian terrain (BEV) was not loaded: ', bad = `${lost}The BEV sent a raster that cannot be used (`;
    const damaged = published.slice();
    damaged[damaged.length >> 1] ^= 255;
    const raster = heightRaster(() => -0.4);
    for (const [heights, message] of [
      [() => new Response('gone', { status: 404 }), `${lost}The BEV answered with HTTP 404.`],
      [() => { throw new TypeError('Failed to fetch'); }, `${lost}The BEV could not be reached (Failed to fetch).`],
      [() => new Response('<html></html>'), `${bad}not the published archive).`],
      [() => new Response(new Uint8Array(3 * 1024 * 1024)), `${bad}larger than published).`],
      [() => new Response(zip({ 'other.tif': raster })), `${bad}not the published archive).`],
      [() => new Response(zip({ 'GV_Hoehengrid_V1.tif': new Uint8Array(5 * 1024 * 1024) })), `${bad}not the published archive).`],
      [() => new Response(damaged), bad],
      [() => new Response(heightArchive(() => -0.4, 9.5)), `${bad}not the published height grid).`],
    ] satisfies Array<[() => Response, string]>) await expect(load(STEPHANSPLATZ, 'EPSG:5778', serveBev(level(600), { heights }).fetch), message).rejects.toThrow(message);
  });

  it('is planned for each height system where projects use it', () => {
    const systems = (lon: number, lat: number) => {
      const { datasets } = WORLDWIDE_CONTEXT_CATALOG;
      return datasets.filter(dataset => dataset.providerId === 'bev' && planContext({
        bounds: [lon - 0.008, lat - 0.006, lon + 0.008, lat + 0.006], layers: ['terrain'], availableAdapters: [dataset.adapterId], availableCapabilities: [dataset.adapterId],
      }, WORLDWIDE_CONTEXT_CATALOG).layers[0].patches.some(patch => patch.choices.length)).map(dataset => dataset.frame.verticalCrs);
    };
    expect(systems(16.37, 48.21)).toEqual(['EPSG:5778', 'EPSG:8881', 'EPSG:9274']);
    expect(systems(15.44, 47.07)).toEqual(['EPSG:5778', 'EPSG:9274']);
    expect(systems(11.58, 48.14)).toEqual([]);
  });
});
