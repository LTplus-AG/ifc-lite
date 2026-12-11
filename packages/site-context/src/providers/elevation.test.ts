/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest';
import { readElevationWindow } from './elevation.js';
import { readPinnedElevationWindow } from './elevation-read.js';
import { elevationRangeClient } from './elevation-range.js';
import { planElevationWindow } from './elevation-window.js';
import type { ElevationCogSource } from './elevation-types.js';
import RASTERS from './__fixtures__/elevation-rasters.json' with { type: 'json' };
import CONTROL from './__fixtures__/elevation-control.json' with { type: 'json' };

const bytes = (key: keyof typeof RASTERS.files) => Uint8Array.from(atob(RASTERS.files[key]), (c) => c.charCodeAt(0));
function source(data: Uint8Array): ElevationCogSource {
  return {
    id: 'synthetic', url: 'https://example.test/pinned.tif', etag: '"fixed"', byteLength: data.byteLength,
    revision: 'synthetic-test-v1', kind: 'DTM', bounds: [7, 46, 8, 47],
    frame: { crs: 'EPSG:4326', verticalCrs: 'EPSG:3855', horizontalUnitToMetres: null, verticalUnitToMetres: 1, axes: ['east', 'north', 'up'] },
    rights: { display: 'allow', analysis: 'allow', export: 'allow', offline: 'allow', cache: 'allow' },
    attribution: 'Synthetic invariant', modifiedAttribution: null, liabilityNotice: null, noticeClauses: [], termsUrl: 'https://example.test/terms', accuracyMetres: null,
    rightsConditions: [], uncertainty: ['synthetic'], acquisition: null, overviewResampling: 'unknown',
  };
}
function fetchRanges(data: Uint8Array, overrides: { status?: number; etag?: string } = {}) {
  return vi.fn(async (_url: string, init?: RequestInit) => {
    const header = new Headers(init?.headers);
    expect(header.get('If-Match')).toBe('"fixed"');
    const match = /^bytes=(\d+)-(\d+)$/.exec(header.get('Range') ?? '');
    expect(match).not.toBeNull();
    const start = Number(match![1]), end = Number(match![2]);
    return new Response(data.slice(start, end + 1), { status: overrides.status ?? 206, headers: {
      ETag: overrides.etag ?? '"fixed"', 'Content-Range': `bytes ${start}-${end}/${data.byteLength}`, 'Content-Length': String(end - start + 1),
    } });
  });
}

describe('W10 bounded source elevation windows (#13091)', () => {
  it('decodes real synthetic point TIFF centres and retains nodata holes', async () => {
    const data = bytes('point'), fetch = fetchRanges(data);
    const result = await readPinnedElevationWindow(source(data), { bounds: [7, 46.25, 7.75, 47], imageIndex: 0, haloPixels: 0, fetch });
    expect(result.kind).toBe('grid');
    if (result.kind !== 'grid') return;
    expect(result.grid.origin).toEqual([7, 47]); expect(result.grid.spacing).toEqual([.25, -.25]);
    expect([result.grid.width, result.grid.height]).toEqual([4, 4]);
    expect(result.grid.elevations[0]).toBe(10); expect(result.grid.elevations[15]).toBe(160);
    expect(Number.isNaN(result.grid.elevations[5])).toBe(true); expect(result.grid.nodata[5]).toBe(1);
    expect(Array.from(result.grid.nodata).reduce((a, b) => a + b, 0)).toBe(1);
    expect(result.grid.sampling.pixelInterpretation).toBe('point');
    expect(result.transport.bytes).toBeLessThanOrEqual(data.byteLength);
    const projected = source(data); projected.frame = { ...projected.frame, crs: 'EPSG:32632', horizontalUnitToMetres: 1 };
    const refused = await readPinnedElevationWindow(projected, { bounds: [7, 46.25, 7.75, 47], imageIndex: 0, fetch });
    expect(refused.kind).toBe('gap');
    if (refused.kind === 'gap') expect(refused.code).toBe('unsupported-raster');
    expect(refused.transport.requests).toBe(0);
  });
  it('normalizes area-pixel centres and positive row spacing without LV95 assumptions', async () => {
    for (const [key, bounds, expected] of [
      ['area', [7.125, 46.625, 7.375, 46.875], [7.125, 46.875]],
      ['southUp', [7, 46, 7.25, 46.25], [7, 46]],
    ] as const) {
      const data = bytes(key);
      const result = await readPinnedElevationWindow(source(data), { bounds, imageIndex: 0, haloPixels: 0, fetch: fetchRanges(data) });
      expect(result.kind).toBe('grid'); if (result.kind !== 'grid') continue;
      expect(result.grid.origin).toEqual(expected); expect([result.grid.width, result.grid.height]).toEqual([2, 2]);
      expect(result.grid.spacing[1] > 0).toBe(key === 'southUp');
    }
  });
  it('rejects ignored ranges and changed objects before consuming a full response', async () => {
    const data = bytes('point');
    for (const [overrides, code] of [[{status:200}, 'range-unavailable'], [{etag:'"changed"'}, 'source-changed']] as const) {
      const result = await readPinnedElevationWindow(source(data), { bounds:[7,46.5,7.25,47], imageIndex:0, fetch:fetchRanges(data,overrides) });
      expect(result.kind).toBe('gap'); if (result.kind === 'gap') expect(result.code).toBe(code);
      expect(result.transport.bytes).toBe(0);
    }
  });
  it('enforces network, sample and whole-block decoded memory budgets', async () => {
    const data = bytes('point');
    for (const budget of [{maxBytes:1}, {maxSamples:1}, {maxDecodedBytes:1}]) {
      const result = await readPinnedElevationWindow(source(data), { bounds:[7,46.5,7.25,47], imageIndex:0, budget, fetch:fetchRanges(data) });
      expect(result.kind).toBe('gap'); if (result.kind === 'gap') expect(result.code).toBe('budget-exceeded');
    }
    const client = elevationRangeClient(source(data), {maxBytes:10,maxRequests:1,maxSamples:1,maxDecodedBytes:1}, fetchRanges(data));
    await client.get(source(data).url, {headers:{Range:'bytes=0-3'}});
    await expect(client.get(source(data).url, {headers:{Range:'bytes=4-7'}})).rejects.toThrow('budget');
    expect(client.usage).toEqual({requests:1,bytes:4});
  });
  it('reports dateline, polar and finite-tile gaps without assuming zero heights', async () => {
    const fetch=vi.fn(async()=>new Response());
    for (const [bounds,code] of [[[179,0,-179,1],'dateline-split-required'], [[7,86,8,87],'polar-outside-source'], [[9,46,10,47],'outside-source']] as const) {
      const result=await readElevationWindow({bounds,fetch});
      expect(result.kind).toBe('gap'); if(result.kind==='gap')expect(result.code).toBe(code);
    }
    expect(fetch).not.toHaveBeenCalled();
  });
  it('includes bounded halos and exposes clipped borders instead of inventing a seam', () => {
    const planned=planElevationWindow([10,20],[2,-3],4,4,[10,17,12,20],1);
    expect(planned.window).toEqual([0,0,3,3]); expect(planned.haloClipped).toBe(true);
    expect(()=>planElevationWindow([10,20],[0,-3],4,4,[10,17,12,20],1)).toThrow();
  });
});


it.skipIf(process.env.IFC_LITE_LIVE_ELEVATION !== '1')('matches the pinned native GDAL sample window without a full raster download (#13091)', async () => {
  const [west, south, east, north] = CONTROL.bounds;
  const result = await readElevationWindow({ bounds: [west, south, east, north], imageIndex: 3, haloPixels: 0 });
  expect(result.kind).toBe('grid');
  if (result.kind !== 'grid') return;
  expect([result.grid.width, result.grid.height]).toEqual([2, 2]);
  expect(result.grid.origin[0]).toBeCloseTo(CONTROL.rows[0][0], 12);
  expect(result.grid.origin[1]).toBeCloseTo(CONTROL.rows[0][1], 12);
  expect(Array.from(result.grid.elevations)).toEqual(CONTROL.rows.map((row) => row[2]));
  expect(result.grid.frame.verticalCrs).toBe('EPSG:3855');
  expect(result.grid.source.accuracyMetres).toBeNull();
  // Mandatory source metadata, primary GLO-30 licence Article 6(b)/(c), page 2.
  expect(result.grid.source.modifiedAttribution).toBe('produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved');
  expect(result.grid.source.liabilityNotice).toBe('The organisations in charge of the Copernicus programme by law or by delegation do not incur any liability for any use of the Copernicus WorldDEM-30');
  expect(result.grid.source.noticeClauses).toContain('Article 6(b): adapted or modified output notice');
  expect(result.grid.source.uncertainty.length).toBeGreaterThan(0);
  expect(result.transport.requests).toBeLessThanOrEqual(16);
  expect(result.transport.bytes).toBeLessThanOrEqual(2 * 1024 * 1024);
  expect(result.transport.bytes).toBeLessThan(CONTROL.source.byteLength);
});
