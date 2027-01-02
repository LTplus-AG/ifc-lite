/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import * as siteContext from '../src/index.js';
import * as englandCog from '../src/providers/england-cog.js';

const { loadEnglandContext } = siteContext;
const { englandCogTerrainDataset, loadEnglandCogTerrain } = englandCog;

async function loadEnglandSurface(options: Parameters<typeof siteContext.loadEnglandSurface>[0]) {
  expect(siteContext).toHaveProperty('loadEnglandSurface');
  return siteContext.loadEnglandSurface(options);
}

async function loadEnglandCogSurface(options: Parameters<typeof englandCog.loadEnglandCogSurface>[0]) {
  expect(englandCog).toHaveProperty('loadEnglandCogSurface');
  return englandCog.loadEnglandCogSurface(options);
}

/** See the README beside the file: heights repeat every 256 samples, with one sample missing in each block. */
const TILE = new Uint8Array(readFileSync(new URL('./fixtures/england-dtm-tile.tif', import.meta.url)));
const [WEST, NORTH] = [530_000, 185_000];
const DATA_START = 3712;
const COUNTS_START = 2112;

/**
 * The tile with a 2 m overview as the real files have one, `side` samples wide. Its height is
 * `500 + row % 256 + (column % 256) / 2`, so nothing in it can be taken for the samples at 1 m.
 */
function withOverview(side = 2500): Uint8Array {
  const heights = Float32Array.from({ length: 256 ** 2 }, (_, i) => 500 + Math.floor(i / 256) + i % 256 / 2);
  const block = deflateSync(new Uint8Array(heights.buffer));
  const blocks = Math.ceil(side / 256) ** 2, blockAt = TILE.length, offsetsAt = Math.ceil((blockAt + block.length) / 4) * 4;
  const countsAt = offsetsAt + 4 * blocks, directoryAt = countsAt + 4 * blocks;
  const tags = [[254, 4, 1, 1], [256, 4, 1, side], [257, 4, 1, side], [258, 3, 1, 32], [259, 3, 1, 8], [262, 3, 1, 1], [277, 3, 1, 1],
    [322, 3, 1, 256], [323, 3, 1, 256], [324, 4, blocks, offsetsAt], [325, 4, blocks, countsAt], [339, 3, 1, 3]];
  const file = new Uint8Array(directoryAt + 2 + 12 * tags.length + 4);
  file.set(TILE);
  file.set(block, blockAt);
  new Uint32Array(file.buffer, offsetsAt, blocks).fill(blockAt);
  new Uint32Array(file.buffer, countsAt, blocks).fill(block.length);
  const view = new DataView(file.buffer);
  const first = view.getUint32(4, true);
  view.setUint32(first + 2 + 12 * view.getUint16(first, true), directoryAt, true);
  view.setUint16(directoryAt, tags.length, true);
  tags.forEach(([tag, type, count, value], i) => {
    const at = directoryAt + 2 + 12 * i;
    view.setUint16(at, tag, true); view.setUint16(at + 2, type, true); view.setUint32(at + 4, count, true); view.setUint32(at + 8, value, true);
  });
  return file;
}

/** Serves `file` as the tile west of E 535000. Its eastern neighbour does not exist. */
function serve(file: Uint8Array = TILE, name = 'TQ38sw_DTM_1m.tif'): typeof globalThis.fetch {
  return async (input, init) => {
    expect(init).toMatchObject({ credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
    if (!String(input).endsWith(`/${name}`)) return new Response(null, { status: 404 });
    if (init?.method === 'HEAD') return new Response(null, { headers: { etag: '"tile"', 'content-length': String(file.length) } });
    const [start, end] = (/^bytes=(\d+)-(\d+)$/.exec(new Headers(init?.headers).get('range') ?? '') ?? []).slice(1).map(Number);
    const body = file.slice(start, end + 1);
    return new Response(body, { status: 206, headers: {
      etag: '"tile"', 'content-length': String(body.length), 'content-range': `bytes ${start}-${end}/${file.length}`,
    } });
  };
}

describe('England terrain', () => {
  it('draws every sample of a tile at its place and height, and names the neighbour and the sample that are missing', async () => {
    const snapshot = await loadEnglandContext({ bounds: [534_960, 182_400, 535_040, 182_480], fetch: serve() });
    expect(snapshot.frame).toMatchObject({ crs: 'EPSG:27700', verticalCrs: 'EPSG:5701' });
    const [layer] = snapshot.layers;
    const drawn = new Set<string>();
    for (const { origin, mesh } of layer.features) {
      for (const index of new Set(mesh?.indices)) {
        const [e, n, h] = origin.map((value, axis) => value + (mesh?.positions[index * 3 + axis] ?? NaN));
        const [row, col] = [NORTH - n - 0.5, e - WEST - 0.5];
        expect(h).toBeCloseTo((row % 256) * 0.5 + (col % 256) * 0.25, 3);
        drawn.add(`${col},${row}`);
      }
    }
    // 41 columns end at the tile's edge; 82 rows cross two of its blocks.
    expect(drawn.size).toBe(41 * 82 - 1);
    expect(drawn).not.toContain('4974,2580');
    expect([...drawn].every(at => {
      const [col, row] = at.split(',').map(Number);
      return col >= 4959 && col <= 4999 && row >= 2519 && row <= 2600;
    })).toBe(true);
    expect(layer).toMatchObject({ complete: false, coverage: { status: 'partial', receivedExtent: null } });
    expect(layer.issues.map(issue => issue.message)).toEqual([
      'TQ38se_DTM_1m: HTTP 404', 'DTM source has missing samples', 'Terrain cells adjoining missing samples were omitted',
    ]);
  });

  it('refuses a block that unpacks to more than it declares', async () => {
    const block = deflateSync(new Uint8Array(256 * 256 * 4 * 2));
    const file = new Uint8Array(DATA_START + block.length);
    file.set(TILE.subarray(0, DATA_START));
    file.set(block, DATA_START);
    new Uint32Array(file.buffer, COUNTS_START, 400).fill(block.length);
    await expect(loadEnglandContext({ bounds: [534_800, 182_400, 534_880, 182_480], fetch: serve(file) }))
      .rejects.toThrow('more than its declared size');
  });

  it('asks for the four grid cells around a corner, and credits the survey and the publisher of the copy', async () => {
    const tiles: string[] = [];
    const result = await loadEnglandCogTerrain({ bounds: [529999.5, 179999.5, 530000.5, 180000.5], fetch: async (url, init) => {
      expect(init).toMatchObject({ method: 'HEAD', redirect: 'error', credentials: 'omit' });
      tiles.push(new URL(String(url)).pathname.split('/').at(-1) ?? '');
      return new Response(null, { status: 404 });
    } });
    expect(tiles).toEqual(['TQ27ne_DTM_1m.tif', 'TQ37nw_DTM_1m.tif', 'TQ28se_DTM_1m.tif', 'TQ38sw_DTM_1m.tif']);
    expect(result).toMatchObject({ kind: 'gap', code: 'unavailable', transport: { requests: 4, bytes: 0 } });
    expect(englandCogTerrainDataset.attribution.map(credit => credit.text)).toEqual([
      expect.stringContaining('Environment Agency'), expect.stringContaining('Rebalance Earth')]);
  });

  it('pins byte ranges and refuses a full-file reply instead of downloading it', async () => {
    let bareReaderCancelled = false;
    const result = await loadEnglandCogTerrain({ bounds: [531260, 180050, 531490, 180140], fetch: async (_url, init) => {
      if (init?.method === 'HEAD') return new Response(null, { headers: { 'content-length': '70000000', etag: '"source-1"' } });
      const headers = new Headers(init?.headers);
      expect(headers.get('if-match')).toBe('"source-1"');
      expect(headers.get('range')).toMatch(/^bytes=\d+-\d+$/);
      const body = new ReadableStream({ cancel() { bareReaderCancelled = true; } });
      return new Response(body, { status: 200, headers: { etag: '"source-1"' } });
    } });
    expect(result).toMatchObject({ kind: 'gap', code: 'unavailable', transport: { bytes: 0 } });
    expect(bareReaderCancelled).toBe(true);
  });
});

describe('a radius of 500 m in England', () => {
  /** The widest box that the viewer makes for 500 m, and for 300 m, in England. */
  const wide = [531_001, 181_000, 532_119, 182_118] as const, narrow = [531_001, 181_000, 531_719, 181_718] as const;
  const at1m = (row: number, col: number) => (row % 256) * 0.5 + (col % 256) * 0.25;
  const DSM = 'TQ38sw_FZ_DSM_1m.tif';

  it('reads the terrain every 2 m, at its place, and says so', async () => {
    const result = await loadEnglandCogTerrain({ bounds: wide, fetch: serve(withOverview()) });
    if (result.kind !== 'grid') throw new Error(result.message);
    const { bounds, spacing, origin, width, height, elevations, missingSamples } = result.grid;
    expect({ bounds, spacing, origin, width, height, missingSamples }).toEqual({
      bounds: [531_000, 180_998, 532_120, 182_120], spacing: [2, -2], origin: [531_001, 182_119], width: 560, height: 561, missingSamples: 0 });
    // Samples of the overview lie on odd metres.
    const wrong = elevations.findIndex((value, index) => {
      const row = (NORTH - origin[1] - 1) / 2 + Math.floor(index / width), col = (origin[0] - WEST - 1) / 2 + index % width;
      return value !== 500 + row % 256 + col % 256 / 2;
    });
    expect(wrong).toBe(-1);

    const snapshot = await loadEnglandContext({ bounds: wide, fetch: serve(withOverview()) });
    const [layer] = snapshot.layers;
    expect(layer).toMatchObject({ complete: true, provenance: { samplingMetres: 2 }, issues: [{ code: 'england-terrain-2m', severity: 'info' }] });
    expect(snapshot.sources[0].operation.description).toContain('2 m overview');
    const east = layer.features.flatMap(({ origin: [x], mesh }) => [...mesh?.positions ?? []].filter((_, i) => i % 3 === 0).map(value => value + x));
    expect([east.reduce((a, b) => Math.min(a, b)), east.reduce((a, b) => Math.max(a, b))]).toEqual([531_001, 532_119]);
  });

  it('changes nothing up to 1,000 m: the same tile, read at 1 m', async () => {
    const file = withOverview();
    for (const [load, name] of [[loadEnglandCogTerrain, 'TQ38sw_DTM_1m.tif'], [loadEnglandCogSurface, DSM]] as const) {
      for (const bounds of [narrow, [531_000, 181_000, 532_000, 182_000]] as const) {
        const result = await load({ bounds, fetch: serve(file, name) });
        if (result.kind !== 'grid') throw new Error(result.message);
        const { spacing, origin, width, height, elevations, id } = result.grid;
        expect([spacing, width, height]).toEqual([[1, -1], bounds[2] - bounds[0] + 2, bounds[3] - bounds[1] + 2]);
        expect(id).toMatch(/\/\d+$/);
        const wrong = elevations.findIndex((value, index) => !Number.isNaN(value)
          && Math.abs(value - at1m(NORTH - origin[1] - 0.5 + Math.floor(index / width), origin[0] - WEST - 0.5 + index % width)) > 1e-3);
        expect(wrong).toBe(-1);
        expect(result.source.operation.description).toBe('Native BNG/ODN 1 m samples; no resampling or height conversion.');
      }
      const snapshot = await loadEnglandContext({ bounds: narrow, fetch: serve(file) });
      expect(snapshot.layers[0].issues.map(issue => issue.code)).not.toContain('england-terrain-2m');
    }
  });

  it('still reads the surface every metre', async () => {
    const { grid } = await loadEnglandSurface({ bounds: wide, fetch: serve(withOverview(), DSM) });
    expect([grid.resolution, grid.width, grid.height]).toEqual([1, 1120, 1120]);
    expect(grid.values[0]).toBeCloseTo(at1m(NORTH - grid.origin.y - 0.5, grid.origin.x - WEST - 0.5), 3);
  });

  it('refuses a larger area without a request', async () => {
    for (const load of [loadEnglandCogTerrain, loadEnglandCogSurface]) {
      let requests = 0;
      const fetch = async () => { requests++; return new Response(null, { status: 404 }); };
      expect(await load({ bounds: [531_000, 181_000, 532_121, 181_100], fetch })).toMatchObject({ kind: 'gap', code: 'budget-exceeded' });
      expect(await load({ bounds: [531_000, 181_000, 531_100, 182_121], fetch })).toMatchObject({ kind: 'gap', code: 'budget-exceeded' });
      expect(requests).toBe(0);
      await load({ bounds: [531_000, 181_000, 532_120, 182_120], fetch });
      expect(requests).toBe(1);
    }
  });

  it('has no terrain where the files have no usable overview, and does not fall back to 1 m', async () => {
    for (const file of [TILE, withOverview(1250)]) {
      await expect(loadEnglandContext({ bounds: wide, fetch: serve(file) })).rejects.toThrow('TQ38sw_DTM_1m: DTM tile has no 2 m overview');
    }
  });
});

describe('the surface model that English buildings are measured on', () => {
  const box = [534_800, 182_400, 534_880, 182_480] as const;

  it('gives every sample of the tile at its place, and names what is missing', async () => {
    const surface = await loadEnglandSurface({ bounds: [534_960, 182_400, 535_040, 182_480], fetch: serve(TILE, 'TQ38sw_FZ_DSM_1m.tif') });
    const { origin, resolution, width, height, values } = surface.grid;
    expect([origin, resolution, width, height]).toEqual([{ x: 534_959.5, y: 182_480.5 }, 1, 82, 82]);
    let seen = 0;
    values.forEach((value, index) => {
      if (Number.isNaN(value)) return;
      const [row, col] = [NORTH - (origin.y - Math.floor(index / width)) - 0.5, origin.x + index % width - WEST - 0.5];
      expect(value).toBeCloseTo((row % 256) * 0.5 + (col % 256) * 0.25, 3);
      seen++;
    });
    expect(seen).toBe(41 * 82 - 1);
    expect(surface.gaps).toEqual(['TQ38se_FZ_DSM_1m: HTTP 404', 'DSM source has missing samples']);
    expect(surface.source).toMatchObject({ datasetId: 'ea-lidar-composite-fz-dsm-1m-cog', frame: { crs: 'EPSG:27700', verticalCrs: 'EPSG:5701' } });
    expect(englandCog).toHaveProperty('englandSurfaceDataset');
    expect(surface.attribution).toEqual(englandCog.englandSurfaceDataset.attribution);
    expect(surface.attribution[0]).toMatchObject({ text: expect.stringMatching(/^© Environment Agency .* surveyed 2016 to 2022$/), licence: 'Open Government Licence v3.0' });
  });

  it('is asked with the ranges, and within the limits, of the terrain', async () => {
    const asked = async (load: typeof loadEnglandCogTerrain, name: string) => {
      const requests: string[] = [];
      const fetch: typeof globalThis.fetch = (input, init) => {
        requests.push(`${init?.method ?? 'GET'} ${new Headers(init?.headers).get('range')}`);
        return serve(TILE, name)(input, init);
      };
      return { result: await load({ bounds: box, fetch }), requests };
    };
    const [terrain, surface] = [await asked(loadEnglandCogTerrain, 'TQ38sw_DTM_1m.tif'), await asked(loadEnglandCogSurface, 'TQ38sw_FZ_DSM_1m.tif')];
    expect(surface.requests).toEqual(terrain.requests);
    expect(surface.result.transport).toEqual(terrain.result.transport);
    expect(await loadEnglandCogSurface({ bounds: [530_000, 180_000, 531_121, 180_100], fetch: () => { throw new Error('not asked'); } }))
      .toMatchObject({ kind: 'gap', code: 'budget-exceeded', transport: { requests: 0 } });
  });

  it('does not download a whole file, and gives up on a tile that is too large to read', async () => {
    const wholeFile = async (_url: unknown, init?: RequestInit) => init?.method === 'HEAD'
      ? new Response(null, { headers: { etag: '"tile"', 'content-length': '90000000' } }) : new Response(new Uint8Array(1000), { status: 200, headers: { etag: '"tile"' } });
    await expect(loadEnglandSurface({ bounds: box, fetch: wholeFile })).rejects.toThrow('TQ38sw_FZ_DSM_1m');
    const block = deflateSync(new Uint8Array(256 * 256 * 4 * 2));
    const file = new Uint8Array(DATA_START + block.length);
    file.set(TILE.subarray(0, DATA_START));
    file.set(block, DATA_START);
    new Uint32Array(file.buffer, COUNTS_START, 400).fill(block.length);
    await expect(loadEnglandSurface({ bounds: box, fetch: serve(file, 'TQ38sw_FZ_DSM_1m.tif') })).rejects.toThrow('more than its declared size');
  });

  it('says that a tile is missing, and ends with the load that asked for it', async () => {
    await expect(loadEnglandSurface({ bounds: box, fetch: async () => new Response(null, { status: 404 }) })).rejects.toThrow('TQ38sw_FZ_DSM_1m: HTTP 404');
    const load = new AbortController();
    const reason = new Error('cancelled by the user');
    await expect(loadEnglandSurface({ bounds: box, signal: load.signal, fetch: async () => { load.abort(reason); throw reason; } })).rejects.toBe(reason);
  });
});
