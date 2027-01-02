/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { writeArrayBuffer } from 'geotiff';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as siteContext from '../src/index.js';
import { encodeContextSnapshotGlb, planContext, WORLDWIDE_CONTEXT_CATALOG, type ContextSnapshot } from '../src/index.js';

type Bounds = readonly [number, number, number, number];
/** See the README beside the file. */
const DELFT = new Uint8Array(readFileSync(new URL('./fixtures/ahn-delft.tif', import.meta.url)));
const DELFT_BOUNDS: Bounds = [84_560, 447_560, 84_590, 447_590];
const TIFF = { headers: { 'content-type': 'image/tiff' } };
const NODATA = 3.4028234663852886e38;

async function load(bounds: Bounds, fetch: typeof globalThis.fetch, signal?: AbortSignal) {
  expect(siteContext).toHaveProperty('loadDutchTerrain');
  return siteContext.loadDutchTerrain({ bounds, fetch, signal });
}

/** Height of every drawn sample by its east,north position. */
function heights(snapshot: ContextSnapshot): Map<string, number> {
  const drawn = new Map<string, number>();
  for (const { origin, mesh } of snapshot.layers[0].features) {
    for (const index of new Set(mesh?.indices)) {
      const [e, n, h] = origin.map((value, axis) => value + (mesh?.positions[index * 3 + axis] ?? NaN));
      drawn.set(`${Math.round(e * 100) / 100},${Math.round(n * 100) / 100}`, h);
    }
  }
  return drawn;
}

/** One deflated strip, as the service packs its rasters. geotiff itself only writes unpacked ones. */
function deflated(tiff: ArrayBuffer, samples: number): Uint8Array<ArrayBuffer> {
  const view = new DataView(tiff);
  const directory = view.getUint32(4);
  const entry = (tag: number) => {
    for (let at = directory + 2; at < directory + 2 + view.getUint16(directory) * 12; at += 12) if (view.getUint16(at) === tag) return at;
    throw new Error(`No tag ${tag}`);
  };
  const value = (at: number) => view.getUint16(at + 2) === 3 ? view.getUint16(at + 8) : view.getUint32(at + 8);
  const start = value(entry(273));
  const data = deflateSync(new Uint8Array(tiff, start, samples * 4));
  view.setUint16(entry(259) + 8, 8);
  const count = entry(279);
  view.setUint16(count + 2, 4);
  view.setUint32(count + 8, data.length);
  const file = new Uint8Array(start + data.length);
  file.set(new Uint8Array(tiff, 0, start));
  file.set(data, start);
  return file;
}

/** Answers like the service, with the height `ground` gives for the centre of each pixel, or none. */
function serve(ground: (e: number, n: number) => number | null, shift = 0) {
  const requests: Array<{ url: URL; edges: number[]; size: number[]; bytes: number }> = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    expect(init).toMatchObject({ credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
    expect(init?.headers, 'a header of its own would need a preflight, which the service does not answer').toBeUndefined();
    const url = new URL(String(input));
    const numbers = (text: string) => (text.match(/-?[\d.]+/g) ?? []).map(Number);
    const [[west, east], [south, north]] = url.searchParams.getAll('SUBSET').map(numbers);
    const [width, height] = numbers(url.searchParams.get('SCALESIZE') ?? '');
    const [dx, dy] = [(east - west) / width, (north - south) / height];
    const values = Float32Array.from({ length: width * height }, (_, i) =>
      ground(west + (i % width + 0.5) * dx, north - (Math.floor(i / width) + 0.5) * dy) ?? NODATA);
    const body = deflated(writeArrayBuffer(values, { width, height, ProjectedCSTypeGeoKey: 28992, GTModelTypeGeoKey: 1, GTRasterTypeGeoKey: 1,
      ModelPixelScale: [dx, dy, 0], ModelTiepoint: [0, 0, 0, west + shift, north, 0], GDAL_NODATA: String(NODATA) }) as ArrayBuffer, values.length);
    requests.push({ url, edges: [west, south, east, north], size: [width, height], bytes: values.byteLength });
    return new Response(body, TIFF);
  };
  return { fetch, requests };
}

afterEach(() => { vi.restoreAllMocks(); });

describe('Dutch terrain', () => {
  it('draws the recorded ground of Delft at its NAP heights and says how much of it is interpolated', async () => {
    const urls: string[] = [];
    const snapshot = await load(DELFT_BOUNDS, async input => { urls.push(decodeURIComponent(String(input))); return new Response(DELFT, TIFF); });
    expect(urls).toEqual(['https://service.pdok.nl/rws/ahn/wcs/v1_0?SERVICE=WCS&VERSION=2.0.1&REQUEST=GetCoverage&COVERAGEID=dtm_05m&FORMAT=image/tiff'
      + '&SUBSET=x(84509.5,84640.5)&SUBSET=y(447509.5,447640.5)&SCALESIZE=x(131),y(131)&INTERPOLATION=AVERAGE']);
    expect(snapshot.frame).toMatchObject({ crs: 'EPSG:28992', verticalCrs: 'EPSG:5709' });

    const drawn = heights(snapshot);
    expect(drawn.size).toBe(31 * 31);
    // Means of the native 0.5 m samples around the point, requested separately.
    for (const [at, height] of [['84560,447590', 0.194], ['84590,447590', 0.189], ['84575,447575', 0.147], ['84580,447585', 0.223]] as const) {
      expect(drawn.get(at), at).toBeCloseTo(height, 2);
    }
    // Under a building: between the heights around it, never the source's 3.4e38 or a hole.
    expect(Math.min(...drawn.values())).toBeGreaterThan(-0.5);
    expect(Math.max(...drawn.values())).toBeLessThan(1);

    const [layer] = snapshot.layers;
    expect(layer).toMatchObject({ kind: 'terrain', complete: true, coverage: { status: 'complete', reasons: [] } });
    expect(layer.issues.map(issue => [issue.code, issue.count])).toEqual([['ahn-ground-interpolated', 324]]);
    expect(layer.issues[0].message).toMatch(/^34 % of the ground was not measured/);
    expect(layer.attribution).toMatchObject([{ text: 'Actueel Hoogtebestand Nederland (AHN4) via PDOK', licence: 'CC0-1.0' }]);
    expect((await encodeContextSnapshotGlb(snapshot)).byteLength).toBeGreaterThan(0);
  });

  it('continues a slope under a building, and leaves wide water open instead of guessing its height', async () => {
    const slope = (e: number, n: number) => 40 + (e - 190_000) * 0.1 + (n - 318_000) * 0.05;
    const inside = (e: number, n: number, [w, s, r, t]: Bounds) => e > w && e < r && n > s && n < t;
    const building: Bounds = [190_050, 318_050, 190_090, 318_110];
    const lake: Bounds = [190_150, 318_050, 190_400, 318_300];
    const { fetch } = serve((e, n) => inside(e, n, building) || inside(e, n, lake) ? null : slope(e, n));
    const snapshot = await load([190_000, 318_000, 190_300, 318_200], fetch);
    const drawn = heights(snapshot);
    for (const [at, height] of drawn) {
      const [e, n] = at.split(',').map(Number);
      if (!inside(e, n, lake)) expect(Math.abs(height - slope(e, n)), at).toBeLessThan(0.01);
    }
    expect(drawn.has('190070,318080'), 'the building is closed').toBe(true);
    expect(drawn.has('190275,318175'), 'the middle of the lake stays open').toBe(false);
    const [layer] = snapshot.layers;
    expect(layer).toMatchObject({ complete: false, coverage: { status: 'partial', receivedExtent: null } });
    expect(layer.issues.map(issue => issue.code)).toEqual(['ahn-ground-missing', 'ahn-ground-interpolated']);
    expect(layer.coverage.reasons).toEqual([layer.issues[0].message]);
  });

  it('never extends the ground past its last sample, at the sea or at the border', async () => {
    const { fetch } = serve(e => e < 78_500 ? null : 5);
    const snapshot = await load([78_300, 458_300, 78_700, 458_700], fetch);
    const easts = [...heights(snapshot).keys()].map(at => Number(at.split(',')[0]));
    expect(Math.min(...easts)).toBe(78_500);
    expect(snapshot.layers[0].issues.map(issue => issue.code)).toEqual(['ahn-ground-missing']);
  });

  it('reads every radius with one bounded request, coarser for a larger area', async () => {
    const spacing: unknown[] = [];
    // The panel's boxes for 100, 200, 300 and 500 m reach the radius around a 100 m cell.
    for (const side of [315, 515, 715, 1115]) {
      const { fetch, requests } = serve(() => 3);
      const bounds: Bounds = [120_000, 487_000, 120_000 + side, 487_000 + side];
      const [layer] = (await load(bounds, fetch)).layers;
      expect(requests).toHaveLength(1);
      expect(requests[0].bytes).toBeLessThan(800_000);
      expect(layer.coverage.status).toBe('complete');
      const { receivedExtent } = layer.coverage;
      expect(receivedExtent?.[0]).toBeLessThanOrEqual(bounds[0]);
      expect(receivedExtent?.[1]).toBeLessThanOrEqual(bounds[1]);
      expect(receivedExtent?.[2]).toBeGreaterThanOrEqual(bounds[2]);
      expect(receivedExtent?.[3]).toBeGreaterThanOrEqual(bounds[3]);
      spacing.push(layer.provenance?.samplingMetres);
    }
    expect(spacing).toEqual([1, 2, 2, 3]);
    await expect(load([120_000, 487_000, 121_201, 487_100], serve(() => 3).fetch)).rejects.toThrow('4 to 1,200 m');
  });

  it('asks only for what the service covers, because it answers with shifted pixels past its edge', async () => {
    const { fetch, requests } = serve(() => 2);
    const snapshot = await load([279_900, 580_000, 280_050, 580_150], fetch);
    expect(requests[0].edges[2]).toBeLessThanOrEqual(280_000);
    expect(snapshot.layers[0].issues.map(issue => issue.code)).toEqual(['ahn-ground-missing']);
    await expect(load([0, 300_000, 200, 300_200], fetch)).rejects.toThrow('does not cover this area');
    expect(requests, 'nothing is asked for outside').toHaveLength(1);
  });

  it('names one cause when there is no terrain, so that another source can stand in', async () => {
    const answers: Array<[typeof globalThis.fetch, string]> = [
      [async () => new Response('busy', { status: 503 }), 'The Dutch terrain (AHN) was not loaded: PDOK answered with HTTP 503.'],
      [async () => new Response('<html/>', { headers: { 'content-type': 'text/html' } }), 'The Dutch terrain (AHN) was not loaded: PDOK sent something other than a terrain raster.'],
      [async () => { throw new TypeError('Failed to fetch'); }, 'The Dutch terrain (AHN) was not loaded: PDOK could not be reached (Failed to fetch).'],
      [serve(() => 3, 1).fetch, 'The Dutch terrain (AHN) was not loaded: PDOK sent a raster that cannot be used (Not the requested raster).'],
      [serve(() => null).fetch, 'The Dutch terrain model (AHN) has no ground in this area.'],
    ];
    for (const [fetch, message] of answers) await expect(load(DELFT_BOUNDS, fetch)).rejects.toThrow(message);
  });

  it('gives up after its time limit, and stops at once when the caller does', async () => {
    const hang: typeof globalThis.fetch = (_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError')));
    });
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
    const late = load(DELFT_BOUNDS, hang);
    deadline.abort();
    await expect(late).rejects.toThrow('PDOK did not answer within 15 seconds.');
    expect(timeout).toHaveBeenCalledWith(15_000);
    timeout.mockRestore();

    const caller = new AbortController();
    const cancelled = load(DELFT_BOUNDS, hang, caller.signal);
    caller.abort(new Error('model closed'));
    await expect(cancelled).rejects.toThrow('model closed');
  });

  it('is planned in the Netherlands and not in the Caribbean or across the border', () => {
    const terrainAt = (lon: number, lat: number) => planContext({
      bounds: [lon - 0.003, lat - 0.003, lon + 0.003, lat + 0.003], layers: ['terrain'],
      availableAdapters: ['pdok-ahn-wcs-v1'], availableCapabilities: ['pdok-ahn-wcs-v1'],
    }, WORLDWIDE_CONTEXT_CATALOG).layers[0].patches.flatMap(patch => patch.choices.map(choice => choice.datasetId));
    for (const [lon, lat] of [[4.357, 52.011], [5.95, 50.81], [6.57, 53.22]]) expect(terrainAt(lon, lat), `${lon},${lat}`).toEqual(['ahn4-dtm-05m']);
    // Kralendijk on Bonaire, Antwerp and Münster.
    for (const [lon, lat] of [[-68.277, 12.15], [4.4025, 51.2194], [7.63, 51.96]]) expect(terrainAt(lon, lat), `${lon},${lat}`).toEqual([]);
  });
});
