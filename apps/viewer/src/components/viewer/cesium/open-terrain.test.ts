/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as Cesium from 'cesium';
import { egm96Undulation } from '@ifc-lite/geo';
import type { TerrainTile } from '@ifc-lite/site-context';
import { createOpenTerrain, type OpenTerrainHost } from './open-terrain';

/** A tile whose height is its own column, so that a sample tells where it was taken. */
const slope: TerrainTile = { size: 512, heightAt: (column) => column };

function openTerrain(readTile: NonNullable<OpenTerrainHost['readTile']>) {
  let renders = 0;
  const provider = createOpenTerrain(Cesium, { signal: new AbortController().signal, requestRender: () => { renders++; }, readTile });
  const heights = async (x: number, y: number, level: number) => {
    const data = await provider.requestTileGeometry(x, y, level);
    assert.ok(data, 'the globe tile was put off');
    return (data as unknown as { _buffer: Float32Array })._buffer;
  };
  return { provider, heights, renders: () => renders };
}
const seaLevel = (x: number, y: number, level: number) => {
  const world = 2 ** level;
  return egm96Undulation(Math.atan(Math.sinh(Math.PI * (1 - 2 * y / world))) * 180 / Math.PI, x / world * 360 - 180);
};

test('one source tile serves the 64 globe tiles inside it, and a finished download is drawn', async () => {
  const asked: string[] = [];
  const { heights, renders } = openTerrain(async (zoom, x, y) => { asked.push(`${zoom}/${x}/${y}`); return slope; });
  for (let x = 8; x < 16; x++) for (let y = 0; y < 8; y++) await heights(x, y, 6);
  assert.deepEqual(asked, ['3/1/0'], 'globe tiles that share a source tile must share its download');
  assert.equal(renders(), 1);
});

test('heights count from the ellipsoid, and neighbouring globe tiles meet', async () => {
  const { heights } = openTerrain(async () => slope);
  const [left, right] = [await heights(8, 3, 6), await heights(9, 3, 6)];
  // The right edge of one is the left edge of the next: 64 of 512 pixels in, between two pixel centres.
  assert.ok(Math.abs(left[64] - (63.5 + seaLevel(9, 3, 6))) < 1e-3, `left tile ends at ${left[64]}`);
  for (let row = 0; row <= 64; row++) assert.equal(left[row * 65 + 64], right[row * 65], `gap in row ${row}`);
});

test('open sea is flat at sea level, not a hole', async () => {
  const { heights } = openTerrain(async () => null);
  const sea = await heights(100, 100, 15);
  assert.ok(Math.abs(sea[0] - seaLevel(100, 100, 15)) < 1e-3, `sea lies at ${sea[0]}`);
});

test('where no finer terrain is published the globe keeps the coarser tile and does not ask again', async () => {
  const asked: number[] = [];
  const { provider } = openTerrain(async (zoom) => { asked.push(zoom); return null; });
  assert.equal(provider.getTileDataAvailable(1024, 1024, 16), true);
  await assert.rejects(Promise.resolve(provider.requestTileGeometry(1024, 1024, 16)), /No finer terrain/);
  assert.equal(provider.getTileDataAvailable(1024, 1024, 16), false, 'the missing tile is asked for again');
  assert.equal(provider.getTileDataAvailable(8192, 8192, 19), false, 'tiles below a missing one are asked for');
  assert.equal(provider.getTileDataAvailable(1040, 1024, 16), true);
  assert.deepEqual(asked, [13]);
});

test('at most six downloads run at once, and a failed one is tried again', async () => {
  const waiting: Array<(error: Error) => void> = [];
  const { provider } = openTerrain(() => new Promise((_, reject) => waiting.push(reject)));
  const ask = (x: number) => provider.requestTileGeometry(x * 8, 0, 9);
  const started = Array.from({ length: 6 }, (_, x) => ask(x));
  assert.ok(started.every(Boolean), 'the first six must start');
  assert.equal(ask(6), undefined, 'the seventh must wait');
  const failed = started.map((tile) => assert.rejects(Promise.resolve(tile)));
  const warn = console.warn, warnings: unknown[] = [];
  console.warn = (...line) => warnings.push(line);
  try {
    waiting.forEach((reject) => reject(new Error('offline')));
    await Promise.all(failed);
  } finally { console.warn = warn; }
  assert.equal(warnings.length, 1, 'one warning says it');
  assert.ok(ask(0), 'the failed tile must be tried again');
  assert.equal(waiting.length, 7);
});

test('without any terrain the globe is smooth instead of empty', async () => {
  const { heights } = openTerrain(async () => { throw new Error('offline'); });
  const warn = console.warn;
  console.warn = () => {};
  try { assert.ok(Math.abs((await heights(0, 0, 0))[0] - seaLevel(0, 0, 0)) < 1e-3, 'the first tile must exist'); } finally { console.warn = warn; }
});
