/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The view says when parts of it are missing for lack of room (#14618). */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { encodeTilePayload, type UnboundedTileMeta } from './tile-codec.js';
import type { DemandLens } from './unbounded-demand-scheduler.js';
import { TileDemand } from './unbounded-tile-demand.js';

type Vec = [number, number, number];
const LENS: DemandLens = { up: [0, 1, 0], fovY: Math.PI / 4, aspect: 1.5 };
const AHEAD: Vec = [0, 0, -1], BACK: Vec = [0, 0, 1];
/** Tiles of 10 m, each 0.1 m beside the last, `z` metres along the view. */
const tiles = (count: number, z = -100, first = 1): UnboundedTileMeta[] => Array.from({ length: count }, (_, i) => (
  { tileId: first + i, min: [i / 10, 0, z - 10], max: [i / 10 + 10, 10, z], productCount: 1, sampleProductId: first + i, rgba8: 0 }));

/** GPU memory for `room` tiles. The GPU does not take the `refused` ones, whatever the room. `says` is every message in turn. */
function view(all: UnboundedTileMeta[], room: number, { unreadable = [], tooLarge = [], refused = [], hold }: { unreadable?: number[]; tooLarge?: number[]; refused?: number[]; hold?: Promise<void> } = {}) {
  const visible = new Set<number>(), says: boolean[] = [], warnings: string[] = [], controller = new AbortController();
  const demand = new TileDemand(all, {
    signal: controller.signal, onWarning: error => warnings.push(error.message), onUpload() {}, onPartsMissing: missing => says.push(missing),
    cache: {
      async readCachedTile(id) {
        await hold;
        if (unreadable.includes(id)) throw new Error('unreadable');
        if (tooLarge.includes(id)) return null;
        return encodeTilePayload({
          tileId: id, originYup: [0, 0, 0], boundsMin: [0, 0, 0], boundsMax: [1, 1, 1], productIds: Uint32Array.of(id), productColors: Uint32Array.of(1),
          opaquePages: [{ vertices: new Uint8Array(60), indices: Uint16Array.of(0, 1, 2), vertexCount: 3 }],
          transparentPages: [], prototypes: [], instancedGroups: [], flatTriangles: 1, instanceCount: 0,
        });
      },
      readTileProducts: async id => Uint32Array.of(id), writeCachedTile: async () => true,
    },
    meshers: { mesh: async () => { throw new Error('IFC tile mesh budget exceeded'); } },
    layer: {
      hasTile: id => visible.has(id), evictTile: id => { visible.delete(id); },
      uploadTile({ tileId }, limits) {
        if (refused.includes(tileId)) return false;
        for (const id of limits?.spare ?? []) if (visible.size >= room) visible.delete(id);
        if (visible.size >= Math.min(room, limits?.maxTiles ?? Infinity)) return false;
        visible.add(tileId);
        return true;
      },
      fitsBeside: (kept, more) => kept + more <= room * 2048, isFull: () => visible.size >= room, memoryFreed: async () => false,
    },
  });
  let now = 0;
  return {
    says, visible, warnings, close: () => controller.abort(),
    async look(forward: Vec, eye: Vec = [5, 5, 0]) {
      demand.update(eye, 800, now += 200, forward, LENS);
      for (let i = 0; i < 400; i++) await setImmediate();
    },
  };
}

describe('a view with parts missing', () => {
  it('says so when the memory is too small, and nothing when all fit', async () => {
    const small = view(tiles(8), 4), large = view(tiles(8), 8);
    await small.look(AHEAD);
    await large.look(AHEAD);
    assert.deepEqual([small.visible.size, small.says], [4, [true]]);
    assert.deepEqual([large.visible.size, large.says], [8, [false]]);
    small.close();
    large.close();
  });

  it('also when there are more tiles than places, however much memory is free', async () => {
    const { look, says, visible, close } = view(tiles(97), 1000);
    await look(AHEAD);
    assert.deepEqual([visible.size, says], [96, [true]]);
    close();
  });

  it('never says so while tiles are still loading', async () => {
    let go!: () => void;
    const { look, says, close } = view(tiles(8), 4, { hold: new Promise(resolve => { go = resolve; }) });
    await look(AHEAD);
    assert.deepEqual(says, []);
    go();
    await look([0, 0.01, -1]);
    assert.deepEqual(says, [true]);
    close();
  });

  it('takes it back once everything in the picture is there', async () => {
    // Eight tiles ahead, three behind.
    const { look, says, close } = view([...tiles(8), ...tiles(3, 110, 9)], 4);
    await look(AHEAD);
    await look(BACK);
    assert.deepEqual(says, [true, false], 'those out of the picture do not count');
    await look(AHEAD);
    assert.deepEqual(says, [true, false, true]);
    close();
  });

  it('leaves out tiles that are too far away to be worth loading', async () => {
    const { look, says, close } = view([...tiles(4), ...tiles(8, -5000, 5)], 4);
    await look(AHEAD);
    assert.deepEqual(says, [false]);
    close();
  });

  it('does not blame the memory for tiles that cannot be read or shown at all', async () => {
    const { look, says, close } = view(tiles(6), 8, { unreadable: [2], tooLarge: [3] });
    await look(AHEAD);
    assert.deepEqual(says, [false]);
    close();
  });

  it('does not blame the memory when the GPU refuses a tile that has room', async () => {
    const { look, says, warnings, close } = view(tiles(1), 8, { refused: [1] });
    await look(AHEAD);
    assert.deepEqual([says, warnings], [[false], ['GPU upload refused for IFC tile 1']]);
    close();
  });

  it('does not blame the memory when the GPU gives a tile up later', async () => {
    const { look, says, visible, close } = view(tiles(2), 8);
    await look(AHEAD);
    visible.delete(1);
    await look(AHEAD);
    assert.deepEqual([[...visible], says], [[2], [false]]);
    close();
  });

  it('stays on from overview to close-up when unloaded tiles share model-wide bounds, and clears when in-view data is complete', async () => {
    const cityWide = (count: number): UnboundedTileMeta[] => Array.from({ length: count }, (_, i) => (
      { tileId: i + 1, min: [0, 0, 0], max: [9000, 500, 21000], productCount: 1, sampleProductId: i + 1, rgba8: 0, suppressHlod: true }));
    const overviewEye: Vec = [30_300, 24_250, 28_800];
    const towardModel: Vec = [4500 - overviewEye[0], 250 - overviewEye[1], 10_500 - overviewEye[2]];
    const awayFromModel: Vec = [1, 1, 1];
    const closeupEye: Vec = [4500, 100, 10_500];

    const crowded = view(cityWide(8), 4);
    await crowded.look(towardModel, overviewEye);
    assert.deepEqual([crowded.visible.size, crowded.says], [4, [true]], 'overview shows the notice when only four of eight model-wide tiles fit');
    await crowded.look(AHEAD, closeupEye);
    assert.deepEqual(crowded.says, [true], 'close-up keeps the notice while unloaded tiles can still hold geometry here');
    await crowded.look(awayFromModel, overviewEye);
    assert.deepEqual(crowded.says, [true, false], 'looking away outside the model bounds clears the notice');
    crowded.close();

    const roomy = view(cityWide(8), 8);
    await roomy.look(towardModel, overviewEye);
    await roomy.look(AHEAD, closeupEye);
    assert.deepEqual([roomy.visible.size, roomy.says], [8, [false]], 'never warns when all model-wide tiles fit');
    roomy.close();
  });

  it('clears in a close-up once every spatially bounded tile in view fits', async () => {
    const shifted = tiles(4, -100, 5).map(tile => ({
      ...tile,
      min: [tile.min[0] + 300, tile.min[1], tile.min[2]] as Vec,
      max: [tile.max[0] + 300, tile.max[1], tile.max[2]] as Vec,
    }));
    const { look, says, visible, close } = view([...tiles(4), ...shifted], 4);
    await look(AHEAD, [155, 5, 350]);
    assert.deepEqual([visible.size, says], [4, [true]], 'overview misses the four tiles that did not fit');
    await look(AHEAD, [5, 5, 0]);
    assert.deepEqual(says, [true, false], 'close-up clears once all four in-view tiles are loaded');
    await look(AHEAD, [155, 5, 350]);
    assert.deepEqual(says, [true, false, true], 'returning to the overview restores the notice');
    close();
  });
});
