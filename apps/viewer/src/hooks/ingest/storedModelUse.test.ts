/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, it } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { FolderOpfs } from '@/test/folder-opfs.js';
import { useViewerStore } from '@/store';
import type { FederatedModel } from '@/store/types.js';
import { heldLocks } from '@/lib/storage/in-use-lock.js';
import { NOOP_LOAD_TRACE } from '@ifc-lite/load-trace';
import { storedModelLock } from '@/services/stored-model-lock.js';
import { finalizeStreamedModel, type StreamedFinalizeContext } from './streamedModelFinalize.js';
import type { GeometryStreamOutcome } from './geometryStreamLoop.js';
import { holdStoredModel } from './storedModelUse.js';

const KEY = 'ifc-1001-ab1-v1-m0';
let opfs: FolderOpfs;
const isHeld = async () => {
  await setImmediate();
  return (await heldLocks(opfs.env({}).locks)).has(storedModelLock(KEY));
};
const open = (id: string) => useViewerStore.setState(({ models }) => ({ models: new Map(models).set(id, { id } as FederatedModel) }));
const close = (id: string) => useViewerStore.setState(({ models }) => ({ models: new Map([...models].filter(([other]) => other !== id)) }));

beforeEach(() => {
  opfs = new FolderOpfs();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: opfs.env({}).locks });
});
afterEach(() => { useViewerStore.setState({ models: new Map() }); Reflect.deleteProperty(navigator, 'locks'); });

it('#14851 the lock is held from the load until the model is closed', async () => {
  const loading = new AbortController();
  assert.equal(await holdStoredModel(KEY, 'house', loading.signal), true);
  assert.equal(await isHeld(), true, 'while loading');
  open('house');
  loading.abort();
  assert.equal(await isHeld(), true, 'while open');
  open('garage');
  assert.equal(await isHeld(), true);
  close('house');
  assert.equal(await isHeld(), false, 'closed');
});

it('#14851 a load that ends without a model gives the lock back, and so does the last of two models of one file', async () => {
  const loading = new AbortController();
  await holdStoredModel(KEY, 'house', loading.signal);
  loading.abort();
  assert.equal(await isHeld(), false);

  open('house'); open('house again');
  await holdStoredModel(KEY, 'house');
  await holdStoredModel(KEY, 'house again');
  close('house');
  assert.equal(await isHeld(), true);
  close('house again');
  assert.equal(await isHeld(), false);
});

it('#14851 while another tab clears the copy, a load does not read it', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  void opfs.env({}).locks.request(storedModelLock(KEY), () => new Promise(() => {}));
  const answer = holdStoredModel(KEY, 'house', new AbortController().signal);
  await setImmediate();
  t.mock.timers.tick(5_000);
  assert.equal(await answer, false);
});

it('#14851 without Web Locks a load goes on, as nothing is ever cleared', async () => {
  Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });
  assert.equal(await holdStoredModel(KEY, 'house'), true);
});

for (const kind of ['primary', 'federated'] as const) it(`#14851 a ${kind} load without the lock stores no copy, as another tab could clear it under the open model`, async () => {
  const box = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
  const mesh = { expressId: 1, positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array(3), color: [1, 1, 1, 1] };
  const written: string[] = [];
  const finalize = async (held: boolean) => {
    written.length = 0;
    const wrote = (store: string) => async () => { written.push(store); return store === 'opfs' ? 'written' : null; };
    await finalizeStreamedModel({
      file: new File(['x'], 'house.ifc'), modelId: 'house', target: { kind }, trace: NOOP_LOAD_TRACE, isStale: () => false, isCurrent: () => true,
      describeSession: () => '', session: () => 1, dataStorePromise: Promise.resolve({ entityCount: 1, entityIndex: { byId: new Map() } }),
      scanOutcome: { droppedRecords: () => false }, facts: {}, live: { shardGeneration: 0 }, cachePlan: { tier: 'mesh-only', shouldCache: true },
      copyHeld: Promise.resolve(held), cacheKeyFor: () => KEY, saveToCache: wrote('cache'), sourceBuffer: () => new ArrayBuffer(1),
      placementIdentity: async () => undefined, opfsWriteEligible: true, opfsCapturedScene: () => ({}), coldCaptureMod: { writeOpfsCapturedScene: wrote('opfs') },
      coldSceneCapture: null, noteCacheTier() {}, finalize: async () => {}, compactSourceAfterLoad() {}, updateModel() {},
      showLoadError: (message: string) => assert.fail(message), activity: {},
    } as unknown as StreamedFinalizeContext, { state: {
      allMeshes: [mesh], allInstancedShards: [], allGpuParametricBlobs: [], allInstancedGeometryHashes: new Map(), allInstancedGeometryAabbs: new Map(),
      allInstancedGeometryVolumes: new Map(), cumulativeColorUpdates: new Map(), compactRecords: { produced: () => false }, hasTexturedMeshes: false,
      finalCoordinateInfo: { originShift: box.min, originalBounds: box, shiftedBounds: box, hasLargeCoordinates: false }, totalInstancedShardCount: 0,
    } } as unknown as GeometryStreamOutcome);
    for (let turn = 0; turn < 40 && !written.length; turn++) await new Promise(resolve => setTimeout(resolve, 50)); // the federated write is not awaited
  };
  await finalize(true);
  assert.deepEqual(written, [kind === 'primary' ? 'opfs' : 'cache']);
  await finalize(false);
  assert.deepEqual(written, []);
});
