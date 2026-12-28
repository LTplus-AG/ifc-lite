/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14902: two models of repeated (GPU-instanced) shapes only. A is released from memory, and an export reads it back from
 * the stored copy. If B is released while that goes on, or right after, B's shapes in the scene are empty by then. The
 * export must have B all the same, or name it.
 */

import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, it, type TestContext } from 'node:test';
import type { StoreApi } from 'zustand';
import type { DecodedInstancedShard } from '@ifc-lite/geometry';
import type { Renderer } from '@ifc-lite/renderer';
import { Scene } from '../../../../../packages/renderer/src/scene.js';
import { setGlobalRendererRef } from '@/hooks/useBCF';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { useViewerStore } from '@/store';
import { drainInstancedShards, enqueueInstancedShards, instancedShardSupplyToken } from '@/store/instancedShardQueue';
import { seedCoincidentWalls } from '@/test/clash-run-fixture';
import { buildShardBytes } from '@/test/instanced-shard-fixture';
import { withInstancedMeshes, withReleasedExportGeometry, type ReleasedExportContext } from '@/utils/instancedExport';
import { geometryBackingCommand } from './backing-debug-hook';
import { geometryOwnerNeedsReadback } from './geometry-owner-residency';
import { GeometryUnavailableError } from './geometry-readback';
import type { TapState } from './store-backing-tap';

Object.assign(globalThis, {
  GPUBufferUsage: { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512 },
});
const device = {
  limits: { maxBufferSize: 1 << 28, maxStorageBufferBindingSize: 1 << 28 },
  createBuffer: ({ size }: GPUBufferDescriptor) => ({ size, getMappedRange: () => new ArrayBuffer(size), unmap() {}, destroy() {} }),
  createBindGroup: () => ({}), queue: { submit() {}, writeBuffer() {} },
} as unknown as GPUDevice;

/** One wall as a repeated triangle. */
const shard = (entityId: number) => ({
  templates: [{ expressId: 0, color: [1, 1, 1, 1], origin: [0, 0, 0], positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]) }],
  instances: [{ templateIndex: 0, entityId, color: [1, 1, 1, 1], transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) }],
  carriesItemIds: false,
}) as unknown as DecodedInstancedShard;

const store = useViewerStore as unknown as StoreApi<TapState>;
let scene: Scene;
let run = 0;
let A = '', B = '';
const model = (id: string) => useViewerStore.getState().models.get(id)!;
const indexOf = (id: string) => modelIndices(useViewerStore.getState().models).get(id)!;
const needsReadback = (id: string) => geometryOwnerNeedsReadback(model(id).geometryResult!.meshes, scene, indexOf(id));

/** Wall 1 of A and wall 101 of B are repeated shapes, and both are stored. A is released, B is still in memory. */
beforeEach(async () => {
  await seedCoincidentWalls(2);
  run += 1; // the stored copy remembers which ids it has seen
  [A, B] = [`A${run}`, `B${run}`];
  const seeded = [...useViewerStore.getState().models.values()];
  const [wall] = seeded[1].geometryResult!.meshes;
  useViewerStore.setState({ activeModelId: A, models: new Map(seeded.map((m, i) => [[A, B][i], {
    ...m, id: [A, B][i], geometryResult: { ...m.geometryResult!, meshes: [], totalTriangles: 0, totalVertices: 0 } }])) });
  await geometryBackingCommand(store, undefined, { action: 'start', options: { database: { name: `released-while-${process.pid}-${run}`, locks: null } } as never });
  for (const id of [A, B]) enqueueInstancedShards(id, [buildShardBytes(1)], instancedShardSupplyToken(id));
  drainInstancedShards((shards, settle) => { for (const part of shards) settle(part, 'uploaded'); });
  const rows = await geometryBackingCommand(store, undefined, { action: 'seal' });
  assert.ok(rows.every((row) => 'complete' in row && row.complete), 'setup: both models are stored');
  scene = new Scene();
  setGlobalRendererRef({ current: { getScene: () => scene } as unknown as Renderer });
  scene.addInstancedShard(device, shard(1), indexOf(A));
  scene.releaseGeometryData();
  scene.clearFlatGeometry();
  scene.addMeshData(wall); // shapes that join after a release: the scene as a whole is in memory again
  scene.addInstancedShard(device, shard(101), indexOf(B));
  assert.deepEqual([needsReadback(A), needsReadback(B)], [true, false], 'setup: only A has to be read back');
});
afterEach(async () => {
  await geometryBackingCommand(store, undefined, { action: 'stop' });
  setGlobalRendererRef({ current: null });
  useViewerStore.setState({ models: new Map() });
});

/** Release B as soon as the first shape of A has been read back. */
function releaseBWhileAIsRead(t: TestContext): void {
  const place = scene.placeAppearanceSource.bind(scene);
  let placed = 0;
  t.mock.method(scene, 'placeAppearanceSource', (mesh: Parameters<typeof place>[0]) => {
    if (!placed++) scene.releaseGeometryData();
    return place(mesh);
  });
}

const range = (id: string) => ({ modelId: id, idOffset: model(id).idOffset, maxExpressId: model(id).maxExpressId, rendererModelIndex: indexOf(id) });
const EXPORTS: [string, (context: ReleasedExportContext) => number[]][] = [
  ['of all models at once', (context) => withInstancedMeshes(model(A).geometryResult!, null, context).meshes.map((mesh) => mesh.expressId)],
  ['model by model', (context) => [A, B].flatMap((id) => withInstancedMeshes(model(id).geometryResult!, range(id), context).meshes.map((mesh) => mesh.expressId))],
];
for (const [what, walls] of EXPORTS) {
  it(`an export ${what} has the model that is released while another one is read back`, async (t) => {
    releaseBWhileAIsRead(t);
    assert.deepEqual(await withReleasedExportGeometry(walls), [1, 101]);
    assert.equal(needsReadback(B), true, 'setup: B was released');
  });

  it(`an export ${what} names the model that is released once the others are read back`, async () => {
    await withReleasedExportGeometry((context) => {
      assert.deepEqual(walls(context), [1, 101], 'B is taken from memory');
      scene.releaseGeometryData();
      assert.throws(() => walls(context), (error: unknown) => error instanceof GeometryUnavailableError && error.modelId === B);
    });
  });
}

it('an export of A alone does not mind that B is released', async (t) => {
  releaseBWhileAIsRead(t);
  assert.deepEqual(await withReleasedExportGeometry((context) => withInstancedMeshes(model(A).geometryResult!, range(A), context).meshes.map((mesh) => mesh.expressId), [A]), [1]);
  assert.equal(needsReadback(B), true, 'setup: B was released');
});
