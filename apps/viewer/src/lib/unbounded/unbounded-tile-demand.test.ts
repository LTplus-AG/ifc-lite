/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { encodeTilePayload, type UnboundedTileMeta } from './tile-codec.js';
import { TileDemand } from './unbounded-tile-demand.js';
import { DEFAULT_MAX_RESIDENT_TILES } from './unbounded-demand-scheduler.js';

function meta(tileId: number, x: number): UnboundedTileMeta {
  return { tileId, min: [x, 0, 0], max: [x + 2, 2, 2], productCount: 1, sampleProductId: tileId + 200, rgba8: 0 };
}

function encoded(tileId: number, flatTriangles = 0) {
  return encodeTilePayload({
    tileId, originYup: [0, 0, 0], boundsMin: [0, 0, 0], boundsMax: [1, 1, 1],
    productIds: Uint32Array.of(tileId + 200), productColors: Uint32Array.of(0xff123456),
    opaquePages: [], transparentPages: [], prototypes: [], instancedGroups: [], flatTriangles, instanceCount: 0,
  });
}

function setup(
  tiles: UnboundedTileMeta[],
  read: (id: number) => Promise<ArrayBuffer | null>,
  missing = 0,
  meshBuffer = (id: number) => encoded(id, 1),
  capacity = Infinity,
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
      async writeCachedTile(id) { saved.push(id); return true; },
    },
    layer: {
      hasTile(id) { return visible.has(id); },
      evictTile(id) { visible.delete(id); },
      uploadTile(tile) { visible.add(tile.tileId); return true; },
      isFull() { return visible.size > capacity; },
    },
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
    assert.ok(s.meshed.length <= 6, 'meshed tiles that cannot stay: ' + s.meshed.join());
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

  it('loads tiles without a position after the others and learns where they are', async () => {
    // Without a position a tile has the box of the model, here 200 m around the camera.
    const unplaced = (tileId: number): UnboundedTileMeta => ({ ...meta(tileId, -100), max: [100, 2, 2], unplaced: true });
    const order: number[] = [];
    const tiles = [unplaced(1), unplaced(2), meta(3, 0), meta(4, 30)];
    const s = setup(tiles, async id => { order.push(id); return encoded(id); });
    s.demand.update([0, 0, 0], 800, 0);
    await setImmediate();
    assert.deepEqual(order, [3, 4, 1, 2]);
    assert.deepEqual([...s.visible].sort(), [1, 2, 3, 4]);
    assert.deepEqual(tiles.slice(0, 2).map(({ min, max, unplaced }) => [min, max, unplaced]), [[[0, 0, 0], [1, 1, 1], false], [[0, 0, 0], [1, 1, 1], false]]);
    s.controller.abort();
  });

  it('reaches every tile without a position, however many there are, and keeps most of the room for the others', async () => {
    const n = 3 * DEFAULT_MAX_RESIDENT_TILES;
    const tiles = Array.from({ length: 2 * n }, (_, i): UnboundedTileMeta =>
      i < n ? { ...meta(i + 1, 0), unplaced: true } : meta(i + 1, 0));
    const loaded = new Set<number>();
    const s = setup(tiles, async id => { loaded.add(id); return encoded(id); });
    // Every tile turns out to be 1 m wide at the origin, so from far away nothing asks for it any more.
    for (let step = 0; step < 20; step++) {
      s.demand.update([step, 0, 0], 800, 200 * step);
      await setImmediate();
      if (!step) assert.equal([...s.visible].filter(id => id > n).length, 72);
    }
    assert.equal([...loaded].filter(id => id <= n).length, n);
    assert.ok(s.peak() <= DEFAULT_MAX_RESIDENT_TILES);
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
      layer: {
        hasTile: id => visible.has(id),
        evictTile: id => { visible.delete(id); },
        uploadTile: tile => { visible.add(tile.tileId); return true; }, isFull: () => false,
      },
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
      layer: {
        hasTile: id => visible.has(id),
        evictTile: id => { visible.delete(id); },
        uploadTile: tile => { visible.add(tile.tileId); return true; }, isFull: () => false,
      },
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

  it('gives the places of products that cannot be placed at all to other tiles', async () => {
    const n = DEFAULT_MAX_RESIDENT_TILES;
    const tiles = Array.from({ length: 2 * n }, (_, i): UnboundedTileMeta => i < n ? { ...meta(i + 1, 0), unplaced: true } : meta(i + 1, 0));
    const visible = new Set([0]), warnings: Error[] = [], controller = new AbortController();
    const demand = new TileDemand(tiles, {
      signal: controller.signal,
      cache: { readCachedTile: async () => null, readTileProducts: async id => Uint32Array.of(id + 200), writeCachedTile: async () => true },
      layer: { hasTile: id => visible.has(id), evictTile: id => { visible.delete(id); }, uploadTile: tile => { visible.add(tile.tileId); return true; }, isFull: () => false },
      meshers: {
        // The mesher refuses a product whose placement it cannot read.
        mesh: async ({ tileId }) => ({ buffer: encoded(tileId, tileId > n ? 1 : 0), missingDependencies: 0,
          missingProducts: new Uint32Array(), failedProducts: tileId > n ? new Uint32Array() : Uint32Array.of(tileId + 200) }),
      },
      onWarning: err => warnings.push(err),
      onUpload: () => {},
    });
    demand.update([0, 0, 0], 800, 0);
    for (let i = 0; i < 40; i++) await setImmediate();
    assert.deepEqual([...visible].sort((a, b) => a - b), tiles.slice(n).map(tile => tile.tileId), 'all places are left to the other tiles');
    assert.equal(warnings.length, n, 'each tile that shows nothing is reported');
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
      layer: { hasTile: id => visible.has(id), evictTile: id => { visible.delete(id); }, uploadTile: tile => { visible.add(tile.tileId); return true; }, isFull: () => false },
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
