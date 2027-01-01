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

test('one source tile serves interior globe tiles without re-downloading, and a finished download is drawn', async () => {
  const asked: string[] = [];
  const { heights, renders } = openTerrain(async (zoom, x, y) => { asked.push(`${zoom}/${x}/${y}`); return slope; });
  for (let x = 9; x < 15; x++) for (let y = 1; y < 7; y++) await heights(x, y, 6);
  assert.deepEqual(asked, ['3/1/0'], 'globe tiles that share a source tile must share its download');
  assert.equal(renders(), 1);
});

test('heights count from the ellipsoid, and neighbouring globe tiles meet within and across source tiles on both axes', async () => {
  const ramp = (_zoom: number, tileX: number, tileY: number): TerrainTile => ({
    size: 512,
    heightAt: (column, row) => (tileX * 512 + column) + (tileY * 512 + row) * 0.25,
  });
  const { heights } = openTerrain(async (zoom, tileX, tileY) => ramp(zoom, tileX, tileY));
  // Within one source tile (3/1/0): x=8 and x=9 share column 64 (pixel centre 63.5).
  const [innerLeft, innerRight] = [await heights(8, 3, 6), await heights(9, 3, 6)];
  const expectedInner = (512 + 63.5) + (3 * 64 - 0.5) * 0.25 + seaLevel(9, 3, 6);
  assert.ok(Math.abs(innerLeft[64] - expectedInner) < 1e-3, `inner left tile ends at ${innerLeft[64]}, expected ${expectedInner}`);
  for (let row = 0; row <= 64; row++) assert.equal(innerLeft[row * 65 + 64], innerRight[row * 65], `inner X gap in row ${row}`);

  // Across X source boundary: x=15 (source 3/1/0) and x=16 (source 3/2/0) share the exact same edge heights.
  const [west, east] = [await heights(15, 7, 6), await heights(16, 7, 6)];
  for (let row = 0; row <= 64; row++) {
    assert.equal(west[row * 65 + 64], east[row * 65], `cross-source X seam in row ${row}`);
  }
  // Across Y source boundary: y=7 (source 3/1/0) and y=8 (source 3/1/1) share the exact same edge heights.
  const south = await heights(15, 8, 6);
  for (let col = 0; col <= 64; col++) {
    assert.equal(west[64 * 65 + col], south[col], `cross-source Y seam in col ${col}`);
  }
  // Diagonal corner shared by all four source tiles (3/1/0, 3/2/0, 3/1/1, 3/2/1).
  const southEast = await heights(16, 8, 6);
  assert.equal(west[64 * 65 + 64], southEast[0], 'four-tile source corner must match bit-for-bit');
});

test('mixed-coverage corner above global zoom stays seam-free when southern neighbours are absent', async () => {
  const flat = (h: number): TerrainTile => ({ size: 512, heightAt: () => h });
  const { heights } = openTerrain(async (_z, tx, ty) => (ty !== 4095 ? null : tx === 4095 ? flat(100) : tx === 4096 ? flat(104) : null));
  const [west, east] = [await heights(32767, 32767, 16), await heights(32768, 32767, 16)];
  assert.equal(west[64 * 65 + 64], east[64 * 65], 'shared bottom corner must match bit-for-bit');
  assert.ok(Math.abs(west[64 * 65 + 64] - (102 + seaLevel(32768, 32768, 16))) < 1e-3);
});

test('nodata pixels inside a tile are omitted from interpolation instead of pulling terrain below sea level', async () => {
  const coastal: TerrainTile = { size: 512, heightAt: (col) => (col < 100 ? null : 400) };
  const { heights } = openTerrain(async () => coastal);
  // Level 3 tile x=1 spans source pixels 64..128: left edge (63..64) is all nodata, col 36 crosses 99..100, right edge (127..128) is land.
  const tile = await heights(1, 0, 3);
  assert.ok(Math.abs(tile[0] - seaLevel(1, 0, 3)) < 1e-3, 'all-nodata corner falls back to sea level');
  assert.ok(Math.abs(tile[36] - (400 + seaLevel(1 + 36 / 64, 0, 3))) < 1e-3, 'nodata neighbour does not drag coastal pixel down');
  assert.ok(Math.abs(tile[64] - (400 + seaLevel(2, 0, 3))) < 1e-3, 'valid land keeps its true height');
  for (let i = 0; i < tile.length; i++) assert.ok(tile[i] > -200, `nodata must never create a trench (got ${tile[i]})`);
});

test('open sea is flat at sea level, not a hole', async () => {
  const { heights } = openTerrain(async () => null);
  const sea = await heights(100, 100, 15);
  assert.ok(Math.abs(sea[0] - seaLevel(100, 100, 15)) < 1e-3, `sea lies at ${sea[0]}`);
});

test('where no finer terrain is published the globe keeps the coarser tile and does not ask again', async () => {
  const asked: number[] = [];
  const { provider } = openTerrain(async (zoom) => { asked.push(zoom); return null; });
  assert.equal(provider.getTileDataAvailable(1025, 1025, 16), true);
  await assert.rejects(Promise.resolve(provider.requestTileGeometry(1025, 1025, 16)), /No finer terrain/);
  assert.equal(provider.getTileDataAvailable(1025, 1025, 16), false, 'the missing tile is asked for again');
  assert.equal(provider.getTileDataAvailable(8200, 8200, 19), false, 'tiles below a missing one are asked for');
  assert.equal(provider.getTileDataAvailable(1041, 1025, 16), true);
  assert.deepEqual(asked, [13]);
});

test('at most six downloads run at once, and a failed one is tried again', async () => {
  const waiting: Array<(error: Error) => void> = [];
  const { provider } = openTerrain(() => new Promise((_, reject) => waiting.push(reject)));
  // Interior globe tiles each depend on a single source tile.
  const ask = (x: number) => provider.requestTileGeometry(x * 8 + 1, 1, 9);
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
