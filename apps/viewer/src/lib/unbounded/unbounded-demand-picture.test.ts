/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Which streamed tiles count for a view: those in the picture before those beside it. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Camera, type Renderer } from '@ifc-lite/renderer';
import type { UnboundedTileLayer } from '@ifc-lite/renderer/unbounded';
import { encodeTilePayload, type UnboundedTileMeta } from './tile-codec.js';
import { pictureWeight, selectDemandTiles, type DemandLens } from './unbounded-demand-scheduler.js';
import { bindTileLayerIndex } from './unbounded-layer-binding.js';
import { TileDemand } from './unbounded-tile-demand.js';

type Vec = [number, number, number];
const LENS: DemandLens = { up: [0, 1, 0], fovY: Math.PI / 4, aspect: 1.5 };
/** A view direction, `degrees` to the right of -Z. */
const turned = (degrees: number): Vec => [Math.sin(degrees * Math.PI / 180), 0, -Math.cos(degrees * Math.PI / 180)];
/** A tile of 10 m, `degrees` to the right of -Z as seen from the origin. */
function tile(tileId: number, degrees: number, distance: number, up = 0): UnboundedTileMeta {
  const [x, , z] = turned(degrees).map(v => v * distance) as Vec;
  return { tileId, min: [x - 5, up - 5, z - 5], max: [x + 5, up + 5, z + 5], productCount: 1, sampleProductId: tileId + 200, rgba8: 0 };
}
const order = (tiles: UnboundedTileMeta[], more: Partial<Parameters<typeof selectDemandTiles>[0]> = {}) => selectDemandTiles({
  tiles, eye: [0, 0, 0], forward: [0, 0, -1], vpH: 800, residentTiles: 0, inFlightCount: 0, maxConcurrent: 96,
  hasTile: () => false, isInFlight: () => false, ...more,
}).map(({ tileId }) => tileId);

describe('streamed tiles beside the picture', () => {
  it('count less than those in it, but are not left out', () => {
    // From near to far: beside, above, behind, and in the picture.
    const tiles = [tile(1, 80, 60), tile(2, 0, 60, 70), tile(3, 180, 65), tile(4, 0, 200)];
    assert.deepEqual(order(tiles), [1, 2, 4, 3], 'without a lens only the one behind counts less');
    assert.equal(order(tiles, { lens: LENS })[0], 4);
    assert.deepEqual(order(tiles, { lens: LENS }).sort(), [1, 2, 3, 4]);
  });

  it('are told by the whole picture: its width, its roll and its field of view', () => {
    const beside = tile(1, 50, 60), far = tile(2, 0, 90), tiles = [beside, far];
    assert.deepEqual(order(tiles, { lens: LENS }), [2, 1]);
    assert.deepEqual(order(tiles, { lens: { ...LENS, aspect: 2.4 } }), [1, 2], 'a wider window shows it');
    assert.deepEqual(order(tiles, { lens: { ...LENS, fovY: Math.PI / 2 } }), [1, 2], 'as does a wider field of view');
    const wide = { ...LENS, aspect: 2.4 };
    assert.deepEqual(order(tiles, { lens: { ...wide, up: [1, 0, 0] } }), [2, 1], 'a picture on its side does not');
  });

  it('are told in an orthographic view by its height in metres', () => {
    const beside: UnboundedTileMeta = { ...tile(1, 0, 60), min: [55, -5, -65], max: [65, 5, -55] }, far = tile(2, 0, 150), tiles = [beside, far];
    assert.deepEqual(order(tiles, { lens: { ...LENS, orthoHalfHeight: 20 } }), [2, 1], 'the picture is 60 m wide');
    assert.deepEqual(order(tiles, { lens: { ...LENS, orthoHalfHeight: 60 } }), [1, 2], 'zoomed out it is 180 m wide');
  });

  it('fall back to the direction alone when the lens gives no picture', () => {
    const tiles = [tile(1, 180, 60), tile(2, 0, 60)];
    for (const lens of [
      { ...LENS, up: [0, 0, 1] }, { ...LENS, up: [Number.NaN, 1, 0] }, { ...LENS, aspect: 0 }, { ...LENS, aspect: Number.NaN },
      { ...LENS, fovY: 0 }, { ...LENS, fovY: Number.NaN }, { ...LENS, orthoHalfHeight: 0 },
    ] as DemandLens[]) assert.deepEqual(order(tiles, { lens }), [2, 1], JSON.stringify(lens));
  });

  it('lose weight gradually at the edge, down to a tenth', () => {
    const at = (degrees: number) => {
      const weight = pictureWeight(turned(-degrees), LENS)!;
      return weight(0, 0, -100, 100, 5);
    };
    assert.equal(at(0), 1);
    assert.equal(at(30), 1, 'still partly in the picture');
    for (const degrees of [60, 90, 135, 180]) assert.ok(Math.abs(at(degrees) - 0.1) < 1e-9, `${degrees}: ${at(degrees)}`);
    let last = 1;
    for (let degrees = 0; degrees <= 180; degrees += 0.25) {
      const now = at(degrees);
      assert.ok(now <= last && last - now < 0.05, `${degrees}: ${last} -> ${now}`);
      last = now;
    }
  });

  it('give way to a loaded tile that matters about as much', () => {
    const tiles = [tile(1, 0, 60), tile(2, 0, 70), tile(3, 0, 100)];
    assert.deepEqual(order(tiles, { lens: LENS }), [1, 2, 3]);
    assert.deepEqual(order(tiles, { lens: LENS, isLoaded: id => id > 1 }), [2, 1, 3], 'but not to one that matters clearly less');
    assert.deepEqual(order(tiles, { isLoaded: id => id > 1 }), [1, 2, 3], 'nor without a lens, where there is no edge to sway across');
  });
});

/** Tile demand on a GPU memory for `capacity` tiles. */
function streamed(tiles: UnboundedTileMeta[], capacity: number) {
  const visible = new Set<number>(), meshed: number[] = [], evicted: number[] = [], warnings: Error[] = [], controller = new AbortController();
  const demand = new TileDemand(tiles, {
    signal: controller.signal,
    cache: { readCachedTile: async () => null, readTileProducts: async id => Uint32Array.of(id + 200), writeCachedTile: async () => true },
    layer: {
      hasTile: id => visible.has(id),
      evictTile: id => { visible.delete(id); },
      uploadTile({ tileId }, room) {
        for (const id of room?.spare ?? []) if (visible.size >= capacity && visible.delete(id)) evicted.push(id);
        if (visible.size >= capacity) return false;
        visible.add(tileId);
        return true;
      },
      fitsBeside: (kept, more) => kept + more <= capacity * 2048,
      isFull: () => visible.size >= capacity,
      memoryFreed: async () => false,
    },
    meshers: {
      mesh: async ({ tileId }) => {
        meshed.push(tileId);
        return { missingDependencies: 0, missingProducts: new Uint32Array(), failedProducts: new Uint32Array(), buffer: encodeTilePayload({
          tileId, originYup: [0, 0, 0], boundsMin: [0, 0, 0], boundsMax: [1, 1, 1], productIds: Uint32Array.of(tileId + 200), productColors: Uint32Array.of(1),
          opaquePages: [{ vertices: new Uint8Array(60), indices: Uint16Array.of(0, 1, 2), vertexCount: 3 }],
          transparentPages: [], prototypes: [], instancedGroups: [], flatTriangles: 1, instanceCount: 0,
        }) };
      },
    },
    onWarning: error => warnings.push(error), onUpload: () => {},
  });
  let now = 0;
  return {
    demand, visible, meshed, evicted, warnings, stop: () => controller.abort(),
    async look(forward: Vec, lens = LENS, eye: Vec = [0, 0, 0]) {
      demand.update(eye, 800, now += 200, forward, lens);
      for (let i = 0; i < 200; i++) await setImmediate();
    },
  };
}
/** A 10 m tile centred at `[x, y, z]`. */
function tileAt(tileId: number, x: number, y: number, z: number): UnboundedTileMeta {
  return { tileId, min: [x - 5, y - 5, z - 5], max: [x + 5, y + 5, z + 5], productCount: 1, sampleProductId: tileId + 200, rgba8: 0 };
}
/** Tiles all around the camera, every ten degrees. */
const around = () => Array.from({ length: 36 }, (_, i) => tile(i + 1, i * 10, 100));

describe('streaming what the picture shows', () => {
  it('spends full GPU memory on the picture first', async () => {
    const s = streamed(around(), 7);
    await s.look(turned(0));
    // 58 degrees wide: 30 to the left up to 30 to the right.
    assert.deepEqual([...s.visible].sort((a, b) => a - b), [1, 2, 3, 4, 34, 35, 36]);
    await s.look(turned(90));
    assert.deepEqual([...s.visible].sort((a, b) => a - b), [7, 8, 9, 10, 11, 12, 13], 'also after a turn');
    assert.deepEqual(s.warnings, []);
    s.stop();
  });

  it('keeps what has left the picture as long as there is room', async () => {
    const s = streamed(around(), 40);
    for (let degrees = 0; degrees <= 360; degrees += 45) await s.look(turned(degrees));
    assert.equal(s.visible.size, 36);
    assert.deepEqual(s.evicted, []);
    assert.equal(s.meshed.length, 36, 'nothing is loaded twice');
    s.stop();
  });

  it('does not load tiles at the edge again and again while the camera sways', async () => {
    // Room for one of two equal tiles. Each sway takes one of them just out of the picture and leaves the other in it.
    const tiles = [tile(1, -36, 100), tile(2, 36, 100)];
    assert.deepEqual(order(tiles, { lens: LENS, forward: turned(-2) }), [1, 2]);
    assert.deepEqual(order(tiles, { lens: LENS, forward: turned(2) }), [2, 1], 'the order changes with each sway');
    const s = streamed(tiles, 1);
    for (const degrees of [-2, 2, -2, 2, -2, 2]) await s.look(turned(degrees));
    assert.deepEqual([...s.visible], [1]);
    assert.deepEqual(s.evicted, []);
    assert.deepEqual(s.meshed, [1, 2], 'the second only once, to learn that it has no room');
    s.stop();
  });

  it('settles on a still view also when the lens is unusable', async t => {
    const s = streamed(around(), 7), rank = t.mock.method(s.demand as unknown as { rankCameraTargets(view: unknown): unknown }, 'rankCameraTargets');
    for (let i = 0; i < 4; i++) await s.look(turned(0), { ...LENS, up: [Number.NaN, 1, 0], fovY: Number.NaN });
    assert.equal(rank.mock.callCount(), 1);
    s.stop();
  });

  it('ranks again when only the picture changes', async () => {
    const tiles = [tile(1, 0, 150), tile(2, 50, 60)];
    for (const wider of [{ ...LENS, aspect: 2.4 }, { ...LENS, fovY: Math.PI / 2 }, { ...LENS, orthoHalfHeight: 60 }]) {
      const s = streamed(tiles, 1);
      await s.look([0, 0, -1]);
      assert.deepEqual([...s.visible], [1]);
      await s.look([0, 0, -1], wider);
      assert.deepEqual([...s.visible], [2], JSON.stringify(wider));
      s.stop();
    }
  });

  it('still loads a tile outside the picture first when it is asked for', async () => {
    const s = streamed(around(), 7);
    await s.look(turned(0));
    s.demand.setProbeTile(s.demand.partWith(tile(19, 180, 100), 219), 219);
    for (let i = 0; i < 100; i++) await setImmediate();
    assert.ok(s.visible.has(19), [...s.visible].join());
    s.stop();
  });

  it('does not reload an off-screen tile over a wanted tile during a slow walk', async () => {
    // Tile 1 starts in view on the side, leaves view and is evicted when tile 2 enters.
    // Later tile 3 leaves the picture; off-screen tile 1 must not evict tile 3 to reload itself.
    const tiles = [tileAt(1, 6, 0, 12), tileAt(2, 50, 0, -25), tileAt(3, 50, 0, 20)];
    const s = streamed(tiles, 2);
    await s.look([1, 0, 0], LENS, [0, 0, 12]);
    assert.deepEqual([...s.visible].sort((a, b) => a - b), [1, 3]);
    for (let z = 10; z >= -34; z -= 2) await s.look([1, 0, 0], LENS, [0, 0, z]);
    assert.deepEqual([...s.visible].sort((a, b) => a - b), [2, 3], 'foreground tile 2 stays and tile 3 is not evicted by off-screen tile 1');
    assert.equal(s.meshed.filter(id => id === 1).length, 1, `off-screen tile 1 reloaded during slow walk: ${s.meshed.join(',')}`);
    assert.deepEqual(s.evicted, [1], 'only tile 1 should be evicted when tile 2 enters the picture');
    s.stop();
  });

  it('does not let a lower-ranked tile steal GPU memory freed for a waiting foreground tile', async () => {
    // Realistic deferred-free GPU pool: evicting spare tiles frees their memory asynchronously
    // on memoryFreed(). Tile 3 needs 2 slots (4096 B); tiles 1, 2, 4 each need 1 slot (2048 B).
    const tiles = [tile(1, 70, 80), tile(2, 80, 80), tile(3, 0, 50), tile(4, 15, 70)];
    const cost = (id: number) => id === 3 ? 4096 : 2048;
    const capacity = 4096;
    const visible = new Set<number>(), retiring: number[] = [], uploaded: number[] = [], evicted: number[] = [];
    const waiters: Array<(freed: boolean) => void> = [];
    const controller = new AbortController();
    const usedBytes = () => [...visible, ...retiring].reduce((sum, id) => sum + cost(id), 0);
    const liveBytes = () => [...visible].reduce((sum, id) => sum + cost(id), 0);
    const flushOneRetiring = () => {
      if (!retiring.length) return;
      retiring.shift();
      for (const resolve of waiters.splice(0)) resolve(true);
    };
    const demand = new TileDemand(tiles, {
      signal: controller.signal,
      cache: { readCachedTile: async () => null, readTileProducts: async id => Uint32Array.of(id + 200), writeCachedTile: async () => true },
      layer: {
        hasTile: id => visible.has(id),
        evictTile: id => { if (visible.delete(id)) { retiring.push(id); evicted.push(id); } },
        uploadTile({ tileId }, room) {
          const need = cost(tileId);
          if (usedBytes() + need <= capacity) {
            visible.add(tileId);
            uploaded.push(tileId);
            return true;
          }
          const toEvict: number[] = [];
          let freed = 0;
          for (const id of room?.spare ?? []) {
            if (liveBytes() - freed + need <= capacity) break;
            if (!visible.has(id)) continue;
            toEvict.push(id);
            freed += cost(id);
          }
          if (liveBytes() - freed + need > capacity || !toEvict.length) return false;
          for (const id of toEvict) {
            visible.delete(id);
            retiring.push(id);
            evicted.push(id);
          }
          // Deferred GPU release: free one retired tile per tick.
          queueMicrotask(flushOneRetiring);
          return false;
        },
        fitsBeside: (kept, more) => kept + more <= capacity,
        isFull: () => usedBytes() >= capacity,
        memoryFreed: () => retiring.length
          ? new Promise<boolean>(resolve => { waiters.push(resolve); setTimeout(flushOneRetiring, 0); })
          : Promise.resolve(false),
      },
      meshers: {
        mesh: async ({ tileId }) => ({
          missingDependencies: 0, missingProducts: new Uint32Array(), failedProducts: new Uint32Array(),
          buffer: encodeTilePayload({
            tileId, originYup: [0, 0, 0], boundsMin: [0, 0, 0], boundsMax: [1, 1, 1],
            productIds: Uint32Array.of(tileId + 200), productColors: Uint32Array.of(1),
            opaquePages: tileId === 3
              ? [{ vertices: new Uint8Array(60), indices: Uint16Array.of(0, 1, 2), vertexCount: 3 }, { vertices: new Uint8Array(60), indices: Uint16Array.of(0, 1, 2), vertexCount: 3 }]
              : [{ vertices: new Uint8Array(60), indices: Uint16Array.of(0, 1, 2), vertexCount: 3 }],
            transparentPages: [], prototypes: [], instancedGroups: [], flatTriangles: tileId === 3 ? 2 : 1, instanceCount: 0,
          }),
        }),
      },
      onWarning: () => {}, onUpload: () => {},
    });
    let now = 0;
    const settle = async (forward: Vec) => {
      demand.update([0, 0, 0], 800, now += 200, forward, LENS);
      for (let i = 0; i < 40; i++) await new Promise(r => setTimeout(r, 1));
    };
    await settle(turned(75));
    assert.deepEqual([...visible].sort((a, b) => a - b), [1, 2]);
    uploaded.length = 0;
    evicted.length = 0;
    await settle(turned(0));
    assert.deepEqual([...visible], [3], 'foreground tile 3 must be resident');
    assert.deepEqual(uploaded, [3], `lower-ranked tiles stole freed pages before tile 3 uploaded: ${uploaded.join(',')}`);
    assert.deepEqual([...evicted].sort((a, b) => a - b), [1, 2], `double eviction during upload wait: ${evicted.join(',')}`);
    controller.abort();
  });

  it('does not pin stale distant tiles over closer foreground tiles after a large camera jump', async () => {
    // At eye = [200, 0, 0] looking -Z, tile 1 is slightly closer than tile 2 so tile 1 loads.
    // At eye = [0, 0, 0] looking -Z, tile 2 is 20% closer (within the 1.3x loaded bonus).
    const tiles = [tileAt(1, 0, 0, -120), tileAt(2, -18, 0, -98)];
    // Case 1: instant large translation jump.
    const jump = streamed(tiles, 1);
    await jump.look([0, 0, -1], LENS, [200, 0, 0]);
    assert.deepEqual([...jump.visible], [1]);
    await jump.look([0, 0, -1], LENS, [0, 0, 0]);
    assert.deepEqual([...jump.visible], [2], 'foreground tile 2 must replace stale tile 1 after a large jump');
    jump.stop();

    // Case 2: smooth multi-step flight across the same large distance.
    const flight = streamed(tiles, 1);
    await flight.look([0, 0, -1], LENS, [200, 0, 0]);
    assert.deepEqual([...flight.visible], [1]);
    for (let x = 190; x >= 0; x -= 10) await flight.look([0, 0, -1], LENS, [x, 0, 0]);
    assert.deepEqual([...flight.visible], [2], 'foreground tile 2 must also win after a long smooth flight');
    flight.stop();
  });

  it('still caches unknown off-screen tiles once without evicting wanted tiles', async () => {
    const tiles = [tile(1, 0, 60), tile(2, 10, 60), tile(3, 80, 60)];
    const s = streamed(tiles, 2);
    await s.look(turned(0));
    assert.deepEqual([...s.visible].sort((a, b) => a - b), [1, 2], 'wanted in-picture tiles stay resident');
    assert.deepEqual(s.evicted, [], 'off-screen tile 3 must not evict wanted tiles');
    assert.equal(s.meshed.filter(id => id === 3).length, 1, 'unknown off-screen tile 3 is still meshed once so a quick turn hits OPFS cache');
    // A small move must not mesh already-known off-screen tile 3 again.
    await s.look(turned(2));
    assert.equal(s.meshed.filter(id => id === 3).length, 1);
    s.stop();
  });

  it('overlaps fetching a lower-ranked tile while a higher-ranked tile awaits deferred GPU memory release', async () => {
    // Capacity = 6144 B (3 slots): tiles 1, 2, 5 (2048 B each) start resident; tile 3 needs 4096 B and tile 4 needs 2048 B (fits beside tile 3).
    const tiles = [tile(1, 70, 80), tile(2, 80, 80), tile(3, 0, 50), tile(4, 10, 60), tile(5, 90, 80)];
    const cost = (id: number) => id === 3 ? 4096 : 2048;
    const capacity = 6144;
    const visible = new Set<number>(), retiring: number[] = [], fetched: number[] = [], uploaded: number[] = [];
    const waiters: Array<(freed: boolean) => void> = [];
    let deferred = true;
    let onWaiter: (() => void) | undefined;
    const controller = new AbortController();
    const usedBytes = () => [...visible, ...retiring].reduce((sum, id) => sum + cost(id), 0);
    const liveBytes = () => [...visible].reduce((sum, id) => sum + cost(id), 0);
    const releaseAll = () => {
      deferred = false;
      retiring.length = 0;
      for (const resolve of waiters.splice(0)) resolve(true);
    };
    const demand = new TileDemand(tiles, {
      signal: controller.signal,
      cache: { readCachedTile: async () => null, readTileProducts: async id => Uint32Array.of(id + 200), writeCachedTile: async () => true },
      layer: {
        hasTile: id => visible.has(id),
        evictTile: id => { if (visible.delete(id)) retiring.push(id); },
        uploadTile({ tileId }, room) {
          const need = cost(tileId);
          if (usedBytes() + need <= capacity) {
            visible.add(tileId);
            uploaded.push(tileId);
            return true;
          }
          const toEvict: number[] = [];
          let freed = 0;
          for (const id of room?.spare ?? []) {
            if (liveBytes() - freed + need <= capacity) break;
            if (!visible.has(id)) continue;
            toEvict.push(id);
            freed += cost(id);
          }
          if (liveBytes() - freed + need > capacity || !toEvict.length) return false;
          for (const id of toEvict) { visible.delete(id); retiring.push(id); }
          return false;
        },
        fitsBeside: (kept, more) => kept + more <= capacity,
        isFull: () => usedBytes() >= capacity,
        memoryFreed: () => {
          if (!retiring.length) return Promise.resolve(false);
          if (!deferred) { retiring.length = 0; return Promise.resolve(true); }
          return new Promise<boolean>(resolve => { waiters.push(resolve); onWaiter?.(); });
        },
      },
      meshers: {
        mesh: async ({ tileId }) => {
          fetched.push(tileId);
          return {
            missingDependencies: 0, missingProducts: new Uint32Array(), failedProducts: new Uint32Array(),
            buffer: encodeTilePayload({
              tileId, originYup: [0, 0, 0], boundsMin: [0, 0, 0], boundsMax: [1, 1, 1],
              productIds: Uint32Array.of(tileId + 200), productColors: Uint32Array.of(1),
              opaquePages: tileId === 3
                ? [{ vertices: new Uint8Array(60), indices: Uint16Array.of(0, 1, 2), vertexCount: 3 }, { vertices: new Uint8Array(60), indices: Uint16Array.of(0, 1, 2), vertexCount: 3 }]
                : [{ vertices: new Uint8Array(60), indices: Uint16Array.of(0, 1, 2), vertexCount: 3 }],
              transparentPages: [], prototypes: [], instancedGroups: [], flatTriangles: tileId === 3 ? 2 : 1, instanceCount: 0,
            }),
          };
        },
      },
      onWarning: () => {}, onUpload: () => {},
    });
    let now = 0;
    demand.update([0, 0, 0], 800, now += 200, turned(80), LENS);
    for (let i = 0; i < 60; i++) await setImmediate();
    assert.deepEqual([...visible].sort((a, b) => a - b), [1, 2, 5]);
    fetched.length = uploaded.length = 0;

    // Probe tile 3 alone first so tile 3 evicts 2 tiles and suspends in waitingRoom on memoryFreed().
    const tile3Waiting = new Promise<void>(resolve => { onWaiter = resolve; });
    demand.setProbeTile(tiles[2]!);
    await tile3Waiting;
    onWaiter = undefined;
    assert.equal(waiters.length, 1, 'tile 3 should be suspended awaiting deferred GPU memory release');

    // Turn toward [3, 4] before clearing the probe so refreshTargets() does not re-pump the old turned(80) view into slot 2
    // (clearing first pauses slot 2 just as main does when the pool is full: one GPU queue turn is typical, not guaranteed,
    // and a view change alone does not resolve a hung GPU fence; closing the model aborts both waits).
    demand.update([0, 0, 0], 800, now += 200, turned(0), LENS);
    demand.setProbeTile(undefined);
    for (let i = 0; i < 30; i++) await setImmediate();
    assert.ok(fetched.includes(4), `pump() stalled fetching tile 4 while tile 3 awaited memoryFreed(): fetched=${fetched.join(',')}`);
    assert.ok(!uploaded.includes(4), `tile 4 uploaded before waiting tile 3: uploaded=${uploaded.join(',')}`);

    releaseAll();
    for (let i = 0; i < 60; i++) await setImmediate();
    assert.deepEqual([...visible].sort((a, b) => a - b), [3, 4], 'both foreground tiles 3 and 4 upload once memory frees');
    assert.deepEqual(uploaded.slice(0, 2), [3, 4], `tile 3 must upload before tile 4: ${uploaded.join(',')}`);
    controller.abort();
  });

  it('does not refetch a higher-ranked off-screen tile refused by a full prototype pool until it enters view', async () => {
    // Off-screen A (tile 1, closer) ranks above wanted resident B (tile 2, farther) at turned(0).
    // Tile bytes fit (fitsBeside = true), but a full prototype pool refuses A while B stays resident and protected.
    const tiles = [tile(1, 80, 50), tile(2, 130, 80)];
    const visible = new Set<number>(), meshed: number[] = [], evicted: number[] = [], controller = new AbortController();
    const demand = new TileDemand(tiles, {
      signal: controller.signal,
      cache: { readCachedTile: async () => null, readTileProducts: async id => Uint32Array.of(id + 200), writeCachedTile: async () => true },
      layer: {
        hasTile: id => visible.has(id),
        evictTile: id => { visible.delete(id); },
        uploadTile({ tileId }, room) {
          if (!visible.size) { visible.add(tileId); return true; }
          for (const id of room?.spare ?? []) if (visible.delete(id)) evicted.push(id);
          if (visible.size) return false;
          visible.add(tileId);
          return true;
        },
        fitsBeside: () => true,
        isFull: () => visible.size >= 1,
        memoryFreed: async () => false,
      },
      meshers: {
        mesh: async ({ tileId }) => {
          meshed.push(tileId);
          return { missingDependencies: 0, missingProducts: new Uint32Array(), failedProducts: new Uint32Array(), buffer: encodeTilePayload({
            tileId, originYup: [0, 0, 0], boundsMin: [0, 0, 0], boundsMax: [1, 1, 1], productIds: Uint32Array.of(tileId + 200), productColors: Uint32Array.of(1),
            opaquePages: [{ vertices: new Uint8Array(60), indices: Uint16Array.of(0, 1, 2), vertexCount: 3 }],
            transparentPages: [], prototypes: [], instancedGroups: [], flatTriangles: 1, instanceCount: 0,
          }) };
        },
      },
      onWarning: () => {}, onUpload: () => {},
    });
    let now = 0;
    const look = async (degrees: number) => {
      demand.update([0, 0, 0], 800, now += 200, turned(degrees), LENS);
      for (let i = 0; i < 60; i++) await setImmediate();
    };
    await look(130);
    assert.deepEqual([...visible], [2], 'tile 2 starts resident in view');
    // Turn so both tiles are off-screen with tile 1 ranked above tile 2; tiny turns must not refetch refused tile 1.
    await look(0);
    assert.deepEqual([...visible], [2], 'off-screen tile 1 must not evict wanted resident tile 2');
    const fetchesAtTurn0 = meshed.filter(id => id === 1).length;
    for (let i = 0; i < 20; i++) await look(i % 2);
    assert.equal(meshed.filter(id => id === 1).length, fetchesAtTurn0, `off-screen tile 1 refetched on small turns: ${meshed.join(',')}`);
    // Once tile 1 enters view, it can evict tile 2 and load.
    await look(80);
    assert.deepEqual([...visible], [1], 'tile 1 loads and replaces tile 2 once tile 1 enters view');
    assert.deepEqual(evicted, [2]);
    controller.abort();
  });

  async function assertOffscreenReopensAfterReplacement(
    budgetPages: number,
    pages: (id: number) => number,
    protoPressure: boolean,
  ) {
    const tiles = [tile(1, 0, 50), tile(2, 50, 60), tile(3, 100, 60), tile(4, -20, 80)];
    const cost = (id: number) => pages(id) * 2048;
    const budget = budgetPages * 2048, fullLimit = Math.floor(budget * 0.8), lowWater = budget * 0.75;
    const visible = new Set<number>(), meshed: number[] = [], controller = new AbortController();
    const usedBytes = () => [...visible].reduce((sum, id) => sum + cost(id), 0);
    const fits = (left: number, more: number) => !more || (left + more <= budget && (!left || left + more < fullLimit));
    const demand = new TileDemand(tiles, {
      signal: controller.signal,
      cache: { readCachedTile: async () => null, readTileProducts: async id => Uint32Array.of(id + 200), writeCachedTile: async () => true },
      layer: {
        hasTile: id => visible.has(id),
        evictTile: id => { visible.delete(id); },
        uploadTile({ tileId }, room) {
          const need = cost(tileId);
          for (const id of room?.spare ?? []) if (!fits(usedBytes(), need)) visible.delete(id);
          if (!fits(usedBytes(), need)) return false;
          visible.add(tileId);
          return true;
        },
        fitsBeside: (kept, more) => fits(kept, more),
        isFull: () => protoPressure || usedBytes() > lowWater,
        memoryFreed: async () => false,
      },
      meshers: {
        mesh: async ({ tileId }) => {
          meshed.push(tileId);
          return {
            missingDependencies: 0, missingProducts: new Uint32Array(), failedProducts: new Uint32Array(),
            buffer: encodeTilePayload({
              tileId, originYup: [0, 0, 0], boundsMin: [0, 0, 0], boundsMax: [1, 1, 1],
              productIds: Uint32Array.of(tileId + 200), productColors: Uint32Array.of(1),
              opaquePages: Array.from({ length: pages(tileId) }, () => ({ vertices: new Uint8Array(60), indices: Uint16Array.of(0, 1, 2), vertexCount: 3 })),
              transparentPages: [], prototypes: [], instancedGroups: [], flatTriangles: pages(tileId), instanceCount: 0,
            }),
          };
        },
      },
      onWarning: () => {}, onUpload: () => {},
    });
    let now = 0;
    const look = async (degrees: number) => {
      demand.update([0, 0, 0], 800, now += 200, turned(degrees), LENS);
      for (let i = 0; i < 60; i++) await setImmediate();
    };
    await look(-10);
    assert.deepEqual([...visible].sort((a, b) => a - b), [1, 4], 'A and D fit initially');
    // Slow 10-degree steps (never a jump): B enters view and evicts A and D.
    for (let degrees = 0; degrees <= 50; degrees += 10) await look(degrees);
    assert.deepEqual([...visible], [2], 'B evicts A and D once B enters view');
    // Many small turns while B stays resident must not reload evicted off-screen tiles.
    const fetchesWithB = meshed.length;
    for (let i = 0; i < 20; i++) await look(50 + (i % 2));
    assert.equal(meshed.length, fetchesWithB, `evicted off-screen tiles reloaded beside B: ${meshed.slice(fetchesWithB).join(',')}`);
    // Continue slow 10-degree steps: C displaces B, leaving room below 80% for off-screen A despite isFull() === true.
    for (let degrees = 60; degrees <= 100; degrees += 10) await look(degrees);
    assert.deepEqual([...visible].sort((a, b) => a - b), [1, 3], 'off-screen A must preload beside C once room reopens');
    // Many further small turns after A preloads must keep fetches bounded.
    const fetchesWithAC = meshed.length;
    for (let i = 0; i < 20; i++) await look(100 + (i % 2));
    assert.equal(meshed.length, fetchesWithAC, `fetches grew across small turns after recovery: ${meshed.slice(fetchesWithAC).join(',')}`);
    assert.deepEqual([...visible].sort((a, b) => a - b), [1, 3]);
    controller.abort();
  }

  it('retries an evicted off-screen tile when room reopens between 75% and 80% tile usage', async () => {
    // 100-page budget (full < 80, isFull > 75): A=2, D=76 (78%), B=79 evicts both, C=76 replaces B; A+C=78% fits while isFull() is true.
    await assertOffscreenReopensAfterReplacement(100, id => id === 1 ? 2 : id === 2 ? 79 : 76, false);
  });

  it('retries an evicted off-screen flat tile when tile room reopens under persistent prototype-pool pressure', async () => {
    // 10-page budget (A=3, D=3, B=6, C=3) with unrelated persistent prototype pressure (isFull() always true) while flat A fits beside C.
    await assertOffscreenReopensAfterReplacement(10, id => id === 2 ? 6 : 3, true);
  });
});

describe('the camera of the viewer', () => {
  it('tells the demand what the picture shows', t => {
    const camera = new Camera(), calls: unknown[][] = [];
    let frame: ((eye: Vec, fovY: number, height: number) => void) | undefined;
    t.mock.method(TileDemand.prototype, 'update', (...args: unknown[]) => { calls.push(args); });
    const controller = new AbortController();
    bindTileLayerIndex({
      layer: { setHlodBoxes() {}, setOnCameraFrame(next: typeof frame) { frame = next; } } as unknown as UnboundedTileLayer,
      renderer: { getCamera: () => camera, requestRender() {} } as unknown as Renderer,
      isActiveLayer: () => true, store: { productBounds: null } as never, tiles: [], boundsMinYup: [0, 0, 0], boundsMaxYup: [1, 1, 1],
      meshers: {} as never, opfs: {} as never, signal: controller.signal, onWarning() {}, onStorageLost() {},
    });
    camera.setAspect(1.75);
    camera.setPosition(0, 0, 10);
    camera.setTarget(0, 0, 0);
    frame!([0, 0, 10], camera.getFOV(), 800);
    assert.deepEqual(calls[0]!.slice(3), [[0, 0, -10], { up: [0, 1, 0], fovY: camera.getFOV(), aspect: 1.75, orthoHalfHeight: undefined }]);
    camera.setProjectionMode('orthographic');
    camera.setOrthoSize(12);
    frame!([0, 0, 10], camera.getFOV(), 800);
    assert.equal((calls[1]![4] as DemandLens).orthoHalfHeight, 12);
    camera.setProjectionMode('perspective');
    for (const [x, y] of [[0.5, 0], [0, -0.25]] as const) {
      camera.setLensShift(x, y);
      frame!([0, 0, 10], camera.getFOV(), 800);
      assert.deepEqual(calls.at(-1)!.slice(3), [[0, 0, -10], undefined], 'a shifted picture is not around the direction');
    }
    controller.abort();
  });
});
