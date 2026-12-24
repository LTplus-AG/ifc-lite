/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #10888: an adopted scene snapshot's shards belong to the model's shard supply
 * as it was when adoption BEGAN. A model-scoped discard while the adoption is
 * deferred (its awaits) supersedes them: a later refusal must not requeue them
 * under the newer supply, whatever the caller's optional staleness check says.
 */

import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { decodeInstancedShard } from '@ifc-lite/geometry';
import { createLoadTracer, NOOP_LOAD_TRACE } from '@ifc-lite/load-trace';
import { discardInstancedShards, hasPendingInstancedShards, instancedShardSupplyToken } from '@/store/instancedShardQueue';
import { adoptedSceneOutlivesEmptyGeometry } from '@/components/viewer/sceneSnapshotOwnership';
import { BufferWriter } from '@ifc-lite/cache';
import { writeInstancedShards } from '../../../../packages/cache/src/sections/instanced-shards.js';
import { encodeSceneSnapshot, type SceneSnapshot } from '@ifc-lite/renderer';
import { sceneSnapshotKey } from '@/components/viewer/sceneSnapshotOwnership';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { loseInstancedPart } from '@/test/instanced-shard-fixture';
import { setGlobalRendererRef } from './useBCF';
import { appearanceInstanceScene } from '@/test/appearance-instance-scene.js';
import { TypeHiddenIndex } from '@/components/viewer/type-hidden-index';
import { acknowledgeSnapshotTypeIndex, snapshotTypeIndex, subscribeSnapshotTypeIndex } from '@/components/viewer/snapshot-type-index';
import { abandonAdoptedSceneSnapshot, attestAdoptedShards, adoptCachedSceneSnapshot, commitOpfsSceneSnapshot, publishAdoptedSceneMeshes, type AdoptedSceneSnapshot } from './sceneSnapshotLoad';

afterEach(() => { for (const toast of getToasts()) dismiss(toast.id); });

it('#10888 a discard during a deferred adoption: its shards are never stamped with the newer supply; nothing is registered', async () => {
  const modelId = 'snap-supply';
  const supply = instancedShardSupplyToken(modelId); // adoption begins
  const adopted = { adoption: {}, shards: [new ArrayBuffer(8)], supply, fit: null, typeToken: {}, firstVisible: Promise.resolve() } as unknown as AdoptedSceneSnapshot;
  discardInstancedShards(modelId); // the model is removed and re-added while the adoption awaits
  const open = { chunks: [], readChunk: async () => [], coordinateInfo: undefined } as never;
  const published = await publishAdoptedSceneMeshes(adopted, open, modelId, {} as never, undefined, undefined, NOOP_LOAD_TRACE, () => {});
  assert.equal(published, null, 'superseded: the caller abandons the adoption');
  let hydrated = 0;
  adoptedSceneOutlivesEmptyGeometry({ isSceneSnapshotHydrating: () => true, hydrateSceneSnapshot: () => { hydrated++; return false; }, removeInstancedTemplatesForModel: () => {} } as never);
  assert.equal(hydrated, 0, 'no pending adoption was registered to settle');
  assert.equal(hasPendingInstancedShards(modelId), false, 'and nothing requeued its shards under the newer supply');
});

it('#10888 a discard and re-add during the adopted chunk decode: the old read registers no adoption and appends no meshes', async () => {
  const modelId = 'snap-decode';
  const supply = instancedShardSupplyToken(modelId);
  const adopted = { adoption: {}, shards: [], supply, fit: null, typeToken: {}, firstVisible: Promise.resolve() } as unknown as AdoptedSceneSnapshot;
  let resume!: () => void;
  const gate = new Promise<void>((done) => { resume = done; });
  const old = { expressId: 1, positions: new Float32Array(9), normals: new Float32Array(9), indices: Uint32Array.from([0, 1, 2]), color: [1, 1, 1, 1] };
  const open = { chunks: [0], readChunk: async () => { await gate; return [old]; }, coordinateInfo: undefined } as never;
  const appended: unknown[] = [];
  const publishing = publishAdoptedSceneMeshes(adopted, open, modelId, {} as never, undefined, undefined, NOOP_LOAD_TRACE,
    (_id, meshes) => { appended.push(...meshes); });
  await new Promise((done) => setTimeout(done, 0)); // the chunk decode is awaiting
  discardInstancedShards(modelId); // removed; a replacement load of the same id begins
  resume(); // the OLD read resolves
  assert.equal(await publishing, null, 'superseded without any isStale callback');
  assert.deepEqual(appended, [], 'no old mesh enters the replacement model');
  let hydrated = 0;
  adoptedSceneOutlivesEmptyGeometry({ isSceneSnapshotHydrating: () => true, hydrateSceneSnapshot: () => { hydrated++; return true; }, removeInstancedTemplatesForModel: () => {} } as never);
  assert.equal(hydrated, 0, 'and no old adoption is registered for it');
});

it('#10888 a FULL clear during the adopted chunk decode keeps the hit live: its meshes publish, its shards are refused (#9628)', async () => {
  const modelId = 'snap-fullclear';
  const supply = instancedShardSupplyToken(modelId);
  const adopted = { adoption: {}, shards: [new ArrayBuffer(8)], supply, fit: null, typeToken: {}, firstVisible: Promise.resolve() } as unknown as AdoptedSceneSnapshot;
  let resume!: () => void;
  const gate = new Promise<void>((done) => { resume = done; });
  const mesh = { expressId: 1, positions: new Float32Array(9), normals: new Float32Array(9), indices: Uint32Array.from([0, 1, 2]), color: [1, 1, 1, 1] };
  const open = { chunks: [0], readChunk: async () => { await gate; return [mesh]; }, coordinateInfo: undefined } as never;
  const appended: unknown[] = [];
  const publishing = publishAdoptedSceneMeshes(adopted, open, modelId, {} as never, undefined, undefined, NOOP_LOAD_TRACE,
    (_id, meshes) => { appended.push(...meshes); });
  await new Promise((done) => setTimeout(done, 0)); // the chunk decode is awaiting
  discardInstancedShards(); // a full clear (a federation rebuild): the model itself was not removed
  resume();
  assert.notEqual(await publishing, null, 'the live hit publishes: never left without its geometry');
  assert.equal(appended.length, 1);
  assert.equal(hasPendingInstancedShards(modelId), false, 'its shards belong to the cleared scene: never queued');
  abandonAdoptedSceneSnapshot(adopted);
});

it('#14581 a part lost during the adopted chunk decode keeps the hit: its meshes publish', async () => {
  const modelId = 'snap-lost-part';
  const supply = instancedShardSupplyToken(modelId);
  const adopted = { adoption: {}, shards: [], supply, fit: null, typeToken: {}, firstVisible: Promise.resolve() } as unknown as AdoptedSceneSnapshot;
  const open = { chunks: [0], readChunk: async () => { loseInstancedPart(modelId); return [{ expressId: 1 }]; }, coordinateInfo: undefined } as never;
  let appended = 0;
  const published = await publishAdoptedSceneMeshes(adopted, open, modelId, {} as never, undefined, undefined, NOOP_LOAD_TRACE, (_id, meshes) => { appended += meshes.length; });
  assert.notEqual(published, null);
  assert.equal(appended, 1);
  abandonAdoptedSceneSnapshot(adopted);
});

it('#14581 tells the user when a stored scene is shown without a part whose upload failed, but not after the model was removed', () => {
  const store = { getState: () => ({ models: new Map([['snap-told', {}]]) }), subscribe: () => () => {} };
  const token = instancedShardSupplyToken('snap-told');
  attestAdoptedShards('snap-told', { shards: [shardBytes(77)], shardsUploaded: false }, token, store);
  assert.deepEqual(getToasts().map((toast) => toast.message), ['Part of “snap-told” could not be read and is missing from the 3D view. Try opening the file again.']);
  for (const toast of getToasts()) dismiss(toast.id);
  discardInstancedShards('snap-told');
  attestAdoptedShards('snap-told', { shards: [shardBytes(77)], shardsUploaded: false }, token, store);
  assert.equal(getToasts().length, 0);
});

/** IFNS v1: one template triangle, one occurrence of `entityId`. */
function shardBytes(entityId: number, at = [3, 4, 5]): ArrayBuffer {
  const positions = [0, 0, 0, 1, 0, 0, 0, 1, 0], normals = [0, 0, 1, 0, 0, 1, 0, 0, 1], indices = [0, 1, 2];
  const dataOffset = 32 + 48 + 88;
  const buffer = new ArrayBuffer(dataOffset + (positions.length + normals.length + indices.length) * 4);
  const view = new DataView(buffer);
  [0x4946_4e53, 1, 1, 1, positions.length, normals.length, indices.length, 0].forEach((w, i) => view.setUint32(i * 4, w, true));
  [0, 9, 0, 9, 0, 3].forEach((w, i) => view.setUint32(32 + i * 4, w, true));
  view.setUint32(84, entityId, true);
  [0.5, 0.5, 0.5, 1].forEach((c, i) => view.setFloat32(88 + i * 4, c, true));
  [1, 0, 0, at[0], 0, 1, 0, at[1], 0, 0, 1, at[2], 0, 0, 0, 1].forEach((m, i) => view.setFloat32(104 + i * 4, m, true));
  let cursor = dataOffset;
  for (const v of positions) { view.setFloat32(cursor, v, true); cursor += 4; }
  for (const v of normals) { view.setFloat32(cursor, v, true); cursor += 4; }
  for (const v of indices) { view.setUint32(cursor, v, true); cursor += 4; }
  return buffer;
}

for (const during of ['nothing', 'discard', 'lost part'] as const) {
  const discard = during === 'discard';
  it(`${during === 'lost part' ? '#14581' : '#10888'} a deferred adoption with ${during} while it reads uploads ${discard ? 'NO shard (isStale absent)' : 'its shards'}`, async () => {
    const modelId = `snap-direct-${during}`;
    const writer = new BufferWriter();
    writeInstancedShards(writer, [shardBytes(77)]);
    const entry = new Blob([writer.build()]);
    const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
    const snapshot = await encodeSceneSnapshot({ policy: 'p', pieceCount: 0, paged: new Uint32Array(0), nextSplitId: 0, sharedFrameOrigins: [], activeBuckets: [], batches: [],
      // A snapshot stores its type index (#10867); without one it is never adopted.
      hostData: { fitBounds: bounds, sceneBounds: bounds, shards: { offset: 0, size: entry.size }, typeIndex: TypeHiddenIndex.metadataOf([]) } }).arrayBuffer();
    let resume!: () => void;
    const gate = new Promise<void>((done) => { resume = done; });
    let uploaded = 0;
    const scene = { sceneSnapshotPolicy: () => 'p', adoptSceneSnapshot: () => ({}), addInstancedShard: () => { uploaded++; } };
    const renderer = { getGPUDevice: () => ({}), getPipeline: () => ({}), getScene: () => scene, getCamera: () => ({ reset() {}, fitBoundsAdaptive() {}, setSceneBounds() {}, setOrbitAnchorBounds() {} }),
      getCanvas: () => ({ clientWidth: 800, clientHeight: 600 }), clearCaches() {}, requestRender() {} };
    setGlobalRendererRef({ current: renderer as never });
    Object.assign(globalThis.navigator ?? Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true }).navigator, { gpu: {} });
    const cacheResult = { sceneSnapshot: { arrayBuffer: async () => { await gate; return snapshot; } },
      sceneSnapshotKey: sceneSnapshotKey('p'), buffer: entry };
    // The viewport's part (#10867): it commits the hidden ids of the installed type index, so adoption proceeds.
    const stopViewport = subscribeSnapshotTypeIndex(() => acknowledgeSnapshotTypeIndex(snapshotTypeIndex()));
    const adopting = adoptCachedSceneSnapshot(cacheResult as never, modelId, undefined, NOOP_LOAD_TRACE).finally(stopViewport);
    await new Promise((done) => setTimeout(done, 0)); // the adoption is reading its snapshot
    if (discard) discardInstancedShards(modelId); // the model is removed while it reads
    if (during === 'lost part') loseInstancedPart(modelId);
    resume();
    const adopted = await adopting;
    if (discard) {
      assert.equal(adopted, null, 'the superseded snapshot is not adopted');
      assert.equal(uploaded, 0, 'no shard of the old supply reaches the GPU');
    } else {
      assert.ok(adopted);
      assert.equal(uploaded, 1, 'the current supply uploads directly, as before');
    }
  });
}


const FAR = [-2_600_000, -1_200_000, -400];
for (const [what, shards, refusal] of [
  ['holds a part it cannot read', () => [shardBytes(77), new ArrayBuffer(12)], /too small for header/],
  ['was meshed against a distant model\'s offset (#14592)', () => [shardBytes(77, FAR)], /distant model's offset/],
] as const) it(`refuses a stored scene that ${what}, with nothing drawn, so the file is read again`, async () => {
  const modelId = 'snap-refused';
  const writer = new BufferWriter();
  writeInstancedShards(writer, shards());
  const entry = new Blob([writer.build()]);
  const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
  const snapshot = await encodeSceneSnapshot({ policy: 'p', pieceCount: 0, paged: new Uint32Array(0), nextSplitId: 0, sharedFrameOrigins: [], activeBuckets: [], batches: [],
    hostData: { fitBounds: bounds, sceneBounds: bounds, shards: { offset: 0, size: entry.size }, typeIndex: TypeHiddenIndex.metadataOf([]) } }).arrayBuffer();
  let drawn = 0;
  const scene = { sceneSnapshotPolicy: () => 'p', adoptSceneSnapshot: () => { drawn++; return {}; }, addInstancedShard: () => { drawn++; } };
  const renderer = { getGPUDevice: () => ({}), getPipeline: () => ({}), getScene: () => scene, getCamera: () => ({ reset() {}, fitBoundsAdaptive() {}, setSceneBounds() {}, setOrbitAnchorBounds() {} }),
    getCanvas: () => ({ clientWidth: 800, clientHeight: 600 }), clearCaches() {}, requestRender() {} };
  setGlobalRendererRef({ current: renderer as never });
  Object.assign(globalThis.navigator ?? Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true }).navigator, { gpu: {} });
  const stopViewport = subscribeSnapshotTypeIndex(() => acknowledgeSnapshotTypeIndex(snapshotTypeIndex()));
  const adopting = adoptCachedSceneSnapshot({ sceneSnapshot: { arrayBuffer: async () => snapshot }, sceneSnapshotKey: sceneSnapshotKey('p'), buffer: entry } as never,
    modelId, undefined, NOOP_LOAD_TRACE).finally(stopViewport);
  await assert.rejects(adopting, refusal);
  assert.equal(drawn, 0);
});

for (const failUpload of [false, true]) {
  it(`#12980 rolls back an OPFS scene when ${failUpload ? 'a later shard fails to upload' : 'the renderer refuses the direct commit'}`, t => {
    const { scene, device, pipeline } = appearanceInstanceScene([]);
    const commit = scene.commitDirectSnapshot.bind(scene);
    let stagedAtCommit: { batches: number; instances: number } | undefined;
    t.mock.method(scene, 'commitDirectSnapshot', (adoption: object, modelIndex?: number) => {
      stagedAtCommit = { batches: scene.getBatchedMeshes().length, instances: scene.getInstancedEntityCount() };
      return commit(adoption, modelIndex); // this fixture has no GPU picking pipelines
    });
    const policy = scene.sceneSnapshotPolicy();
    const snapshot: SceneSnapshot = {
      policy, pieceCount: 1, paged: new Uint32Array(), nextSplitId: 0, sharedFrameOrigins: [], activeBuckets: [],
      batches: [{
        key: 'flat', color: [1, 1, 1, 1], modelIndex: 0, vertexBytes: 84, expressIds: Uint32Array.of(7),
        ordinals: Uint32Array.of(0), pieceIndexCounts: Uint32Array.of(3), vertexData: new Uint8Array(84),
        indices: Uint32Array.of(0, 1, 2),
      }],
    };
    const decodedShards = [decodeInstancedShard(shardBytes(42))];
    if (failUpload) {
      decodedShards.push(decodeInstancedShard(shardBytes(43)));
      const addShard = scene.addInstancedShard.bind(scene);
      t.mock.method(scene, 'addInstancedShard', (...args: Parameters<typeof addShard>) => {
        if (args[1].instances[0]?.entityId === 43) throw new Error('Fixture lost the GPU during the second shard upload');
        return addShard(...args);
      });
    }
    const renderer = { getScene: () => scene, clearCaches() {}, requestRender() {} };

    const result = commitOpfsSceneSnapshot(renderer, device, pipeline, { snapshot, decodedShards },
      'opfs-refused-' + Number(failUpload), NOOP_LOAD_TRACE);

    assert.equal(result, null, 'a normal load can take over');
    assert.deepEqual(stagedAtCommit, failUpload ? undefined : { batches: 1, instances: 1 },
      'the pick plan sees every staged draw, or commit is skipped if a shard failed');
    assert.equal(scene.hasDirectSnapshot(), false);
    assert.equal(scene.isSceneSnapshotHydrating(), false);
    assert.deepEqual(scene.getBatchedMeshes(), []);
    assert.deepEqual(scene.getInstancedModelIndices(), []);
  });
}

for (const failUpload of [false, true]) {
  it(`traces the OPFS shard upload and the direct commit as their own spans${failUpload ? ', with no commit span after a failed upload' : ''}`, t => {
    const { scene, device, pipeline } = appearanceInstanceScene([]);
    const snapshot: SceneSnapshot = {
      policy: scene.sceneSnapshotPolicy(), pieceCount: 1, paged: new Uint32Array(), nextSplitId: 0, sharedFrameOrigins: [], activeBuckets: [],
      batches: [{
        key: 'flat', color: [1, 1, 1, 1], modelIndex: 0, vertexBytes: 84, expressIds: Uint32Array.of(7),
        ordinals: Uint32Array.of(0), pieceIndexCounts: Uint32Array.of(3), vertexData: new Uint8Array(84),
        indices: Uint32Array.of(0, 1, 2),
      }],
    };
    const decodedShards = [decodeInstancedShard(shardBytes(52))];
    if (failUpload) {
      decodedShards.push(decodeInstancedShard(shardBytes(53)));
      const addShard = scene.addInstancedShard.bind(scene);
      t.mock.method(scene, 'addInstancedShard', (...args: Parameters<typeof addShard>) => {
        if (args[1].instances[0]?.entityId === 53) throw new Error('Fixture lost the GPU during the second shard upload');
        return addShard(...args);
      });
    }
    let commits = 0;
    const commit = scene.commitDirectSnapshot.bind(scene);
    t.mock.method(scene, 'commitDirectSnapshot', (adoption: object, modelIndex?: number) => { commits++; return commit(adoption, modelIndex); });
    let tick = 0;
    const trace = createLoadTracer({ enabled: true, sink: null, counters: null, now: () => ++tick }).startLoad('opfs-spans');
    const renderer = { getScene: () => scene, clearCaches() {}, requestRender() {} };

    const result = commitOpfsSceneSnapshot(renderer, device, pipeline, { snapshot, decodedShards }, 'opfs-spans-' + Number(failUpload), trace);

    assert.equal(result, null, 'this fixture has no GPU picking pipelines, so the commit still refuses and rolls back');
    assert.equal(scene.hasDirectSnapshot(), false);
    assert.deepEqual(scene.getBatchedMeshes(), []);
    assert.equal(commits, failUpload ? 0 : 1, 'the spans do not change whether the commit runs');
    const spans = trace.snapshot()!.spans.filter(s => s.name.startsWith('scene.'));
    assert.deepEqual(spans.map(s => s.name), failUpload
      ? ['scene.snapshotAdopt', 'scene.shardUpload']
      : ['scene.snapshotAdopt', 'scene.shardUpload', 'scene.commitDirect']);
    assert.ok(spans.every(s => s.end !== null), 'every span closed, including an upload that reported a failed shard');
    for (let i = 1; i < spans.length; i++) assert.ok(spans[i]!.start >= spans[i - 1]!.end!, `${spans[i]!.name} follows ${spans[i - 1]!.name}`);
    assert.equal(spans[1]!.attrs?.shards, decodedShards.length);
  });
}

it('#12980 announces the opaque occurrences still to upload, so the scene can engage its instance pool before the first shard', () => {
  const { scene, device, pipeline } = appearanceInstanceScene([]);
  const snapshot: SceneSnapshot = { policy: scene.sceneSnapshotPolicy(), pieceCount: 0, paged: new Uint32Array(), nextSplitId: 0, sharedFrameOrigins: [], activeBuckets: [], batches: [] };
  const decodedShards = [61, 62, 63].map((id) => decodeInstancedShard(shardBytes(id)));
  decodedShards[1]!.instances[0]!.color[3] = 0.5; // transparent: drawn flat, never pooled
  const upcoming: unknown[] = [];
  const adopted = Object.assign(Object.create(scene) as typeof scene, {
    adoptSceneSnapshot: () => ({}), abandonSceneSnapshot() {}, commitDirectSnapshot: () => true, removeInstancedTemplatesForModel() {},
    addInstancedShard: (...args: unknown[]) => { upcoming.push(args[3]); },
  });
  const renderer = { getScene: () => adopted, clearCaches() {}, requestRender() {} };
  assert.ok(commitOpfsSceneSnapshot(renderer, device, pipeline, { snapshot, decodedShards }, 'opfs-upcoming', NOOP_LOAD_TRACE));
  assert.deepEqual(upcoming, [1, 1, 0]);
});
