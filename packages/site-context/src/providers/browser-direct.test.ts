/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import type { CityModelData } from '../city-model.js';
import type { JsonValue } from '../types.js';
import { contextSnapshotFromFootprintIntermediate } from '../footprint-preview.js';
import { readElevationMosaic } from './elevation-mosaic.js';
import { createElevationGridSampler, readPlanetaryElevationCatalog } from './elevation-planetary.js';
import { elevationRangeClient } from './elevation-range.js';
import { prepareTerrainTileSnapshot, readTerrainGround, readTerrainHeight } from './mapterhorn.js';
import { readOvertureFootprints } from './overture.js';
import type { ElevationCogSource, ElevationWindowGrid } from './elevation-types.js';

function terrariumPixels(elevationMetres: number): Uint8ClampedArray {
  const encoded = Math.round((elevationMetres + 32_768) * 256);
  const r = (encoded >> 16) & 0xff;
  const g = (encoded >> 8) & 0xff;
  const b = encoded & 0xff;
  const pixels = new Uint8ClampedArray(512 * 512 * 4);
  for (let i = 0; i < pixels.length; i += 4) {
    pixels[i] = r;
    pixels[i + 1] = g;
    pixels[i + 2] = b;
    pixels[i + 3] = 255;
  }
  return pixels;
}

function fakeHeightGrid(bytes: Uint8Array): CityModelData {
  const input = JSON.parse(new TextDecoder().decode(bytes)) as {
    width: number; height: number; positions: number[][]; valid: boolean[];
    metadata: Record<string, JsonValue>;
  };
  const first = input.positions.find((_, i) => input.valid[i]) ?? [0, 0, 0];
  return {
    version: '2.0',
    complete: input.valid.every(Boolean),
    diagnostics: [],
    metadata: input.metadata,
    features: [{
      id: 'terrain-grid',
      object_type: 'TINRelief',
      parents: [],
      children: [],
      attributes: {},
      origin: [first[0], first[1], first[2]],
      mesh: {
        positions: [0, 0, 0, 10, 0, 0, 0, 10, 0],
        normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
        indices: [0, 1, 2],
        parts: [{ name: 'TINRelief', first_index: 0, index_count: 3, geometry_index: 0, surface_index: 0, boundary_path: [0], lod: '1', semantic: null }],
      },
    }],
  };
}

describe('Mapterhorn browser-direct terrain', () => {
  it('interpolates four adjacent tiles without wrapping beyond a tile row (#13918)', async () => {
    const zooms: number[] = [];
    const sample = await readTerrainGround({
      bounds: [-0.0005, -0.0005, 0.0005, 0.0005],
      crs: 'EPSG:3857',
      fetch: async url => {
        const [, zoom, col, row] = new URL(url).pathname.split('/');
        zooms.push(Number(zoom));
        const half = 2 ** (Number(zoom) - 1);
        const height = (Number(col) < half ? 10 : 20) + (parseInt(row, 10) < half ? 0 : 40);
        return new Response(new Uint8Array([height]));
      },
      decodeTile: async blob => terrariumPixels(new Uint8Array(await blob.arrayBuffer())[0]),
    });
    expect(zooms).toEqual([17, 17, 17, 17]);
    expect(sample(0, 0)).toBe(35);
    const step = 2 * 20_037_508.342789244 / (512 * 2 ** zooms[0]);
    expect(sample(511 * step, 2 * step)).toBe(20);
    expect(sample(-511 * step, -2 * step)).toBe(50);
    expect(sample(513 * step, 2 * step)).toBeNull();
    expect(sample(-513 * step, -2 * step)).toBeNull();
  });

  it('decodes Terrarium heights directly with strict fetch policy and falls back to zoom 12 when high zoom is 404', async () => {
    const requestedUrls: string[] = [];
    const fetchMock = async (url: string, init?: RequestInit): Promise<Response> => {
      expect(init?.redirect).toBe('error');
      expect(init?.credentials).toBe('omit');
      expect(init?.referrerPolicy).toBe('no-referrer');
      requestedUrls.push(url);
      if (!url.includes('/12/')) return new Response(null, { status: 404 });
      return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200, headers: { 'content-type': 'image/webp' } });
    };
    const snapshot = await prepareTerrainTileSnapshot({
      bounds: [8.53, 47.37, 8.54, 47.38],
      decodeTile: async () => terrariumPixels(412.5),
      buildHeightGrid: fakeHeightGrid,
      decoderVersion: 'test-1',
      fetch: fetchMock,
    });
    expect(requestedUrls.some(u => u.startsWith('https://tiles.mapterhorn.com/12/'))).toBe(true);
    expect(snapshot.sources[0].providerId).toBe('mapterhorn');
    expect(snapshot.layers[0].attribution[0].text).toContain('Mapterhorn');
    expect(snapshot.layers[0].attribution[0].text).toContain('Copernicus');
    expect(snapshot.layers[0].complete).toBe(true);
    expect(snapshot.layers[0].issues.some(i => i.code === 'context-heights-approximate')).toBe(true);

    const sample = await readTerrainGround({
      bounds: [8.53, 47.37, 8.54, 47.38],
      crs: 'EPSG:32632',
      decodeTile: async () => terrariumPixels(412.5),
      fetch: fetchMock,
    });
    const z = sample(464_900, 5_246_700);
    expect(z).not.toBeNull();
    expect(Math.abs((z as number) - 412.5)).toBeLessThan(0.01);
  });

  it('interpolates ground height between four different tile pixels', async () => {
    const pixels = terrariumPixels(0);
    // The four pixels around the sample point; every other pixel stays at 0 m.
    for (const [column, row, height] of [[204, 200, 400], [205, 200, 440], [204, 201, 500], [205, 201, 620]]) {
      pixels.set(terrariumPixels(height).subarray(0, 4), (row * 512 + column) * 4);
    }
    const sample = await readTerrainGround({
      bounds: [8.995, 47.37, 9.005, 47.38],
      crs: 'EPSG:32632',
      decodeTile: async () => pixels,
      fetch: async url => (url.includes('/12/') ? new Response(new Uint8Array([1])) : new Response(null, { status: 404 })),
    });
    // Easting 500 000 is 9 E: world pixel 189 / 360 * 512 * 2^12 = 1 101 004.8, or 0.3 past the centre of
    // column 204. The northing is 0.9996 times the meridian arc to 47.37501746853 N, 0.25 past the centre
    // of row 200. North edge 400 + 0.3 * 40 = 412, south edge 500 + 0.3 * 120 = 536, so 412 + 0.25 * 124 = 443.
    expect(sample(500_000, 5_246_839.812012)).toBeCloseTo(443, 2);
  });

  it('takes no height from a transparent or damaged pixel (#14828)', async () => {
    const pixels = terrariumPixels(400);
    const at = (column: number, row: number) => (row * 512 + column) * 4;
    pixels.fill(0, at(204, 200), at(205, 200));
    pixels.set(terrariumPixels(20_000).subarray(0, 4), at(204, 203));
    const read = {
      bounds: [8.995, 47.37, 9.005, 47.38] as const,
      decodeTile: async () => pixels,
      fetch: async (url: string) => (url.includes('/12/') ? new Response(new Uint8Array([1])) : new Response(null, { status: 404 })),
    };
    let valid: boolean[] = [];
    const snapshot = await prepareTerrainTileSnapshot({ ...read, decoderVersion: 'test-1', buildHeightGrid: bytes => {
      const input = JSON.parse(new TextDecoder().decode(bytes)) as { positions: number[][]; valid: boolean[] };
      valid = input.valid;
      expect(input.positions.filter((_, i) => input.valid[i]).every(position => position[2] === 400)).toBe(true);
      return fakeHeightGrid(bytes);
    } });
    expect(valid.filter(known => !known)).toHaveLength(2);
    expect(snapshot.layers[0].complete).toBe(false);
    expect(snapshot.layers[0].coverage.reasons).toEqual(['Some terrain heights for this area are missing or damaged at the source.']);

    const sample = await readTerrainGround({ ...read, crs: 'EPSG:32632' });
    // The point of the interpolation test above, between columns 204 and 205 and rows 200 and 201.
    const [x, y] = [500_000, 5_246_839.812012];
    expect(sample(x, y)).toBeNull();
    // Rows 202 and 203 hold the damaged pixel; rows 201 and 202 are whole. One zoom 12 pixel is about 12.9 m here.
    expect(sample(x, y - 2 * 12.9)).toBeNull();
    expect(sample(x, y - 12.9)).toBeCloseTo(400, 6);
  });

  it('reads the last column of a tile whose neighbours are not published', async () => {
    const sample = await readTerrainGround({
      bounds: [8.608, 47.334, 8.618, 47.344],
      crs: 'EPSG:3857',
      decodeTile: async () => terrariumPixels(412.5),
      fetch: async url => (url.endsWith('/12/2145/1434.webp') ? new Response(new Uint8Array([1])) : new Response(null, { status: 404 })),
    });
    // Centre of the last column and row of tile 2145/1434: only that pixel carries weight.
    const [x, y] = [958_816.5281807147, 5_997_564.541996606];
    expect(sample(x, y)).toBe(412.5);
    // Halfway to the row above (one zoom 12 pixel is 19.1 m), two published pixels share the weight.
    expect(sample(x, y + 9.55)).toBeCloseTo(412.5, 6);
    // One metre further east or south, a pixel of a missing tile carries weight.
    expect(sample(x + 1, y)).toBeNull();
    expect(sample(x, y - 1)).toBeNull();
  });

  it('reads one WGS84 point from the finest published tile and says whether it is a detailed model', async () => {
    const pixels = terrariumPixels(0);
    for (const [column, row, height] of [[204, 200, 400], [205, 200, 440], [204, 201, 500], [205, 201, 620]]) {
      pixels.set(terrariumPixels(height).subarray(0, 4), (row * 512 + column) * 4);
    }
    const urls: string[] = [];
    const at = (zoom: number) => readTerrainHeight({
      lat: 47.37501746853, lon: 9, decodeTile: async () => pixels,
      fetch: async url => {
        urls.push(url);
        return url.includes(`/${zoom}/`) ? new Response(new Uint8Array([1])) : new Response(null, { status: 404 });
      },
    });
    // The same point and pixels as the interpolation above, so 443 m again.
    const worldwide = await at(12);
    expect(worldwide?.height).toBeCloseTo(443, 2);
    expect(worldwide?.detailed).toBe(false);
    expect(worldwide?.attribution.text).toContain('Mapterhorn');
    expect(urls.map(url => Number(url.split('/')[3]))).toEqual([17, 16, 15, 14, 13, 12]);
    expect((await at(14))?.detailed).toBe(true);
  });

  it('gives no point height where no tile is published, and rejects when the service fails', async () => {
    const at = (lat: number, status: number) => readTerrainHeight({
      lat, lon: 8.54, decodeTile: async () => terrariumPixels(100), fetch: async () => new Response(null, { status }),
    });
    expect(await at(47.37, 404)).toBeNull();
    expect(await at(89, 200)).toBeNull();
    await expect(at(47.37, 503)).rejects.toThrow(/HTTP 503/);
  });

  it('gives no point height when a pixel it uses is damaged, however little that pixel weighs', async () => {
    const at = async (damaged: readonly [number, number]) => {
      const pixels = terrariumPixels(400);
      // Alone it is no height on land; mixed in at 7.5 % it would give 182.5 m, which looks like one.
      pixels.set(terrariumPixels(-2500).subarray(0, 4), (damaged[1] * 512 + damaged[0]) * 4);
      return readTerrainHeight({
        lat: 47.37501746853, lon: 9, decodeTile: async () => pixels,
        fetch: async url => (url.includes('/12/') ? new Response(new Uint8Array([1])) : new Response(null, { status: 404 })),
      });
    };
    // Columns 204 and 205, rows 200 and 201 surround the point (see above); 205/201 weighs 0.3 * 0.25.
    expect(await at([205, 201])).toBeNull();
    expect((await at([206, 201]))?.height).toBe(400);
  });

  it('reads points at the date line, from the tiles on both sides of it', async () => {
    const columns: string[] = [];
    // The westernmost tile of the world lies at 100 m, the easternmost at 300 m.
    const at = (lon: number) => {
      return readTerrainHeight({
        lat: 66.5, lon, decodeTile: async blob => terrariumPixels((await blob.text()) === 'east' ? 300 : 100),
        fetch: async url => {
          const [zoom, x] = url.split('/').slice(3).map(Number);
          if (zoom !== 12) return new Response(null, { status: 404 });
          columns.push(`${x}`);
          return x === 0 || x === 4095 ? new Response(x === 0 ? 'west' : 'east') : new Response(null, { status: 404 });
        },
      });
    };
    for (const lon of [180, -180]) expect((await at(lon))?.height).toBeCloseTo(200, 6);
    // One zoom 12 pixel spans 0.0001717 degrees; half of one from the line, a single pixel counts.
    expect((await at(179.9999999))?.height).toBeCloseTo(200, 0);
    expect((await at(-179.9999999))?.height).toBeCloseTo(200, 0);
    expect((await at(179.9998))?.height).toBeCloseTo(300, 6);
    expect((await at(-179.9998))?.height).toBeCloseTo(100, 6);
    expect(new Set(columns)).toEqual(new Set(['0', '4095']));
    expect(await at(180.1)).toBeNull();
  });

  it('asks only for tiles with a pixel that counts, so an unpublished neighbour does not cost the detail', async () => {
    for (const [lon, own] of [[179.99999731779099, 2 ** 17 - 1], [-179.99999731779099, 0]]) {
      const columns = new Set<number>();
      // Exactly on the centre of the outermost zoom 17 pixel: the one across the date line weighs nothing.
      const found = await readTerrainHeight({
        lat: 30, lon, decodeTile: async blob => terrariumPixels(Number(await blob.text())),
        fetch: async url => {
          const [zoom, x] = url.split('/').slice(3).map(Number);
          if (zoom === 17) columns.add(x);
          if (zoom === 17 && x === own) return new Response('100');
          return zoom === 12 ? new Response('200') : new Response(null, { status: 404 });
        },
      });
      expect(found).toMatchObject({ height: 100, detailed: true });
      expect([...columns]).toEqual([own]);
    }
  });

  it('gives a point height or none right up to the latitude limit', async () => {
    for (const lat of [84.9999999995, -84.9999999995]) {
      const at = (status: number) => readTerrainHeight({
        lat, lon: 8.54, decodeTile: async () => terrariumPixels(100), fetch: async () => new Response(status === 200 ? 'tile' : null, { status }),
      });
      expect((await at(200))?.height).toBeCloseTo(100, 6);
      expect(await at(404)).toBeNull();
    }
  });

  it('does not take a transparent pixel for a height', async () => {
    const at = (column: number) => {
      const pixels = terrariumPixels(400);
      pixels[(201 * 512 + column) * 4 + 3] = 0;
      return readTerrainHeight({
        lat: 47.37501746853, lon: 9, decodeTile: async () => pixels,
        fetch: async url => (url.includes('/12/') ? new Response(new Uint8Array([1])) : new Response(null, { status: 404 })),
      });
    };
    expect(await at(205)).toBeNull();
    expect((await at(206))?.height).toBe(400);
  });

  it('rejects when the read is cancelled or times out while a tile is being decoded', async () => {
    const cancelledRead = () => {
      const controller = new AbortController();
      return {
        bounds: [8.53, 47.37, 8.54, 47.38] as const,
        signal: controller.signal,
        decodeTile: async () => { controller.abort(new Error('user cancelled')); return terrariumPixels(100); },
        fetch: async () => new Response(new Uint8Array(4)),
      };
    };
    await expect(readTerrainGround({ ...cancelledRead(), crs: 'EPSG:32632' })).rejects.toThrow(/user cancelled/);
    await expect(prepareTerrainTileSnapshot({ ...cancelledRead(), buildHeightGrid: fakeHeightGrid, decoderVersion: 'test-1' }))
      .rejects.toThrow(/user cancelled/);
    // The reader's own time limit counts too, without any signal from the caller.
    await expect(readTerrainGround({
      ...cancelledRead(), signal: undefined, crs: 'EPSG:32632', timeoutMs: 40,
      decodeTile: async () => { await new Promise(resolve => { setTimeout(resolve, 120); }); return terrariumPixels(100); },
    })).rejects.toThrow(/timeout/i);
  });

  it('rejects oversized tile bytes, polar bounds, all-404 areas, and honours AbortSignal', async () => {
    await expect(prepareTerrainTileSnapshot({
      bounds: [8, 86, 8.1, 86.1],
      decodeTile: async () => terrariumPixels(0),
      buildHeightGrid: fakeHeightGrid,
      decoderVersion: 'test-1',
    })).rejects.toThrow(/finite site bounds/);

    await expect(prepareTerrainTileSnapshot({
      bounds: [8.53, 47.37, 8.54, 47.38],
      budget: { maxTileBytes: 2 },
      decodeTile: async () => terrariumPixels(100),
      buildHeightGrid: fakeHeightGrid,
      decoderVersion: 'test-1',
      fetch: async () => new Response(new Uint8Array(8), { status: 200 }),
    })).rejects.toThrow(/byte budget/);

    await expect(prepareTerrainTileSnapshot({
      bounds: [8.53, 47.37, 8.54, 47.38],
      decodeTile: async () => terrariumPixels(100),
      buildHeightGrid: fakeHeightGrid,
      decoderVersion: 'test-1',
      fetch: async () => new Response(null, { status: 404 }),
    })).rejects.toThrow(/No terrain is published/);

    const ac = new AbortController();
    ac.abort(new Error('user cancelled'));
    let calls = 0;
    await expect(prepareTerrainTileSnapshot({
      bounds: [8.53, 47.37, 8.54, 47.38],
      signal: ac.signal,
      decodeTile: async () => terrariumPixels(100),
      buildHeightGrid: fakeHeightGrid,
      decoderVersion: 'test-1',
      fetch: async () => { calls++; return new Response(new Uint8Array(4), { status: 200 }); },
    })).rejects.toThrow(/user cancelled/);
    expect(calls).toBe(0);
  });
});

describe('Planetary Computer Copernicus GLO-30 catalog & signed range transport', () => {
  it('pins tiles with anonymous SAS token without leaking token into source URL or revision', async () => {
    const expiry = new Date(Date.now() + 60 * 60_000).toISOString();
    let tokenCalls = 0;
    const fetchMock = async (url: string, init?: RequestInit): Promise<Response> => {
      expect(init?.redirect).toBe('error');
      expect(init?.credentials).toBe('omit');
      if (url.startsWith('https://planetarycomputer.microsoft.com/')) {
        tokenCalls++;
        return new Response(JSON.stringify({ token: 'se=2099&sig=abc123', 'msft:expiry': expiry }), { status: 200 });
      }
      expect(init?.method).toBe('HEAD');
      expect(url).toContain('?se=2099&sig=abc123');
      return new Response(null, { status: 200, headers: { etag: '"0x8D1234"', 'content-length': '1048576', 'last-modified': 'Wed, 01 Jan 2025 00:00:00 GMT' } });
    };
    const usage = { requests: 0, bytes: 0, reservedBytes: 0 };
    const first = await readPlanetaryElevationCatalog({ bounds: [8.5, 47.3, 8.6, 47.4], fetch: fetchMock }, new AbortController().signal, usage);
    expect(first.sources).toHaveLength(1);
    expect(first.sources[0].id).toBe('Copernicus_DSM_COG_10_N47_00_E008_00_DEM');
    expect(first.sources[0].url).not.toContain('sig=');
    expect(first.sources[0].revision).not.toContain('sig=');
    expect(first.transport).toEqual({ kind: 'signed', token: 'se=2099&sig=abc123' });

    // Token is cached for the same fetch instance on subsequent calls.
    await readPlanetaryElevationCatalog({ bounds: [8.5, 47.3, 8.6, 47.4], fetch: fetchMock }, new AbortController().signal, usage);
    expect(tokenCalls).toBe(1);
  });

  it('preserves W2 shared budget across dateline split partitions', async () => {
    let calls = 0;
    const result = await readElevationMosaic({
      bounds: [179.9, 10.1, -179.9, 10.2],
      splitDateline: true,
      catalog: 'planetary-computer',
      budget: { maxRequests: 1 },
      fetch: async () => {
        calls++;
        return new Response(JSON.stringify({ token: 'se=2099&sig=tok', 'msft:expiry': new Date(Date.now() + 3_600_000).toISOString() }), { status: 200 });
      },
    });
    expect(calls).toBe(1);
    expect(result.grids).toHaveLength(0);
    expect(result.gaps.every(g => g.code === 'budget-exceeded')).toBe(true);
  });

  it('allows Azure signed 206 responses without Content-Range while still pinning ETag and length', async () => {
    const source: ElevationCogSource = {
      id: 'Copernicus_DSM_COG_10_N47_00_E008_00_DEM',
      url: 'https://elevationeuwest.blob.core.windows.net/copernicus-dem/COP30_hh/Copernicus_DSM_COG_10_N47_00_E008_00_DEM.tif',
      etag: '"0x8D1234"',
      byteLength: 100,
      revision: 'test',
      kind: 'DSM',
      bounds: [8, 47, 9, 48],
      frame: { crs: 'EPSG:4326', verticalCrs: 'EPSG:3855', horizontalUnitToMetres: null, verticalUnitToMetres: 1, axes: ['east', 'north', 'up'] },
      rights: { display: 'allow', analysis: 'allow', export: 'allow', offline: 'allow', cache: 'allow' },
      attribution: 'Copernicus',
      modifiedAttribution: null,
      liabilityNotice: null,
      noticeClauses: [],
      termsUrl: 'https://example.test',
      rightsConditions: [],
      accuracyMetres: null,
      uncertainty: [],
      acquisition: null,
      overviewResampling: 'provider-average',
    };
    const client = elevationRangeClient(
      source,
      { maxRequests: 4, maxBytes: 1024, maxSamples: 1024, maxDecodedBytes: 1024 },
      async (url, init) => {
        expect(url).toBe(`${source.url}?sas=ok`);
        expect(init?.redirect).toBe('error');
        return new Response(new Uint8Array([10, 20, 30, 40]), {
          status: 206,
          headers: { etag: source.etag, 'content-length': '4' },
        });
      },
      undefined,
      { kind: 'signed', token: 'sas=ok' },
    );
    const resp = await client.get(source.url, { headers: { Range: 'bytes=0-3' } });
    expect(new Uint8Array(resp.body)).toEqual(new Uint8Array([10, 20, 30, 40]));
  });

  it('samples projected coordinates bilinearly from elevation grids', async () => {
    const grid: ElevationWindowGrid = {
      width: 2,
      height: 2,
      origin: [8.5, 47.4],
      spacing: [0.1, -0.1],
      elevations: new Float32Array([400, 440, 500, 620]),
      nodata: new Uint8Array([0, 0, 0, 0]),
      frame: { crs: 'EPSG:4326', verticalCrs: 'EPSG:3855', horizontalUnitToMetres: null, verticalUnitToMetres: 1, axes: ['east', 'north', 'up'] },
      source: {} as ElevationCogSource,
      sampling: { imageIndex: 0, pixelInterpretation: 'area', resampling: 'none', overviewResampling: 'provider-average', haloClipped: false },
    };
    const sampler = await createElevationGridSampler([grid], 'EPSG:32632');
    // PROJ (cs2cs EPSG:32632 EPSG:4326) puts this point at 8.549845631716 E, 47.348580350110 N, so
    // fx = 0.4984563 and fy = 0.5141965. North edge 400 + 40 fx = 419.93825, south edge
    // 500 + 120 fx = 559.81476, and between them 419.93825 + fy * 139.87651 = 491.86226.
    const z = sampler(466_000, 5_244_000);
    expect(z).toBeCloseTo(491.86226, 3);
    // Only contributing samples matter. A later grid can fill a hole (#13918).
    const backup = { ...grid, elevations: new Float32Array(4).fill(123), nodata: new Uint8Array(4) };
    const geographic = await createElevationGridSampler([grid, backup], 'EPSG:4326');
    grid.nodata[3] = 1;
    expect(geographic(8.5, 47.4)).toBe(400);
    expect(geographic(8.55, 47.35)).toBeCloseTo(123, 10);
    grid.nodata[3] = 0;
    grid.elevations[3] = NaN;
    expect(sampler(466_000, 5_244_000)).toBeNull();
    grid.elevations[3] = 620;
    expect(sampler(466_000, 5_244_000)).toBe(z);
    // RD New is up to 170 m off without its datum grid, so no ground is read for it.
    await expect(createElevationGridSampler([grid], 'EPSG:28992')).rejects.toThrow(/required-grid-unavailable/);
  });
});

describe('Overture browser-direct security & footprint parts', () => {
  it('rejects oversized bounds, traversal URLs, and disallowed S3 hosts', async () => {
    await expect(readOvertureFootprints({
      bounds: [8, 47, 8.5, 47.5],
      parseCityJson: () => { throw new Error('should not parse'); },
    })).rejects.toThrow(/at most 0\.25 degrees/);

    await expect(readOvertureFootprints({
      bounds: [8.53, 47.37, 8.54, 47.38],
      parseCityJson: () => { throw new Error('should not parse'); },
      fetch: async (url) => {
        if (url.endsWith('/catalog.json')) return new Response(JSON.stringify({ latest: '2026-12-01.0' }), { status: 200 });
        if (url.endsWith('/collection.json')) {
          return new Response(JSON.stringify({
            extent: { spatial: { bbox: [[-180, -90, 180, 90], [8, 47, 9, 48]] } },
            links: [{ rel: 'item', href: 'https://stac.overturemaps.org/2026-12-01.0/../evil/item.json' }],
          }), { status: 200 });
        }
        throw new Error(`unexpected ${url}`);
      },
    })).rejects.toThrow(/unexpected URL/);

    await expect(readOvertureFootprints({
      bounds: [8.53, 47.37, 8.54, 47.38],
      parseCityJson: () => { throw new Error('should not parse'); },
      fetch: async (url) => {
        if (url.endsWith('/catalog.json')) return new Response(JSON.stringify({ latest: '2026-12-01.0' }), { status: 200 });
        if (url.endsWith('/collection.json')) {
          return new Response(JSON.stringify({
            extent: { spatial: { bbox: [[-180, -90, 180, 90], [8, 47, 9, 48]] } },
            links: [{ rel: 'item', href: 'https://stac.overturemaps.org/2026-12-01.0/buildings/building/part-0.json' }],
          }), { status: 200 });
        }
        return new Response(JSON.stringify({ assets: { aws: { href: 'https://evil.example/release/2026-12-01.0/part.parquet' } } }), { status: 200 });
      },
    })).rejects.toThrow(/unexpected URL/);
  });

  it('replaces parent building outline with child BuildingParts and estimates height from source_num_floors', async () => {
    const extrudedInputs: Array<{ id: string; height: { kind: string; height_m: number } }> = [];
    const model: CityModelData = {
      version: '2.0',
      complete: true,
      diagnostics: [],
      metadata: {
        artifact_kind: 'context-footprint-intermediate-v1',
        horizontal_crs: 'OGC:CRS84',
        height_reference: 'unknown',
        massing: 'disabled',
        trusted_placement: false,
      },
      features: [
        {
          id: 'parent-bldg',
          object_type: 'Building',
          parents: [],
          children: ['part-1'],
          attributes: { source_wkb_hex: '010300000000000000', source_height: 20, source_min_height: 0 },
          origin: [8, 47, 0],
          mesh: {
            positions: [0, 0, 0, 0.0002, 0, 0, 0.0002, 0.0002, 0, 0, 0.0002, 0],
            normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
            indices: [0, 1, 2, 0, 2, 3],
            parts: [{ name: 'GroundSurface', first_index: 0, index_count: 6, geometry_index: 0, surface_index: 0, boundary_path: [0], lod: '0', semantic: null }],
          },
        },
        {
          id: 'part-1',
          object_type: 'BuildingPart',
          parents: ['parent-bldg'],
          children: [],
          attributes: { source_wkb_hex: '010300000000000000', source_height: null, source_min_height: 0, source_num_floors: 4 },
          origin: [8, 47, 0],
          mesh: {
            positions: [0, 0, 0, 0.0001, 0, 0, 0.0001, 0.0001, 0, 0, 0.0001, 0],
            normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
            indices: [0, 1, 2, 0, 2, 3],
            parts: [{ name: 'GroundSurface', first_index: 0, index_count: 6, geometry_index: 0, surface_index: 0, boundary_path: [0], lod: '0', semantic: null }],
          },
        },
      ],
    };
    const snapshot = await contextSnapshotFromFootprintIntermediate(
      model,
      { id: 'overture:test', name: 'Overture test' },
      'EPSG:32632',
      {
        mode: 'estimated',
        extrude: (json) => {
          const reqs = JSON.parse(json) as Array<{ id: string; height: { kind: string; height_m: number } }>;
          extrudedInputs.push(...reqs);
          return JSON.stringify(reqs.map(req => ({
            id: req.id,
            origin: [0, 0, 0],
            positions: [0, 0, 0, 1, 0, 0, 0, 1, req.height.height_m],
            normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
            indices: [0, 1, 2],
            parts: [{ name: 'WallSurface', first_index: 0, index_count: 3 }],
            estimated: req.height.kind === 'estimated',
            height_provenance: req.height.kind,
            height_m: req.height.height_m,
            min_height_m: 0,
          })));
        },
      },
    );
    expect(extrudedInputs).toHaveLength(1);
    expect(extrudedInputs[0].id).toBe('part-1');
    expect(extrudedInputs[0].height.kind).toBe('estimated');
    expect(extrudedInputs[0].height.height_m).toBeCloseTo(4 * 3.2, 5);
    const parent = snapshot.layers[0].features.find(f => f.sourceObjectId === 'parent-bldg')!;
    const part = snapshot.layers[0].features.find(f => f.sourceObjectId === 'part-1')!;
    expect(parent.mesh).toBeNull();
    expect(part.mesh).not.toBeNull();
    expect(snapshot.layers[0].issues.some(i => i.code === 'context-heights-approximate')).toBe(true);
  });

  function wkbSquare(lon: number, lat: number, size = 0.0002): Uint8Array {
    const pts: Array<[number, number]> = [
      [lon, lat], [lon + size, lat], [lon + size, lat + size], [lon, lat + size], [lon, lat],
    ];
    const buf = new ArrayBuffer(1 + 4 + 4 + 4 + pts.length * 16);
    const dv = new DataView(buf);
    dv.setUint8(0, 1); // little-endian
    dv.setUint32(1, 3, true); // Polygon
    dv.setUint32(5, 1, true); // 1 ring
    dv.setUint32(9, pts.length, true);
    pts.forEach(([x, y], i) => {
      dv.setFloat64(13 + i * 16, x, true);
      dv.setFloat64(13 + i * 16 + 8, y, true);
    });
    return new Uint8Array(buf);
  }

  interface OvertureTestRow {
    id: string;
    height?: number | null;
    min_height?: number | null;
    num_floors?: number | null;
    is_underground?: boolean;
    geometry?: Uint8Array | null;
    has_parts?: boolean;
    bbox: { xmin: number; ymin: number; xmax: number; ymax: number };
  }

  function buildOvertureParquet(rows: OvertureTestRow[], padBytes = 0): Uint8Array {
    const bytes: number[] = [];
    const lastField: number[] = [0];
    const varint = (n: number) => {
      let v = BigInt(n);
      while (v >= 0x80n) { bytes.push(Number((v & 0x7fn) | 0x80n)); v >>= 7n; }
      bytes.push(Number(v));
    };
    const zigzag = (n: number) => { const v = BigInt(n); varint(Number((v << 1n) ^ (v >> 63n))); };
    const field = (id: number, type: number) => {
      const prev = lastField[lastField.length - 1];
      const delta = id - prev;
      if (delta > 0 && delta <= 15) bytes.push((delta << 4) | type);
      else { bytes.push(type); zigzag(id); }
      lastField[lastField.length - 1] = id;
    };
    const i32 = (id: number, v: number) => { field(id, 5); zigzag(v); };
    const i64 = (id: number, v: number) => { field(id, 6); zigzag(v); };
    const bin = (id: number, buf: Uint8Array) => { field(id, 8); varint(buf.length); for (const b of buf) bytes.push(b); };
    const str = (id: number, s: string) => bin(id, new TextEncoder().encode(s));
    const struct = (id: number | null, fn: () => void) => {
      if (id !== null) field(id, 12);
      lastField.push(0); fn(); bytes.push(0); lastField.pop();
    };
    const list = <T,>(id: number, elemType: number, items: T[], fn: (item: T) => void) => {
      field(id, 9);
      if (items.length < 15) bytes.push((items.length << 4) | elemType);
      else { bytes.push(0xf0 | elemType); varint(items.length); }
      for (const item of items) fn(item);
    };
    const concat = (...parts: Uint8Array[]) => {
      const out = new Uint8Array(parts.reduce((s, p) => s + p.byteLength, 0));
      let o = 0; for (const p of parts) { out.set(p, o); o += p.byteLength; } return out;
    };
    const encodePage = (type: number, values: Array<unknown>): Uint8Array => {
      const nonNull = values.filter(v => v !== null && v !== undefined);
      let data: Uint8Array;
      if (type === 0) {
        data = new Uint8Array(Math.ceil(nonNull.length / 8));
        nonNull.forEach((v, i) => { if (v) data[i >> 3] |= 1 << (i & 7); });
      } else if (type === 1) {
        data = new Uint8Array(nonNull.length * 4);
        const dv = new DataView(data.buffer);
        nonNull.forEach((v, i) => dv.setInt32(i * 4, v as number, true));
      } else if (type === 5) {
        data = new Uint8Array(nonNull.length * 8);
        const dv = new DataView(data.buffer);
        nonNull.forEach((v, i) => dv.setFloat64(i * 8, v as number, true));
      } else {
        const bufs = nonNull.map(v => typeof v === 'string' ? new TextEncoder().encode(v) : v as Uint8Array);
        data = new Uint8Array(bufs.reduce((s, b) => s + 4 + b.byteLength, 0));
        const dv = new DataView(data.buffer);
        let o = 0; for (const b of bufs) { dv.setUint32(o, b.byteLength, true); data.set(b, o + 4); o += 4 + b.byteLength; }
      }
      const bits = new Uint8Array(Math.ceil(values.length / 8));
      values.forEach((v, i) => { if (v !== null && v !== undefined) bits[i >> 3] |= 1 << (i & 7); });
      const rle = new Uint8Array(1 + bits.length);
      rle[0] = (Math.ceil(values.length / 8) << 1) | 1;
      rle.set(bits, 1);
      const def = new Uint8Array(4 + rle.length);
      new DataView(def.buffer).setUint32(0, rle.length, true);
      def.set(rle, 4);
      const payload = concat(def, data);
      bytes.length = 0; lastField.length = 1; lastField[0] = 0;
      struct(null, () => {
        i32(1, 0); i32(2, payload.byteLength); i32(3, payload.byteLength);
        struct(5, () => { i32(1, values.length); i32(2, 0); i32(3, 3); i32(4, 3); });
      });
      return concat(new Uint8Array(bytes), payload);
    };

    const magic = new TextEncoder().encode('PAR1');
    const cols = [
      { path: ['id'], type: 6, values: rows.map(r => r.id) },
      { path: ['height'], type: 5, values: rows.map(r => r.height ?? null) },
      { path: ['min_height'], type: 5, values: rows.map(r => r.min_height ?? null) },
      { path: ['num_floors'], type: 1, values: rows.map(r => r.num_floors ?? null) },
      { path: ['is_underground'], type: 0, values: rows.map(r => r.is_underground ?? false) },
      { path: ['sources'], type: 6, values: rows.map(() => null) },
      { path: ['geometry'], type: 6, values: rows.map(r => r.geometry ?? null) },
      { path: ['has_parts'], type: 0, values: rows.map(r => r.has_parts ?? false) },
      { path: ['bbox', 'xmin'], type: 5, values: rows.map(r => r.bbox.xmin) },
      { path: ['bbox', 'ymin'], type: 5, values: rows.map(r => r.bbox.ymin) },
      { path: ['bbox', 'xmax'], type: 5, values: rows.map(r => r.bbox.xmax) },
      { path: ['bbox', 'ymax'], type: 5, values: rows.map(r => r.bbox.ymax) },
    ];
    const parts: Uint8Array[] = [magic];
    let offset = 4;
    const chunks: Array<{ col: typeof cols[number]; offset: number; size: number }> = [];
    for (const col of cols) {
      const page = encodePage(col.type, col.values);
      chunks.push({ col, offset, size: page.byteLength });
      parts.push(page);
      offset += page.byteLength;
    }
    if (padBytes > 0) { parts.push(new Uint8Array(padBytes)); offset += padBytes; }
    bytes.length = 0; lastField.length = 1; lastField[0] = 0;
    const schema: Array<{ name: string; type?: number; rep?: number; num_children?: number; converted?: number }> = [
      { name: 'root', num_children: 9 },
      { name: 'id', type: 6, rep: 1, converted: 0 },
      { name: 'height', type: 5, rep: 1 },
      { name: 'min_height', type: 5, rep: 1 },
      { name: 'num_floors', type: 1, rep: 1 },
      { name: 'is_underground', type: 0, rep: 1 },
      { name: 'sources', type: 6, rep: 1, converted: 0 },
      { name: 'geometry', type: 6, rep: 1 },
      { name: 'has_parts', type: 0, rep: 1 },
      { name: 'bbox', rep: 0, num_children: 4 },
      { name: 'xmin', type: 5, rep: 1 },
      { name: 'ymin', type: 5, rep: 1 },
      { name: 'xmax', type: 5, rep: 1 },
      { name: 'ymax', type: 5, rep: 1 },
    ];
    struct(null, () => {
      i32(1, 1);
      list(2, 12, schema, (el) => struct(null, () => {
        if (el.type !== undefined) i32(1, el.type);
        if (el.rep !== undefined) i32(3, el.rep);
        str(4, el.name);
        if (el.num_children !== undefined) i32(5, el.num_children);
        if (el.converted !== undefined) i32(6, el.converted);
      }));
      i64(3, rows.length);
      list(4, 12, [chunks], (group) => struct(null, () => {
        list(1, 12, group, (c) => struct(null, () => {
          i64(2, c.offset);
          struct(3, () => {
            i32(1, c.col.type);
            list(2, 5, [0], (e) => zigzag(e));
            list(3, 8, c.col.path, (s) => {
              const b = new TextEncoder().encode(s);
              varint(b.length);
              for (const x of b) bytes.push(x);
            });
            i32(4, 0); i64(5, rows.length); i64(6, c.size); i64(7, c.size); i64(9, c.offset);
          });
        }));
        i64(2, group.reduce((s, c) => s + c.size, 0));
        i64(3, rows.length);
      }));
    });
    const footer = new Uint8Array(bytes);
    const footLen = new Uint8Array(4);
    new DataView(footLen.buffer).setUint32(0, footer.byteLength, true);
    return concat(...parts, footer, footLen, magic);
  }

  function parseIntermediateCityJson(bytes: Uint8Array): CityModelData {
    const doc = JSON.parse(new TextDecoder().decode(bytes)) as {
      version: string;
      metadata: CityModelData['metadata'];
      CityObjects: Record<string, {
        type: string;
        attributes: CityModelData['features'][number]['attributes'];
        geometry: Array<{ boundaries: number[][][] }>;
      }>;
      vertices: number[][];
    };
    const features = Object.entries(doc.CityObjects).map(([id, obj]) => {
      const ring = obj.geometry[0].boundaries[0][0].map(idx => doc.vertices[idx]);
      const origin: [number, number, number] = [ring[0][0], ring[0][1], 0];
      const positions = ring.slice(0, 4).flatMap(([x, y]) => [x - origin[0], y - origin[1], 0]);
      return {
        id,
        object_type: obj.type,
        parents: [],
        children: [],
        attributes: obj.attributes,
        origin,
        mesh: {
          positions,
          normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
          indices: [0, 1, 2, 0, 2, 3],
          parts: [{ name: 'GroundSurface', first_index: 0, index_count: 6, geometry_index: 0, surface_index: 0, boundary_path: [0], lod: '0', semantic: null }],
        },
      };
    });
    return { version: doc.version, complete: true, diagnostics: [], metadata: doc.metadata, features };
  }

  function rangeResponse(parquet: Uint8Array, rangeHeader: string, etag = '"pq-1"'): Response {
    const suffix = /^bytes=-(\d+)$/.exec(rangeHeader);
    const explicit = /^bytes=(\d+)-(\d+)$/.exec(rangeHeader);
    let start: number, end: number;
    if (suffix) {
      const len = Math.min(Number(suffix[1]), parquet.byteLength);
      start = parquet.byteLength - len;
      end = parquet.byteLength - 1;
    } else if (explicit) {
      start = Number(explicit[1]);
      end = Number(explicit[2]);
    } else {
      throw new Error(`unexpected Range header: ${rangeHeader}`);
    }
    const slice = parquet.slice(start, end + 1);
    return new Response(slice, {
      status: 206,
      headers: {
        etag,
        'content-range': `bytes ${start}-${end}/${parquet.byteLength}`,
        'content-length': String(slice.byteLength),
      },
    });
  }

  function createBarrier(parties: number): () => Promise<void> {
    let arrived = 0;
    let release!: () => void;
    const ready = new Promise<void>(resolve => { release = resolve; });
    return async () => {
      arrived += 1;
      if (arrived >= parties) release();
      await ready;
    };
  }

  it('bounds concurrent JSON reads against the shared byte budget without rejecting valid small concurrent responses', async () => {
    const release = '2026-12-01.0';
    const padTo = (obj: Record<string, unknown>, targetBytes: number): Uint8Array<ArrayBuffer> => {
      const base = JSON.stringify(obj);
      const extra = Math.max(0, targetBytes - base.length - 12);
      const text = JSON.stringify({ ...obj, pad: 'x'.repeat(extra) });
      const encoded = new TextEncoder().encode(text);
      const out = new Uint8Array(new ArrayBuffer(encoded.byteLength));
      out.set(encoded);
      return out;
    };

    // Over-budget concurrent JSON (64 + 600 + 600 = 1264 > 1024), streamed in chunks without Content-Length.
    const bothCollectionsInFlight = createBarrier(2);
    const overBody = padTo({
      extent: { spatial: { bbox: [[-180, -90, 180, 90], [0, 0, 1, 1]] } },
      links: [{ rel: 'item', href: `https://stac.overturemaps.org/${release}/buildings/building/part-0.json` }],
    }, 600);
    await expect(readOvertureFootprints({
      bounds: [8.53, 47.37, 8.54, 47.38],
      budget: { maxBytes: 1024 },
      parseCityJson: () => { throw new Error('should not parse'); },
      fetch: async (url) => {
        if (url.endsWith('/catalog.json')) {
          return new Response(padTo({ latest: release }, 64), { status: 200 });
        }
        if (url.endsWith('/collection.json')) {
          await bothCollectionsInFlight();
          const mid = Math.floor(overBody.byteLength / 2);
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(overBody.slice(0, mid));
              controller.enqueue(overBody.slice(mid));
              controller.close();
            },
          });
          return new Response(stream, { status: 200 });
        }
        throw new Error(`unexpected ${url}`);
      },
    })).rejects.toThrow(/exceed the request or download budget/);

    // Valid small concurrent JSON + Parquet under a tight budget (< MAX_JSON_BYTES and < TAIL_BYTES).
    const parquet = buildOvertureParquet([
      { id: 'b-small', height: 10, geometry: wkbSquare(8.535, 47.375), bbox: { xmin: 8.535, ymin: 47.375, xmax: 8.536, ymax: 47.376 } },
    ]);
    const validCollectionsInFlight = createBarrier(2);
    const smallLimit = parquet.byteLength + 1200;
    const result = await readOvertureFootprints({
      bounds: [8.53, 47.37, 8.54, 47.38],
      budget: { maxBytes: smallLimit },
      parseCityJson: parseIntermediateCityJson,
      fetch: async (url, init) => {
        if (url.endsWith('/catalog.json')) return new Response(JSON.stringify({ latest: release }), { status: 200 });
        if (url.endsWith('/building/collection.json')) {
          await validCollectionsInFlight();
          return new Response(JSON.stringify({
            extent: { spatial: { bbox: [[-180, -90, 180, 90], [8, 47, 9, 48]] } },
            links: [{ rel: 'item', href: `https://stac.overturemaps.org/${release}/buildings/building/part-0.json` }],
          }), { status: 200 });
        }
        if (url.endsWith('/building_part/collection.json')) {
          await validCollectionsInFlight();
          return new Response(JSON.stringify({
            extent: { spatial: { bbox: [[-180, -90, 180, 90], [0, 0, 1, 1]] } },
            links: [{ rel: 'item', href: `https://stac.overturemaps.org/${release}/buildings/building_part/part-0.json` }],
          }), { status: 200 });
        }
        if (url.endsWith('/part-0.json')) {
          return new Response(JSON.stringify({
            assets: { aws: { href: `https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com/release/${release}/part-0.parquet` } },
          }), { status: 200 });
        }
        if (url.endsWith('.parquet')) {
          const range = (init?.headers as Record<string, string>)?.Range ?? '';
          return rangeResponse(parquet, range);
        }
        throw new Error(`unexpected ${url}`);
      },
    });
    expect(result.model.features.map(f => f.id)).toEqual(['b-small']);
    expect(result.transport.bytes).toBeLessThanOrEqual(smallLimit);
  });

  it('shares the byte budget across concurrent JSON and Parquet range reads', async () => {
    const release = '2026-12-01.0';
    // Pad beyond TAIL_BYTES (1.6 MB) so open() buffers only the footer tail and hyparquet must slice() columns via HTTP 206.
    const parquet = buildOvertureParquet([
      { id: 'b-ranged', height: 15, geometry: wkbSquare(8.535, 47.375), bbox: { xmin: 8.535, ymin: 47.375, xmax: 8.536, ymax: 47.376 } },
    ], 1_650_000);
    const runConcurrentRangeAndJson = async (maxBytes: number, partsJsonPad: number) => {
      let sawExplicitSlice = false;
      const syncSliceAndJson = createBarrier(2);
      let synced = false;
      const res = await readOvertureFootprints({
        bounds: [8.53, 47.37, 8.54, 47.38],
        budget: { maxBytes },
        parseCityJson: parseIntermediateCityJson,
        fetch: async (url, init) => {
          if (url.endsWith('/catalog.json')) return new Response(JSON.stringify({ latest: release }), { status: 200 });
          if (url.endsWith('/building/collection.json')) {
            return new Response(JSON.stringify({
              extent: { spatial: { bbox: [[-180, -90, 180, 90], [8, 47, 9, 48]] } },
              links: [{ rel: 'item', href: `https://stac.overturemaps.org/${release}/buildings/building/part-0.json` }],
            }), { status: 200 });
          }
          if (url.endsWith('/building_part/collection.json')) {
            await syncSliceAndJson();
            return new Response(JSON.stringify({
              extent: { spatial: { bbox: [[-180, -90, 180, 90], [0, 0, 1, 1]] } },
              links: [{ rel: 'item', href: `https://stac.overturemaps.org/${release}/buildings/building_part/part-0.json` }],
              pad: 'p'.repeat(partsJsonPad),
            }), { status: 200 });
          }
          if (url.endsWith('/part-0.json')) {
            return new Response(JSON.stringify({
              assets: { aws: { href: `https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com/release/${release}/part-0.parquet` } },
            }), { status: 200 });
          }
          if (url.endsWith('.parquet')) {
            const range = (init?.headers as Record<string, string>)?.Range ?? '';
            if (/^bytes=\d+-\d+$/.test(range)) {
              sawExplicitSlice = true;
              if (!synced) { synced = true; await syncSliceAndJson(); }
            }
            return rangeResponse(parquet, range);
          }
          throw new Error(`unexpected ${url}`);
        },
      });
      return { res, sawExplicitSlice };
    };

    // Budget fits TAIL_BYTES (1.6 MB) + metadata JSONs + explicit column slices, while remaining below MAX_JSON_BYTES (4 MiB).
    const fitBudget = 1_610_000;
    const ok = await runConcurrentRangeAndJson(fitBudget, 100);
    expect(ok.sawExplicitSlice).toBe(true);
    expect(ok.res.model.features.map(f => f.id)).toEqual(['b-ranged']);
    expect(ok.res.transport.bytes).toBeLessThanOrEqual(fitBudget);

    // Same concurrent flow, but enlarge the concurrent building_part JSON so slice reservation + JSON exceeds maxBytes.
    await expect(runConcurrentRangeAndJson(fitBudget, fitBudget - ok.res.transport.bytes + 250))
      .rejects.toThrow(/exceed the request or download budget/);
  });

  /** One building file that holds `parquet`; the building_part index lies outside the site. */
  function overtureFetch(parquet: Uint8Array) {
    const release = '2026-12-01.0';
    return async (url: string, init?: RequestInit): Promise<Response> => {
      if (url.endsWith('/catalog.json')) return new Response(JSON.stringify({ latest: release }), { status: 200 });
      if (url.endsWith('/building/collection.json')) {
        return new Response(JSON.stringify({
          extent: { spatial: { bbox: [[-180, -90, 180, 90], [8, 47, 9, 48]] } },
          links: [{ rel: 'item', href: `https://stac.overturemaps.org/${release}/buildings/building/part-0.json` }],
        }), { status: 200 });
      }
      if (url.endsWith('/building_part/collection.json')) {
        return new Response(JSON.stringify({
          extent: { spatial: { bbox: [[-180, -90, 180, 90], [0, 0, 1, 1]] } },
          links: [{ rel: 'item', href: `https://stac.overturemaps.org/${release}/buildings/building_part/part-0.json` }],
        }), { status: 200 });
      }
      if (url.endsWith('/part-0.json')) {
        return new Response(JSON.stringify({
          assets: { aws: { href: `https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com/release/${release}/part-0.parquet` } },
        }), { status: 200 });
      }
      if (url.endsWith('.parquet')) {
        return rangeResponse(parquet, (init?.headers as Record<string, string>)?.Range ?? '');
      }
      throw new Error(`unexpected ${url}`);
    };
  }

  function wkbMultiPolygon(rings: Array<Array<[number, number]>>): Uint8Array {
    const polygons = rings.map((ring) => {
      const bytes = new Uint8Array(13 + ring.length * 16);
      const view = new DataView(bytes.buffer);
      view.setUint8(0, 1); view.setUint32(1, 3, true); view.setUint32(5, 1, true); view.setUint32(9, ring.length, true);
      ring.forEach(([x, y], i) => { view.setFloat64(13 + i * 16, x, true); view.setFloat64(21 + i * 16, y, true); });
      return bytes;
    });
    const header = new Uint8Array(9);
    const view = new DataView(header.buffer);
    view.setUint8(0, 1); view.setUint32(1, 6, true); view.setUint32(5, polygons.length, true);
    return Uint8Array.from([header, ...polygons].flatMap(part => [...part]));
  }

  /** The Rust decoder's rule (rust/city-model): refuse a ring without area, and take the origin from the first surface accepted. */
  function parseRefusingFlatRings(bytes: Uint8Array): CityModelData {
    const doc = JSON.parse(new TextDecoder().decode(bytes)) as {
      CityObjects: Record<string, { geometry: Array<{ boundaries: number[][][] }> }>; vertices: number[][];
    };
    const model = parseIntermediateCityJson(bytes);
    for (const feature of model.features) {
      let origin: number[] | null = null;
      feature.mesh = { positions: [], normals: [], indices: [], parts: [] };
      doc.CityObjects[feature.id].geometry[0].boundaries.forEach(([outer], surface) => {
        const ring = outer.map(index => doc.vertices[index]).slice(0, -1);
        const area = ring.reduce((sum, [x, y], i) => { const [u, v] = ring[(i + 1) % ring.length]; return sum + x * v - u * y; }, 0) / 2;
        if (Math.abs(area) < 1e-10) {
          model.complete = false;
          model.diagnostics.push({ code: 'surface_refused', object_id: feature.id, message: `Geometry 0 surface ${surface}: surface has no area` });
          return;
        }
        const [ox, oy] = origin ??= ring[0];
        const base = feature.mesh.positions.length / 3, first = feature.mesh.indices.length;
        for (const [x, y] of ring) { feature.mesh.positions.push(x - ox, y - oy, 0); feature.mesh.normals.push(0, 0, 1); }
        for (let i = 1; i + 1 < ring.length; i++) feature.mesh.indices.push(base, base + i, base + i + 1);
        feature.mesh.parts.push({ name: 'MultiSurface', first_index: first, index_count: feature.mesh.indices.length - first,
          geometry_index: 0, surface_index: surface, boundary_path: [surface], lod: '0', semantic: null });
      });
      feature.origin = origin ? [origin[0], origin[1], 0] : [0, 0, 0];
    }
    return model;
  }

  it('keeps an outline in place when the first polygon of a building is refused', async () => {
    const line: Array<[number, number]> = [[8.531, 47.371], [8.532, 47.371], [8.533, 47.371], [8.531, 47.371]];
    const square: Array<[number, number]> = [[8.535, 47.375], [8.536, 47.375], [8.536, 47.376], [8.535, 47.376], [8.535, 47.375]];
    const bbox = { xmin: 8.531, ymin: 47.371, xmax: 8.536, ymax: 47.376 };
    const { model } = await readOvertureFootprints({
      bounds: [8.53, 47.37, 8.54, 47.38],
      parseCityJson: parseRefusingFlatRings,
      fetch: overtureFetch(buildOvertureParquet([
        { id: 'b-first-refused', height: 12, geometry: wkbMultiPolygon([line, square]), bbox },
        { id: 'b-last-refused', height: 12, geometry: wkbMultiPolygon([square, line]), bbox },
        { id: 'b-all-refused', height: 12, geometry: wkbMultiPolygon([line]), bbox },
      ])),
    });
    const placed = (id: string) => {
      const { origin, mesh } = model.features.find(feature => feature.id === id)!;
      return Array.from({ length: mesh.positions.length / 3 }, (_, i) => [origin[0] + mesh.positions[i * 3], origin[1] + mesh.positions[i * 3 + 1]]);
    };
    for (const id of ['b-first-refused', 'b-last-refused']) {
      const points = placed(id);
      expect(points).toHaveLength(4);
      points.forEach(([lon, lat], i) => {
        expect(lon).toBeCloseTo(square[i][0], 9);
        expect(lat).toBeCloseTo(square[i][1], 9);
      });
    }
    // Nothing survived here, so the feature stands at its own first source point instead of at 0, 0.
    expect(placed('b-all-refused')).toEqual([]);
    expect(model.features.find(feature => feature.id === 'b-all-refused')!.origin).toEqual([8.531, 47.371, 0]);

    const notes = model.diagnostics.filter(entry => entry.object_id === null).map(entry => [entry.code, entry.message]);
    expect(notes).toEqual([
      ['overture-flat-outline-missing', expect.stringMatching(/^1 buildings have no flat outline/)],
      ['overture-flat-outline-partial', expect.stringMatching(/^2 buildings have only part of their flat outline/)],
    ]);
    expect(model.complete).toBe(true);
    await expect(contextSnapshotFromFootprintIntermediate(model, { id: 'overture:test', name: 'Overture test' }, 'EPSG:32632')).resolves.toBeDefined();
  });

  it('fails closed on mixed valid and unreadable WKB rows rather than returning a complete model', async () => {
    const mixedBadWkb = buildOvertureParquet([
      { id: 'b-valid', height: 12, geometry: wkbSquare(8.535, 47.375), bbox: { xmin: 8.535, ymin: 47.375, xmax: 8.536, ymax: 47.376 } },
      { id: 'b-bad-wkb', height: 10, geometry: new Uint8Array([1, 3, 0, 0, 0, 99]), bbox: { xmin: 8.535, ymin: 47.375, xmax: 8.536, ymax: 47.376 } },
    ]);
    let parseCalled = false;
    await expect(readOvertureFootprints({
      bounds: [8.53, 47.37, 8.54, 47.38],
      parseCityJson: (bytes) => { parseCalled = true; return parseIntermediateCityJson(bytes); },
      fetch: overtureFetch(mixedBadWkb),
    })).rejects.toThrow(/1 building with unreadable geometry/);
    expect(parseCalled).toBe(false);

    const mixedNullGeom = buildOvertureParquet([
      { id: 'b-valid', height: 12, geometry: wkbSquare(8.535, 47.375), bbox: { xmin: 8.535, ymin: 47.375, xmax: 8.536, ymax: 47.376 } },
      { id: 'b-null-geom', height: 10, geometry: null, bbox: { xmin: 8.535, ymin: 47.375, xmax: 8.536, ymax: 47.376 } },
    ]);
    await expect(readOvertureFootprints({
      bounds: [8.53, 47.37, 8.54, 47.38],
      parseCityJson: parseIntermediateCityJson,
      fetch: overtureFetch(mixedNullGeom),
    })).rejects.toThrow(/1 building with unreadable geometry/);
  });

  it('keeps intentional underground omission separate, complete, and admissible', async () => {
    const release = '2026-12-01.0';
    const parquet = buildOvertureParquet([
      { id: 'b-surface', height: 14, is_underground: false, geometry: wkbSquare(8.535, 47.375), bbox: { xmin: 8.535, ymin: 47.375, xmax: 8.536, ymax: 47.376 } },
      { id: 'b-underground', height: 6, is_underground: true, geometry: wkbSquare(8.536, 47.376), bbox: { xmin: 8.536, ymin: 47.376, xmax: 8.537, ymax: 47.377 } },
    ]);
    const result = await readOvertureFootprints({
      bounds: [8.53, 47.37, 8.54, 47.38],
      parseCityJson: parseIntermediateCityJson,
      fetch: async (url, init) => {
        if (url.endsWith('/catalog.json')) return new Response(JSON.stringify({ latest: release }), { status: 200 });
        if (url.endsWith('/building/collection.json')) {
          return new Response(JSON.stringify({
            extent: { spatial: { bbox: [[-180, -90, 180, 90], [8, 47, 9, 48]] } },
            links: [{ rel: 'item', href: `https://stac.overturemaps.org/${release}/buildings/building/part-0.json` }],
          }), { status: 200 });
        }
        if (url.endsWith('/building_part/collection.json')) {
          return new Response(JSON.stringify({
            extent: { spatial: { bbox: [[-180, -90, 180, 90], [0, 0, 1, 1]] } },
            links: [{ rel: 'item', href: `https://stac.overturemaps.org/${release}/buildings/building_part/part-0.json` }],
          }), { status: 200 });
        }
        if (url.endsWith('/part-0.json')) {
          return new Response(JSON.stringify({
            assets: { aws: { href: `https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com/release/${release}/part-0.parquet` } },
          }), { status: 200 });
        }
        if (url.endsWith('.parquet')) {
          return rangeResponse(parquet, (init?.headers as Record<string, string>)?.Range ?? '');
        }
        throw new Error(`unexpected ${url}`);
      },
    });
    expect(result.model.complete).toBe(true);
    expect(result.model.features.map(f => f.id)).toEqual(['b-surface']);
    expect(result.model.diagnostics.some(d => d.code === 'overture-underground-omitted')).toBe(true);
    expect(result.model.diagnostics.some(d => d.code === 'overture-geometry-unreadable')).toBe(false);

    const snapshot = await contextSnapshotFromFootprintIntermediate(
      result.model,
      { id: 'overture:test', name: 'Overture test' },
      'EPSG:32632',
    );
    expect(snapshot.layers[0].complete).toBe(true);
    expect(snapshot.layers[0].features.map(f => f.sourceObjectId)).toEqual(['b-surface']);
  });

  it('returns an explicit empty model without throwing when Overture lists no buildings in the area (#15131)', async () => {
    const release = '2026-12-01.0';
    // Case 1: no STAC item overlaps the site bounds.
    let parseCalled = false;
    const noStacOverlap = await readOvertureFootprints({
      bounds: [8.53, 47.37, 8.54, 47.38],
      parseCityJson: (bytes) => { parseCalled = true; return parseIntermediateCityJson(bytes); },
      fetch: async (url) => {
        if (url.endsWith('/catalog.json')) return new Response(JSON.stringify({ latest: release }), { status: 200 });
        if (url.endsWith('/collection.json')) {
          return new Response(JSON.stringify({
            extent: { spatial: { bbox: [[-180, -90, 180, 90], [0, 0, 1, 1]] } },
            links: [{ rel: 'item', href: `https://stac.overturemaps.org/${release}/buildings/building/part-0.json` }],
          }), { status: 200 });
        }
        throw new Error(`unexpected ${url}`);
      },
    });
    expect(parseCalled).toBe(false);
    expect(noStacOverlap.model.complete).toBe(true);
    expect(noStacOverlap.model.features).toEqual([]);
    expect(noStacOverlap.model.diagnostics).toEqual([
      expect.objectContaining({ code: 'overture-buildings-empty', object_id: null }),
    ]);

    // Case 2: STAC item overlaps, but every row in the parquet lies outside the site bounds.
    const farParquet = buildOvertureParquet([
      { id: 'b-far', height: 10, geometry: wkbSquare(8.9, 47.9), bbox: { xmin: 8.9, ymin: 47.9, xmax: 8.901, ymax: 47.901 } },
    ]);
    const outsideRows = await readOvertureFootprints({
      bounds: [8.53, 47.37, 8.54, 47.38],
      parseCityJson: (bytes) => { parseCalled = true; return parseIntermediateCityJson(bytes); },
      fetch: overtureFetch(farParquet),
    });
    expect(parseCalled).toBe(false);
    expect(outsideRows.model.features).toEqual([]);
    expect(outsideRows.model.diagnostics.map(d => d.code)).toEqual(['overture-buildings-empty']);

    const snapshot = await contextSnapshotFromFootprintIntermediate(
      outsideRows.model,
      { id: 'overture:test', name: 'Overture test' },
      'EPSG:32632',
    );
    expect(snapshot.layers).toHaveLength(1);
    expect(snapshot.layers[0].kind).toBe('buildings');
    expect(snapshot.layers[0].features).toEqual([]);
    expect(snapshot.layers[0].complete).toBe(false);
    expect(snapshot.layers[0].issues.some(i => i.code === 'overture-buildings-empty')).toBe(true);
    expect(snapshot.layers[0].issues.some(i => i.code === 'context-heights-approximate')).toBe(true);
  });

  it('distinguishes an underground-only area with its count, while still throwing on real failures (#15131)', async () => {
    const undergroundParquet = buildOvertureParquet([
      { id: 'u-1', height: 5, is_underground: true, geometry: wkbSquare(8.535, 47.375), bbox: { xmin: 8.535, ymin: 47.375, xmax: 8.536, ymax: 47.376 } },
      { id: 'u-2', height: 4, is_underground: true, geometry: wkbSquare(8.536, 47.376), bbox: { xmin: 8.536, ymin: 47.376, xmax: 8.537, ymax: 47.377 } },
    ]);
    const res = await readOvertureFootprints({
      bounds: [8.53, 47.37, 8.54, 47.38],
      parseCityJson: () => { throw new Error('should not parse'); },
      fetch: overtureFetch(undergroundParquet),
    });
    expect(res.model.complete).toBe(true);
    expect(res.model.features).toEqual([]);
    expect(res.model.diagnostics).toEqual([
      expect.objectContaining({ code: 'overture-buildings-underground-only', object_id: null, count: 2 }),
    ]);

    const snapshot = await contextSnapshotFromFootprintIntermediate(
      res.model,
      { id: 'overture:test', name: 'Overture test' },
      'EPSG:32632',
    );
    const issue = snapshot.layers[0]?.issues.find(i => i.code === 'overture-buildings-underground-only');
    expect(issue).toBeDefined();
    expect(issue?.count).toBe(2);
    expect(issue?.message).toContain('2 underground buildings');

    // Singular underground-only wording and count.
    const singleUnderground = await readOvertureFootprints({
      bounds: [8.53, 47.37, 8.54, 47.38],
      parseCityJson: () => { throw new Error('should not parse'); },
      fetch: overtureFetch(buildOvertureParquet([
        { id: 'u-only', height: 5, is_underground: true, geometry: wkbSquare(8.535, 47.375), bbox: { xmin: 8.535, ymin: 47.375, xmax: 8.536, ymax: 47.376 } },
      ])),
    });
    expect(singleUnderground.model.diagnostics).toEqual([
      expect.objectContaining({
        code: 'overture-buildings-underground-only',
        object_id: null,
        count: 1,
        message: 'Overture lists only 1 underground building in this area; underground buildings are omitted.',
      }),
    ]);

    // Real failures must still reject: HTTP 503, missing/duplicate id (including underground), and unreadable geometry.
    await expect(readOvertureFootprints({
      bounds: [8.53, 47.37, 8.54, 47.38],
      parseCityJson: parseIntermediateCityJson,
      fetch: async () => new Response(null, { status: 503 }),
    })).rejects.toThrow(/HTTP 503/);

    const duplicateUnderground = buildOvertureParquet([
      { id: 'dup-u', is_underground: true, geometry: wkbSquare(8.535, 47.375), bbox: { xmin: 8.535, ymin: 47.375, xmax: 8.536, ymax: 47.376 } },
      { id: 'dup-u', is_underground: true, geometry: wkbSquare(8.536, 47.376), bbox: { xmin: 8.536, ymin: 47.376, xmax: 8.537, ymax: 47.377 } },
    ]);
    await expect(readOvertureFootprints({
      bounds: [8.53, 47.37, 8.54, 47.38],
      parseCityJson: parseIntermediateCityJson,
      fetch: overtureFetch(duplicateUnderground),
    })).rejects.toThrow(/no unique id/);

    const undergroundPlusUnreadable = buildOvertureParquet([
      { id: 'u-ok', is_underground: true, geometry: wkbSquare(8.535, 47.375), bbox: { xmin: 8.535, ymin: 47.375, xmax: 8.536, ymax: 47.376 } },
      { id: 'bad-surface', is_underground: false, geometry: new Uint8Array([1, 3, 0, 0, 0, 99]), bbox: { xmin: 8.536, ymin: 47.376, xmax: 8.537, ymax: 47.377 } },
    ]);
    await expect(readOvertureFootprints({
      bounds: [8.53, 47.37, 8.54, 47.38],
      parseCityJson: parseIntermediateCityJson,
      fetch: overtureFetch(undergroundPlusUnreadable),
    })).rejects.toThrow(/1 building with unreadable geometry/);
  });
});

describe('Japan GSI DEM10B browser terrain', () => {
  // Access through the public entry so the revert oracle can load this file on main.
  const provider = async () => (await import('../index.js')).JAPAN_GSI_TERRAIN;
  const header = Uint8Array.from(Buffer.from('89504e470d0a1a0a0000000d4948445200000100000001000802000000', 'hex'));
  const png = (data = header, type = 'image/png') => new Response(data, { headers: { 'content-type': type } });
  const bounds = [139.7668, 35.6810, 139.7674, 35.6814] as const;
  const base = { bounds, decoderVersion: 'test', buildHeightGrid: fakeHeightGrid };

  it('routes site boxes on the main islands and outlying chains without sending neighbouring countries or huge boxes', async () => {
    const gsi = await provider();
    const near = (x: number, y: number) => gsi.covers([x - .005, y - .005, x + .005, y + .005]);
    for (const [x, y] of [[141.35, 43.07], [139.77, 35.68], [135.5, 34.7], [132.77, 33.84], [130.4, 33.59],
      [127.68, 26.21], [122.99, 24.47], [142.2, 27.09],
      [126.8, 26.34], [136.1, 33.89], [136.19, 34.07]]) expect(near(x, y)).toBe(true);
    for (const [x, y] of [[129.08, 35.18], [126.53, 33.5], [121.56, 25.03], [142.73, 46.96]]) expect(near(x, y)).toBe(false);
    expect(gsi.covers([139, 35, 140, 36])).toBe(false);
    expect(gsi.covers([NaN, 35, 140, 36])).toBe(false);
  });

  it('refuses a box across two UTM zones before requesting any tile', async () => {
    const gsi = await provider();
    let requests = 0;
    for (const [lon, lat] of [[132, 34.3], [138, 35.68], [144, 43]]) {
      const across = [lon - .0003, lat, lon + .0003, lat + .0004] as const;
      expect(gsi.covers(across)).toBe(true);
      await expect(gsi.prepare({
        ...base, bounds: across, fetch: async () => { requests++; return png(); },
        decodeTile: async () => new Uint8ClampedArray(256 * 256 * 4),
      })).rejects.toThrow(/UTM/);
    }
    expect(requests).toBe(0);
  });

  it('places a Tokyo Station pixel at its PROJ control, retaining negative, sea-level and masked neighbours', async () => {
    const gsi = await provider();
    const tile = new Uint8ClampedArray(256 * 256 * 4);
    for (let i = 3; i < tile.length; i += 4) tile[i] = 255;
    // 14/14552/6451.png (244,169) was RGB 0/1/84 on 2026-12-30. Synthetic neighbours exercise the signed boundary.
    tile.set([0, 1, 84, 255, 255, 255, 133, 255, 128, 0, 0, 255], (169 * 256 + 244) * 4);
    const snapshot = await gsi.prepare({
      ...base,
      fetch: async (url, init) => {
        expect(url).toBe('https://cyberjapandata.gsi.go.jp/xyz/dem_png/14/14552/6451.png');
        expect(init).toMatchObject({ redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' });
        return png(header, 'Image/PNG ; charset=binary');
      },
      decodeTile: async () => tile,
      buildHeightGrid(bytes) {
        const grid = JSON.parse(new TextDecoder().decode(bytes)) as { width: number; positions: number[][]; valid: boolean[] };
        const i = grid.positions.findIndex(p => p[2] === 3.4);
        // cs2cs -r EPSG:4326 EPSG:32654 at pixel centre 139.76707935333252,35.68117828288559
        expect(grid.positions[i][0]).toBeCloseTo(388431.476, 2);
        expect(grid.positions[i][1]).toBeCloseTo(3949287.628, 2);
        expect(grid.positions[i + grid.width][1]).toBeLessThan(grid.positions[i][1]);
        expect(grid.positions[i + 1][2]).toBe(-1.23);
        expect(grid.positions[i - 1][2]).toBe(0);
        expect(grid.valid.slice(i - 1, i + 3)).toEqual([true, true, true, false]);
        return fakeHeightGrid(bytes);
      },
    });
    expect(snapshot.frame).toMatchObject({ crs: 'EPSG:32654', verticalCrs: null });
    expect(snapshot.sources[0].operation.accuracyMetres).toBeNull();
    expect(snapshot.sources[0].frame).toMatchObject({ crs: 'EPSG:3857', verticalCrs: null });
    expect(snapshot.layers[0].coverage.status).toBe('partial');
    expect(snapshot.layers[0].provenance?.terrainReplacement).toBeUndefined();
  });

  it('refuses oversized streams and impossible dimensions before bitmap allocation, and missing site heights before meshing', async () => {
    const gsi = await provider();
    const wide = header.slice();
    wide[16] = 1;
    for (const [data, reason] of [[new Uint8Array(262145), /byte budget/], [wide, /RGB/]] as const) {
      await expect(gsi.prepare({ ...base, fetch: async () => png(data), decodeTile: async () => { throw new Error('decoded'); } })).rejects.toThrow(reason);
    }
    await expect(gsi.prepare({ ...base, fetch: async () => png(), decodeTile: async () => new Uint8ClampedArray(256 * 256 * 4) }))
      .rejects.toThrow(/No GSI terrain/);
  });
});
