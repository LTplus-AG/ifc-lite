/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import type { UnboundedTileLayer } from '@ifc-lite/renderer/unbounded';
import { encodeTilePayload, type UnboundedTileMeta } from './tile-codec.js';
import { UnshownObjects } from './unbounded-unshown-objects.js';
import { TileDemand } from './unbounded-tile-demand.js';
import { DEFAULT_MAX_RESIDENT_TILES } from './unbounded-demand-scheduler.js';

function meta(tileId: number, x: number): UnboundedTileMeta {
  return { tileId, min: [x, 0, 0], max: [x + 2, 2, 2], productCount: 1, sampleProductId: tileId + 200, rgba8: 0 };
}

function encoded(tileId: number, flatTriangles = 0, x = 0) {
  return encodeTilePayload({
    tileId, originYup: [0, 0, 0], boundsMin: [x, 0, 0], boundsMax: [x + 1, 1, 1],
    productIds: Uint32Array.of(tileId + 200), productColors: Uint32Array.of(0xff123456),
    opaquePages: [{ vertices: new Uint8Array(60), indices: Uint16Array.of(0, 1, 2), vertexCount: 3 }],
    transparentPages: [], prototypes: [], instancedGroups: [], flatTriangles, instanceCount: 0,
  });
}
/** Two pages of GPU memory. */
const TILE_BYTES = 2048;

/** A layer that shows `visible` and is full above `capacity` tiles. unbounded-tile-room.test.ts has the real one. */
function fakeLayer(visible: Pick<Set<number>, 'has' | 'delete' | 'size'>, capacity = Infinity, show = (id: number): void => { (visible as Set<number>).add(id); }): Pick<UnboundedTileLayer, 'hasTile' | 'evictTile' | 'uploadTile' | 'fitsBeside' | 'isFull' | 'memoryFreed'> {
  return {
    hasTile: id => visible.has(id),
    evictTile: id => { visible.delete(id); },
    uploadTile({ tileId }, room) {
      const full = () => visible.size > capacity || visible.size >= (room?.maxTiles ?? Infinity);
      for (const id of room?.spare ?? []) if (full()) visible.delete(id);
      if (full()) return false;
      show(tileId);
      return true;
    },
    fitsBeside: (kept, more) => kept + more <= (capacity + 1) * TILE_BYTES,
    isFull: () => visible.size > capacity,
    memoryFreed: async () => false,
  };
}

function setup(
  tiles: UnboundedTileMeta[],
  read: (id: number) => Promise<ArrayBuffer | null>,
  missing = 0,
  meshBuffer = (id: number) => encoded(id, 1),
  capacity = Infinity,
  store?: () => Promise<boolean>,
) {
  const visible = new Set([0]);
  const saved: number[] = [], meshed: number[] = [], warnings: Error[] = [], uploaded: number[] = [];
  const controller = new AbortController();
  let peak = 0;
  const demand = new TileDemand(tiles, {
    signal: controller.signal,
    cache: {
      readCachedTile: read,
      async readTileProducts(id) { return Uint32Array.of(id + 200); },
      async writeCachedTile(id) { if (store) return store(); saved.push(id); return true; },
    },
    layer: fakeLayer(visible, capacity),
    meshers: {
      async mesh({ tileId, productIds }) {
        assert.equal(productIds[0], tileId + 200);
        meshed.push(tileId);
        return { buffer: meshBuffer(tileId), missingDependencies: missing,
          missingProducts: new Uint32Array(), failedProducts: new Uint32Array() };
      },
    },
    onWarning: err => warnings.push(err),
    onUpload(tile) { uploaded.push(tile.tileId); peak = Math.max(peak, visible.size); },
  });
  return { demand, controller, visible, meshed, saved, uploaded, warnings, peak: () => peak };
}

describe('streaming demand (#13165)', () => {
  it('keeps the tiles that matter most when the GPU pool holds fewer than the view wants', async () => {
    // Tile 1 is nearest. The layer counts as full once it holds more than four.
    const tiles = Array.from({ length: 20 }, (_, i) => meta(i + 1, i * 2));
    const s = setup(tiles, async () => null, 0, undefined, 4);
    s.demand.update([0, 0, 0], 800, 0);
    for (let i = 0; i < 40; i++) await setImmediate();
    const near = [...s.visible].sort((a, b) => a - b);
    assert.deepEqual(near.slice(0, 4), [1, 2, 3, 4]);
    assert.ok(near.length <= 6, near.join());
    assert.deepEqual(s.meshed, tiles.slice(0, near.length + 9).map(tile => tile.tileId), 'each is tried once, until eight found no room and one more was on its way');
    assert.deepEqual(s.saved, s.meshed, 'and need not be meshed again');
    assert.deepEqual(s.warnings, []);
    // The far end becomes near: its tiles take over, best first.
    s.demand.update([40, 0, 0], 800, 1000);
    for (let i = 0; i < 40; i++) await setImmediate();
    for (const id of [20, 19, 18, 17]) assert.ok(s.visible.has(id), id + ' of ' + [...s.visible].join());
    s.controller.abort();
  });

  it('lets a new view displace tiles at capacity and leaves a stationary view stable', async () => {
    const n = DEFAULT_MAX_RESIDENT_TILES;
    const tiles = Array.from({ length: n }, (_, i) => meta(i + 1, 0));
    tiles.push(meta(n + 1, 10_000));
    const s = setup(tiles, async id => encoded(id));
    s.demand.update([0, 0, 0], 800, 0);
    await setImmediate();
    assert.equal(s.visible.size, n);
    assert.equal(s.visible.has(0), false);
    assert.ok(!s.visible.has(n + 1));
    s.demand.update([10_000, 0, 0], 800, 200);
    await setImmediate();
    assert.ok(s.visible.has(n + 1));
    assert.equal(s.peak(), n);
    s.demand.update([10_000, 0, 0], 800, 400);
    await setImmediate();
    assert.equal(s.uploaded.length, n + 1);
    assert.deepEqual(s.meshed, []);
    assert.deepEqual(s.warnings, []);
  });

  it('reprioritizes a stationary eye when the camera turns', async () => {
    const tiles = Array.from({ length: DEFAULT_MAX_RESIDENT_TILES }, (_, i) => meta(i + 1, 20));
    const behind = tiles.length + 1;
    tiles.push(meta(behind, -22));
    const s = setup(tiles, async id => encoded(id));
    s.demand.update([0, 1, 1], 800, 0, [1, 0, 0]);
    await setImmediate();
    assert.equal(s.visible.has(behind), false);
    s.demand.update([0, 1, 1], 800, 200, [-1, 0, 0]);
    await setImmediate();
    assert.equal(s.visible.has(behind), true);
    assert.equal(s.visible.size, DEFAULT_MAX_RESIDENT_TILES);
  });

  it('allows only two concurrent reads and drops obsolete or cancelled results', async () => {
    const resume: Array<() => void> = [];
    const s = setup([meta(1, 1), meta(2, 2), meta(3, 3), meta(4, 10_000)], id =>
      new Promise(resolve => resume.push(() => resolve(encoded(id)))));
    s.demand.update([0, 0, 0], 800, 0);
    assert.equal(resume.length, 2);
    s.demand.update([10_000, 0, 0], 800, 200);
    resume[0]!();
    resume[1]!();
    await setImmediate();
    assert.equal(resume.length, 3);
    s.controller.abort();
    resume[2]!();
    await setImmediate();
    assert.deepEqual([...s.visible], [0]);
    assert.deepEqual(s.uploaded, []);
    assert.deepEqual(s.warnings, []);
  });

  it('ignores an empty discovery result returned after the session closes (#14994)', async () => {
    const s = setup([{ ...meta(1, 0), unplaced: true }], async () => null, 0, id => {
      s.controller.abort();
      return encoded(id, 0);
    });
    s.demand.update([0, 0, 0], 800, 0);
    await setImmediate();
    assert.deepEqual(s.meshed, [1]);
    assert.deepEqual([s.saved, s.uploaded, s.warnings], [[], [], []]);
  });

  it('frames the first drawable tile after a valid empty tile, cold and cached (#14994)', async () => {
    const tiles = [1, 2].map(id => ({ ...meta(id, 0), unplaced: true }));
    const cached = new Map<number, ArrayBuffer>(), meshed: number[] = [];
    for (const pass of ['cold', 'cached']) {
      const controller = new AbortController(), first: number[] = [], warnings: Error[] = [], visible = new Set<number>();
      const counts: unknown[] = [];
      const demand = new TileDemand(tiles, {
        signal: controller.signal, layer: fakeLayer(visible), unshown: new UnshownObjects(value => counts.push(value)),
        onWarning: error => warnings.push(error), onUpload: () => {}, onFirstPlace: tile => first.push(tile.boundsMin[0]),
        cache: {
          readCachedTile: async id => cached.get(id) ?? null, readTileProducts: async id => Uint32Array.of(id + 200),
          writeCachedTile: async (id, data) => { cached.set(id, data); return true; },
        },
        meshers: {
          async mesh({ tileId }) {
            meshed.push(tileId);
            const buffer = tileId === 2 ? encoded(tileId, 1, 8000) : encodeTilePayload({
              tileId, originYup: [0, 0, 0], boundsMin: [0, 0, 0], boundsMax: [0, 0, 0],
              productIds: new Uint32Array(), productColors: new Uint32Array(), opaquePages: [], transparentPages: [],
              prototypes: [], instancedGroups: [], flatTriangles: 0, instanceCount: 0,
            });
            return { buffer, missingDependencies: 0, missingProducts: new Uint32Array(), failedProducts: new Uint32Array() };
          },
        },
      });
      demand.update([8000, 0, 0], 800, 0);
      for (let i = 0; i < 30; i++) await setImmediate();
      controller.abort();
      assert.deepEqual(first, [8000], pass);
      assert.deepEqual([...visible], [2], pass);
      assert.deepEqual([warnings, counts], [[], []], pass);
      assert.deepEqual([...cached.keys()], [1, 2], pass);
      assert.deepEqual(meshed, [1, 2], pass);
    }
  });

  it('reaches a drawable leaf after eight subdivisions without a preview or camera movement (#14994)', async () => {
    const ids = Uint32Array.from({ length: 256 }, (_, i) => i + 1);
    const x = (id: number) => id % 2 ? 0 : 20_000;
    const controller = new AbortController(), visible = new Set<number>(), warnings: Error[] = [];
    const sizes: number[] = [], first: number[] = [], uploaded: number[] = [];
    const demand = new TileDemand([{ ...meta(1, 0), unplaced: true, productCount: ids.length }], {
      signal: controller.signal, layer: fakeLayer(visible), onWarning: error => warnings.push(error),
      onFirstPlace: bounds => first.push(bounds.boundsMin[0]),
      onUpload: tile => { uploaded.push(tile.boundsMin[0]); controller.abort(); },
      cache: {
        readCachedTile: async () => null, readTileProducts: async () => ids, writeCachedTile: async () => true,
      },
      meshers: {
        async mesh({ tileId, productIds }) {
          sizes.push(productIds.length);
          const positions = Array.from(productIds, x);
          if (Math.max(...positions) - Math.min(...positions) > 16_384) throw new RangeError('IFC tile mesh budget exceeded');
          return { buffer: encoded(tileId, 1, positions[0]), missingDependencies: 0,
            missingProducts: new Uint32Array(), failedProducts: new Uint32Array() };
        },
      },
    });
    demand.update([0, 0, 0], 800, 0);
    await setImmediate();
    controller.abort();
    assert.deepEqual(sizes.slice(0, 9), [256, 128, 64, 32, 16, 8, 4, 2, 1]);
    assert.deepEqual(first, [0]);
    assert.equal(uploaded[0], 0);
    assert.ok(visible.has(1));
    assert.deepEqual(warnings, []);
  });

  for (const last of [1, 2]) {
    for (const placed of ['empty', 'cached empty', 'failed', 'drawable', 'split failed', 'split drawable']) {
      it(`frames the distant mesh only if the placed tile cannot draw (${placed}, tile ${last} last, #14994)`, async () => {
        const split = placed.startsWith('split'), drawable = placed.endsWith('drawable');
        const controller = new AbortController(), visible = new Set([0]), first: number[] = [], warnings: Error[] = [];
        let release!: () => void;
        const wait = new Promise<void>(resolve => { release = resolve; });
        const empty = encodeTilePayload({
          tileId: 1, originYup: [0, 0, 0], boundsMin: [0, 0, 0], boundsMax: [0, 0, 0],
          productIds: new Uint32Array(), productColors: new Uint32Array(), opaquePages: [], transparentPages: [],
          prototypes: [], instancedGroups: [], flatTriangles: 0, instanceCount: 0,
        });
        const origin = { ...meta(1, 0), productCount: split ? 2 : 1 };
        const demand = new TileDemand([origin, { ...meta(2, 0), unplaced: true }], {
          signal: controller.signal, layer: fakeLayer(visible), onWarning: error => warnings.push(error), onUpload: () => {},
          onFirstPlace: bounds => first.push(bounds.boundsMin[0]),
          cache: {
            async readCachedTile(id) {
              if (id === last) await wait;
              if (id === 2) return encoded(2, 1, 8000);
              return placed === 'cached empty' ? empty : null;
            },
            readTileProducts: async () => split ? Uint32Array.of(201, 203) : Uint32Array.of(201),
            writeCachedTile: async () => true,
          },
          meshers: {
            async mesh({ tileId, productIds }) {
              // Only the second child may be drawable. The first keeps the original tile id.
              if (placed === 'failed' || (split && (!drawable || productIds.includes(201)))) {
                throw new RangeError('IFC tile mesh budget exceeded');
              }
              return { buffer: drawable ? encoded(tileId, 1) : empty, missingDependencies: 0,
                missingProducts: new Uint32Array(), failedProducts: new Uint32Array() };
            },
          },
        });
        demand.update([0, 0, 0], 800, 0);
        await setImmediate();
        assert.deepEqual(first, [], 'wait for both outcomes');
        release();
        await setImmediate();
        assert.deepEqual(first, drawable ? [] : [8000], placed);
        assert.equal(warnings.length, split ? (drawable ? 1 : 2) : Number(placed === 'failed'), placed);
        if (drawable) assert.deepEqual([...visible], [split ? 3 : 1]);
        else {
          assert.deepEqual([...visible], [0], 'keep the preview until the camera follows the mesh');
          demand.update([8000, 0, 0], 800, 200);
          await setImmediate();
          assert.deepEqual([...visible], [2]);
          assert.deepEqual(first, [8000], 'frame once');
        }
        controller.abort();
      });
    }
  }

  function emptyTile(tileId: number) {
    return encodeTilePayload({
      tileId, originYup: [0, 0, 0], boundsMin: [0, 0, 0], boundsMax: [0, 0, 0],
      productIds: new Uint32Array(), productColors: new Uint32Array(), opaquePages: [], transparentPages: [],
      prototypes: [], instancedGroups: [], flatTriangles: 0, instanceCount: 0,
    });
  }

  for (const scenario of ['empty', 'resized', 'moved', 'zoomed', 'drawable', 'many']) {
    it(`#15562 checks distant placed boxes before fitting the only unplaced wall (${scenario})`, async t => {
      const controller = new AbortController(), visible = new Set([0]), warnings: Error[] = [];
      t.after(() => controller.abort());
      const boxes = Array.from({ length: scenario === 'many' ? 40 : 2 }, (_, i) => meta(i + 1, i % 2 ? 4000 : -4000));
      const wall = { ...meta(boxes.length + 1, 0), unplaced: true, suppressHlod: true };
      const first: number[] = [], checked: number[] = [];
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      const demand = new TileDemand([...boxes, wall], {
        signal: controller.signal, layer: fakeLayer(visible), onWarning: e => warnings.push(e), onUpload() {},
        onFirstPlace: bounds => first.push(bounds.boundsMin[0]),
        cache: {
          async readCachedTile(id) {
            if (id === wall.tileId) return encoded(id, 1, 8000);
            checked.push(id);
            if (id === 1) await gate;
            return scenario === 'drawable' ? encoded(id, 1, -4000) : emptyTile(id);
          },
          readTileProducts: async () => assert.fail('unexpected cache miss'), writeCachedTile: async () => true,
        },
        meshers: { mesh: async () => assert.fail('unexpected mesh') },
      });
      const lens = { up: [0, 1, 0] as const, fovY: Math.PI / 3, aspect: 1.5 }, forward = [1, 0, 0] as const;
      const withLens = scenario === 'resized' || scenario === 'zoomed';
      if (withLens) demand.update([0, 0, 0], 800, 0, forward, lens);
      else demand.update([0, 0, 0], 800, 0);
      await setImmediate();
      assert.deepEqual(first, []);
      if (withLens) assert.deepEqual(checked, [1], 'the first box is still being read');
      if (scenario === 'resized') demand.update([0, 0, 0], 600, 200, forward, { ...lens, aspect: 2 });
      if (scenario === 'moved') demand.update([50, 0, 0], 800, 200);
      if (scenario === 'zoomed') demand.update([0, 0, 0], 800, 200, forward, { ...lens, fovY: Math.PI / 4 });
      release();
      await setImmediate();
      const shouldFit = scenario === 'empty' || scenario === 'resized';
      assert.deepEqual(first, shouldFit ? [8000] : []);
      assert.deepEqual([...visible], [0], 'keep the preview while the wall is off screen');
      if (shouldFit) {
        assert.deepEqual(checked, [1, 2]);
        demand.update([8000, 0, 0], 800, 400);
        await setImmediate();
        assert.deepEqual([...visible], [wall.tileId]);
        assert.deepEqual(first, [8000]);
      } else if (scenario === 'many') {
        assert.ok(checked.length > 0 && checked.length <= 8, 'bounded discovery for a stationary view');
      } else assert.deepEqual(checked, [1]);
      assert.deepEqual(warnings, []);
    });
  }

  it('#15562 retires complete empty boxes from draw and pick, keeping incomplete proxies and the index', async t => {
    const controller = new AbortController(), visible = new Set([0]), warnings: Error[] = [];
    t.after(() => controller.abort());
    const boxes = [meta(1, 0), meta(2, 1), meta(3, 2)], origin = [50, 0, 0] as const;
    let ids = boxes.map(box => box.tileId), redraws = 0;
    const demand = new TileDemand([...boxes, { ...meta(4, 0), unplaced: true, suppressHlod: true }], {
      signal: controller.signal, onWarning: e => warnings.push(e), onUpload() {},
      hlod: { boxes, origin, redraw: () => { redraws++; } },
      layer: { ...fakeLayer(visible), setHlodBoxes(next, at) {
        assert.deepEqual(at, origin);
        ids = next.map(box => box.tileId);
      } },
      cache: {
        readCachedTile: async id => id === 1 ? emptyTile(id) : null,
        readTileProducts: async id => Uint32Array.of(id + 200), writeCachedTile: async () => true,
      },
      meshers: { async mesh({ tileId }) {
        return { buffer: tileId === 4 ? encoded(tileId, 1, 8000) : emptyTile(tileId),
          missingDependencies: Number(tileId === 3), missingProducts: new Uint32Array(), failedProducts: new Uint32Array() };
      } },
    });
    demand.update([0, 0, 0], 800, 0);
    await setImmediate();
    assert.deepEqual(ids, [3], 'both cached and freshly meshed complete boxes disappear');
    assert.equal(redraws, 1);
    assert.equal(warnings.length, 1);
    assert.deepEqual([...visible], [0]);
    assert.deepEqual(boxes.map(box => box.tileId), [1, 2, 3]);
  });

  it('finds out in idle time where tiles without a position are, and none takes a place before that', async () => {
    const n = DEFAULT_MAX_RESIDENT_TILES, far = 2000;
    // Without a position a tile has the box of the model. Tile 1 turns out to be near, tile 2 far away.
    const unplaced = (tileId: number): UnboundedTileMeta => ({ ...meta(tileId, -far), max: [far, 2, 2], unplaced: true });
    const tiles = [unplaced(1), unplaced(2), ...Array.from({ length: n }, (_, i) => meta(i + 3, 10 + i))], order: number[] = [];
    const s = setup(tiles, async id => { order.push(id); return encoded(id, 1, id === 2 ? far : 0); });
    s.demand.update([0, 0, 0], 800, 0);
    for (let i = 0; i < 400; i++) await setImmediate();
    assert.deepEqual(order.slice(0, n), tiles.slice(2).map(tile => tile.tileId), 'first all tiles whose place is known');
    assert.deepEqual(order.slice(n), [1, 1, 2], 'tile 1 is asked for again as it is near');
    assert.deepEqual(tiles.slice(0, 2), [unplaced(1), unplaced(2)], 'the tiles of the index stay as they are, for the next renderer');
    assert.ok(s.visible.has(1) && !s.visible.has(2) && !s.visible.has(n + 2), 'the least important one made room');
    assert.equal(s.visible.size, n);
    s.controller.abort();
  });

  it('meshes and stores a tile without a position once, and rests when no more of them come into view', async () => {
    const tiles = Array.from({ length: 3 * DEFAULT_MAX_RESIDENT_TILES }, (_, i): UnboundedTileMeta => ({ ...meta(i + 1, 0), unplaced: true }));
    const store = new Map<number, ArrayBuffer>();
    const s = setup(tiles, async id => store.get(id) ?? null, 0, id => { const mesh = encoded(id, 1, id); store.set(id, mesh); return mesh; });
    s.demand.update([0, 0, 0], 800, 0);
    for (let i = 0; i < 3000; i++) await setImmediate();
    // The view is full with the first 96, and eight more in a row were too far away. One was on its way when the last one was shown.
    const found = DEFAULT_MAX_RESIDENT_TILES + 9;
    assert.deepEqual(s.meshed, tiles.slice(0, found).map(tile => tile.tileId));
    assert.ok(tiles.every(tile => tile.unplaced), 'the index is not changed');
    assert.deepEqual([...s.visible].sort((a, b) => a - b), tiles.slice(0, DEFAULT_MAX_RESIDENT_TILES).map(tile => tile.tileId));
    for (let frame = 1; frame < 20; frame++) s.demand.update([0, 0, 0], 800, frame * 200);
    for (let i = 0; i < 100; i++) await setImmediate();
    assert.equal(s.meshed.length, found, 'a still camera stays at rest');
    s.demand.update([1, 0, 0], 800, 10_000);
    for (let i = 0; i < 300; i++) await setImmediate();
    assert.equal(s.meshed.length, found + 8, 'it goes on when the camera moves');
    assert.equal(new Set(s.meshed).size, s.meshed.length);
    assert.deepEqual(s.warnings, []);
    s.controller.abort();
  });

  it('counts each tile without a position once, however it ends', async () => {
    const tiles = Array.from({ length: 40 }, (_, i): UnboundedTileMeta => ({ ...meta(i + 1, 0), unplaced: true })), rest = async () => { for (let i = 0; i < 400; i++) await setImmediate(); };
    // Too large for any tile, nothing to show, or not to be stored because the disk is full.
    const tooLarge = setup(tiles, async () => null, 0, () => { throw new Error('IFC tile mesh budget exceeded'); }), empty = setup(tiles, async () => null, 1, id => encoded(id, 0));
    for (const s of [tooLarge, empty]) {
      s.demand.update([0, 0, 0], 800, 0);
      await rest();
      assert.deepEqual(s.meshed, tiles.slice(0, 8).map(tile => tile.tileId));
      s.demand.update([1, 0, 0], 800, 1000);
      await rest();
      assert.deepEqual(s.meshed, tiles.slice(0, 16).map(tile => tile.tileId), 'and goes on from there');
      s.controller.abort();
    }
    const far = setup(tiles, async () => null, 0, id => encoded(id, 1, 1_000_000), Infinity, async () => { throw new Error('the disk is full'); });
    far.demand.update([0, 0, 0], 800, 0);
    await rest();
    assert.deepEqual([far.meshed.length, far.visible.size], [8, 1], 'the preview is all there is');
    far.controller.abort();
  });

  it('goes on looking for tiles without a position as long as they come into view', async () => {
    // Every eighth of them is near. The others are beyond the tiles that fill the view.
    const known = Array.from({ length: DEFAULT_MAX_RESIDENT_TILES }, (_, i) => meta(i + 1, 100 + i));
    const near = (id: number) => id % 8 === 0, tiles = [...known, ...Array.from({ length: 80 }, (_, i): UnboundedTileMeta => ({ ...meta(i + 97, 0), unplaced: true }))];
    const s = setup(tiles, async id => encoded(id, 1, id <= 96 ? 100 + id : near(id) ? 1 : 5000));
    s.demand.update([0, 0, 0], 800, 0);
    for (let i = 0; i < 3000; i++) await setImmediate();
    assert.deepEqual([...s.visible].filter(id => id > 96).sort((a, b) => a - b), tiles.map(tile => tile.tileId).filter(id => id > 96 && near(id)));
    s.controller.abort();
  });

  it('does not try a tile without a position again with each view when it can never be shown', async () => {
    const s = setup([{ ...meta(1, 0), unplaced: true }], async () => null, 0, () => { throw new Error('IFC tile mesh budget exceeded'); });
    for (let time = 0; time < 1000; time += 200) {
      s.demand.update([time, 0, 0], 800, time);
      for (let i = 0; i < 20; i++) await setImmediate();
    }
    assert.deepEqual([s.meshed, s.warnings.length], [[1], 1]);
    s.controller.abort();
  });

  it('takes a probe tile next without opening a third read slot (#13165)', async () => {
    const target = meta(4, 1_000_000);
    const started: number[] = [];
    const resume: Array<() => void> = [];
    const s = setup([meta(1, 1), meta(2, 2), meta(3, 3), target], id => {
      started.push(id);
      return new Promise(resolve => resume.push(() => resolve(encoded(id))));
    });
    try {
      s.demand.update([0, 0, 0], 800, 0);
      s.demand.setProbeTile(target);
      assert.deepEqual(started, [1, 2]);
      resume[0]!();
      await setImmediate();
      assert.deepEqual(started, [1, 2, 4]);
      s.demand.setProbeTile();
      resume[2]!();
      await setImmediate();
      assert.ok(!s.visible.has(4), 'an abandoned probe result may not upload');
      assert.deepEqual(started, [1, 2, 4, 3]);
    } finally {
      s.controller.abort();
      for (const unblock of resume) unblock();
      await setImmediate();
    }
  });

  it('queues a product bounds mesh in a normal slot and never uploads it (#13165)', async () => {
    const resume: Array<() => void> = [];
    const s = setup([meta(1, 1), meta(2, 2), meta(3, 3)], id =>
      new Promise(resolve => resume.push(() => resolve(encoded(id)))));
    try {
      s.demand.update([0, 0, 0], 800, 0);
      const pending = s.demand.probeProductBounds(meta(9, 9), 209, s.controller.signal);
      assert.equal(resume.length, 2);
      assert.deepEqual(s.meshed, []);
      resume[0]!();
      assert.deepEqual(await pending, { min: [0, 0, 0], max: [1, 1, 1] });
      assert.deepEqual(s.meshed, [9]);
      assert.ok(!s.uploaded.includes(9));
      assert.ok(!s.saved.includes(9));
    } finally {
      s.controller.abort();
      for (const unblock of resume) unblock();
      await setImmediate();
    }
  });

  it('requires the exact mapped occurrence for the Campus late pick (#13165)', async () => {
    const id = 107882594;
    const tile = meta(id - 200, 0);
    async function probe(ids: number[], count = ids.length, extraBytes = 0) {
      const instances = new Uint8Array(ids.length * 56 + extraBytes);
      const view = new DataView(instances.buffer);
      ids.forEach((value, i) => view.setUint32(i * 56 + 52, value, true));
      const s = setup([tile], async () => null, 0, tileId => encodeTilePayload({
        tileId, originYup: [0, 0, 0], boundsMin: [1, 2, 3], boundsMax: [4, 5, 6],
        productIds: new Uint32Array(), productColors: new Uint32Array(),
        opaquePages: [], transparentPages: [], prototypes: [], flatTriangles: 0, instanceCount: count,
        instancedGroups: [{ repMapId: 118, protoKey: 0, instances }],
      }));
      try {
        return await s.demand.probeProductBounds(tile, id, s.controller.signal);
      } finally {
        s.controller.abort();
      }
    }
    assert.deepEqual(await probe([id]), { min: [1, 2, 3], max: [4, 5, 6] });
    await assert.rejects(probe([id + 1]), /no mesh bounds/);
    await assert.rejects(probe([id, id + 1]), /no mesh bounds/);
    await assert.rejects(probe([id], 2), /no mesh bounds/);
    await assert.rejects(probe([id], 1, 1), /no mesh bounds/);
  });

  it('rejects a wrong-ID cache entry and never persists incomplete geometry', async () => {
    for (const missing of [0, 1]) {
      const s = setup([meta(1, 0)], async () => encoded(2), missing);
      s.demand.update([1, 1, 1], 800);
      await setImmediate();
      assert.deepEqual(s.meshed, [1]);
      assert.deepEqual(s.uploaded, [1]);
      assert.deepEqual(s.saved, missing ? [] : [1]);
      assert.equal(s.warnings.length, missing);
    }
  });

  it('preserves HLOD fallback without uploading or evicting preview when an incomplete tile has zero geometry', async () => {
    const visible = new Set([0]);
    const meshed: number[] = [], uploaded: number[] = [], warnings: Error[] = [];
    const controller = new AbortController();
    const demand = new TileDemand([meta(1, 0)], {
      signal: controller.signal,
      cache: {
        readCachedTile: async () => null,
        readTileProducts: async () => Uint32Array.of(201),
        writeCachedTile: async () => true,
      },
      layer: fakeLayer(visible),
      meshers: {
        async mesh({ tileId }) {
          meshed.push(tileId);
          return {
            buffer: encoded(tileId, 0),
            missingDependencies: 0,
            missingProducts: new Uint32Array(),
            failedProducts: Uint32Array.of(201),
          };
        },
      },
      onWarning: err => warnings.push(err),
      onUpload: tile => { uploaded.push(tile.tileId); },
    });
    try {
      demand.update([1, 1, 1], 800, 0);
      await setImmediate();
      assert.deepEqual(meshed, [1]);
      assert.deepEqual(uploaded, [], 'empty failed tile must not upload to GPU');
      assert.equal(visible.has(1), false, 'empty failed tile must not become resident and suppress HLOD');
      assert.equal(visible.has(0), true, 'preview tile 0 must not be evicted by an empty failed tile');
      assert.equal(warnings.length, 1);

      // Moving the camera later must not spin-retry the permanently empty failed tile.
      demand.update([2, 1, 1], 800, 200);
      await setImmediate();
      assert.deepEqual(meshed, [1], 'failed empty tile must not spin-retry on camera movement');
    } finally {
      controller.abort();
    }
  });

  it('excludes permanently empty-failed tiles from target selection so they cannot starve healthy tiles beyond capacity', async () => {
    const n = DEFAULT_MAX_RESIDENT_TILES;
    // n failed tiles close to origin + 1 healthy tile slightly farther away (would be displaced if failed tiles kept slots).
    const tiles = Array.from({ length: n }, (_, i) => meta(i + 1, 1));
    const healthyId = n + 1;
    tiles.push(meta(healthyId, 50));
    const visible = new Set([0]);
    const uploaded: number[] = [];
    const controller = new AbortController();
    const demand = new TileDemand(tiles, {
      signal: controller.signal,
      cache: {
        readCachedTile: async () => null,
        readTileProducts: async id => Uint32Array.of(id + 200),
        writeCachedTile: async () => true,
      },
      layer: fakeLayer(visible),
      meshers: {
        async mesh({ tileId }) {
          if (tileId !== healthyId) {
            return {
              buffer: encoded(tileId, 0),
              missingDependencies: 0,
              missingProducts: new Uint32Array(),
              failedProducts: Uint32Array.of(tileId + 200),
            };
          }
          return {
            buffer: encoded(tileId, 2),
            missingDependencies: 0,
            missingProducts: new Uint32Array(),
            failedProducts: new Uint32Array(),
          };
        },
      },
      onWarning: () => {},
      onUpload: tile => { uploaded.push(tile.tileId); },
    });
    try {
      demand.update([0, 0, 0], 800, 0);
      // Drain microtask/immediate turns while failed tiles backfill into the healthy tile.
      for (let i = 0; i < 12 && !visible.has(healthyId); i++) await setImmediate();
      assert.equal(visible.has(healthyId), true, 'healthy tile beyond capacity must be backfilled once closer tiles permanently fail');
      assert.deepEqual(uploaded, [healthyId]);
    } finally {
      controller.abort();
    }
  });

  describe('a tile that needs more mesh than one may have', () => {
    /**
     * `mib` is the mesh of each product, `at` where it stands. A tile may have 32. `failing` says how often the mesher
     * fails for these products, `most` is how many tiles fit.
     */
    function parts(
      tiles: UnboundedTileMeta[], products: Map<number, number[]>, mib: Map<number, number>, at = new Map<number, number>(),
      { failing = {}, most = Infinity, unwritable = false, beforeMesh }: {
        failing?: Record<string, number>; most?: number; unwritable?: boolean; beforeMesh?: (ids: Uint32Array) => Promise<void>;
      } = {},
    ) {
      const visible = new Map<number, number[]>([[0, []]]), saved: number[] = [], warnings: Error[] = [], controller = new AbortController();
      let meshed = new Map<number, number[]>(), peak = 0, meshes = 0;
      const demand = new TileDemand(tiles, {
        signal: controller.signal,
        cache: {
          readCachedTile: async () => null, writeCachedTile: async id => { if (unwritable) throw new Error('The disk is full'); saved.push(id); return true; },
          readTileProducts: async id => Uint32Array.from(products.get(id) ?? assert.fail(`the store has no tile ${id}`)),
        },
        layer: fakeLayer(visible, most - 1, id => { visible.set(id, meshed.get(id)!); }),
        meshers: {
          mesh: async ({ tileId, productIds }) => {
            meshes++;
            if (beforeMesh) await beforeMesh(productIds);
            if (failing[productIds.join()]! > 0) { failing[productIds.join()]!--; throw new Error('The mesher stopped'); }
            if (productIds.reduce((sum, id) => sum + (mib.get(id) ?? 1), 0) > 32) throw new Error('RangeError: IFC tile mesh budget exceeded');
            meshed = new Map(meshed).set(tileId, [...productIds]);
            return { buffer: encoded(tileId, 1, at.get(productIds[0]!)), missingDependencies: 0, missingProducts: new Uint32Array(), failedProducts: new Uint32Array() };
          },
        },
        onWarning: err => warnings.push(err),
        onUpload: () => { peak = Math.max(peak, visible.size); },
      });
      const settle = async (turns = 20) => { for (let i = 0; i < turns; i++) await setImmediate(); };
      const shown = () => [...visible.values()].flat().sort((a, b) => a - b);
      /** Where the first tile is, along x. */
      const box = () => { const { min, max, unplaced } = demand['places'].tiles[0]!; return unplaced ? undefined : [min[0], max[0]]; };
      const measured = () => [...meshed.values()].flat();
      return { demand, controller, visible, saved, warnings, settle, shown, box, measured, meshes: () => meshes, peak: () => peak };
    }
    const large = [11, 12, 13, 14, 15], mesh = new Map([[11, 18], [12, 18], [13, 1], [14, 40], [15, 9]]);

    it('shows it in parts, without losing an object', async () => {
      const tiles = [{ ...meta(1, 0), productCount: 5 }, meta(2, 5)];
      const { controller, demand, visible, saved, warnings, settle, shown } = parts(tiles, new Map([[1, large], [2, [21]]]), mesh);
      demand.update([0, 0, 0], 800, 0);
      await settle();
      assert.deepEqual(shown(), [11, 12, 13, 15, 21], 'all but the one that is too large by itself');
      assert.ok(visible.has(1), 'the box of the tile makes way for its first part');
      assert.deepEqual(saved, [2], 'the store would take a part for the whole tile');
      assert.equal(warnings.length, 1);
      assert.equal(tiles.length, 2, 'the index stays as it is');
      controller.abort();
    });

    // As many tiles as fit, all equally near, and the large one among them.
    const full = (first: number, x: number) => Array.from({ length: DEFAULT_MAX_RESIDENT_TILES }, (_, i) => meta(first + i, x));
    const stored = (tiles: UnboundedTileMeta[]) => new Map(tiles.map(({ tileId }) => [tileId, [1000 + tileId]]));

    it('gives its parts the rank of the tile, so that none starves among equal tiles', async () => {
      const tiles = full(1, 0);
      tiles[0]!.productCount = 5;
      const { controller, demand, settle, shown, peak } = parts(tiles, stored(tiles).set(1, large), mesh);
      demand.update([0, 0, 0], 800, 0);
      await settle();
      assert.deepEqual(shown().slice(0, 4), [11, 12, 13, 15]);
      assert.equal(shown().length, DEFAULT_MAX_RESIDENT_TILES, 'the other places go to other tiles');
      assert.equal(peak(), DEFAULT_MAX_RESIDENT_TILES);
      controller.abort();
    });

    it('puts all its parts first when the tile is asked for', async () => {
      const tiles = [...full(1, 0), { ...meta(DEFAULT_MAX_RESIDENT_TILES + 1, 1000), productCount: 5 }], last = tiles.at(-1)!;
      const { controller, demand, settle, shown } = parts(tiles, stored(tiles).set(last.tileId, large), mesh);
      demand.update([0, 0, 0], 800, 0);
      await settle();
      assert.ok(!shown().includes(11));
      demand.setProbeTile(last);
      await settle();
      assert.deepEqual(shown().slice(0, 4), [11, 12, 13, 15]);
      controller.abort();
    });

    it('finds the place of every part when the tile had none, and ranks them by the box of all', async () => {
      const tiles = [{ ...meta(1, -500), max: [500, 2, 2] as const, productCount: 2, unplaced: true }, meta(2, 5)].map(tile => ({ ...tile, max: [...tile.max] as [number, number, number] }));
      const { controller, demand, settle, shown, box } = parts(tiles, new Map([[1, [11, 12]], [2, [21]]]), mesh, new Map([[11, 40], [12, 90]]));
      demand.update([0, 0, 0], 800, 0);
      await settle(60);
      assert.deepEqual(shown(), [11, 12, 21]);
      assert.deepEqual([box(), tiles[0]!.min[0], tiles[0]!.unplaced], [[40, 91], -500, true], 'the index stays as it is');
      controller.abort();
    });

    describe('without a position, when its mesher fails for a part', () => {
      const unplaced = () => [{ ...meta(1, -500), productCount: 2, unplaced: true }], at = new Map([[11, 40], [12, 90]]), stored = new Map([[1, [11, 12]]]);

      it('finds the place of the first part later, and then comes to rest', async () => {
        const { controller, demand, settle, shown, box, meshes } = parts(unplaced(), stored, mesh, at, { failing: { 11: 2 } });
        demand.update([0, 0, 0], 800, 0);
        await settle(60);
        assert.deepEqual([shown(), box()], [[12], [90, 91]], 'it is tried again when the other part has a place, and not once more');
        demand.update([1, 0, 0], 800, 200);
        await settle(60);
        assert.deepEqual([shown(), box()], [[11, 12], [40, 91]], 'the box of both');
        const before = meshes();
        demand.update([2, 0, 0], 800, 400);
        await settle(60);
        assert.equal(meshes(), before, 'nothing is left to mesh');
        controller.abort();
      });

      for (const delayed of [11, 12]) {
        it(`#15562 keeps a failed sibling at rest when part ${delayed} finishes last`, async t => {
          // Both parts are tried for placement, then for display. Delay the
          // second read so the preview leaves before or after 11 rejects.
          let first = 0, second = 0;
          const { controller, demand, settle, shown, box, warnings } = parts(unplaced(), stored, mesh, at, {
            failing: { 11: 2 },
            async beforeMesh(group) {
              if (group.length !== 1) return;
              const attempt = group[0] === 11 ? ++first : ++second;
              if (group[0] === delayed && attempt === 2) await setImmediate();
            },
          });
          t.after(() => controller.abort());
          demand.update([0, 0, 0], 800, 0);
          await settle(60);
          assert.deepEqual([first, second, warnings.length, shown(), box()], [2, 2, 2, [12], [90, 91]]);
          demand.update([1, 0, 0], 800, 200);
          await settle(60);
          assert.deepEqual([first, second, shown(), box()], [3, 2, [11, 12], [40, 91]]);
        });
      }

      it('counts the parts of a part, too', async () => {
        const four = new Map([[1, [1, 2, 3, 4]]]), sizes = new Map([[1, 20], [2, 20], [3, 10], [4, 10]]);
        const { controller, demand, settle, shown, box } = parts([{ ...unplaced()[0]!, productCount: 4 }], four, sizes, new Map([[1, 40], [2, 1000], [3, 90]]), { failing: { '1,2': 1 } });
        demand.update([0, 0, 0], 800, 0);
        await settle(80);
        assert.deepEqual([shown(), box()], [[1, 2, 3, 4], [40, 1001]]);
        controller.abort();
      });

      it('starts anew with the next renderer', async () => {
        const tiles = unplaced(), first = parts(tiles, stored, mesh, at, { failing: { 11: 99 } });
        first.demand.update([0, 0, 0], 800, 0);
        await first.settle(60);
        assert.deepEqual(first.shown(), [12]);
        first.controller.abort();
        const next = parts(tiles, stored, mesh, at);
        next.demand.update([0, 0, 0], 800, 0);
        await next.settle(60);
        assert.deepEqual([next.shown(), next.box()], [[11, 12], [40, 91]]);
        next.controller.abort();
      });

      it('gives the part that was refused another try when the other one turns out to be near', async () => {
        const tiles = [...unplaced(), meta(2, 50), meta(3, 60)], all = new Map([[1, [11, 12]], [2, [21]], [3, [31]]]);
        const { controller, demand, settle, shown } = parts(tiles, all, mesh, new Map([[11, 90], [12, 5]]), { failing: { 12: 1 }, most: 2 });
        demand.update([0, 0, 0], 800, 0);
        await settle(60);
        assert.deepEqual(shown(), [21, 31], 'the part that has a place is the farthest');
        demand.update([1, 0, 0], 800, 200);
        await settle(60);
        assert.deepEqual(shown(), [11, 12]);
        controller.abort();
      });
    });

    it('shows a tile without a position when its mesh cannot be stored', async () => {
      const { controller, demand, settle, shown, warnings, meshes } = parts([{ ...meta(1, 0), unplaced: true }], new Map([[1, [13]]]), mesh, new Map([[13, 40]]), { unwritable: true });
      demand.update([0, 0, 0], 800, 0);
      await settle(60);
      assert.deepEqual([shown(), meshes(), warnings.length], [[13], 2, 2]);
      controller.abort();
    });

    it('shows the other part of a tile without a position when the first can never be shown', async () => {
      // The store does not answer for tile 2, so its position stays unknown. The part must not wait for it.
      const tiles = [{ ...meta(1, 0), productCount: 2, unplaced: true }, { ...meta(2, 0), unplaced: true }];
      const { controller, demand, settle, shown } = parts(tiles, new Map([[1, [14, 11]]]), mesh, new Map([[11, 40]]));
      demand.update([0, 0, 0], 800, 0);
      await settle(60);
      assert.deepEqual(shown(), [11]);
      controller.abort();
    });

    it('knows the part of an object, and loads it first when the object is asked for', async () => {
      const tiles = [{ ...meta(1, 0), productCount: 5 }];
      const { controller, demand, visible, settle } = parts(tiles, new Map([[1, large]]), mesh);
      assert.equal(demand.partWith(tiles[0]!, 15), tiles[0]);
      demand.setProbeTile(tiles[0], 15);
      await settle();
      const part = demand.partWith(tiles[0]!, 15);
      assert.deepEqual(visible.get(part.tileId), [15]);
      visible.clear();
      demand.setProbeTile();
      demand.setProbeTile(tiles[0], 15);
      assert.deepEqual([...visible.keys()], []);
      await settle();
      assert.equal([...visible.keys()][0], part.tileId);
      controller.abort();
    });

    it('shows all its parts again after they made room for others', async () => {
      const others = full(2, 100_000), tiles = [{ ...meta(1, 0), productCount: 5 }, ...others];
      const { controller, demand, settle, shown, warnings } = parts(tiles, stored(tiles).set(1, large), mesh);
      for (const [time, x, expected] of [[0, 0, [11, 12, 13, 15]], [200, 100_000, others.map(({ tileId }) => 1000 + tileId)], [400, 0, [11, 12, 13, 15]]] as const) {
        demand.update([x, 0, 0], 800, time);
        await settle();
        assert.deepEqual(shown().slice(0, 4), expected.slice(0, 4));
        if (x) assert.deepEqual(shown(), expected, 'no part is left');
      }
      assert.equal(warnings.length, 1, 'the product that is too large by itself');
      controller.abort();
    });

    it('#15562 retries a split part displaced during its first mesh in a still view', async t => {
      const ids = Array.from({ length: 26 }, (_, i) => 10_000 + i);
      const tiles = [{ ...meta(1, 0), productCount: ids.length }, ...full(2, 5).slice(0, 95)];
      // The last four products split into A (40 MiB) and B (2 MiB) at slots 22 and 23.
      const mib = new Map(ids.slice(0, 24).map(id => [id, 20]));
      const at = new Map([[10_022, 200], [10_023, 200]]);
      let release!: () => void, attempts = 0;
      const children = new Promise<void>(resolve => { release = resolve; });
      const { controller, demand, settle, shown, meshes, warnings, peak } = parts(tiles, stored(tiles).set(1, ids), mib, at, {
        async beforeMesh(group) {
          if (group[0] === 10_022 && group.length === 4) await setImmediate(); // let the first 22 settle
          if (group[0] === 10_024 && ++attempts === 1) await setImmediate(); // B finishes after A splits
          if (group.length === 1 && at.has(group[0]!)) await children;
        },
      });
      t.after(() => { controller.abort(); release(); });
      demand.update([0, 0, 0], 800, 0);
      await settle();
      assert.equal(attempts, 1);
      assert.deepEqual(shown().filter(id => id >= 10_000), ids.slice(0, 22));
      release(); // A's children measure below 12 px, so the still-unmeasured B returns.
      await settle();
      assert.equal(attempts, 2);
      assert.ok(shown().includes(10_024) && shown().includes(10_025));
      assert.ok(peak() <= DEFAULT_MAX_RESIDENT_TILES);
      assert.deepEqual(warnings, []);
      const idle = meshes();
      await settle();
      assert.equal(meshes(), idle);
    });

    for (const [count, neighbors] of [[30, 95], [200, 0]] as const) {
      it(`#15562 fills the share of ${count} small split parts in one still view beside ${neighbors} tiles`, async t => {
        const ids = Array.from({ length: count }, (_, i) => 10_000 + i);
        const tiles = [meta(1, 0), ...full(2, 5).slice(0, neighbors)];
        tiles[0]!.max = [202, 2, 2];
        tiles[0]!.productCount = count;
        // The placed root qualifies, but each measured leaf scores only 2 / 200 * 800 = 8 px.
        const { controller, demand, settle, shown, meshes, peak, warnings } = parts(
          tiles, stored(tiles).set(1, ids), new Map(ids.map(id => [id, 20])), new Map(ids.map(id => [id, 200])),
        );
        t.after(() => controller.abort());
        demand.update([0, 0, 0], 800, 0);
        await settle();
        const expected = neighbors ? DEFAULT_MAX_RESIDENT_TILES / 4 : DEFAULT_MAX_RESIDENT_TILES;
        assert.equal(shown().filter(id => id >= 10_000).length, expected);
        assert.ok(shown().includes(10_000), 'the first leaf wins its place back when scores tie');
        assert.equal(shown().length, DEFAULT_MAX_RESIDENT_TILES);
        assert.equal(peak(), DEFAULT_MAX_RESIDENT_TILES);
        assert.deepEqual(warnings, []);
        const idle = meshes();
        await settle();
        assert.equal(meshes(), idle, 'no retries once the view settles');
      });
    }

    it('#15562 promotes the 128th discovered part on a 40 km camera move without a probe', async t => {
      const ids = Array.from({ length: 128 }, (_, i) => i + 1);
      const root = { ...meta(1, 0), productCount: ids.length, unplaced: true, suppressHlod: true };
      const { controller, demand, shown, settle, peak, warnings, measured } = parts(
        [root], new Map([[1, ids]]), new Map(ids.map(id => [id, 20])), new Map([[128, 40_000]]),
      );
      t.after(() => controller.abort());
      // Give idle discovery enough views to exhaust even the siblings beyond the resident limit.
      for (let i = 0; i < 6; i++) {
        demand.update([i, 0, 0], 800, i * 200);
        await settle();
      }
      assert.ok(measured().includes(128), 'the distant leaf has already been located');
      assert.equal(shown().length, DEFAULT_MAX_RESIDENT_TILES);
      assert.ok(!shown().includes(128));
      demand.update([40_000, 0, 5], 800, 1400, [0, 0, -1]);
      await settle();
      assert.ok(shown().includes(128), 'the nearby part must displace a distant sibling');
      assert.equal(peak(), DEFAULT_MAX_RESIDENT_TILES);
      assert.deepEqual(warnings, []);
    });

    it('leaves places for other tiles, however many parts one has', async () => {
      const many = Array.from({ length: 200 }, (_, i) => 10_000 + i), n = DEFAULT_MAX_RESIDENT_TILES;
      const tiles = [...full(1, 0), meta(n + 1, 1000)], mib = new Map(many.map(id => [id, 20]));
      tiles[0]!.productCount = many.length;
      const { controller, demand, settle, shown, visible } = parts(tiles, stored(tiles).set(1, many), mib);
      demand.update([0, 0, 0], 800, 0);
      await settle(600);
      const mine = () => shown().filter(id => id >= 10_000).length;
      assert.deepEqual([shown().length, mine()], [n, n / 4]);
      demand.setProbeTile(tiles[n], 1000 + n + 1);
      await settle();
      assert.ok(visible.has(n + 1), 'nor does it keep out the tile that is asked for');
      demand.setProbeTile(tiles[0], many[150]);
      await settle(600);
      assert.ok(shown().includes(many[150]!), 'an object in one of its last parts can be asked for');
      assert.deepEqual([shown().length, mine()], [n, n / 4], 'and it takes no more places then');
      controller.abort();
    });

    it('fills all places with its parts when no other tile wants them', async () => {
      const many = Array.from({ length: 200 }, (_, i) => 10_000 + i), tiles = [{ ...meta(1, 0), productCount: many.length }, meta(2, 0)];
      const { controller, demand, settle, shown } = parts(tiles, stored(tiles).set(1, many), new Map(many.map(id => [id, 20])));
      demand.update([0, 0, 0], 800, 0);
      await settle(800);
      assert.equal(shown().length, DEFAULT_MAX_RESIDENT_TILES);
      assert.ok(shown().includes(1002));
      controller.abort();
    });

    for (const [which, second] of [['no part', 40], ['only the second part', 1]] as const) {
      it(`takes no place in vain for a tile of which ${which} can be shown`, async () => {
        const tiles = [...full(1, 0), meta(DEFAULT_MAX_RESIDENT_TILES + 1, 5)];
        tiles[0]!.productCount = 2;
        const { controller, demand, settle, shown } = parts(tiles, stored(tiles).set(1, [11, 12]), new Map([[11, 40], [12, second]]));
        demand.update([0, 0, 0], 800, 0);
        await settle();
        demand.update([0, 0, 1], 800, 200);
        await settle();
        assert.equal(shown().length, DEFAULT_MAX_RESIDENT_TILES);
        assert.equal(shown().includes(12), second === 1);
        controller.abort();
      });
    }
  });

  it('leaves out products that cannot be placed at all, and says so once each', async () => {
    const n = DEFAULT_MAX_RESIDENT_TILES;
    const tiles = Array.from({ length: 2 * n }, (_, i): UnboundedTileMeta => i < n ? { ...meta(i + 1, 0), unplaced: true } : meta(i + 1, 0));
    const visible = new Set([0]), warnings: Error[] = [], controller = new AbortController();
    const demand = new TileDemand(tiles, {
      signal: controller.signal,
      cache: { readCachedTile: async () => null, readTileProducts: async id => Uint32Array.of(id + 200), writeCachedTile: async () => true },
      layer: fakeLayer(visible),
      meshers: {
        // The mesher refuses a product whose placement it cannot read.
        mesh: async ({ tileId }) => ({ buffer: encoded(tileId, tileId > n ? 1 : 0), missingDependencies: 0,
          missingProducts: new Uint32Array(), failedProducts: tileId > n ? new Uint32Array() : Uint32Array.of(tileId + 200) }),
      },
      onWarning: err => warnings.push(err),
      onUpload: () => {},
    });
    demand.update([0, 0, 0], 800, 0);
    for (let i = 0; i < 2000; i++) await setImmediate();
    assert.deepEqual([...visible].sort((a, b) => a - b), tiles.slice(n).map(tile => tile.tileId), 'all places are left to the other tiles');
    assert.equal(warnings.length, 8, 'eight in a row that show nothing are enough for one view');
    for (let view = 1; view < 20; view++) {
      demand.update([0, 0, view / 100], 800, view * 1000);
      for (let i = 0; i < 100; i++) await setImmediate();
    }
    assert.equal(warnings.length, n, 'each tile that shows nothing is reported once');
    controller.abort();
  });

  it('classifies deterministic 32 MiB mesh-budget rejection as permanent, backfills healthy tiles, and keeps transient errors retryable', async () => {
    const n = DEFAULT_MAX_RESIDENT_TILES, backfilledId = n + 1;
    const tiles: UnboundedTileMeta[] = [meta(1, 0), ...Array.from({ length: n - 1 }, (_, i) => meta(i + 2, 5)), meta(backfilledId, 50)];
    const visible = new Set([0]), meshedCounts = new Map<number, number>();
    let transientFailedOnce = false;
    const controller = new AbortController();
    const demand = new TileDemand(tiles, {
      signal: controller.signal,
      cache: { readCachedTile: async () => null, readTileProducts: async id => Uint32Array.of(id + 500), writeCachedTile: async () => true },
      layer: fakeLayer(visible),
      meshers: {
        async mesh({ tileId }) {
          meshedCounts.set(tileId, (meshedCounts.get(tileId) ?? 0) + 1);
          if (tileId === 1) throw new Error('RangeError: IFC tile mesh budget exceeded');
          if (tileId === 2 && !transientFailedOnce) { transientFailedOnce = true; throw new Error('IFC mesher failed'); }
          return { buffer: encoded(tileId, 2), missingDependencies: 0, missingProducts: new Uint32Array(), failedProducts: new Uint32Array() };
        },
      },
      onWarning: () => {}, onUpload: () => {},
    });
    try {
      demand.update([0, 0, 0], 800, 0);
      for (let i = 0; i < 20 && !visible.has(backfilledId); i++) await setImmediate();
      assert.equal(visible.has(1), false, 'oversized tile must stay unuploaded (HLOD proxy preserved)');
      assert.equal(visible.has(backfilledId), true, '96th healthy tile must backfill the oversized tile slot');
      assert.equal(visible.has(2), false, 'transiently failed tile waits for next view update');
      demand.update([1, 0, 0], 800, 200);
      for (let i = 0; i < 10 && !visible.has(2); i++) await setImmediate();
      assert.equal(visible.has(2), true, 'transient failure must remain retryable on camera movement');
      assert.equal(meshedCounts.get(1), 1, 'oversized mesh-budget tile must not be retried on camera movement');
      assert.equal(meshedCounts.get(2), 2, 'transiently failed tile must retry once on camera movement');
    } finally { controller.abort(); }
  });
});
