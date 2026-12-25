/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { egm96Undulation } from '@ifc-lite/geo';
import { resetFeaturesForTest } from '@/lib/features/index.js';
import { stubTerrainTiles, type TerrainTiles } from '@/test/terrain-tiles';
import { groundInModelFrame } from './ground-in-model-frame';
import { queryGroundHeight } from './ground-height';

let tiles: TerrainTiles | undefined;
afterEach(() => { tiles?.restore(); tiles = undefined; resetFeaturesForTest(); });

// A successful read is remembered by position, so every test uses its own place.
let lat = 47;
const place = () => ({ lat: lat += 0.01, lon: 8.54 });

describe('ground height from the open terrain', () => {
  it('names the source and tells detailed national heights from the worldwide model', async () => {
    tiles = stubTerrainTiles(408.5, { zoom: 16 });
    const detailed = await queryGroundHeight(place());
    assert.ok(detailed.ok);
    assert.equal(detailed.height, 408.5);
    assert.equal(detailed.detailed, true);
    assert.match(detailed.attribution.text, /Mapterhorn/);
    assert.deepEqual(tiles.zooms, [17, 16], 'the finest published tile is used');
    tiles.restore();

    tiles = stubTerrainTiles(408.5);
    const worldwide = await queryGroundHeight(place());
    assert.ok(worldwide.ok);
    assert.equal(worldwide.detailed, false);
  });

  it('gives the reason, not a height, where there is no usable terrain', async () => {
    tiles = stubTerrainTiles(null);
    assert.deepEqual(await queryGroundHeight(place()), { ok: false, reason: 'no-data' });
    tiles.restore();
    tiles = stubTerrainTiles(-20_000);
    assert.deepEqual(await queryGroundHeight(place()), { ok: false, reason: 'no-data' }, 'a damaged tile is not a height');
    tiles.restore();
    tiles = stubTerrainTiles(null, { status: 503 });
    assert.deepEqual(await queryGroundHeight(place()), { ok: false, reason: 'unavailable' });
  });

  it('asks nobody when outside services are switched off, and says so', async () => {
    resetFeaturesForTest({ default: 'all', disable: ['privacy.third-party'] });
    tiles = stubTerrainTiles(400);
    assert.deepEqual(await queryGroundHeight(place()), { ok: false, reason: 'disabled' });
    assert.deepEqual(tiles.zooms, []);
  });

  it('stops at a cancelled read, and the next read of the same place still works', async () => {
    const point = place();
    const controller = new AbortController();
    tiles = stubTerrainTiles(400);
    const pending = queryGroundHeight(point, controller.signal);
    controller.abort();
    assert.deepEqual(await pending, { ok: false, reason: 'unavailable' });
    assert.ok(tiles.zooms.length <= 1, `no further tile is asked for (${tiles.zooms})`);
    const again = await queryGroundHeight(point);
    assert.ok(again.ok && again.height === 400);
  });

  it('#14679 a cached height just inside coverage does not extend coverage to 85 degrees', async () => {
    tiles = stubTerrainTiles(408.5, { zoom: 17 });
    const inside = await queryGroundHeight({ lat: 84.9999999995, lon: 8 });
    assert.ok(inside.ok);
    assert.deepEqual(await queryGroundHeight({ lat: 85, lon: 8 }), { ok: false, reason: 'no-data' });
    assert.deepEqual(tiles.zooms, [17]);
  });

  it('reads a place once', async () => {
    const point = place();
    tiles = stubTerrainTiles(12);
    await queryGroundHeight(point);
    const asked = tiles.zooms.length;
    assert.deepEqual(await queryGroundHeight(point), await queryGroundHeight(point));
    assert.equal(tiles.zooms.length, asked);
  });
});

describe('ground height in the model\'s height frame (#1456)', () => {
  const zurich = { lat: 47.3769, lon: 8.5417 };
  it('is unchanged for orthometric models and gets the geoid height for ellipsoidal ones', () => {
    assert.equal(groundInModelFrame(408.5, zurich, false), 408.5);
    assert.equal(groundInModelFrame(408.5, zurich, undefined), 408.5);
    const ellipsoidal = groundInModelFrame(408.5, zurich, true);
    assert.ok(Math.abs(ellipsoidal - 408.5 - egm96Undulation(zurich.lat, zurich.lon)) < 1e-9);
    assert.ok(ellipsoidal > 450 && ellipsoidal < 460, 'the geoid lies about 47 m above the ellipsoid in Zurich');
  });
});
