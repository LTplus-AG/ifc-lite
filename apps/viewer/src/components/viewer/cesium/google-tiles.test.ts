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
