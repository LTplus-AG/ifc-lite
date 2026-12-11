/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { expect, it, vi } from 'vitest';
import { readElevationMosaic } from './elevation-mosaic.js';
import CATALOG from './elevation-catalog.json' with { type: 'json' };
import RASTERS from './__fixtures__/elevation-rasters.json' with { type: 'json' };

const data = Uint8Array.from(atob(RASTERS.files.point), c => c.charCodeAt(0));
const pin = { ...CATALOG.tiles[0], byteLength: data.length };
const catalog = () => ({ schemaVersion: 1, revision: 'finite-test-snapshot', digest: `sha256:${'a'.repeat(64)}`, tiles: [pin] });
const options = { bounds: [7.1, 46.1, 7.5, 46.9] as const, imageIndex: 0, haloPixels: 0,
  catalog: 'service' as const, transport: { kind: 'service' as const, endpoint: 'https://service.test/elevation' } };

function transport(mutate?: (value: ReturnType<typeof catalog>) => void) {
  return vi.fn(async (url: string) => {
    const request = new URL(url);
    if (request.pathname.endsWith('/catalog')) {
      const body = catalog(); mutate?.(body);
      return Response.json(body);
    }
    const start = Number(request.searchParams.get('start')), end = Number(request.searchParams.get('end'));
    return new Response(data.slice(start, end + 1), { status: 206, headers: { ETag: pin.etag,
      'Content-Range': `bytes ${start}-${end}/${data.length}`, 'Content-Length': String(end - start + 1) } });
  });
}

it('global catalog subset drives the existing TIFF decoder and shares its request budget (#13091)', async () => {
  const fetch = transport();
  const result = await readElevationMosaic({ ...options, fetch });
  expect(result.grids).toHaveLength(1);
  expect(result.grids[0].source.revision).toContain(catalog().digest);
  expect(result.grids[0].elevations.some(value => value === 30)).toBe(true);
  expect(result.transport.requests).toBe(fetch.mock.calls.length);
  const limited = transport();
  const refused = await readElevationMosaic({ ...options, fetch: limited, budget: { maxRequests: 1 } });
  expect(refused.grids).toEqual([]);
  expect(refused.gaps[0].code).toBe('budget-exceeded');
  expect(limited).toHaveBeenCalledTimes(1);
});

it('catalog availability cannot authorize substituted URLs, forged bounds or duplicate source IDs (#13091)', async () => {
  for (const mutate of [
    (value: ReturnType<typeof catalog>) => { value.tiles[0] = { ...pin, url: 'https://attacker.test/raster.tif' }; },
    (value: ReturnType<typeof catalog>) => { value.tiles[0] = { ...pin, bounds: [8, 46, 9, 47] }; },
    (value: ReturnType<typeof catalog>) => { value.tiles.push({ ...pin }); },
  ]) {
    const fetch = transport(mutate);
    const result = await readElevationMosaic({ ...options, fetch });
    expect(result.grids).toEqual([]);
    expect(result.gaps[0].code).toBe('invalid-request');
    expect(fetch).toHaveBeenCalledTimes(1);
  }
});

it('invalid and cancelled discovery never starts network work; oversized catalog bytes are refused (#13091)', async () => {
  const fetch = transport();
  expect((await readElevationMosaic({ ...options, bounds: [179, 0, -179, 1], fetch })).gaps[0].code).toBe('dateline-split-required');
  expect((await readElevationMosaic({ ...options, signal: AbortSignal.abort(), fetch })).gaps[0].code).toBe('cancelled');
  expect(fetch).not.toHaveBeenCalled();
  const oversized = await readElevationMosaic({ ...options, fetch: async () => new Response('x'.repeat(256 * 1024 + 1)) });
  expect(oversized.gaps[0].code).toBe('budget-exceeded');
});
