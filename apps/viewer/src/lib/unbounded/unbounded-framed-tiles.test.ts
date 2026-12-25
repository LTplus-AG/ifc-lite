/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** After Frame, the tiles with the framed elements come before the others in the picture (#14930). */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Camera, type Renderer } from '@ifc-lite/renderer';
import type { UnboundedTileLayer } from '@ifc-lite/renderer/unbounded';
import type { OpfsStorageClient } from './opfs-storage-client.js';
import { OpfsRequestError } from './opfs-storage-error.js';
import { encodeTilePayload, type UnboundedTileMeta } from './tile-codec.js';
import type { UnboundedDataStore } from './unbounded-data-store.js';
import { bindTileLayerIndex } from './unbounded-layer-binding.js';
import type { RecyclingMesherPool } from './unbounded-mesher-pool.js';

type Vec = [number, number, number];
/** The one element of a tile. */
const element = (tileId: number) => tileId + 1000;
const encoded = (tileId: number, at: number) => encodeTilePayload({
  tileId, originYup: [0, 0, 0], boundsMin: [at, 0, 0], boundsMax: [at + 1, 1, 1],
  productIds: Uint32Array.of(element(tileId)), productColors: Uint32Array.of(0xff123456),
  opaquePages: [{ vertices: new Uint8Array(60), indices: Uint16Array.of(0, 1, 2), vertexCount: 3 }],
  transparentPages: [], prototypes: [], instancedGroups: [], flatTriangles: 1, instanceCount: 0,
});

/** Tiles 1 to 40 share one box at 1000 m, and 41 to 80 another at 5000 m, as in dense buildings. The GPU holds `room` of them. */
function viewer(room = 96, lookup?: () => Promise<Uint32Array>, onStorageLost: (error: Error) => void = assert.fail) {
  const at = (id: number) => id > 40 ? 5000 : 1000;
  const tiles: UnboundedTileMeta[] = Array.from({ length: 80 }, (_, i) => ({
    tileId: i + 1, min: [at(i + 1), 0, 0], max: [at(i + 1) + 20, 20, 20], productCount: 1, sampleProductId: element(i + 1), rgba8: 0,
  }));
  const visible = new Set<number>(), reads: number[] = [], warnings: string[] = [], warningErrors: Error[] = [], session = new AbortController(), camera = new Camera();
  let onFrame: ((eye: Vec, fovY: number, height: number) => void) | undefined, now = 0;
  const store: Pick<UnboundedDataStore, 'productBounds'> = { productBounds: null };
  const layer = {
    setHlodBoxes() {}, setOnCameraFrame(next: typeof onFrame) { onFrame = next; },
    hasTile: (id: number) => visible.has(id), evictTile: (id: number) => { visible.delete(id); },
    uploadTile({ tileId }: { tileId: number }, { spare }: { spare: number[] }) {
      for (const id of spare) if (visible.size >= room) visible.delete(id);
      if (visible.size >= room) return false;
      visible.add(tileId);
      return true;
    },
    fitsBeside: () => true, isFull: () => visible.size >= room, memoryFreed: async () => false,
  };
  const meshers: Pick<RecyclingMesherPool, 'mesh'> = {
    async mesh({ tileId, productIds }) {
      const ids = [...productIds].map(id => id - 1000);
      return { buffer: encoded(tileId, at(ids[0]!)), missingDependencies: 0, missingProducts: new Uint32Array(), failedProducts: new Uint32Array() };
    },
  };
  bindTileLayerIndex({
    layer: layer as unknown as UnboundedTileLayer, renderer: { getCamera: () => camera, requestRender() {} } as unknown as Renderer,
    isActiveLayer: () => true, store: store as UnboundedDataStore, tiles, boundsMinYup: [0, 0, 0], boundsMaxYup: [5020, 20, 20],
    meshers: meshers as RecyclingMesherPool,
    opfs: {
      async readCachedTile(id) { reads.push(id); await setImmediate(); return encoded(id, at(id)); },
      findTilesForProducts: lookup ?? (async ids => Uint32Array.from([...ids].flatMap(id => [id - 1000, id]))),
    } as OpfsStorageClient,
    signal: session.signal, onWarning: error => { warnings.push(error.message); warningErrors.push(error); }, onStorageLost,
  });
  const rest = async () => { for (let i = 0; i < 400; i++) await setImmediate(); };
  /** The camera stands at `x` and looks along the row. Returns the tiles read for it. */
  const look = async (x: number) => {
    reads.length = 0;
    // The demand looks at the camera ten times a second at most.
    now += 200;
    const { performance } = globalThis, real = performance.now;
    performance.now = () => now;
    try {
      camera.setPosition(x, 10, 10);
      camera.setTarget(x + 10, 10, 10);
      onFrame!([x, 10, 10], camera.getFOV(), 800);
    } finally { performance.now = real; }
    await rest();
    return [...reads];
  };
  /** Frame elements of these tiles: measure them, then fly there. */
  const frame = async (ids: number[], signal = new AbortController().signal) => {
    const { box } = await store.productBounds!(ids.map(element), signal);
    assert.ok(box);
    return look(box.min[0] - 20);
  };
  return { look, frame, rest, store, visible, warnings, warningErrors, close: () => session.abort() };
}

describe('the tiles of framed elements', () => {
  it('load first among many that count the same', async () => {
    const { look, frame, visible, close } = viewer(10);
    await look(-4000);
    await frame([21]);
    assert.ok(visible.has(21), [...visible].join());
    close();
  });

  it('are read before any other', async () => {
    const { frame, store, rest, visible, close } = viewer();
    // Nothing is in the picture yet, so what is read is read for the element.
    await store.productBounds!([element(33)], new AbortController().signal);
    await rest();
    assert.deepEqual([...visible], [33]);
    assert.deepEqual((await frame([33])).slice(0, 2), [1, 2], 'the others follow');
    close();
  });

  it('stay while the camera moves around them, and count as usual when it is elsewhere', async () => {
    const { look, frame, visible, close } = viewer(10);
    await frame([21]);
    for (const x of [970, 960, 980]) { await look(x); assert.ok(visible.has(21), `gone at ${x}`); }
    await look(4980);
    assert.ok([...visible].every(id => id > 40), [...visible].join());
    await look(970);
    assert.deepEqual([...visible].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 'back again it is one of many');
    close();
  });

  it('leave three quarters of the places to the rest of the picture', async () => {
    const { frame, visible, close } = viewer(30);
    await frame(Array.from({ length: 34 }, (_, i) => i + 7));
    const others = [...visible].filter(id => id < 7);
    assert.deepEqual([visible.size, others.sort((a, b) => a - b)], [30, [1, 2, 3, 4, 5, 6]], [...visible].join());
    close();
  });

  it('give way to those of the next request, also when that one is cancelled', async () => {
    const { look, frame, store, rest, visible, close } = viewer(10);
    await frame([21]);
    await frame([31]);
    assert.deepEqual([visible.has(21), visible.has(31)], [false, true]);
    const request = new AbortController(), measured = store.productBounds!([element(35)], request.signal);
    request.abort();
    await assert.rejects(measured);
    await rest();
    await look(975);
    assert.deepEqual([visible.has(31), visible.has(35)], [false, false]);
    close();
  });

  it('are no longer first when the request is cancelled after the measuring, though the camera stands still', async () => {
    const { look, store, rest, visible, close } = viewer(10);
    await look(4980);
    const before = [...visible].sort((a, b) => a - b), request = new AbortController();
    assert.ok((await store.productBounds!([element(21)], request.signal)).box);
    await rest();
    assert.ok(visible.has(21));
    request.abort();
    await rest();
    assert.deepEqual([...visible].sort((a, b) => a - b), before);
    close();
  });

  it('stay first when only the request before is cancelled', async () => {
    const { look, store, rest, visible, close } = viewer(10);
    await look(4980);
    const old = new AbortController();
    await store.productBounds!([element(21)], old.signal);
    await store.productBounds!([element(31)], new AbortController().signal);
    old.abort();
    await rest();
    assert.deepEqual([visible.has(21), visible.has(31)], [false, true]);
    close();
  });

  it('are no longer first when the camera never goes there', async () => {
    const { look, store, rest, visible, close } = viewer(10);
    await look(4980);
    await store.productBounds!([element(21)], new AbortController().signal);
    await rest();
    assert.ok(visible.has(21));
    await look(4970);
    assert.ok(visible.has(21), 'the flight may still begin');
    // 26 looks of 200 ms are more than five seconds.
    for (let i = 0; i < 26; i++) await look(4960 - i);
    assert.ok(!visible.has(21));
    close();
  });

  it('are not needed to frame: a failed lookup is a warning', async () => {
    const { frame, warnings, warningErrors, visible, close } = viewer(10, async () => { throw new Error('no table'); });
    await frame([21]);
    assert.deepEqual([warnings, visible.size], [['no table'], 10]);
    assert.equal(warningErrors[0]?.name, 'FramedLookupError');
    close();
  });

  it('lost storage during a lookup ends the session instead of warning', async () => {
    const lost: Error[] = [];
    const error = new OpfsRequestError('gone', 'findTilesForProducts', 'NotReadableError');
    const { frame, warnings, close } = viewer(10, async () => { throw error; }, err => lost.push(err));
    await frame([21]);
    assert.deepEqual(warnings, []);
    assert.deepEqual(lost, [error]);
    close();
  });
});
