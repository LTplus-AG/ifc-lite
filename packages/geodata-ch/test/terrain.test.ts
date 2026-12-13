/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';

import type { BBox } from '../src/contracts.js';
import type { StacItem } from '../src/stac.js';
import { elevationGrid, selectTiles } from '../src/terrain.js';
import { fixture, json, mockFetch, rangeResponse, testClient } from './helpers/mock-fetch.js';
import { writeTiledGeoTiff } from './helpers/tiled-geotiff.js';

/** The test terrain: an inclined plane, so bilinear interpolation of pixel-centre samples is exact. */
const plane = (x: number, y: number): number => 500 + 0.01 * (x - 2_600_000) + 0.02 * (y - 1_199_000);

/**
 * A 1 km tile at 62.5 m (16 px), values = `f` at pixel centres, with a 125 m overview (8 px) built as
 * swissALTI3D's are: nearest neighbour, each overview pixel the upper-left source pixel of its 2 × 2 block
 * (live tiles at every level match this exactly, #13371).
 */
function tile(e: number, n: number, f: (x: number, y: number) => number, holes: Array<[number, number]> = [], px = 62.5): ArrayBuffer {
  const size = 1000 / px;
  const full = new Float32Array(size * size);
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) full[r * size + c] = f(e + (c + 0.5) * px, n + 1000 - (r + 0.5) * px);
  }
  for (const [c, r] of holes) full[r * size + c] = -9999;
  const half = size / 2;
  const overview = new Float32Array(half * half);
  for (let r = 0; r < half; r++) for (let c = 0; c < half; c++) overview[r * half + c] = full[2 * r * size + 2 * c];
  return writeTiledGeoTiff({
    levels: [{ width: size, height: size, values: full }, { width: half, height: half, values: overview }],
    tileSize: Math.min(128, size),
    originX: e,
    originY: n + 1000,
    pixelSize: px,
    noData: -9999,
    epsg: 2056,
  });
}

function item(year: number, ekm: number, nkm: number): StacItem {
  const id = `swissalti3d_${year}_${ekm}-${nkm}`;
  return {
    id,
    bbox: [0, 0, 0, 0],
    properties: { datetime: `${year}-01-01T00:00:00Z` },
    assets: {
      [`${id}_2_2056_5728.tif`]: {
        href: `https://cog.test/${id}_2.tif`,
        type: 'image/tiff; application=geotiff; profile=cloud-optimized',
        gsd: 2,
      },
      [`${id}_0.5_2056_5728.tif`]: {
        href: `https://cog.test/${id}_0.5.tif`,
        type: 'image/tiff; application=geotiff; profile=cloud-optimized',
        gsd: 0.5,
      },
    },
  };
}

function terrainServer(cogs: Record<string, ArrayBuffer>, items: StacItem[]) {
  /** The `Range` header of every request that reached a COG (`undefined`: a whole-file read). */
  const cogRanges: Array<string | undefined> = [];
  const server = mockFetch(
    (url) =>
      url.pathname.endsWith('/collections/ch.swisstopo.swissalti3d/items')
        ? json({ type: 'FeatureCollection', features: items, links: [] })
        : undefined,
    (url, init) => {
      const cog = cogs[url.href];
      if (cog) cogRanges.push((init?.headers as Record<string, string> | undefined)?.Range);
      return cog ? rangeResponse(cog, init) : undefined;
    },
  );
  return { ...server, cogRanges };
}

const BOX: BBox = { minX: 2_600_200, minY: 1_199_200, maxX: 2_601_700, maxY: 1_199_800 };

describe('elevationGrid', () => {
  it('mosaics two tiles across their seam and reproduces the plane at every node', async () => {
    const constant = (): number => 9999;
    const server = terrainServer(
      {
        'https://cog.test/swissalti3d_2025_2600-1199_2.tif': tile(2_600_000, 1_199_000, plane),
        'https://cog.test/swissalti3d_2025_2601-1199_2.tif': tile(2_601_000, 1_199_000, plane),
        'https://cog.test/swissalti3d_2019_2600-1199_2.tif': tile(2_600_000, 1_199_000, constant),
      },
      [item(2019, 2600, 1199), item(2025, 2600, 1199), item(2025, 2601, 1199)],
    );
    const grid = await elevationGrid(testClient(server.fetch), BOX, { resolution: 100 });

    expect(grid.crs).toBe('EPSG:2056');
    expect(grid.verticalCrs).toBe('EPSG:5728');
    expect(grid.width).toBe(16);
    expect(grid.height).toBe(7);
    expect(grid.noDataCount).toBe(0);
    expect(grid.missingTiles).toEqual([]);
    for (let row = 0; row < grid.height; row++) {
      for (let col = 0; col < grid.width; col++) {
        const x = grid.origin.x + col * grid.resolution;
        const y = grid.origin.y - row * grid.resolution;
        expect(grid.values[row * grid.width + col]).toBeCloseTo(plane(x, y), 3);
      }
    }
    // Newest acquisition per tile; full-resolution level (62.5 m ≤ 100 m).
    expect(grid.sources.map((s) => s.id).sort()).toEqual(['swissalti3d_2025_2600-1199', 'swissalti3d_2025_2601-1199']);
    expect(grid.sources.every((s) => s.gsd === 62.5)).toBe(true);
    // Range requests only: every request that reached a COG carried a byte range.
    expect(server.cogRanges.length).toBeGreaterThan(0);
    expect(server.cogRanges.every((r) => r !== undefined && /^bytes=\d+-\d+$/.test(r))).toBe(true);
  });

  it('the Range recording sees a whole-file read when one is made', async () => {
    const url = 'https://cog.test/swissalti3d_2025_2600-1199_2.tif';
    const server = terrainServer({ [url]: tile(2_600_000, 1_199_000, plane) }, []);
    await testClient(server.fetch).get(url);
    expect(server.cogRanges).toEqual([undefined]);
  });

  it('reads the internal overview when the requested spacing allows it', async () => {
    const server = terrainServer(
      {
        'https://cog.test/swissalti3d_2025_2600-1199_2.tif': tile(2_600_000, 1_199_000, plane),
        'https://cog.test/swissalti3d_2025_2601-1199_2.tif': tile(2_601_000, 1_199_000, plane),
      },
      [item(2025, 2600, 1199), item(2025, 2601, 1199)],
    );
    const grid = await elevationGrid(testClient(server.fetch), BOX, { resolution: 250 });
    expect(grid.sources.every((s) => s.gsd === 125)).toBe(true);
    // An overview pixel holds its upper-left source pixel, not its own centre: read as the centre, every
    // node lands 31.25 m off on both axes, about 0.9 m on this plane (#13371).
    expect(grid.noDataCount).toBe(0);
    for (let row = 0; row < grid.height; row++) {
      for (let col = 0; col < grid.width; col++) {
        const x = grid.origin.x + col * grid.resolution;
        const y = grid.origin.y - row * grid.resolution;
        expect(grid.values[row * grid.width + col], `node ${x},${y}`).toBeCloseTo(plane(x, y), 3);
      }
    }
  });

  it('fetches the neighbouring tile an overview node near the edge reads from (#13371)', async () => {
    const server = terrainServer(
      {
        'https://cog.test/swissalti3d_2025_2600-1199_2.tif': tile(2_600_000, 1_199_000, plane),
        'https://cog.test/swissalti3d_2025_2601-1199_2.tif': tile(2_601_000, 1_199_000, plane),
      },
      [item(2025, 2600, 1199), item(2025, 2601, 1199)],
    );
    // At 125 m an overview sample sits 31.25 m in from its pixel's corner, so the east edge node at
    // x = 2_600_950 reads the sample at 2_601_031.25, in tile 2601, 50 m past the box.
    const edge: BBox = { minX: 2_600_200, minY: 1_199_200, maxX: 2_600_950, maxY: 1_199_825 };
    const grid = await elevationGrid(testClient(server.fetch), edge, { resolution: 125 });
    expect(grid.sources.map((s) => s.id).sort()).toEqual(['swissalti3d_2025_2600-1199', 'swissalti3d_2025_2601-1199']);
    expect(grid.noDataCount).toBe(0);
    const last = grid.width - 1;
    expect(grid.values[last]).toBeCloseTo(plane(edge.maxX, edge.maxY), 3);
  });

  it('opens only the tiles the samples come from, however coarse the spacing (#13371)', async () => {
    const far = 'https://cog.test/swissalti3d_2025_2601-1199_2.tif';
    const server = terrainServer(
      { 'https://cog.test/swissalti3d_2025_2600-1199_2.tif': tile(2_600_000, 1_199_000, plane), [far]: tile(2_601_000, 1_199_000, plane) },
      [item(2025, 2600, 1199), item(2025, 2601, 1199)],
    );
    // 750 m spacing, 125 m level, every node on an overview sample (31.25 m in from a pixel corner), all in tile 2600.
    const box: BBox = { minX: 2_600_031.25, minY: 1_199_218.75, maxX: 2_600_781.25, maxY: 1_199_968.75 };
    const grid = await elevationGrid(testClient(server.fetch), box, { resolution: 750 });
    expect(grid.noDataCount).toBe(0);
    expect(grid.missingTiles).toEqual([]);
    expect(grid.sources.map((s) => s.id)).toEqual(['swissalti3d_2025_2600-1199']);
    expect(server.calls.some((u) => u.href === far)).toBe(false);
  });

  it('excludes zero-weight adjacent tiles when a single node lands on an overview sample near a tile edge (#13371)', async () => {
    // Only sampled node (2_600_906.25, 1_199_093.75) is the bottom-right 125 m overview sample of 2600-1199,
    // while bbox maxX/minY include a trailing partial step crossing into 2601-1199 / 2600-1198 without a node.
    const box: BBox = { minX: 2_600_906.25, minY: 1_198_980, maxX: 2_601_010, maxY: 1_199_093.75 };
    const ownUrl = 'https://cog.test/swissalti3d_2025_2600-1199_2.tif';

    // Case A: adjacent tiles absent from STAC must not appear in missingTiles.
    const serverA = terrainServer({ [ownUrl]: tile(2_600_000, 1_199_000, plane) }, [item(2025, 2600, 1199)]);
    const gridA = await elevationGrid(testClient(serverA.fetch), box, { resolution: 125 });
    expect(gridA.missingTiles).toEqual([]);
    expect(gridA.noDataCount).toBe(0);
    expect(gridA.values[0]).toBeCloseTo(plane(2_600_906.25, 1_199_093.75), 3);

    // Case B: adjacent tiles listed before 2600-1199 in STAC with no COG served must neither hijack the probe nor fail.
    const serverB = terrainServer(
      { [ownUrl]: tile(2_600_000, 1_199_000, plane) },
      [item(2025, 2601, 1199), item(2025, 2600, 1198), item(2025, 2600, 1199)],
    );
    const gridB = await elevationGrid(testClient(serverB.fetch), box, { resolution: 125 });
    expect(gridB.missingTiles).toEqual([]);
    expect(gridB.noDataCount).toBe(0);
    expect(gridB.sources.map((s) => s.id)).toEqual(['swissalti3d_2025_2600-1199']);
    expect(gridB.values[0]).toBeCloseTo(plane(2_600_906.25, 1_199_093.75), 3);
    expect(serverB.calls.some((u) => u.href.includes('2601-1199') || u.href.includes('2600-1198'))).toBe(false);
  });

  it('does not probe an unserved northern tile for a single-node seam south of it (#13371)', async () => {
    // Node (2_601_000, 1_199_999) sits on the 2600/2601 seam and on the northernmost 4 m overview sample
    // of the 2 m tiles south of y = 1_200_000 (1_199_999 = 1_200_000 - 2 / 2); 2600-1200 has no weight.
    const box: BBox = { minX: 2_601_000, minY: 1_199_998.5, maxX: 2_601_000.5, maxY: 1_199_999 };
    const server = terrainServer(
      {
        'https://cog.test/swissalti3d_2025_2600-1199_2.tif': tile(2_600_000, 1_199_000, plane, [], 2),
        'https://cog.test/swissalti3d_2025_2601-1199_2.tif': tile(2_601_000, 1_199_000, plane, [], 2),
      },
      [item(2025, 2600, 1200), item(2025, 2600, 1199), item(2025, 2601, 1199)],
    );
    const grid = await elevationGrid(testClient(server.fetch), box, { resolution: 4 });
    expect(grid.missingTiles).toEqual([]);
    expect(grid.noDataCount).toBe(0);
    expect(grid.sources.map((s) => s.id).sort()).toEqual(['swissalti3d_2025_2600-1199', 'swissalti3d_2025_2601-1199']);
    expect(grid.values[0]).toBeCloseTo(plane(2_601_000, 1_199_999), 3);
    expect(server.calls.some((u) => u.href.includes('2600-1200'))).toBe(false);
  });

  it('pins an acquisition year when asked', async () => {
    const server = terrainServer(
      {
        'https://cog.test/swissalti3d_2025_2600-1199_2.tif': tile(2_600_000, 1_199_000, plane),
        'https://cog.test/swissalti3d_2019_2600-1199_2.tif': tile(2_600_000, 1_199_000, () => 42),
      },
      [item(2019, 2600, 1199), item(2025, 2600, 1199)],
    );
    const box = { minX: 2_600_200, minY: 1_199_200, maxX: 2_600_800, maxY: 1_199_800 };
    const grid = await elevationGrid(testClient(server.fetch), box, { resolution: 100, year: 2019 });
    expect(Array.from(grid.values).every((v) => v === 42)).toBe(true);
  });

  it('reports a missing tile and leaves its cells NaN instead of filling them', async () => {
    const server = terrainServer(
      { 'https://cog.test/swissalti3d_2025_2600-1199_2.tif': tile(2_600_000, 1_199_000, plane) },
      [item(2025, 2600, 1199)],
    );
    // Reaches 300 m into tile 2600-1200, which the catalogue does not have.
    const box = { minX: 2_600_200, minY: 1_199_500, maxX: 2_600_600, maxY: 1_200_300 };
    const grid = await elevationGrid(testClient(server.fetch), box, { resolution: 100 });
    expect(grid.missingTiles).toEqual(['2600-1200']);
    expect(grid.hasData).toBe(true);
    const rowOf = (y: number): number => Math.round((box.maxY - y) / 100);
    for (let col = 0; col < grid.width; col++) {
      // Nodes north of the last pixel centre of 2600-1199 have no support.
      expect(Number.isNaN(grid.values[rowOf(1_200_000) * grid.width + col])).toBe(true);
      expect(grid.values[rowOf(1_199_900) * grid.width + col]).toBeCloseTo(plane(box.minX + col * 100, 1_199_900), 3);
    }
    expect(grid.noDataCount).toBe(4 * grid.width);
  });

  it('gives a box wholly outside coverage as an all-NaN grid with missingTiles and hasData false', async () => {
    const server = terrainServer({}, []);
    const grid = await elevationGrid(testClient(server.fetch), { minX: 2_700_000, minY: 1_100_000, maxX: 2_700_300, maxY: 1_100_300 }, { resolution: 100 });
    expect(grid.missingTiles).toContain('2700-1100');
    expect(grid.noDataCount).toBe(grid.width * grid.height);
    expect(Array.from(grid.values).every(Number.isNaN)).toBe(true);
    expect(grid.hasData).toBe(false);
    expect(grid.sources).toEqual([]);
  });

  it('lists every absent tile in an uncovered box even at coarse spacing (#13371)', async () => {
    const server = terrainServer({}, []);
    const grid = await elevationGrid(
      testClient(server.fetch),
      { minX: 2_700_100, minY: 1_100_100, maxX: 2_702_100, maxY: 1_100_200 },
      { resolution: 5000 },
    );
    expect(grid.width).toBe(1);
    expect(grid.height).toBe(1);
    expect(grid.missingTiles).toEqual(['2700-1100', '2701-1100', '2702-1100']);
    expect(grid.noDataCount).toBe(1);
    expect(grid.hasData).toBe(false);
    expect(grid.sources).toEqual([]);
  });

  it('lists every absent tile in an uncovered coarse box bordering a covered outside tile or missing-gsd item (#13371)', async () => {
    const onlyHalfMetre = item(2025, 2701, 1100);
    delete onlyHalfMetre.assets['swissalti3d_2025_2701-1100_2_2056_5728.tif'];
    const server = terrainServer(
      { 'https://cog.test/swissalti3d_2025_2699-1100_2.tif': tile(2_699_000, 1_100_000, plane) },
      [item(2025, 2699, 1100), onlyHalfMetre],
    );
    const grid = await elevationGrid(
      testClient(server.fetch),
      { minX: 2_700_000, minY: 1_100_100, maxX: 2_702_100, maxY: 1_100_200 },
      { resolution: 5000 },
    );
    expect(grid.width).toBe(1);
    expect(grid.height).toBe(1);
    expect(grid.missingTiles).toEqual(['2700-1100', '2701-1100', '2702-1100']);
    expect(grid.noDataCount).toBe(1);
    expect(grid.hasData).toBe(false);
  });

  it('does not overflow call arguments when an uncovered coarse box spans the full LV95 envelope (#13371)', async () => {
    const server = terrainServer({}, []);
    const grid = await elevationGrid(
      testClient(server.fetch),
      { minX: 2_420_100, minY: 1_030_100, maxX: 2_899_900, maxY: 1_349_900 },
      { resolution: 1_000_000 },
    );
    expect(grid.width).toBe(1);
    expect(grid.height).toBe(1);
    expect(grid.missingTiles.length).toBe(480 * 320);
    expect(grid.hasData).toBe(false);
    expect(grid.noDataCount).toBe(1);
  });

  it('turns NoData pixels into NaN only where they contribute', async () => {
    // Pixel (col 8, row 8) of tile 2600-1199 covers x 2600500–2600562.5, y 1199437.5–1199500.
    const server = terrainServer(
      { 'https://cog.test/swissalti3d_2025_2600-1199_2.tif': tile(2_600_000, 1_199_000, plane, [[8, 8]]) },
      [item(2025, 2600, 1199)],
    );
    const box = { minX: 2_600_100, minY: 1_199_100, maxX: 2_600_900, maxY: 1_199_900 };
    const grid = await elevationGrid(testClient(server.fetch), box, { resolution: 100 });
    const at = (x: number, y: number): number => grid.values[((box.maxY - y) / 100) * grid.width + (x - box.minX) / 100];
    expect(Number.isNaN(at(2_600_500, 1_199_500))).toBe(true);
    expect(at(2_600_300, 1_199_300)).toBeCloseTo(plane(2_600_300, 1_199_300), 3);
    expect(grid.noDataCount).toBeGreaterThan(0);
    expect(grid.noDataCount).toBeLessThan(4);
  });

  it('rejects boxes that are not LV95 and absurd sizes', async () => {
    const client = testClient(mockFetch().fetch);
    await expect(elevationGrid(client, { minX: 7.4, minY: 46.9, maxX: 7.5, maxY: 47 }, { resolution: 1 })).rejects.toThrow(
      /not in LV95/,
    );
    await expect(elevationGrid(client, BOX, { resolution: 0.01 })).rejects.toThrow(/maxNodes/);
    // NaN compares false with everything: it must be refused, not let the limit lapse.
    await expect(elevationGrid(client, BOX, { resolution: 0.01, maxNodes: NaN })).rejects.toThrow(/maxNodes must be a number/);
    await expect(elevationGrid(client, BOX, { resolution: 100, maxSourcePixels: NaN })).rejects.toThrow(/maxSourcePixels must be a number/);
  });
});

describe('selectTiles on the recorded catalogue', () => {
  it('keeps the newest acquisition of tile 2600-1199', () => {
    const fc = fixture<{ features: StacItem[] }>('stac-swissalti3d-items-2600-1199.json');
    const { tiles, missing } = selectTiles(fc.features, { minX: 2_600_100, minY: 1_199_100, maxX: 2_600_900, maxY: 1_199_900 });
    expect(missing).toEqual([]);
    expect(tiles.map((t) => t.item.id)).toEqual(['swissalti3d_2025_2600-1199']);
  });
});
