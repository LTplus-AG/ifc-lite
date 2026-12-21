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

it('P2 enforces shared aggregate request, byte, sample and decode budgets across dateline partitions (#13091)', async () => {
  const first = Uint8Array.from(atob(RASTERS.files.point), c => c.charCodeAt(0));
  const moveLon = (lon: number) => {
    const copy = first.slice();
    const view = new DataView(copy.buffer);
    let changed = 0;
    for (let i = 0; i <= copy.length - 8; i += 1) {
      if (view.getFloat64(i, false) === 7) { view.setFloat64(i, lon, false); changed += 1; }
    }
    expect(changed).toBe(1);
    return copy;
  };
  const westBytes = moveLon(179);
  const eastBytes = moveLon(-180);
  const catalog = [
    { ...ELEVATION_CATALOG[0], id: 'dateline-west', url: 'https://fixture.test/w.tif', etag: '"dw"', byteLength: westBytes.length, bounds: [179, 46, 180, 47] as [number, number, number, number] },
    { ...ELEVATION_CATALOG[0], id: 'dateline-east', url: 'https://fixture.test/e.tif', etag: '"de"', byteLength: eastBytes.length, bounds: [-180, 46, -179, 47] as [number, number, number, number] },
  ];
  const makeFetch = () => vi.fn(async (url: string, init?: RequestInit) => {
    const isEast = url.includes('/e.tif');
    const data = isEast ? eastBytes : westBytes;
    const tag = isEast ? '"de"' : '"dw"';
    const match = /^bytes=(\d+)-(\d+)$/.exec(new Headers(init?.headers).get('Range') ?? '')!;
    const start = Number(match[1]), end = Number(match[2]);
    return new Response(data.slice(start, end + 1), {
      status: 206,
      headers: { ETag: tag, 'Content-Range': `bytes ${start}-${end}/${data.length}`, 'Content-Length': String(end - start + 1) },
    });
  });

  // Unconstrained dateline read decodes both partitions.
  const fullFetch = makeFetch();
  const full = await readCatalogElevationMosaic(catalog, { bounds: [179.5, 46.5, -179.5, 47], splitDateline: true, imageIndex: 0, haloPixels: 0, fetch: fullFetch });
  expect(full.gaps).toEqual([]);
  expect(full.grids).toHaveLength(2);
  const firstTileRequests = fullFetch.mock.calls.filter(c => String(c[0]).includes('/w.tif')).length;
  expect(firstTileRequests).toBeGreaterThan(0);

  // Tight request budget exhausted by partition 1 must permit ZERO extra requests on partition 2.
  const reqFetch = makeFetch();
  const reqCapped = await readCatalogElevationMosaic(catalog, {
    bounds: [179.5, 46.5, -179.5, 47], splitDateline: true, imageIndex: 0, haloPixels: 0,
    fetch: reqFetch, budget: { maxRequests: firstTileRequests },
  });
  expect(reqCapped.transport.requests).toBe(firstTileRequests);
  expect(reqFetch.mock.calls.filter(c => String(c[0]).includes('/e.tif'))).toHaveLength(0);
  expect(reqCapped.gaps.some(gap => gap.code === 'budget-exceeded')).toBe(true);

  // Tight sample and decoded-byte budgets apply cumulatively across both partitions.
  const firstSamples = full.grids[0].width * full.grids[0].height;
  for (const budget of [{ maxSamples: firstSamples }, { maxDecodedBytes: 64 }, { maxBytes: 1500 }]) {
    const capFetch = makeFetch();
    const capped = await readCatalogElevationMosaic(catalog, {
      bounds: [179.5, 46.5, -179.5, 47], splitDateline: true, imageIndex: 0, haloPixels: 0, fetch: capFetch, budget,
    });
    expect(capped.grids.length).toBeLessThan(2);
    expect(capped.gaps.some(gap => gap.code === 'budget-exceeded')).toBe(true);
    expect(capped.transport.bytes).toBeLessThanOrEqual(budget.maxBytes ?? 2 * 1024 * 1024);
  }

  // Service-catalog dateline split charges catalog discovery against the single aggregate request cap.
  const serviceFetch = vi.fn(async () => new Response(JSON.stringify({
    schemaVersion: 1, digest: `sha256:${'a'.repeat(64)}`, revision: 'test', tiles: [],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  const svc = await readElevationMosaic({
    bounds: [179.5, 46.5, -179.5, 47], splitDateline: true, catalog: 'service',
    transport: { kind: 'service', endpoint: 'https://service.test/elevation' },
    budget: { maxRequests: 1 }, fetch: serviceFetch,
  });
  expect(serviceFetch).toHaveBeenCalledTimes(1);
  expect(svc.transport.requests).toBe(1);
  expect(svc.gaps.some(gap => gap.code === 'budget-exceeded')).toBe(true);
});

it.skipIf(process.env.IFC_LITE_LIVE_ELEVATION !== '1')('P2 reads both pinned live adjacent Copernicus objects with original DSM/EGM2008 semantics (#13091)', async () => {
  const result = await readElevationMosaic({ bounds: [7.999, 46.6, 8.001, 46.601], imageIndex: 3, haloPixels: 0 });
  expect(result.gaps).toEqual([]);
  expect(result.grids.map(grid => grid.source.id)).toEqual(ELEVATION_CATALOG.map(source => source.id));
  expect(result.grids.every(grid => grid.source.kind === 'DSM' && grid.frame.verticalCrs === 'EPSG:3855')).toBe(true);
  expect(result.transport.bytes).toBeLessThanOrEqual(2 * 1024 * 1024);
  expect(result.transport.requests).toBeLessThanOrEqual(16);
});
