/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, it } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { encodeInstancedShard } from '@ifc-lite/geometry';
import { FolderOpfs } from '@/test/folder-opfs.js';
import { deferred } from '@/test/race.js';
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

type Kind = 'primary' | 'federated';
/** Ends a load of one flat mesh and `parts`, and says where its copy went. */
async function finishLoad(kind: Kind, copyHeld: () => Promise<boolean>, parts: ArrayBuffer[] = []): Promise<string[]> {
  const box = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
  const mesh = { expressId: 1, positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array(3), color: [1, 1, 1, 1] };
  const written: string[] = [], ended = deferred();
  const wrote = (store: string) => async () => { written.push(store); return store === 'opfs' ? 'written' : null; };
  await finalizeStreamedModel({
    file: new File(['x'], 'house.ifc'), modelId: 'house', target: { kind }, trace: NOOP_LOAD_TRACE, isStale: () => false, isCurrent: () => true,
    describeSession: () => '', session: () => 1, dataStorePromise: Promise.resolve({ entityCount: 1, entityIndex: { byId: new Map() } }),
    scanOutcome: { droppedRecords: () => false, refusedRecords: () => false }, facts: {}, live: { shardGeneration: 0 }, cachePlan: { tier: 'mesh-only', shouldCache: true },
    sharedRtcOffset: { x: 1, y: 1, z: 1 }, get copyHeld() { return copyHeld(); }, cacheKeyFor: () => KEY, saveToCache: wrote('cache'), sourceBuffer: () => new ArrayBuffer(1),
    placementIdentity: async () => undefined, opfsWriteEligible: true, opfsCapturedScene: () => ({}), coldCaptureMod: { writeOpfsCapturedScene: wrote('opfs') },
    coldSceneCapture: null, noteCacheTier() {}, finalize: async () => {}, compactSourceAfterLoad: ended.resolve, updateModel() {},
    showLoadError: (message: string) => assert.fail(message), activity: {},
  } as unknown as StreamedFinalizeContext, { state: {
    allMeshes: [mesh], allInstancedShards: parts, allGpuParametricBlobs: [], allInstancedGeometryHashes: new Map(), allInstancedGeometryAabbs: new Map(),
    allInstancedGeometryVolumes: new Map(), cumulativeColorUpdates: new Map(), compactRecords: { produced: () => false }, hasTexturedMeshes: false,
    finalCoordinateInfo: { originShift: box.min, originalBounds: box, shiftedBounds: box, hasLargeCoordinates: false }, totalInstancedShardCount: 0,
  } } as unknown as GeometryStreamOutcome);
  await ended.promise; // the write of an added model is not awaited
  return written;
}
const PLACES = { primary: 'opfs', federated: 'cache' };

for (const kind of ['primary', 'federated'] as const) it(`#14851 a ${kind} load without the lock stores no copy, as another tab could clear it under the open model`, async () => {
  assert.deepEqual(await finishLoad(kind, async () => true), [PLACES[kind]]);
  assert.deepEqual(await finishLoad(kind, async () => false), []);
});

/** A repeated part, `metres` from the offset of the scene. */
const part = (metres: number): ArrayBuffer => encodeInstancedShard(
  [{ positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0), normals: Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1), indices: Uint32Array.of(0, 1, 2), origin: [0, 0, 0] }],
  [{ templateIndex: 0, entityId: 2, color: [1, 1, 1, 1], transform: [1, 0, 0, metres, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }]);

for (const [kind, what, changed, stored] of [
  ['federated', 'stays as it was', part(5), true], ['federated', 'ends up too far away', part(2_600_000), false], ['federated', 'can no longer be read', new ArrayBuffer(3), false],
  ['primary', 'stays as it was', part(5), true], ['primary', 'can no longer be read', new ArrayBuffer(3), false],
] as const) it(`#14851 a ${kind} model of which a part ${what} while it waits for the lock is ${stored ? '' : 'not '}stored`, async () => {
  const parts = [part(5)], asked = deferred(), held = deferred();
  const written = finishLoad(kind, () => { asked.resolve(); return held.promise.then(() => true); }, parts);
  await asked.promise;
  parts[0] = changed;
  held.resolve();
  assert.deepEqual(await written, stored ? [PLACES[kind]] : []);
});
