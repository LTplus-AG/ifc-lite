/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { loadEnglandContext } from '../src/index.js';
import { englandCogTerrainDataset, loadEnglandCogTerrain } from '../src/providers/england-cog.js';

/** See the README beside the file: heights repeat every 256 samples, with one sample missing in each block. */
const TILE = new Uint8Array(readFileSync(new URL('./fixtures/england-dtm-tile.tif', import.meta.url)));
const [WEST, NORTH] = [530_000, 185_000];
const DATA_START = 3712;
const COUNTS_START = 2112;

/** Serves `file` as the tile west of E 535000. Its eastern neighbour does not exist. */
function serve(file: Uint8Array = TILE): typeof globalThis.fetch {
  return async (input, init) => {
    expect(init).toMatchObject({ credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
    if (!String(input).endsWith('/TQ38sw_DTM_1m.tif')) return new Response(null, { status: 404 });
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
