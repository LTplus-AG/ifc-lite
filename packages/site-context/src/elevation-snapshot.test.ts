/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import type { CityModelData } from './city-model.js';
import { prepareElevationSnapshot } from './elevation-snapshot.js';
import { decodeContextSnapshotGlb, encodeContextSnapshotGlb } from './snapshot-glb.js';
import RASTERS from './providers/__fixtures__/elevation-rasters.json' with { type: 'json' };

function copernicusId(lon: number, lat: number): string {
  const ns = lat >= 0 ? 'N' : 'S';
  const ew = lon >= 0 ? 'E' : 'W';
  return `Copernicus_DSM_COG_10_${ns}${String(Math.abs(lat)).padStart(2, '0')}_00_${ew}${String(Math.abs(lon)).padStart(3, '0')}_00_DEM`;
}

function makeShiftedTile(lon: number, lat: number) {
  const id = copernicusId(lon, lat);
  const bytes = Uint8Array.from(atob(RASTERS.files.point), (c) => c.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  let shiftedLon = 0;
  let shiftedLat = 0;
  for (let i = 0; i <= bytes.length - 8; i += 1) {
    const val = view.getFloat64(i, false);
    if (val === 7) {
      view.setFloat64(i, lon, false);
      shiftedLon += 1;
    } else if (val === 47) {
      view.setFloat64(i, lat + 1, false);
      shiftedLat += 1;
    }
  }
  expect(shiftedLon).toBe(1);
  expect(shiftedLat).toBe(1);
  const etag = `"${'a'.repeat(30)}${String(lon).padStart(1, '0')}${String(lat - 40).padStart(1, '0')}"`;
  return {
    id,
    url: `https://copernicus-dem-30m.s3.amazonaws.com/${id}/${id}.tif`,
    etag,
    byteLength: bytes.length,
    bounds: [lon, lat, lon + 1, lat + 1] as const,
    lastModified: '2022-05-09T14:25:45Z',
    bytes,
  };
}

function makeServiceFetch(tiles: ReturnType<typeof makeShiftedTile>[]) {
  const byId = new Map(tiles.map((t) => [t.id, t]));
  return async (url: string): Promise<Response> => {
    const req = new URL(url);
    if (req.pathname.endsWith('/catalog')) {
      return Response.json({
        schemaVersion: 1,
        revision: 'mosaic-test-snapshot',
        digest: `sha256:${'b'.repeat(64)}`,
        tiles: tiles.map(({ id, url: tileUrl, etag, byteLength, bounds, lastModified }) => ({
          id,
          url: tileUrl,
          etag,
          byteLength,
          bounds: [...bounds],
          lastModified,
        })),
      });
    }
    const id = decodeURIComponent(req.pathname.split('/').at(-1) ?? '');
    const tile = byId.get(id);
    if (!tile) return new Response(null, { status: 404 });
    const start = Number(req.searchParams.get('start'));
    const end = Number(req.searchParams.get('end'));
    return new Response(tile.bytes.slice(start, end + 1), {
      status: 206,
      headers: {
        ETag: tile.etag,
        'Content-Range': `bytes ${start}-${end}/${tile.bytes.length}`,
        'Content-Length': String(end - start + 1),
      },
    });
  };
}

function stubTerrainModel(id: string): CityModelData {
  return {
    version: '1.0',
    metadata: {},
    complete: true,
    diagnostics: [],
    features: [{
      id,
      object_type: 'TINRelief',
      parents: [],
      children: [],
      attributes: {},
      origin: [0, 0, 0],
      mesh: {
        positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
        normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
        indices: [0, 1, 2],
        parts: [{ name: 'terrain', first_index: 0, index_count: 3, geometry_index: 0, surface_index: 0, boundary_path: [], lod: null, semantic: null }],
      },
    }],
  };
}

describe('prepareElevationSnapshot mosaic completeness (#13895)', () => {
  const twoByTwoTiles = [
    makeShiftedTile(7, 46),
    makeShiftedTile(8, 46),
    makeShiftedTile(7, 47),
    makeShiftedTile(8, 47),
  ];

  it('marks a 2x2 mosaic with 3 of 4 seams bridged as partial', async () => {
    let calls = 0;
    const snap = await prepareElevationSnapshot({
      query: {
        bounds: [7.5, 46.5, 8.25, 47.25],
        imageIndex: 0,
        haloPixels: 0,
        catalog: 'service',
        transport: { kind: 'service', endpoint: 'https://service.test/elevation' },
        budget: { maxRequests: 64 },
        fetch: makeServiceFetch(twoByTwoTiles),
      },
      decoderVersion: 'test',
      buildHeightGrid: () => stubTerrainModel('tile'),
      buildHeightGridSeam: () => {
        calls += 1;
        return calls <= 3 ? stubTerrainModel('height-grid-seam') : null;
      },
    });
    const roundtrip = await decodeContextSnapshotGlb(await encodeContextSnapshotGlb(snap));
    const layer = roundtrip.layers[0]!;
    expect(layer.complete).toBe(false);
    expect(layer.coverage.status).toBe('partial');
    expect((layer.provenance as { mosaic?: unknown }).mosaic).toMatchObject({
      requiredSeams: 4,
      bridgedSeams: 3,
      openCornerCells: 1,
    });
    expect(layer.coverage.reasons.some((r) => r.includes('1 of 4 unbridged'))).toBe(true);
    expect(layer.coverage.reasons.some((r) => r.includes('4-tile central corner'))).toBe(true);
  });

  it('marks a 2x2 mosaic with all 4 edge seams bridged as partial due to open central corner cell', async () => {
    const snap = await prepareElevationSnapshot({
      query: {
        bounds: [7.5, 46.5, 8.25, 47.25],
        imageIndex: 0,
        haloPixels: 0,
        catalog: 'service',
        transport: { kind: 'service', endpoint: 'https://service.test/elevation' },
        budget: { maxRequests: 64 },
        fetch: makeServiceFetch(twoByTwoTiles),
      },
      decoderVersion: 'test',
      buildHeightGrid: () => stubTerrainModel('tile'),
      buildHeightGridSeam: () => stubTerrainModel('height-grid-seam'),
    });
    const roundtrip = await decodeContextSnapshotGlb(await encodeContextSnapshotGlb(snap));
    const layer = roundtrip.layers[0]!;
    expect(layer.complete).toBe(false);
    expect(layer.coverage.status).toBe('partial');
    expect((layer.provenance as { mosaic?: unknown }).mosaic).toMatchObject({
      requiredSeams: 4,
      bridgedSeams: 4,
      openCornerCells: 1,
    });
    expect(layer.coverage.reasons.some((r) => r.includes('4-tile central corner'))).toBe(true);
  });

  it('marks a nodata-free 1x2 mosaic complete with valid GLB extents when its required edge seam is bridged', async () => {
    const snap = await prepareElevationSnapshot({
      query: {
        bounds: [7.5, 46.25, 8.25, 46.5],
        imageIndex: 0,
        haloPixels: 0,
        catalog: 'service',
        transport: { kind: 'service', endpoint: 'https://service.test/elevation' },
        budget: { maxRequests: 64 },
        fetch: makeServiceFetch(twoByTwoTiles.slice(0, 2)),
      },
      decoderVersion: 'test',
      buildHeightGrid: () => stubTerrainModel('tile'),
      buildHeightGridSeam: () => stubTerrainModel('height-grid-seam'),
    });
    const roundtrip = await decodeContextSnapshotGlb(await encodeContextSnapshotGlb(snap));
    const layer = roundtrip.layers[0]!;
    expect(layer.complete).toBe(true);
    expect(layer.coverage.status).toBe('complete');
    expect(layer.coverage.requestedExtent).not.toBeNull();
    expect(layer.coverage.receivedExtent).not.toBeNull();
    expect(layer.coverage.reasons).toEqual([]);
    expect((layer.provenance as { mosaic?: unknown }).mosaic).toMatchObject({
      requiredSeams: 1,
      bridgedSeams: 1,
      openCornerCells: 0,
    });
  });

  it('marks a 1x2 mosaic containing nodata partial even when its edge seam is bridged', async () => {
    const snap = await prepareElevationSnapshot({
      query: {
        bounds: [7.5, 46.5, 8.25, 46.9],
        imageIndex: 0,
        haloPixels: 0,
        catalog: 'service',
        transport: { kind: 'service', endpoint: 'https://service.test/elevation' },
        budget: { maxRequests: 64 },
        fetch: makeServiceFetch(twoByTwoTiles.slice(0, 2)),
      },
      decoderVersion: 'test',
      buildHeightGrid: () => stubTerrainModel('tile'),
      buildHeightGridSeam: () => stubTerrainModel('height-grid-seam'),
    });
    const roundtrip = await decodeContextSnapshotGlb(await encodeContextSnapshotGlb(snap));
    const layer = roundtrip.layers[0]!;
    expect(layer.complete).toBe(false);
    expect(layer.coverage.status).toBe('partial');
    expect(layer.coverage.receivedExtent).toBeNull();
  });

  it('marks a 1x2 mosaic partial when no seam builder is supplied', async () => {
    const snap = await prepareElevationSnapshot({
      query: {
        bounds: [7.5, 46.25, 8.25, 46.5],
        imageIndex: 0,
        haloPixels: 0,
        catalog: 'service',
        transport: { kind: 'service', endpoint: 'https://service.test/elevation' },
        budget: { maxRequests: 64 },
        fetch: makeServiceFetch(twoByTwoTiles.slice(0, 2)),
      },
      decoderVersion: 'test',
      buildHeightGrid: () => stubTerrainModel('tile'),
    });
    const roundtrip = await decodeContextSnapshotGlb(await encodeContextSnapshotGlb(snap));
    const layer = roundtrip.layers[0]!;
    expect(layer.complete).toBe(false);
    expect(layer.coverage.status).toBe('partial');
    expect((layer.provenance as { mosaic?: unknown }).mosaic).toMatchObject({
      requiredSeams: 1,
      bridgedSeams: 0,
      openCornerCells: 0,
    });
    expect(layer.coverage.reasons.some((r) => r.includes('open centre-to-centre seams'))).toBe(true);
  });

  it('marks a nodata-free 1x2 mosaic partial if a tile model reports incomplete coverage', async () => {
    let calls = 0;
    const snap = await prepareElevationSnapshot({
      query: {
        bounds: [7.5, 46.25, 8.25, 46.5],
        imageIndex: 0,
        haloPixels: 0,
        catalog: 'service',
        transport: { kind: 'service', endpoint: 'https://service.test/elevation' },
        budget: { maxRequests: 64 },
        fetch: makeServiceFetch(twoByTwoTiles.slice(0, 2)),
      },
      decoderVersion: 'test',
      buildHeightGrid: () => ({ ...stubTerrainModel('tile'), complete: calls++ === 0 }),
      buildHeightGridSeam: () => stubTerrainModel('height-grid-seam'),
    });
    const roundtrip = await decodeContextSnapshotGlb(await encodeContextSnapshotGlb(snap));
    const layer = roundtrip.layers[0]!;
    expect(layer.complete).toBe(false);
    expect(layer.coverage.status).toBe('partial');
    expect(layer.coverage.receivedExtent).toBeNull();
  });
});
