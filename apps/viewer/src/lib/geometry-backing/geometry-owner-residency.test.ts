/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14894: a model of repeated (GPU-instanced) shapes only, released from memory, and a second model with ordinary shapes added
 * after it. The scene then holds shapes in memory again, but not those of the first model. Every reader that asks whether
 * a model has to be read back must hear so, or that model is missing from its result without a message.
 */

import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, it } from 'node:test';
import type { StoreApi } from 'zustand';
import type { DecodedInstancedShard } from '@ifc-lite/geometry';
import type { Renderer } from '@ifc-lite/renderer';
import { Scene } from '../../../../../packages/renderer/src/scene.js';
import { setGlobalRendererRef } from '@/hooks/useBCF';
import { buildClashCatalog } from '@/lib/clash/clash-catalog';
import { gatherClashElements } from '@/lib/clash/gather-elements';
import { hoverWithReadback, runWithReadback, setMeasureReadbackFeedForTest, measureReadbacksIdle } from '@/components/viewer/measureReadbackGate';
import { liveDrawingGeometry } from '@/lib/drawing/drawing-geometry-context';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { useViewerStore } from '@/store';
import { drainInstancedShards, enqueueInstancedShards, instancedShardSupplyToken } from '@/store/instancedShardQueue';
import { seedCoincidentWalls } from '@/test/clash-run-fixture';
import { buildShardBytes } from '@/test/instanced-shard-fixture';
import { geometryReleased, withInstancedMeshes, withReleasedExportGeometry } from '@/utils/instancedExport';
import { activeGeometryBackingTap, geometryBackingCommand } from './backing-debug-hook';
import { geometryOwnerNeedsReadback } from './geometry-owner-residency';
import { GeometryUnavailableError } from './geometry-readback';
import { readbackFeeder } from './readback-measure';
import { ReadbackRaycastFeeder, type ReadbackRaycastHost } from './readback-raycast-feeder';
import type { TapState } from './store-backing-tap';

Object.assign(globalThis, {
  GPUBufferUsage: { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512 },
});
const device = {
  limits: { maxBufferSize: 1 << 28, maxStorageBufferBindingSize: 1 << 28 },
  createBuffer: ({ size }: GPUBufferDescriptor) => ({ size, getMappedRange: () => new ArrayBuffer(size), unmap() {}, destroy() {} }),
  createBindGroup: () => ({}), queue: { submit() {}, writeBuffer() {} },
} as unknown as GPUDevice;

/** Wall 1 of model A as one repeated triangle. */
const shard = () => ({
  templates: [{ expressId: 0, color: [1, 1, 1, 1], origin: [0, 0, 0], positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]) }],
  instances: [{ templateIndex: 0, entityId: 1, color: [1, 1, 1, 1], transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) }],
  carriesItemIds: false,
}) as unknown as DecodedInstancedShard;

let scene: Scene;
const model = (id: string) => useViewerStore.getState().models.get(id)!;
const indexOf = (id: string) => modelIndices(useViewerStore.getState().models).get(id)!;

/** A (repeated shapes only) is released; then B joins, for which the viewport builds its ordinary shapes anew. */
beforeEach(async () => {
  await seedCoincidentWalls(2);
  const a = model('A');
  a.geometryResult = { ...a.geometryResult!, meshes: [], totalTriangles: 0, totalVertices: 0 };
  scene = new Scene();
  scene.addInstancedShard(device, shard(), indexOf('A'));
  setGlobalRendererRef({ current: { getScene: () => scene } as unknown as Renderer });
});
afterEach(() => {
  setGlobalRendererRef({ current: null });
  useViewerStore.setState({ models: new Map() });
});
function releaseThenAddB(): void {
  scene.releaseGeometryData();
  assert.equal(scene.isGeometryDataReleased(), true, 'setup: the scene released its shapes');
  scene.clearFlatGeometry();
  for (const mesh of model('B').geometryResult!.meshes) scene.addMeshData(mesh);
  assert.equal(scene.isGeometryDataReleased(), false, 'setup: the scene holds shapes in memory again');
}
const needsReadback = (id: string) => geometryOwnerNeedsReadback(model(id).geometryResult!.meshes, scene, indexOf(id));

it('only the released model has to be read back', () => {
  assert.deepEqual([needsReadback('A'), needsReadback('B')], [false, false], 'both in memory');
  releaseThenAddB();
  assert.deepEqual([needsReadback('A'), needsReadback('B')], [true, false]);
  scene.removeInstancedTemplatesForModel(indexOf('A'));
  assert.equal(needsReadback('A'), false, 'nothing of A is left in the scene');
});

it('a model whose repeated shapes come after the release is in memory', () => {
  releaseThenAddB();
  scene.addInstancedShard(device, shard(), indexOf('B'));
  assert.deepEqual([needsReadback('A'), needsReadback('B')], [true, false]);
});

const range = (id: string) => ({ modelId: id, idOffset: model(id).idOffset, maxExpressId: model(id).maxExpressId, rendererModelIndex: indexOf(id) });
const drawing = () => liveDrawingGeometry(model('B').geometryResult!.meshes, () => true, { getScene: () => scene } as unknown as Renderer);
const READERS: [string, () => Promise<unknown>][] = [
  ['the worker clash engine', () => buildClashCatalog()],
  ['the main-thread clash engine', () => gatherClashElements()],
  ['an export of the model', () => withReleasedExportGeometry((ctx) => withInstancedMeshes(model('A').geometryResult!, range('A'), ctx), ['A'])],
  ['an export of all models', () => withReleasedExportGeometry((ctx) => withInstancedMeshes(model('A').geometryResult!, range('A'), ctx))],
  ['a section', drawing],
];
for (const [reader, read] of READERS) {
  it(`${reader} refuses rather than leave the released model out when it has no stored copy`, async () => {
    releaseThenAddB();
    await assert.rejects(read(), GeometryUnavailableError);
  });
}

it('a section without the released model takes the others from memory', async () => {
  releaseThenAddB();
  useViewerStore.setState((state) => ({ models: new Map([...state.models].map(([id, m]) => [id, { ...m, visible: id !== 'A' }])) }));
  assert.equal((await drawing()).released, false);
});

it('an export that names no model hears of the released one', () => {
  const ofB = model('B').geometryResult!;
  assert.equal(geometryReleased(ofB), false, 'both in memory');
  releaseThenAddB();
  assert.equal(geometryReleased(ofB), true, 'it takes the repeated shapes of every model from the scene');
  assert.throws(() => withInstancedMeshes(ofB, null), GeometryUnavailableError);
});

it('measuring reads the shape under the pointer back first', async (t) => {
  const read: string[] = [];
  setMeasureReadbackFeedForTest(async () => { read.push('read'); return 'fed'; });
  t.after(() => setMeasureReadbackFeedForTest(null));
  const renderer = { getScene: () => scene } as unknown as Renderer;
  assert.equal(runWithReadback(renderer, 0, 0, {}, () => read.push('placed at once')), false);
  releaseThenAddB();
  assert.equal(runWithReadback(renderer, 0, 0, {}, () => read.push('placed')), true);
  await measureReadbacksIdle();
  assert.deepEqual(read, ['placed at once', 'read', 'placed']);
});

it('with a stored copy, a clash run and an export have the shapes of both models', async (t) => {
  const store = useViewerStore as unknown as StoreApi<TapState>;
  await geometryBackingCommand(store, undefined, { action: 'start', options: { database: { name: `owner-residency-${process.pid}`, locks: null } } as never });
  t.after(() => geometryBackingCommand(store, undefined, { action: 'stop' }));
  enqueueInstancedShards('A', [buildShardBytes(1)], instancedShardSupplyToken('A'));
  drainInstancedShards((shards, settle) => { for (const part of shards) settle(part, 'uploaded'); });
  const rows = await geometryBackingCommand(store, undefined, { action: 'seal' });
  assert.ok(rows.every((row) => 'complete' in row && row.complete), 'setup: both models are stored');
  releaseThenAddB();
  const catalog = await buildClashCatalog();
  assert.deepEqual([...catalog.modelIdx].map((slot) => catalog.modelIds[slot]).sort(), ['A', 'B']);
  const exported = await withReleasedExportGeometry((ctx) => withInstancedMeshes(model('A').geometryResult!, range('A'), ctx), ['A']);
  assert.deepEqual(exported.meshes.map((mesh) => [mesh.expressId, mesh.indices.length]), [[1, 3]]);

  // Measuring: the pick pass names no model for a repeated shape. A wall of B is in memory, so nothing is read for it.
  const fed: (number[] | undefined)[] = [];
  let hit = 1;
  const host: ReadbackRaycastHost = {
    pick: async () => ({ expressId: hit, worldXYZ: { x: 0, y: 0, z: 0 } }),
    getScene: () => scene,
    setReadbackRaycastMeshes: (meshes) => { fed.push(meshes?.map((mesh) => mesh.expressId)); },
  };
  const feeder = new ReadbackRaycastFeeder(host, () => activeGeometryBackingTap(), (id) => (id > 100 ? 'B' : 'A'));
  assert.equal(await feeder.prepare(0, 0), 'fed', feeder.lastError?.message);
  assert.deepEqual(fed.at(-1), [1]);
  hit = 101;
  assert.equal(await feeder.prepare(0, 0), 'resident');
  assert.equal(fed.at(-1), undefined);
});

it('real gate accepts resident clicks and hovers in a mixed scene while still fencing stale results', async () => {
  releaseThenAddB();
  const bWallId = model('B').geometryResult!.meshes[0].expressId;
  let pickCalls = 0;
  const renderer = {
    pick: async () => {
      pickCalls++;
      return { expressId: bWallId, modelIndex: indexOf('B'), worldXYZ: { x: 0, y: 0, z: 0 } };
    },
    getScene: () => scene,
    getPickGeometryRevision: () => 0,
    readbackRaycastViewKey: () => 'v1',
    setReadbackRaycastMeshes: () => {},
  } as unknown as Renderer;

  // Placement click on resident model B through the real gate must succeed on the first pick.
  let placed = false;
  let skipped = false;
  assert.equal(
    runWithReadback(renderer, 10, 10, {}, () => { placed = true; }, () => true, 'placement', () => { skipped = true; }),
    true,
  );
  await measureReadbacksIdle();
  assert.equal(placed, true, 'mixed-scene click on resident model B must place');
  assert.equal(skipped, false, 'mixed-scene click on resident model B must not discard');
  assert.equal(pickCalls, 1, 'valid resident answer must not loop through retries');

  // Hover on resident model B through the real gate must refresh preview without clearing.
  let hoverRan = false;
  let hoverCleared = false;
  hoverWithReadback(renderer, 10, 10, {}, () => { hoverRan = true; }, () => true, () => { hoverCleared = true; });
  for (let i = 0; i < 40 && !hoverRan; i++) {
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(hoverRan, true, 'mixed-scene hover on resident model B must run');
  assert.equal(hoverCleared, false, 'mixed-scene hover on resident model B must not clear');

  // Stale-result protection: invalidating the feeder right after prepare() resolves 'resident' forces a re-pick.
  const feeder = readbackFeeder(renderer);
  const origPrepare = feeder.prepare.bind(feeder);
  let clearOnce = true;
  feeder.prepare = (...args) => {
    const p = origPrepare(...args);
    if (clearOnce) {
      clearOnce = false;
      void p.then((outcome) => {
        if (outcome === 'resident') {
          useViewerStore.setState((s) => ({ geometryContentVersion: s.geometryContentVersion + 1 }));
        }
      });
    }
    return p;
  };
  try {
    pickCalls = 0;
    let retriedPlaced = false;
    let retriedSkipped = false;
    runWithReadback(renderer, 10, 10, {}, () => { retriedPlaced = true; }, () => true, 'placement', () => { retriedSkipped = true; });
    await measureReadbacksIdle();
    assert.equal(retriedPlaced, true, 'stale resident answer retries and places');
    assert.equal(retriedSkipped, false);
    assert.equal(pickCalls, 2, 'invalidated resident answer must re-pick before acting');

    clearOnce = true;
    pickCalls = 0;
    let retriedHover = false;
    hoverWithReadback(renderer, 10, 10, {}, () => { retriedHover = true; }, () => true, () => {});
    for (let i = 0; i < 40 && !retriedHover; i++) {
      await new Promise<void>((resolve) => setTimeout(resolve, 5));
    }
    assert.equal(retriedHover, true, 'stale resident hover retries and runs');
    assert.equal(pickCalls, 2, 'invalidated resident hover must re-pick before running');
  } finally {
    feeder.prepare = origPrepare;
  }
});
