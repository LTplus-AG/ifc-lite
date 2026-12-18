/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { expect, it, vi } from 'vitest';
import { ELEVATION_CATALOG } from './elevation.js';
import { readCatalogElevationMosaic, readElevationMosaic } from './elevation-mosaic.js';
import RASTERS from './__fixtures__/elevation-rasters.json' with { type: 'json' };

function fixture() {
  const first = Uint8Array.from(atob(RASTERS.files.point), c => c.charCodeAt(0));
  const second = first.slice();
  // The real TIFF fixture's ModelTiepoint longitude is moved one degree east.
  const view = new DataView(second.buffer);
  let changed = 0;
  for (let i = 0; i <= second.length - 8; i += 1) {
    if (view.getFloat64(i, false) === 7) { view.setFloat64(i, 8, false); changed += 1; }
  }
  expect(changed).toBe(1);
  const catalog = ELEVATION_CATALOG.map((source, index) => ({ ...source, byteLength: first.length,
    id: `fixture-${index}`, url: `https://fixture.test/${index}.tif`, etag: `"fixture-${index}"` }));
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const index = url.includes('/1.tif') ? 1 : 0;
    const data = index ? second : first;
    const match = /^bytes=(\d+)-(\d+)$/.exec(new Headers(init?.headers).get('Range') ?? '')!;
    const start = Number(match[1]), end = Number(match[2]);
    expect(new Headers(init?.headers).get('If-Match')).toBe(catalog[index].etag);
    return new Response(data.slice(start, end + 1), { status: 206, headers: { ETag: catalog[index].etag,
      'Content-Range': `bytes ${start}-${end}/${data.length}`, 'Content-Length': String(end - start + 1) } });
  });
  return { catalog, fetch };
}

it('P2 decodes adjacent original grids with independent pins and no artificial seam heights (#13091)', async () => {
  const { catalog, fetch } = fixture();
  const result = await readCatalogElevationMosaic(catalog, { bounds: [7.5, 46.5, 8.25, 47], imageIndex: 0, haloPixels: 0, fetch });
  expect(result.gaps).toEqual([]);
  expect(result.grids).toHaveLength(2);
  expect(result.grids.map(grid => grid.origin[0])).toEqual([7.5, 8]);
  expect(result.grids[0].elevations[0]).toBe(30);
  expect(result.grids[1].elevations[0]).toBe(10);
  expect(result.grids[1].nodata.some(value => value === 1)).toBe(true);
  expect(result.seamPolicy).toBe('independent-grids-no-bridge');
  expect(result.transport.requests).toBe(fetch.mock.calls.length);
});

it('P2 applies aggregate samples, bytes and whole-block decode caps across tiles (#13091)', async () => {
  for (const budget of [{ maxSamples: 8 }, { maxDecodedBytes: 64 }, { maxBytes: 1500 }]) {
    const { catalog, fetch } = fixture();
    const result = await readCatalogElevationMosaic(catalog, { bounds: [7.5, 46.5, 8.25, 47], imageIndex: 0, haloPixels: 0, fetch, budget });
    expect(result.gaps.some(gap => gap.code === 'budget-exceeded')).toBe(true);
    expect(result.transport.bytes).toBeLessThanOrEqual(budget.maxBytes ?? 2 * 1024 * 1024);
    expect(result.grids.length).toBeLessThan(2);
  }
});

it('P2 records uncovered ocean/polar/dateline regions and stops cancelled reads without fetching (#13091)', async () => {
  const fetch = vi.fn(async () => new Response());
  for (const [bounds, code] of [
    [[-30, 0, -29, 1], 'outside-source'], [[7, 86, 8, 87], 'polar-outside-source'],
    [[179, 0, -179, 1], 'dateline-split-required'],
  ] as const) {
    const result = await readElevationMosaic({ bounds, fetch });
    expect(result.grids).toEqual([]); expect(result.gaps[0].code).toBe(code);
  }
  const result = await readElevationMosaic({ bounds: [7.5, 46.5, 8.25, 47], signal: AbortSignal.abort(), fetch });
  expect(result.gaps).toHaveLength(2);
  expect(result.gaps.every(gap => gap.code === 'cancelled')).toBe(true);
  expect(fetch).not.toHaveBeenCalled();
});

it('P2 preserves uncovered request partitions alongside qualified grids (#13091)', async () => {
  const { catalog, fetch } = fixture();
  const result = await readCatalogElevationMosaic(catalog, { bounds: [6.5, 46.5, 7.5, 47], imageIndex: 0, haloPixels: 0, fetch });
  expect(result.grids).toHaveLength(1);
  expect(result.gaps.map(gap => gap.bounds)).toEqual([[6.5, 46.5, 7, 47]]);
});

it.skipIf(process.env.IFC_LITE_LIVE_ELEVATION !== '1')('P2 reads both pinned live adjacent Copernicus objects with original DSM/EGM2008 semantics (#13091)', async () => {
  const result = await readElevationMosaic({ bounds: [7.999, 46.6, 8.001, 46.601], imageIndex: 3, haloPixels: 0 });
  expect(result.gaps).toEqual([]);
  expect(result.grids.map(grid => grid.source.id)).toEqual(ELEVATION_CATALOG.map(source => source.id));
  expect(result.grids.every(grid => grid.source.kind === 'DSM' && grid.frame.verticalCrs === 'EPSG:3855')).toBe(true);
  expect(result.transport.bytes).toBeLessThanOrEqual(2 * 1024 * 1024);
  expect(result.transport.requests).toBeLessThanOrEqual(16);
});
