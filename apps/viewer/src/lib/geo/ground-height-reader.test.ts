/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { stubTerrainTiles, type TerrainTiles } from '@/test/terrain-tiles';
import { GroundHeightReader } from './ground-height-reader';

let tiles: TerrainTiles | undefined;
afterEach(() => { tiles?.restore(); tiles = undefined; });

// A successful read is remembered by position, so every test uses its own place.
let lat = -20;
const place = () => ({ lat: lat += 1, lon: 36.8 });

describe('ground height beside the view', () => {
  it('answers at once with nothing, shares one request, and knows the height afterwards', async () => {
    tiles = stubTerrainTiles(1660);
    const reader = new GroundHeightReader(), here = place();
    const first = reader.at(here), again = reader.at({ ...here });
    assert.equal(first.known, null);
    assert.equal(again.later, first.later);
    const found = await first.later;
    assert.ok(found?.ok);
    assert.equal(found.height, 1660);
    assert.deepEqual(reader.at(here), { known: found, later: null, nearby: null });
  });

  it('asks a host that did not answer again, but keeps saying why there is no height', async () => {
    tiles = stubTerrainTiles(null, { status: 503 });
    const reader = new GroundHeightReader(), here = place();
    await reader.at(here).later;
    const retry = reader.at(here);
    assert.deepEqual(retry.known, { ok: false, reason: 'unavailable' });
    assert.ok(retry.later);
    await retry.later;
  });

  it('does not ask again where no terrain is published', async () => {
    tiles = stubTerrainTiles(null);
    const reader = new GroundHeightReader(), here = place();
    await reader.at(here).later;
    assert.deepEqual(reader.at(here), { known: { ok: false, reason: 'no-data' }, later: null, nearby: null });
  });

  it('lends the last height to a place close by as ground to stand on, never as its height', async () => {
    tiles = stubTerrainTiles(1660);
    const reader = new GroundHeightReader(), here = place();
    await reader.at(here).later;
    const close = reader.at({ ...here, lon: here.lon + 0.001 });
    assert.equal(close.known, null);
    assert.equal(close.nearby, 1660);
    const far = reader.at({ ...here, lon: here.lon + 1 });
    assert.equal(far.nearby, null);
    await far.later;
  });

  it('keeps lending that height when the exact place gives none, but only as long as it is close', async () => {
    tiles = stubTerrainTiles(1660);
    const reader = new GroundHeightReader(), here = place();
    await reader.at(here).later;
    tiles.restore();
    tiles = stubTerrainTiles(null, { status: 503 });
    const step = (degrees: number) => ({ ...here, lon: here.lon + degrees });
    await reader.at(step(0.015)).later;
    const failed = reader.at(step(0.015));
    assert.deepEqual([failed.known, failed.nearby], [{ ok: false, reason: 'unavailable' }, 1660]);
    await failed.later;
    const further = reader.at(step(0.03));
    assert.equal(further.nearby, null, 'three kilometres from where it was read');
    await further.later;
  });

  it('gives up on a silent host when the place changes or the view closes', async () => {
    tiles = stubTerrainTiles(1660, { answer: new Promise(() => {}) });
    const reader = new GroundHeightReader();
    const left = reader.at(place()).later, closed = reader.at(place()).later;
    assert.deepEqual(await left, { ok: false, reason: 'unavailable' });
    reader.stop();
    assert.deepEqual(await closed, { ok: false, reason: 'unavailable' });
  });
});
