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
  sharedAnchor = false,
) {
  const visible = new Set([0]);
  const saved: number[] = [], meshed: number[] = [], warnings: Error[] = [], uploaded: number[] = [];
  const controller = new AbortController();
  let peak = 0;
  const demand = new TileDemand(tiles, {
    sharedAnchor, signal: controller.signal,
    cache: {
      readCachedTile: read,
      async readTileProducts(id) { return Uint32Array.of(id + 200); },
      async writeCachedTile(id) { saved.push(id); return true; },
    },
    layer: {
      hasTile(id) { return visible.has(id); },
      evictTile(id) { visible.delete(id); },
      uploadTile(tile) { visible.add(tile.tileId); return true; },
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
  it('refines a shared-placement city across the file even at fit-all distance', async () => {
    const n = DEFAULT_MAX_RESIDENT_TILES * 3;
    const tiles = Array.from({ length: n }, (_, i) => meta(i + 1, 0));
    for (const shared of [false, true]) {
      const s = setup(tiles, async id => encoded(id, 1), 0, undefined, shared);
      s.demand.update([0, 0, 30000], 800);
      await setImmediate();
      assert.equal(s.uploaded.length, shared ? DEFAULT_MAX_RESIDENT_TILES : 0);
      if (shared) {
        assert.ok(s.visible.has(1));
        assert.ok(s.visible.has(n));
        assert.ok(s.peak() <= DEFAULT_MAX_RESIDENT_TILES + 1);
        // GPU byte pressure can evict a tile before the count cap. Orbiting
        // changes no ranking here and must not start an eviction loop.
        s.visible.delete(1);
        s.demand.update([20, 0, 30000], 800, performance.now() + 200);
        await setImmediate();
        assert.equal(s.uploaded.length, DEFAULT_MAX_RESIDENT_TILES);
        assert.equal(s.warnings.length, 1, 'warn once when the overview cannot include every tile');
        s.demand.setProbeTile(tiles[0]);
        await setImmediate();
        assert.ok(s.visible.has(1), 'an explicit pick may still request an evicted tile');
      }
      s.controller.abort();
    }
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
});
