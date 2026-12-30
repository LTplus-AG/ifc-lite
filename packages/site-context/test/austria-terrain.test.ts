/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as siteContext from '../src/index.js';
import { encodeContextSnapshotGlb, planContext, WORLDWIDE_CONTEXT_CATALOG, type ContextSnapshot } from '../src/index.js';
import { serveBev } from './bev-files.js';

type Bounds = readonly [number, number, number, number];
/** St. Stephen's in Vienna, and the corner that four of the published files share south-east of it. */
const STEPHANSPLATZ = [4_794_226, 2_808_768] as const;
const CORNER = [4_800_000, 2_800_000] as const;
const around = ([e, n]: readonly [number, number], half: number): Bounds => [e - half, n - half, e + half, n + half];
const plane = (e: number, n: number) => 170 + (e - 4_800_000) * 0.02 + (n - 2_800_000) * 0.005;

async function load(bounds: Bounds, fetch: typeof globalThis.fetch, signal?: AbortSignal) {
  expect(siteContext).toHaveProperty('loadAustriaTerrain');
  return siteContext.loadAustriaTerrain({ bounds, fetch, signal });
}

/** Every drawn sample: east, north, height. The pieces of the ground share the samples on their edges. */
function drawn(snapshot: ContextSnapshot): Array<[number, number, number]> {
  const points = snapshot.layers[0].features.flatMap(({ origin, mesh }) => [...new Set(mesh?.indices)].map(index =>
    [0, 1, 2].map(axis => origin[axis] + (mesh?.positions[index * 3 + axis] ?? NaN)) as [number, number, number]));
  return [...new Map(points.map(point => [`${point[0]},${point[1]}`, point])).values()];
}

/** One published file as GDAL packs it. See the README beside it. */
function serveRecorded(change: (file: Uint8Array<ArrayBuffer>) => void = () => {}, etags = ['"a"']): typeof globalThis.fetch {
  const file = Uint8Array.from(gunzipSync(readFileSync(new URL('./fixtures/bev-dtm-file.tif.gz', import.meta.url))));
  change(file);
  let answers = 0;
  return async (_input, init) => {
    const etag = etags[Math.min(answers++, etags.length - 1)];
    const range = /^bytes=(\d+)-(\d+)$/.exec(new Headers(init?.headers).get('range') ?? '');
    if (!range) return new Response(null, { headers: { etag, 'content-length': String(file.length) } });
    const body = file.slice(Number(range[1]), Number(range[2]) + 1);
    return new Response(body, { status: 206, headers: { etag, 'content-length': String(body.length), 'content-range': `bytes ${range[1]}-${range[2]}/${file.length}` } });
  };
}

afterEach(() => { vi.restoreAllMocks(); });

describe('Austrian terrain', () => {
  it('reads a file that GDAL packed, at its published metres and heights', async () => {
    const snapshot = await load(around(STEPHANSPLATZ, 100), serveRecorded());
    expect(snapshot.frame).toMatchObject({ crs: 'EPSG:3035', verticalCrs: 'EPSG:9274' });
    expect(snapshot.originHeight?.terrainHeight).toBeCloseTo(150 + 41_232 % 512 / 4 + 44_226 % 512 / 8, 3);
    const points = drawn(snapshot);
    // The file repeats one block of 150 m + row/4 + column/8, with its first sample centred on 4750000, 2850000.
    for (const [e, n, h] of points) expect(h).toBeCloseTo(150 + (2_850_000 - n) % 512 / 4 + (e - 4_750_000) % 512 / 8, 3);
    expect(points).toHaveLength(201 * 201);
    const [layer] = snapshot.layers;
    expect(layer).toMatchObject({ kind: 'terrain', complete: true, issues: [], coverage: { status: 'complete' } });
    expect(layer.attribution).toMatchObject([{ licence: 'CC BY 4.0', termsUrl: expect.stringContaining('https://www.bev.gv.at/') }]);
    expect(layer.attribution[0].text).toContain('Bundesamt für Eich- und Vermessungswesen (BEV)');
    expect((await encodeContextSnapshotGlb(snapshot)).byteLength).toBeGreaterThan(0);
  });

  it('continues one slope over the corner of four files, at every radius, in few bounded requests', async () => {
    const spacing: unknown[] = [];
    // The panel's boxes for 100, 200, 300 and 500 m, turned against the grid by up to 5 degrees.
    for (const side of [325, 525, 725, 1125]) {
      const { fetch, requests } = serveBev(plane);
      const bounds = around(CORNER, side / 2);
      const snapshot = await load(bounds, fetch);
      const [layer] = snapshot.layers;
      let worst = 0;
      for (const [e, n, h] of drawn(snapshot)) worst = Math.max(worst, Math.abs(h - plane(e, n)));
      expect(worst, `${side} m`).toBeLessThan(0.002);
      expect(layer).toMatchObject({ complete: true, coverage: { status: 'complete' } });
      const [w, s, e, n] = layer.coverage.receivedExtent ?? [NaN, NaN, NaN, NaN];
      expect(w <= bounds[0] && s <= bounds[1] && e >= bounds[2] && n >= bounds[3], `${side} m is covered`).toBe(true);
      expect([...new Set(requests.map(request => request.file))].sort()).toEqual(['N2750000E4750000', 'N2750000E4800000', 'N2800000E4750000', 'N2800000E4800000']);
      expect(requests.length).toBeLessThanOrEqual(48);
      expect(layer.provenance?.requests).toBe(requests.length);
      expect(layer.provenance?.rangeBytes).toBeLessThanOrEqual(12 * 1024 * 1024);
      spacing.push(layer.provenance?.samplingMetres);
    }
    expect(spacing).toEqual([1, 2, 2, 4]);
    await expect(load([4_790_000, 2_800_000, 4_791_201, 2_800_100], serveBev(plane).fetch)).rejects.toThrow('4 to 1,200 m');
  }, 30_000);

  it('asks for whole blocks of a file, the same ones wherever in them the area lies', async () => {
    const asked = await Promise.all([0, 40].map(async shift => {
      const { fetch, requests } = serveBev(plane);
      await load(around([4_750_000 + 90 * 512 + 200 + shift, 2_850_000 - 80 * 512 - 200 - shift], 100), fetch);
      return requests;
    }));
    expect(asked[0].length).toBeGreaterThan(1);
    expect(asked[1]).toEqual(asked[0]);
  });

  it('leaves land without ground open and names its share, and takes no impossible height for ground', async () => {
    const { fetch } = serveBev((e, n) => e > 4_794_250 ? null : n > 2_808_850 ? -4.07 : plane(e, n));
    const snapshot = await load(around(STEPHANSPLATZ, 100), fetch);
    const points = drawn(snapshot);
    expect(Math.max(...points.map(point => point[0]))).toBe(4_794_250);
    expect(Math.max(...points.map(point => point[1]))).toBe(2_808_850);
    expect(Math.min(...points.map(point => point[2]))).toBeGreaterThan(90);
    const [layer] = snapshot.layers;
    expect(layer).toMatchObject({ complete: false, coverage: { status: 'partial', receivedExtent: null, reasons: [layer.issues[0].message] } });
    expect(layer.issues.map(issue => [issue.code, issue.count])).toEqual([['bev-ground-missing', 201 * 201 - 125 * 183]]);
    expect(layer.issues[0].message).toMatch(/^43 % of this area has no ground/);
  });

  it('asks for nothing where no file is published, and fills nothing in beside the last one', async () => {
    const { fetch, requests } = serveBev(plane);
    await expect(load(around([4_920_000, 2_810_000], 100), fetch)).rejects.toThrow('The Austrian terrain model (BEV) does not cover this area.');
    expect(requests).toEqual([]);
    const snapshot = await load(around([4_850_000, 2_810_000], 100), fetch);
    expect(new Set(requests.map(request => request.file))).toEqual(new Set(['N2800000E4800000']));
    expect(Math.max(...drawn(snapshot).map(point => point[0]))).toBeLessThan(4_850_000);
    expect(snapshot.layers[0].complete).toBe(false);
  });

  it('names one cause when there is no terrain, so that another source can stand in', async () => {
    const lost = 'The Austrian terrain (BEV) was not loaded: ';
    const answers: Array<[typeof globalThis.fetch, string]> = [
      [async () => new Response('busy', { status: 503 }), `${lost}The BEV answered with HTTP 503.`],
      [async () => { throw new TypeError('Failed to fetch'); }, `${lost}The BEV could not be reached (Failed to fetch).`],
      [async () => new Response(null), `${lost}The BEV sent a raster that cannot be used (no file length or version).`],
      [serveBev(plane, { shift: 1 }).fetch, `${lost}The BEV sent a raster that cannot be used (not the published layout).`],
      [serveRecorded(undefined, ['"a"', '"b"']), `${lost}The BEV sent a raster that cannot be used (Pinned elevation object ETag changed`],
      [serveBev(() => null).fetch, 'The Austrian terrain model (BEV) has no ground in this area.'],
    ];
    for (const [fetch, message] of answers) await expect(load(around(STEPHANSPLATZ, 100), fetch)).rejects.toThrow(message);
  });

  it('does not start on a block that the file says is larger than one load may be', async () => {
    const { fetch, requests } = serveBev(plane, { room: 200 * 1024 * 1024 });
    await expect(load(around(STEPHANSPLATZ, 100), fetch)).rejects.toThrow('budget exceeded');
    for (const { range } of requests) {
      const [start, end] = (range ?? '0-0').replace('bytes=', '').split('-').map(Number);
      expect(end - start).toBeLessThan(1024 * 1024);
    }
  });

  it('stops at a block that unpacks to more or less than its size, or is damaged', async () => {
    const block = 168_548 - 15_880;
    /** The codes of one block, nine bits each. */
    const codes = (...values: number[]) => (file: Uint8Array) => {
      const bits = values.map(value => value.toString(2).padStart(9, '0')).join('');
      file.fill(0, block);
      (bits.match(/.{1,8}/g) ?? []).forEach((byte, i) => { file[block + i] = parseInt(byte.padEnd(8, '0'), 2); });
    };
    for (const [change, message] of [
      [codes(256, 65, 257), 'unpacks to less than its declared size'],
      [codes(256, 65, 400), 'is damaged'],
      // One long run: each code is a byte longer than the one before.
      [(file: Uint8Array) => {
        let bits = '100000000' + '001000001', next = 258, width = 9;
        while (bits.length < 15_000 * 8) {
          bits += next.toString(2).padStart(width, '0');
          next++;
          if (next + 2 > 1 << width && width < 12) width++;
          if (next === 4094) { bits += '100000000000' + '001000001'; next = 258; width = 9; }
        }
        (bits.match(/.{8}/g) ?? []).forEach((byte, i) => { file[block + i] = parseInt(byte, 2); });
      }, 'unpacks to more than its declared size'],
    ] as const) await expect(load(around(STEPHANSPLATZ, 50), serveRecorded(change)), message).rejects.toThrow(message);
  });

  it('gives up after its time limit, and stops at once when the caller does', async () => {
    const hang: typeof globalThis.fetch = (_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError')));
    });
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
    const late = load(around(CORNER, 100), hang);
    deadline.abort();
    await expect(late).rejects.toThrow('The BEV did not answer within 30 seconds.');
    expect(timeout).toHaveBeenCalledWith(30_000);
    timeout.mockRestore();

    const caller = new AbortController();
    const { fetch, requests } = serveBev(plane);
    // In the middle of a file, not only before its first request.
    const cancelled = load(around(CORNER, 100), async (input, init) => {
      if (requests.length === 6) caller.abort(new Error('model closed'));
      return fetch(input, init);
    }, caller.signal);
    await expect(cancelled).rejects.toThrow('model closed');
    const { length } = requests;
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(requests).toHaveLength(length);
  });

  it('is planned all over Austria and not in the cities around it', () => {
    const terrainAt = (lon: number, lat: number) => planContext({
      bounds: [lon - 0.008, lat - 0.006, lon + 0.008, lat + 0.006], layers: ['terrain'],
      availableAdapters: ['bev-als-dtm-cog-v1'], availableCapabilities: ['bev-als-dtm-cog-v1'],
    }, WORLDWIDE_CONTEXT_CATALOG).layers[0].patches.flatMap(patch => patch.choices.map(choice => choice.datasetId));
    // The south-western, north-western, north-eastern and south-eastern ends of Vienna, then the provinces.
    for (const [lon, lat] of [[16.22, 48.14], [16.28, 48.29], [16.54, 48.29], [16.55, 48.13], [16.37, 48.21], [9.747, 47.503], [11.40, 47.27], [13.04, 47.80],
      [14.29, 48.31], [14.31, 46.62], [15.44, 47.07], [16.52, 47.85], [12.77, 46.83], [15.63, 48.20]]) {
      expect(new Set(terrainAt(lon, lat)), `${lon},${lat}`).toEqual(new Set(['als-dtm-1m']));
    }
    // Munich, Bolzano, Brno, Ljubljana and Zürich.
    for (const [lon, lat] of [[11.58, 48.14], [11.35, 46.50], [16.61, 49.20], [14.51, 46.05], [8.54, 47.38]]) expect(terrainAt(lon, lat), `${lon},${lat}`).toEqual([]);
  });
});
