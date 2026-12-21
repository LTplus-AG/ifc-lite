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
import { prepareTerrainTileSnapshot, readTerrainGround } from './mapterhorn.js';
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
      elevations: new Float32Array([400, 400, 400, 400]),
      nodata: new Uint8Array([0, 0, 0, 0]),
      frame: { crs: 'EPSG:4326', verticalCrs: 'EPSG:3855', horizontalUnitToMetres: null, verticalUnitToMetres: 1, axes: ['east', 'north', 'up'] },
      source: {} as ElevationCogSource,
      sampling: { imageIndex: 0, pixelInterpretation: 'area', resampling: 'none', overviewResampling: 'provider-average', haloClipped: false },
    };
    const sampler = await createElevationGridSampler([grid], 'EPSG:32632');
    const z = sampler(466_000, 5_244_000);
    expect(z).toBeCloseTo(400, 3);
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
});
