/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */


import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AMSTERDAM_AHN_TILE, readAhnTerrain, readBgtContext } from '../index.js';

const bounds = [120600, 487100, 120800, 487300] as const;
const raster = readFileSync(new URL('./__fixtures__/amsterdam-ahn.tif', import.meta.url));
const pages: Record<string, string | undefined> = Object.fromEntries(Object.entries(
  JSON.parse(gunzipSync(readFileSync(new URL('./__fixtures__/amsterdam-bgt.json.gz', import.meta.url))).toString('utf-8')),
).map(([key, page]) => [key, JSON.stringify(page)]));
const contentCrs = '<http://www.opengis.net/def/crs/EPSG/0/28992>';

describe('Amsterdam source fixtures', () => {
  // The revert oracle retains the fixture tests and removes the new entry points.
  // Assert their availability before a scenario attempts to call either adapter.
  beforeEach(() => {
    expect(typeof readAhnTerrain).toBe('function');
    expect(typeof readBgtContext).toBe('function');
  });

  const fixtureTile = () => ({ ...AMSTERDAM_AHN_TILE, bounds, byteLength: raster.byteLength, etag: '"test-fixture"' });
  const fetchRaster = vi.fn(async (_url: string, init?: RequestInit) => {
    const request = new Headers(init?.headers);
    const range = /^bytes=(\d+)-(\d+)$/.exec(request.get('range') ?? '');
    if (!range || request.get('if-match') !== fixtureTile().etag) throw new Error('Expected a pinned range request');
    const start = Number(range[1]), end = Number(range[2]);
    return new Response(Uint8Array.from(raster.subarray(start, end + 1)), { status: 206, headers: {
      ETag: fixtureTile().etag, 'Content-Range': `bytes ${start}-${end}/${raster.byteLength}`,
      'Content-Length': String(end - start + 1),
    } });
  });

  it('decodes the original canal cell centres and keeps every GDAL NoData cell unknown', async () => {
    const result = await readAhnTerrain({ bounds, tile: fixtureTile(), fetch: fetchRaster });
    expect(result.kind).toBe('grid');
    if (result.kind !== 'grid') return;
    const { grid } = result;
    expect([grid.width, grid.height]).toEqual([400, 400]);
    expect(grid.origin).toEqual([120600.25, 487299.75]);
    expect(grid.spacing).toEqual([0.5, -0.5]);
    expect(grid.frame).toMatchObject({ crs: 'EPSG:28992', verticalCrs: 'EPSG:5709' });
    expect(grid.elevations[0]).toBeCloseTo(0.951, 6);
    expect(grid.nodata.reduce((missing, value) => missing + value, 0)).toBe(160000 - 39186);
    expect(grid.elevations.every((elevation, index) => Number.isNaN(elevation) === Boolean(grid.nodata[index]))).toBe(true);
    expect(result.transport.requests).toBeGreaterThan(0);
  });

  it('refuses full responses, changed revisions, budget overruns and unqualified coverage', async () => {
    const tile = fixtureTile();
    const full = vi.fn(async () => new Response(null, { headers: { ETag: tile.etag } }));
    expect(await readAhnTerrain({ bounds, tile, fetch: full })).toMatchObject({ kind: 'gap', code: 'range-unavailable' });
    const changed = vi.fn(async () => new Response(null, { status: 412 }));
    expect(await readAhnTerrain({ bounds, tile, fetch: changed })).toMatchObject({ kind: 'gap', code: 'source-changed' });
    const forbidden = vi.fn(async () => { throw new Error('Expected zero requests'); });
    expect(await readAhnTerrain({ bounds, tile, budget: { maxBytes: 1 }, fetch: forbidden })).toMatchObject({ kind: 'gap', code: 'budget-exceeded' });
    expect(await readAhnTerrain({ bounds: [0, 0, 1, 1], tile, fetch: forbidden })).toMatchObject({ kind: 'gap', code: 'outside-source' });
    expect(forbidden).not.toHaveBeenCalled();
  });

  it('follows real PDOK road pages, filters historical records and separates contextual elevations', async () => {
    const fetch = vi.fn(async (href: string) => {
      const url = new URL(href);
      // The archive contains the historic unfiltered GeoJSON service payloads.
      if (url.searchParams.has('filter')) return new Response(null, { status: 400 });
      const collection = url.pathname.split('/').at(-2);
      const cursor = url.searchParams.get('cursor');
      const pageIndex = cursor === 'JHIs|zPIR3g' ? 1 : cursor === 'AQ1WPQ|zPIR3g' ? 2 : 0;
      const data = pages[`${collection}-${pageIndex}`];
      if (!data || (cursor && pageIndex === 0)) throw new Error('Unexpected fixture query');
      return new Response(data, { headers: { 'Content-Crs': contentCrs } });
    });
    const result = await readBgtContext({ bounds, fetch });
    expect(result.gaps).toEqual([]);
    expect(result.source.pages).toHaveLength(6);
    expect(result.transport.requests).toBe(10);
    expect(result.source.license).toBe('CC0-1.0');
    expect(result.excluded).toBe(74);
    const counts = new Map<string, number>();
    for (const { kind } of result.features) counts.set(kind, (counts.get(kind) ?? 0) + 1);
    expect(Object.fromEntries(counts)).toEqual({ water: 5, road: 135, 'bridge-deck': 3, 'bridge-part': 4, tree: 51 });
    expect(result.features.every(f => f.elevation === null && f.version && f.localId)).toBe(true);
    expect(result.features).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'water', display: 'water-level-required' }),
      expect.objectContaining({ kind: 'road', relativeLevel: 0, display: 'terrain-drape-valid-cells-only' }),
      expect.objectContaining({ kind: 'road', relativeLevel: 1, display: 'footprint-only' }),
      expect.objectContaining({ kind: 'bridge-deck', display: 'independent-deck-height-required' }),
      expect.objectContaining({ kind: 'tree', display: 'tree-symbol', geometry: expect.objectContaining({ type: 'Point' }) }),
    ]));
  });

  it('keeps partial coverage explicit when a page changes CRS or expands the query', async () => {
    const fetch = vi.fn(async (href: string) => {
      if (href.includes('/waterdeel/')) return new Response(pages['waterdeel-0']);
      const page = JSON.parse(pages['wegdeel-0'] ?? '{}');
      page.links = [{ rel: 'next', href: new URL('/other', href).href }];
      return Response.json(page, { headers: { 'Content-Crs': contentCrs } });
    });
    const result = await readBgtContext({ bounds, fetch });
    expect(result.gaps).toEqual(expect.arrayContaining([
      { collection: 'waterdeel', message: expect.stringContaining('Content-Crs') },
      { collection: 'wegdeel', message: expect.stringContaining('bounded query') },
    ]));
    expect(result.features.some(f => f.kind === 'road')).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(4);
  });
});
