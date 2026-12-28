/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { refusalFrom } from '../refusal.js';
import { deserializeTilesMeta, encodeTilePayload, serializeTilesMeta, type UnboundedTileMeta } from './tile-codec.js';
import { TileDemand } from './unbounded-tile-demand.js';

interface Counts { undrawable: number; unplaced: number; uncertain: boolean }

/** Too far away to be loaded for a view at the origin. */
const FAR = 1_000_000;

function meta(tileId: number, ids: readonly number[], unplaced = false): UnboundedTileMeta {
  return { tileId, min: [0, 0, 0], max: [2, 2, 2], productCount: ids.length, sampleProductId: ids[0]!, rgba8: 0, ...(unplaced && { unplaced }) };
}

/** The products of tile 1 are 11, 12, ..., those of tile 2 21, 22, ... */
const products = (tileId: number, count: number) => Array.from({ length: count }, (_, i) => tileId * 10 + 1 + i);

/** One counter for the index, and a demand for each renderer that shows it. */
async function count(tiles: readonly UnboundedTileMeta[], faults: {
  unreadable?: number[]; missing?: number[]; tooLarge?: number[]; empty?: number[];
  /** Tiles that miss a record that something in them refers to. */ dangling?: number[];
  /** Tiles whose reading fails. */ broken?: Set<number>;
  /** Tiles that fit onto the GPU. */ room?: number;
} = {}) {
  const { UnshownObjects } = await import('./unbounded-unshown-objects.js');
  const told: Counts[] = [], unshown = new UnshownObjects(counts => told.push(counts));
  const has = (ids: number[] | undefined, id: number) => ids?.includes(id) === true;
  function renderer() {
    const visible = new Set<number>(), warnings: Error[] = [], meshed: number[] = [], controller = new AbortController(), full = () => visible.size >= (faults.room ?? Infinity);
    const demand = new TileDemand(tiles, {
      signal: controller.signal, unshown, onWarning: error => { warnings.push(error); }, onUpload: () => {},
      cache: {
        readCachedTile: async () => null, writeCachedTile: async () => true,
        readTileProducts: async id => Uint32Array.from(products(id, tiles[id - 1]!.productCount)),
      },
      layer: {
        hasTile: id => visible.has(id), evictTile: id => { visible.delete(id); }, memoryFreed: async () => false,
        uploadTile: ({ tileId }) => !full() && !!visible.add(tileId), fitsBeside: () => true, isFull: full,
      },
      meshers: {
        async mesh({ tileId, productIds }) {
          meshed.push(tileId);
          if (faults.broken?.has(tileId)) throw new Error('The mesher stopped');
          const ids = [...productIds];
          if (ids.some(id => has(faults.tooLarge, id))) throw new Error('RangeError: IFC tile mesh budget exceeded');
          const failedProducts = Uint32Array.from(ids.filter(id => has(faults.unreadable, id))), missingProducts = Uint32Array.from(ids.filter(id => has(faults.missing, id)));
          const drawn = ids.filter(id => !has(faults.unreadable, id) && !has(faults.missing, id) && !has(faults.empty, id)), at = tiles[tileId - 1]?.unplaced ? FAR : 0;
          return { missingDependencies: Number(has(faults.dangling, tileId)), missingProducts, failedProducts, buffer: encodeTilePayload({
            tileId, originYup: [0, 0, 0], boundsMin: [at, 0, 0], boundsMax: [at + 1, 1, 1],
            productIds: Uint32Array.from(drawn), productColors: new Uint32Array(drawn.length), opaquePages: [], transparentPages: [],
            prototypes: [], instancedGroups: [], flatTriangles: drawn.length, instanceCount: 0,
          }) };
        },
      },
    });
    let time = 0;
    return { visible, warnings, meshed, demand, close: () => controller.abort(), look: async () => { demand.update([time, 0, 0], 800, time += 200); for (let i = 0; i < 200; i++) await setImmediate(); } };
  }
  return { told, renderer };
}

describe('objects of a streamed file that cannot be shown (#14800)', () => {
  it('counts the objects that cannot be drawn, not their tiles, and each once', async () => {
    const { told, renderer } = await count([meta(1, products(1, 5)), meta(2, products(2, 2)), meta(3, products(3, 5))], {
      // One tile shows its other objects, one shows nothing at all, and one is split until an object is alone.
      unreadable: [12, 21], missing: [13, 22], tooLarge: [34], empty: [11, 31],
    });
    const { look, close } = renderer();
    await look();
    assert.deepEqual(told, [{ undrawable: 5, unplaced: 0, uncertain: false }], 'said once, when everything is loaded');
    for (let i = 0; i < 3; i++) await look();
    assert.equal(told.length, 1);
    close();
  });

  it('counts nothing for objects without geometry, a full GPU, a failed reading or a reference that may be harmless', async () => {
    const tiles = [1, 2, 3, 4, 5].map(id => meta(id, products(id, 2)));
    for (const faults of [{ empty: [11, 12, 21] }, { room: 2 }, { broken: new Set([1, 4]) }, { dangling: [2, 3], empty: [31] }]) {
      const { told, renderer } = await count(tiles, faults), { look, close } = renderer();
      for (let i = 0; i < 3; i++) await look();
      assert.deepEqual(told, [], Object.keys(faults).join());
      close();
    }
  });

  it('says without a number that objects may be missing when a whole tile lacks a record and shows nothing', async () => {
    // Nothing in tile 2 or 3 is drawn, and the file lacks a record for each. Tile 1 is only empty, and tile 4 shows an object.
    const tiles = [1, 2, 3, 4].map(id => meta(id, products(id, 2)));
    const { told, renderer } = await count(tiles, { dangling: [2, 3, 4], empty: [11, 12, 21, 22, 31, 32, 41] });
    for (let i = 0; i < 2; i++) {
      const { look, close } = renderer();
      for (let view = 0; view < 3; view++) await look();
      close();
    }
    assert.deepEqual(told, [{ undrawable: 0, unplaced: 0, uncertain: true }], 'once, for all tiles and renderers');
  });

  it('counts the objects of an incomplete tile, warns with a text that can be translated, and gives up only a tile that shows nothing (#14777)', async () => {
    // Both lack a record and have an object that can't be read. Nothing in tile 1 is drawn, tile 2 shows its other object.
    const { told, renderer } = await count([meta(1, products(1, 2)), meta(2, products(2, 2))], { dangling: [1, 2], unreadable: [11, 21], empty: [12] });
    const { demand, visible, warnings, meshed, look, close } = renderer();
    await look();
    assert.deepEqual(told, [{ undrawable: 2, unplaced: 0, uncertain: true }], 'object 12 may be missing, too');
    const said = warnings.map(warning => refusalFrom(warning)).sort((a, b) => a.reason.localeCompare(b.reason));
    assert.deepEqual(said, [1, 2].map(tile => ({
      reason: `Incomplete IFC tile ${tile} (1 missing references, 0 missing products, 1 failed products)`,
      message: { labelKey: 'storageRefusal.incompleteTile', params: { tile, references: 1, missing: 0, failed: 1 } },
    })));
    assert.deepEqual([demand.hasFailed(1), demand.hasFailed(2)], [true, false]);
    assert.deepEqual([...visible], [2]);
    await look();
    assert.deepEqual(meshed.sort(), [1, 2], 'neither is read again for the next view');
    close();
  });

  it('gives only the number when every object of a tile that shows nothing is known to be unreadable', async () => {
    const { told, renderer } = await count([meta(1, products(1, 2)), meta(2, products(2, 2))], { dangling: [1], unreadable: [11], missing: [12] }), { look, close } = renderer();
    await look();
    assert.deepEqual(told, [{ undrawable: 2, unplaced: 0, uncertain: false }]);
    close();
  });

  it('counts objects without a position while the search for them rests, and no longer once they are found', async () => {
    // The search stops after eight tiles in a row that are out of view. As the saved index gives them back.
    const tiles = deserializeTilesMeta(serializeTilesMeta(Array.from({ length: 19 }, (_, i) => meta(i + 1, products(i + 1, 3), true))));
    assert.ok(tiles);
    const { told, renderer } = await count(tiles, { unreadable: [12] }), { look, close } = renderer();
    await look();
    assert.deepEqual(told, [{ undrawable: 1, unplaced: 33, uncertain: false }], 'nothing is said while the first eight are searched');
    await look();
    const searched = told.map(({ unplaced }) => unplaced);
    assert.deepEqual(searched, [33, 30, 27, 24, 21, 18, 15, 12, 9], 'it only goes down');
    await look();
    assert.deepEqual(told.at(-1), { undrawable: 1, unplaced: 0, uncertain: false });
    close();
  });

  it('leaves out a tile without a position whose reading fails, until it is found', async () => {
    const broken = new Set([1, 2]), tiles = [1, 2, 3].map(id => meta(id, products(id, 3), true));
    const { told, renderer } = await count(tiles, { broken, unreadable: [21] }), { look, close } = renderer();
    await look();
    assert.deepEqual(told, []);
    broken.clear();
    await look();
    assert.deepEqual(told, [{ undrawable: 1, unplaced: 0, uncertain: false }]);
    close();
  });

  it('keeps the counts for the next renderer and never adds the same objects twice', async () => {
    // Tile 1 is split, and the next renderer splits it again. The others have no position.
    const tiles = Array.from({ length: 20 }, (_, i) => meta(i + 1, products(i + 1, 4), i > 0));
    const { told, renderer } = await count(tiles, { unreadable: [11, 12, 13, 21, 121], tooLarge: [14] }), first = renderer();
    await first.look();
    assert.deepEqual(told, [{ undrawable: 5, unplaced: 44, uncertain: false }]);
    await first.look();
    assert.deepEqual(told.at(-1), { undrawable: 6, unplaced: 12, uncertain: false });
    first.close();
    const before = told.length, next = renderer();
    await next.look();
    assert.deepEqual(told.slice(before), [{ undrawable: 6, unplaced: 43, uncertain: false }], 'object 121 is known to be unreadable and counts once, although its tile is looked for again');
    await next.look();
    assert.deepEqual(told.at(-1), { undrawable: 6, unplaced: 12, uncertain: false });
    await next.look();
    assert.deepEqual(told.at(-1), { undrawable: 6, unplaced: 0, uncertain: false });
    next.close();
  });

  it('says nothing after its renderer is gone', async () => {
    const { told, renderer } = await count([meta(1, products(1, 2))], { unreadable: [11] }), { look, close } = renderer(), looking = look();
    close();
    await looking;
    assert.deepEqual(told, []);
  });
});
