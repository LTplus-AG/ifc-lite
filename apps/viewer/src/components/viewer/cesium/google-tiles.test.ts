/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import * as C from 'cesium';
import { pendingCustomTilesets, resetCesiumStub } from '@/test/cesium-stub';
import { forgetGoogleRoot, GoogleTilesError, lacksGoogleTiles, loadGoogleTiles, tileRefused } from './google-tiles';

const realFetch = globalThis.fetch;
let asked: string[] = [];
const answer = (status: number, body: object = {}) => {
  globalThis.fetch = async (input) => { asked.push(String(input)); return Response.json(body, { status }); };
};

beforeEach(() => { asked = []; forgetGoogleRoot(); resetCesiumStub(); mock.timers.enable({ apis: ['Date'] }); });
afterEach(() => { globalThis.fetch = realFetch; mock.timers.reset(); });

/** Starts a globe's tiles and hands back what CesiumJS was told to load. */
async function globe(key = 'a-key'): Promise<InstanceType<typeof C.Resource>> {
  const before = pendingCustomTilesets.length;
  void loadGoogleTiles(C, key);
  await new Promise((done) => setImmediate(done));
  assert.equal(pendingCustomTilesets.length, before + 1, 'CesiumJS was given no tiles to load');
  return pendingCustomTilesets.at(-1)!.url as never;
}

test('every globe of a page shares one root request for almost three hours', async () => {
  answer(200, { root: { children: [] } });
  const files = [];
  for (const minutes of [0, 60, 100]) {
    mock.timers.tick(minutes * 60_000);
    // CesiumJS derives a resource of its own before it reads the file.
    files.push(await (await globe()).getDerivedResource({}).fetchJson());
  }
  assert.equal(asked.length, 1, 'each globe asked for a root of its own, and Google bills each');
  assert.deepEqual(files[2], { root: { children: [] } });
  assert.notEqual(files[0], files[1], 'CesiumJS writes into the file, so each globe needs a copy');
  mock.timers.tick(10 * 60_000);
  await globe();
  assert.equal(asked.length, 2, 'the root outlived its permission');
});

test('tiles below the root are ordinary requests with the key', async () => {
  answer(200);
  const root = await globe('k 1');
  const tile = root.getDerivedResource({ url: '/v1/3dtiles/datasets/a/files/b.glb?session=s' });
  const url = new URL(tile.url);
  assert.deepEqual([url.origin + url.pathname, url.searchParams.get('key'), url.searchParams.get('session')],
    ['https://tile.googleapis.com/v1/3dtiles/datasets/a/files/b.glb', 'k 1', 's']);
  assert.equal(root.getDerivedResource(undefined as never), root, 'CesiumJS may ask without any options');
  assert.equal(tile.fetchJson, C.Resource.prototype.fetchJson, 'a tile must not be answered with the root file');
  assert.equal(new URL(asked[0]).searchParams.get('key'), 'k 1');
});

test('a refused root names the reason and is asked for again', async () => {
  for (const [status, refusal] of [[429, 'limit'], [403, 'unavailable'], [500, 'unavailable']] as const) {
    answer(status);
    await assert.rejects(loadGoogleTiles(C, 'a-key'), (error) => error instanceof GoogleTilesError && error.refusal === refusal, `HTTP ${status}`);
  }
  answer(429, { error: { message: "Quota exceeded for quota metric 'Root tile requests' and limit 'Root tile requests per minute'" } });
  await assert.rejects(loadGoogleTiles(C, 'a-key'), (error) => error instanceof GoogleTilesError && error.refusal === 'unavailable', 'a busy minute is not the end of the day');
  assert.equal(asked.length, 4);
  assert.deepEqual(['429', '403', '404', '500'].map((status) => tileRefused(`Request has failed. Status Code: ${status}`)), [true, true, false, false]);
  assert.equal(tileRefused('broken glb'), false);
});

test('no 3D data is a finished, coarse tile over the place', () => {
  const place = C.Cartesian3.fromDegrees(36.8, -1.3), far = C.Cartesian3.fromDegrees(8.5, 47.4);
  const tile = (radius: number, children: object[] = [], center = place, content: object | null = {}) => ({ boundingSphere: new C.BoundingSphere(center, radius), children, content });
  const lacks = (root: object) => lacksGoogleTiles(C, { root } as never, place);
  const world = 1e7;
  assert.equal(lacks(tile(world, [tile(5000)])), true, 'the bare ground ends in a coarse tile');
  assert.equal(lacks(tile(world, [tile(5000, [tile(150)])])), false, 'a city has fine tiles');
  assert.equal(lacks(tile(world, [tile(5000, [], place, null)])), false, 'a tile that is not loaded yet may still have finer ones');
  assert.equal(lacks(tile(world, [tile(150, [], far)])), true, 'fine tiles elsewhere do not help here');
});

/** Builds a vertical chain of recorded Google 3D tile descriptors (radius in metres, triangle count). */
function chain(
  center: InstanceType<typeof C.Cartesian3>,
  levels: ReadonlyArray<readonly [radius: number, trianglesLength: number]>,
  extras: readonly object[] = [],
): object {
  let node: object = {
    boundingSphere: new C.BoundingSphere(center, levels.at(-1)![0]),
    children: extras,
    content: { ready: true, trianglesLength: levels.at(-1)![1] },
  };
  for (let i = levels.length - 2; i >= 0; i -= 1) {
    node = {
      boundingSphere: new C.BoundingSphere(center, levels[i][0]),
      children: [node],
      content: { ready: true, trianglesLength: levels[i][1] },
    };
  }
  return node;
}

/** Shifts a WGS84 anchor horizontally by `(eastM, northM)` metres along local ENU tangent vectors. */
function offset(lon: number, lat: number, h: number, eastM: number, northM: number): InstanceType<typeof C.Cartesian3> {
  const mPerDegLat = 111_320;
  const mPerDegLon = mPerDegLat * Math.cos((lat * Math.PI) / 180);
  return C.Cartesian3.fromDegrees(lon + eastM / mPerDegLon, lat + northM / mPerDegLat, h);
}

const WORLD_ROOT = (children: readonly object[]) => ({
  boundingSphere: new C.BoundingSphere(new C.Cartesian3(0, 0, 0), 1.33e7),
  children,
  content: { ready: true, trianglesLength: 0 },
});

test('recorded non-3D land cities, mountains, and ocean fall back despite depth-25 subdivision', () => {
  // Ulaanbaatar: model height 1300 m vs tile surface 1270 m; real d=15..25 ray + nearby 1023 m tile (469 tris)
  const ubPlace = C.Cartesian3.fromDegrees(106.9177, 47.9184, 1300);
  const ubSurface = C.Cartesian3.fromDegrees(106.9177, 47.9184, 1270);
  const ubNearby = offset(106.9177, 47.9184, 1270, 2451, 0);
  const ubTree = WORLD_ROOT([
    chain(ubSurface, [[8182.5, 204], [4091.0, 129], [2044.4, 91], [1022.1, 101], [510.9, 104], [255.5, 100], [127.7, 79], [63.9, 73], [31.9, 71]], [
      { boundingSphere: new C.BoundingSphere(ubNearby, 1023), children: [], content: { ready: true, trianglesLength: 469 } },
    ]),
  ]);
  assert.equal(lacksGoogleTiles(C, { root: ubTree } as never, ubPlace), true, 'Ulaanbaatar flat terrain');

  // Steep Bogd Khan mountain south of Ulaanbaatar (max 636 tris)
  const ubMtn = C.Cartesian3.fromDegrees(106.92, 47.86, 1750);
  const ubMtnNearby = offset(106.92, 47.86, 1750, 175, 0);
  const ubMtnTree = WORLD_ROOT([
    chain(ubMtn, [[8205.7, 340], [4105.2, 386], [2062.6, 414], [1053.5, 532], [533.6, 613], [262.7, 346], [137.3, 584], [64.2, 306], [32.5, 227]], [
      { boundingSphere: new C.BoundingSphere(ubMtnNearby, 138), children: [], content: { ready: true, trianglesLength: 636 } },
    ]),
  ]);
  assert.equal(lacksGoogleTiles(C, { root: ubMtnTree } as never, ubMtn), true, 'steep bare mountain without 3D buildings');

  // Kathmandu: model 1400 m vs tile surface 1340 m
  const ktmPlace = C.Cartesian3.fromDegrees(85.324, 27.7172, 1400);
  const ktmSurface = C.Cartesian3.fromDegrees(85.324, 27.7172, 1340);
  const ktmTree = WORLD_ROOT([
    chain(ktmSurface, [[6548.8, 285], [3264.8, 123], [1632.7, 156], [816.1, 98], [408.1, 125], [204.1, 141], [102.0, 144], [51.0, 129], [25.5, 122]]),
  ]);
  assert.equal(lacksGoogleTiles(C, { root: ktmTree } as never, ktmPlace), true, 'Kathmandu flat terrain');

  // Nairobi
  const nboPlace = C.Cartesian3.fromDegrees(36.8219, -1.2921, 1660);
  const nboTree = WORLD_ROOT([
    chain(nboPlace, [[6914.2, 160], [3456.7, 158], [1728.8, 186], [864.5, 163], [432.1, 153], [216.0, 142], [108.0, 107], [54.0, 76], [27.0, 107]], [
      { boundingSphere: new C.BoundingSphere(offset(36.8219, -1.2921, 1660, 2913, 0), 865), children: [], content: { ready: true, trianglesLength: 280 } },
    ]),
  ]);
  assert.equal(lacksGoogleTiles(C, { root: nboTree } as never, nboPlace), true, 'Nairobi flat terrain');

  // Open ocean (Mid-Pacific leaf terminates at r = 13,813 m)
  const pacPlace = C.Cartesian3.fromDegrees(-140.0, 0.0, 0);
  const pacTree = WORLD_ROOT([
    { boundingSphere: new C.BoundingSphere(pacPlace, 13_813), children: [], content: { ready: true, trianglesLength: 88 } },
  ]);
  assert.equal(lacksGoogleTiles(C, { root: pacTree } as never, pacPlace), true, 'Mid-Pacific coarse ocean tile');
});

test('recorded 3D cities and flat spots inside them stay photorealistic', () => {
  // Zurich HB
  const zrhPlace = C.Cartesian3.fromDegrees(8.538, 47.378, 455);
  const zrhTree = WORLD_ROOT([
    chain(zrhPlace, [[8234.0, 838], [4122.4, 857], [2067.5, 3075], [1031.0, 3888], [517.0, 3018], [258.1, 7358], [129.5, 8058], [64.4, 3120], [32.3, 2288]]),
  ]);
  assert.equal(lacksGoogleTiles(C, { root: zrhTree } as never, zrhPlace), false, 'Zurich HB');

  // Lake Zurich (1.2 km offshore): d=15 ancestor carries 1,394 tris; nearby shoreline 1.26 km away carries 2,096 tris
  const lakePlace = C.Cartesian3.fromDegrees(8.55, 47.35, 453);
  const lakeWithAncestor = WORLD_ROOT([
    chain(lakePlace, [[8246.0, 1394], [4125.2, 378], [2059.9, 296], [1030.0, 430], [514.4, 56], [257.2, 58], [128.6, 67], [64.3, 58], [32.2, 62]]),
  ]);
  assert.equal(lacksGoogleTiles(C, { root: lakeWithAncestor } as never, lakePlace), false, 'Lake Zurich with d=15 ancestor');
  const lakeWithShore = WORLD_ROOT([
    chain(lakePlace, [[514.4, 56], [257.2, 58], [128.6, 67], [64.3, 58], [32.2, 62]]),
    { boundingSphere: new C.BoundingSphere(offset(8.55, 47.35, 453, 1265, 0), 1034), children: [], content: { ready: true, trianglesLength: 2096 } },
  ]);
  assert.equal(lacksGoogleTiles(C, { root: lakeWithShore } as never, lakePlace), false, 'Lake Zurich with nearby shoreline tile');

  // Zurich Airport flat runway (d=18 has 1,799 tris)
  const zrhAir = C.Cartesian3.fromDegrees(8.55, 47.46, 480);
  const zrhAirTree = WORLD_ROOT([
    chain(zrhAir, [[8234.0, 838], [4113.3, 534], [2056.5, 1332], [1028.7, 1799], [514.4, 697], [257.1, 154], [128.5, 99], [64.2, 264], [32.1, 175]]),
  ]);
  assert.equal(lacksGoogleTiles(C, { root: zrhAirTree } as never, zrhAir), false, 'Zurich Airport');

  // NY Empire State (model h=14 m vs spire h=420 m — radial column matches across vertical offset)
  const nyPlace = C.Cartesian3.fromDegrees(-73.9857, 40.7484, 14);
  const nySpire = C.Cartesian3.fromDegrees(-73.9857, 40.7484, 420);
  const nyTree = WORLD_ROOT([
    chain(nySpire, [[6144.4, 17013], [3087.8, 29802], [1566.1, 20143], [830.9, 15383], [405.4, 460], [232.9, 1432], [111.9, 2162], [52.4, 1148], [30.1, 3755]]),
  ]);
  assert.equal(lacksGoogleTiles(C, { root: nyTree } as never, nyPlace), false, 'NY Empire State across height offset');

  // NY Central Park flat reservoir
  const cpPlace = C.Cartesian3.fromDegrees(-73.965, 40.785, 3);
  const cpTree = WORLD_ROOT([
    chain(cpPlace, [[6168.0, 7162], [3131.1, 5079], [1536.4, 9051], [772.2, 3126], [385.6, 1289], [192.3, 464], [96.3, 601], [47.9, 40], [23.9, 58]], [
      { boundingSphere: new C.BoundingSphere(offset(-73.965, 40.785, 3, 250, 0), 49), children: [], content: { ready: true, trianglesLength: 2904 } },
    ]),
  ]);
  assert.equal(lacksGoogleTiles(C, { root: cpTree } as never, cpPlace), false, 'NY Central Park');
});

test('switches across camera distances 100-800 m on flat land, waits when zoomed far out, and keeps 3D cities', () => {
  const unloadedTile = (center: InstanceType<typeof C.Cartesian3>, radius: number) => ({
    boundingSphere: new C.BoundingSphere(center, radius),
    children: [],
    content: undefined,
    contentReady: false,
    contentUnloaded: true,
    contentFailed: false,
    contentExpired: false,
  });
  const emptyLeaf = (center: InstanceType<typeof C.Cartesian3>, radius: number) => ({
    boundingSphere: new C.BoundingSphere(center, radius),
    children: [],
    content: { ready: true, trianglesLength: 0 },
    contentReady: true,
    contentUnloaded: false,
    contentFailed: false,
    contentExpired: false,
    hasEmptyContent: true,
  });
  const failedLeaf = (center: InstanceType<typeof C.Cartesian3>, radius: number) => ({
    boundingSphere: new C.BoundingSphere(center, radius),
    children: [],
    content: undefined,
    contentReady: false,
    contentUnloaded: false,
    contentFailed: true,
    contentExpired: false,
  });
  const inFlightTile = (center: InstanceType<typeof C.Cartesian3>, radius: number) => ({
    boundingSphere: new C.BoundingSphere(center, radius),
    children: [],
    content: undefined,
    contentReady: false,
    contentUnloaded: false,
    contentFailed: false,
    contentExpired: false,
  });
  const unreadyTileset = (center: InstanceType<typeof C.Cartesian3>, radius: number) => ({
    boundingSphere: new C.BoundingSphere(center, radius),
    children: [],
    content: { ready: false, trianglesLength: 0 },
    hasTilesetContent: true,
  });

  const ubPlace = C.Cartesian3.fromDegrees(106.9177, 47.9184, 1300);
  const ubSurface = C.Cartesian3.fromDegrees(106.9177, 47.9184, 1270);
  const ubLevels: ReadonlyArray<readonly [number, number]> = [
    [8182.5, 204], [4091.0, 129], [2044.4, 91], [1022.1, 101], [510.9, 104], [255.5, 100], [127.7, 79], [63.9, 73], [31.9, 71],
  ];
  const ubAtDepth = (loadedCount: number, extras: readonly object[] = []) =>
    WORLD_ROOT([chain(ubSurface, ubLevels.slice(0, loadedCount), extras)]);

  // 100 m (d=25 loaded), 300 m (d=24 loaded + off-screen UNLOADED neighbour), 500 m (d=23 loaded), 800 m (d=22 loaded)
  assert.equal(lacksGoogleTiles(C, { root: ubAtDepth(9) } as never, ubPlace), true, 'Ulaanbaatar at 100 m');
  assert.equal(lacksGoogleTiles(C, {
    root: ubAtDepth(8, [unloadedTile(offset(106.9177, 47.9184, 1270, 20, 0), 31.9)]),
  } as never, ubPlace), true, 'Ulaanbaatar at 300 m with off-screen unloaded neighbour');
  assert.equal(lacksGoogleTiles(C, {
    root: ubAtDepth(8, [unloadedTile(ubSurface, 31.9)]),
  } as never, ubPlace), true, 'Ulaanbaatar at 500 m with unrequested d=25 child');
  assert.equal(lacksGoogleTiles(C, {
    root: ubAtDepth(7, [unloadedTile(ubSurface, 63.9)]),
  } as never, ubPlace), true, 'Ulaanbaatar at 800 m with unrequested d=23+ children');

  // Empty, 404/failed, and unrequested leaves must NOT permanently block fallback
  assert.equal(lacksGoogleTiles(C, {
    root: ubAtDepth(8, [emptyLeaf(ubSurface, 31.9)]),
  } as never, ubPlace), true, 'permanently empty leaf under loaded fine terrain');
  assert.equal(lacksGoogleTiles(C, {
    root: ubAtDepth(8, [failedLeaf(ubSurface, 31.9)]),
  } as never, ubPlace), true, '404 failed leaf under loaded fine terrain');

  // Far-away view with only coarse tiles (d=20, r=510.9 m) waits without switching
  assert.equal(lacksGoogleTiles(C, {
    root: ubAtDepth(5, [unloadedTile(ubSurface, 255.5)]),
  } as never, ubPlace), false, 'far-away coarse Ulaanbaatar tiles wait for closer zoom');
  assert.equal(lacksGoogleTiles(C, {
    root: WORLD_ROOT([chain(ubSurface, [[510.9, 200]], [unloadedTile(ubSurface, 255.5)])]),
  } as never, ubPlace), false, 'coarse low-tri tile over unrequested city waits');

  // Actively LOADING/PROCESSING tiles and unready external tilesets DO block fallback
  assert.equal(lacksGoogleTiles(C, {
    root: ubAtDepth(7, [inFlightTile(ubSurface, 63.9)]),
  } as never, ubPlace), false, 'in-flight child blocks fallback');
  assert.equal(lacksGoogleTiles(C, {
    root: ubAtDepth(8, [unreadyTileset(ubSurface, 31.9)]),
  } as never, ubPlace), false, 'unready external tileset blocks fallback');

  // Zurich (HB + LakeMid) and NY (Empire + CentralPark) stay photorealistic across 100/300/500/800/3000 m
  const cityChecks: ReadonlyArray<[string, InstanceType<typeof C.Cartesian3>, ReadonlyArray<readonly [number, number]>]> = [
    ['Zurich-HB', C.Cartesian3.fromDegrees(8.538, 47.378, 455), [[8234.0, 838], [4122.4, 857], [2067.5, 3075], [1031.0, 3888], [517.0, 3018], [258.1, 7358], [129.5, 8058], [64.4, 3120], [32.3, 2288]]],
    ['Zurich-LakeMid', C.Cartesian3.fromDegrees(8.55, 47.35, 453), [[8246.0, 1394], [4125.2, 378], [2059.9, 296], [1030.0, 430], [514.4, 56], [257.2, 58], [128.6, 67], [64.3, 58], [32.2, 62]]],
    ['NY-Empire', C.Cartesian3.fromDegrees(-73.9857, 40.7484, 14), [[6144.4, 17013], [3087.8, 29802], [1566.1, 20143], [830.9, 15383], [405.4, 460], [232.9, 1432], [111.9, 2162], [52.4, 1148], [30.1, 3755]]],
    ['NY-CentralPark', C.Cartesian3.fromDegrees(-73.965, 40.785, 3), [[6168.0, 7162], [3131.1, 5079], [1536.4, 9051], [772.2, 3126], [385.6, 1289], [192.3, 464], [96.3, 601], [47.9, 40], [23.9, 58]]],
  ];
  for (const [label, place, levels] of cityChecks) {
    for (const [distLabel, depthCount] of [['3000 m', 5], ['800 m', 7], ['500 m', 8], ['300 m', 8], ['100 m', 9]] as const) {
      const root = WORLD_ROOT([chain(place, levels.slice(0, depthCount))]);
      assert.equal(lacksGoogleTiles(C, { root } as never, place), false, `${label} at ${distLabel}`);
    }
  }

  // Far-away off-centre neighbour tiles must not trigger the coarse (> 1 km) fallback while finer or same-level tiles over place are unloaded
  const zrhPlace = C.Cartesian3.fromDegrees(8.538, 47.378, 455);
  assert.equal(lacksGoogleTiles(C, {
    root: WORLD_ROOT([
      chain(zrhPlace, [[8234.0, 838], [4122.4, 857]], [unloadedTile(zrhPlace, 2067.5)]),
      { boundingSphere: new C.BoundingSphere(offset(8.538, 47.378, 455, 4000, 0), 4122.4), children: [], content: { ready: true, trianglesLength: 500 } },
    ]),
  } as never, zrhPlace), false, 'Zurich HB far-away view with off-centre loaded neighbour stays on Google');

  assert.equal(lacksGoogleTiles(C, {
    root: WORLD_ROOT([
      chain(zrhPlace, [[8234.0, 838]], [unloadedTile(zrhPlace, 4122.4)]),
      { boundingSphere: new C.BoundingSphere(offset(8.538, 47.378, 455, 0, 4000), 4113.3), children: [], content: { ready: true, trianglesLength: 534 } },
    ]),
  } as never, zrhPlace), false, 'Zurich HB with slightly smaller loaded north neighbour and unloaded same-level tile stays on Google');

  assert.equal(lacksGoogleTiles(C, {
    root: WORLD_ROOT([
      chain(ubSurface, ubLevels.slice(0, 5), [unloadedTile(ubSurface, 255.5)]),
      { boundingSphere: new C.BoundingSphere(offset(106.9177, 47.9184, 1270, 4000, 0), 4091.0), children: [], content: { ready: true, trianglesLength: 129 } },
    ]),
  } as never, ubPlace), false, 'Ulaanbaatar at 3 km with off-centre coarse neighbour waits until closer zoom');

  const pacPlace = C.Cartesian3.fromDegrees(-140.0, 0.0, 0);
  assert.equal(lacksGoogleTiles(C, {
    root: WORLD_ROOT([
      { boundingSphere: new C.BoundingSphere(pacPlace, 13_813), children: [], content: { ready: true, trianglesLength: 88 } },
      unloadedTile(offset(-140.0, 0.0, 0, 20_000, 0), 27_600),
    ]),
  } as never, pacPlace), true, 'Mid-Pacific still falls back despite coarser off-screen unloaded neighbour');
});

test('never switches without loaded mesh or during in-flight loading, and isolates distant cities', () => {
  const ubPlace = C.Cartesian3.fromDegrees(106.9177, 47.9184, 1300);
  const zrhPlace = C.Cartesian3.fromDegrees(8.538, 47.378, 455);
  const unloadedLeaf = (radius: number, content: object | null) =>
    WORLD_ROOT([{ boundingSphere: new C.BoundingSphere(ubPlace, radius), children: [], content }]);

  assert.equal(lacksGoogleTiles(C, { root: WORLD_ROOT([]) } as never, ubPlace), false, 'empty root');
  assert.equal(lacksGoogleTiles(C, { root: unloadedLeaf(8182, null) } as never, ubPlace), false, 'unloaded content');
  assert.equal(lacksGoogleTiles(C, { root: unloadedLeaf(8182, { ready: true, trianglesLength: 0 }) } as never, ubPlace), false, 'no loaded mesh under empty leaf');
  assert.equal(lacksGoogleTiles(C, { root: unloadedLeaf(8182, { ready: false, trianglesLength: 0 }) } as never, ubPlace), false, 'Tileset3DTileContent not ready');
  assert.equal(lacksGoogleTiles(C, {
    root: WORLD_ROOT([
      {
        boundingSphere: new C.BoundingSphere(ubPlace, 8182),
        content: { ready: true, trianglesLength: 204 },
        children: [{ boundingSphere: new C.BoundingSphere(ubPlace, 4091), children: [], content: null }],
      },
    ]),
  } as never, ubPlace), false, 'coarse tile with pending child');
  assert.equal(lacksGoogleTiles(C, {
    root: WORLD_ROOT([
      {
        boundingSphere: new C.BoundingSphere(ubPlace, 128),
        content: { ready: true, trianglesLength: 100 },
        children: [{ boundingSphere: new C.BoundingSphere(ubPlace, 64), children: [], content: null }],
      },
    ]),
  } as never, ubPlace), false, 'fine tile with pending child');
  assert.equal(lacksGoogleTiles(C, {
    root: WORLD_ROOT([
      {
        boundingSphere: new C.BoundingSphere(ubPlace, 64),
        content: { ready: true, trianglesLength: 73 },
        children: [{ boundingSphere: new C.BoundingSphere(ubPlace, 32), children: [], content: { ready: false, trianglesLength: 0 } }],
      },
    ]),
  } as never, ubPlace), false, 'fine tile with not-ready external tileset child');
  assert.equal(lacksGoogleTiles(C, {
    root: WORLD_ROOT([
      { boundingSphere: new C.BoundingSphere(ubPlace, 510), children: [], content: { ready: true, trianglesLength: 104 } },
    ]),
  } as never, ubPlace), false, 'mid-zoom tile still refining');

  // Spatial isolation: rich Zurich tiles in the same tree do not suppress Ulaanbaatar fallback
  const mixedTree = WORLD_ROOT([
    chain(zrhPlace, [[258.1, 7358], [129.5, 8058]]),
    chain(ubPlace, [[8182.5, 204], [4091.0, 129], [2044.4, 91], [1022.1, 101], [510.9, 104], [255.5, 100], [127.7, 79], [63.9, 73], [31.9, 71]]),
  ]);
  assert.equal(lacksGoogleTiles(C, { root: mixedTree } as never, ubPlace), true, 'flat city still falls back');
  assert.equal(lacksGoogleTiles(C, { root: mixedTree } as never, zrhPlace), false, 'rich city stays photorealistic');
});
