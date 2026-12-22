/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12980: into an empty viewer, a stored scene its writer cleared of World View
 * draws while the metadata is still being read. What the metadata then says can
 * still withdraw it, and nothing is published before it has been checked.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { it, type TestContext } from 'node:test';
import { computeSourceFingerprintFromBlob } from '@ifc-lite/cache';
import { NOOP_LOAD_TRACE } from '@ifc-lite/load-trace';
import { IfcParser } from '@ifc-lite/parser';
import { encodeSceneSnapshot, type Renderer } from '@ifc-lite/renderer';
import { hasActiveDirectSnapshotOwner, clearDirectSnapshotOwner } from '../components/viewer/sceneSnapshotOwnership.js';
import { acknowledgeSnapshotTypeIndex, snapshotTypeIndex, subscribeSnapshotTypeIndex } from '../components/viewer/snapshot-type-index.js';
import { TypeHiddenIndex } from '../components/viewer/type-hidden-index.js';
import { computeHeadHash, OPFS_SNAPSHOT_FORMAT_VERSION, type OpfsManifestEntry } from '../services/opfs-cache/opfs-format.js';
import { encodeOpfsGpuSnapshot } from '../services/opfs-cache/opfs-gpu-codec.js';
import type { OpfsWorkerRequest, OpfsWorkerResponse } from '../services/opfs-cache/opfs-io.worker.js';
import { encodeOpfsMeta } from '../services/opfs-cache/opfs-meta-codec.js';
import { encodeOpfsSource } from '../services/opfs-cache/opfs-source-codec.js';
import { useViewerStore } from '../store/index.js';
import { buildShardBytes } from '../test/instanced-shard-fixture.js';
import { resolveLoadTessellationTier } from '../store/constants.js';
import { buildGeometryCacheKey, buildOpfsOptionsKey } from './geometryCacheKey.js';
import { tryOpfsFastReopen } from './opfsReopen.js';
import type { OpfsFastReopenHookParams } from './opfsReopenBridge.js';
import { setGlobalRendererRef } from './useBCF.js';

const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
const policy = '6|28|f|lod500|32~all-meshes';

/** The manifest and files the fake I/O worker serves; `meta.bin` and `source.bin` wait for `metadata`. */
const disk = {
  entries: {} as Record<string, OpfsManifestEntry>,
  files: new Map<string, ArrayBuffer>(),
  metadata: Promise.resolve(),
  purged: [] as string[],
};

class SnapshotWorker {
  onmessage?: (event: { data: OpfsWorkerResponse }) => void;
  postMessage(request: OpfsWorkerRequest) {
    const { id } = request;
    const send = (data: OpfsWorkerResponse) => this.onmessage?.({ data });
    if (request.kind === 'readFiles') {
      const serve = (name: (typeof request.files)[number]) => send({ kind: 'fileReady', id, name, buffer: disk.files.get(name)?.slice(0) ?? null });
      for (const name of request.files) if (name === 'gpu.bin') serve(name);
      void disk.metadata.then(() => {
        for (const name of request.files) if (name !== 'gpu.bin') serve(name);
        send({ kind: 'done', id, ok: true });
      });
      return;
    }
    if (request.kind === 'reclaimGeneration') { send({ kind: 'done', id, ok: true }); return; }
    if (request.kind === 'deleteEntry') { disk.purged.push(request.key); delete disk.entries[request.key]; }
    send({ kind: 'manifest', id, ok: true, manifest: { version: OPFS_SNAPSHOT_FORMAT_VERSION, entries: disk.entries } });
  }
}

function replace(t: TestContext, target: object, key: PropertyKey, value: unknown): void {
  const before = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, value });
  t.after(() => { if (before) Object.defineProperty(target, key, before); else Reflect.deleteProperty(target, key); });
}

async function storeModel(worldView: false | undefined, crs = '', shards: ArrayBuffer[] = []): Promise<{ file: File; key: string }> {
  const text = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('first.ifc','',(),(),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Proj00000000000000001',$,'First',$,$,$,$,$,$);
${crs}/*${' '.repeat(4096)}*/
ENDSEC;
END-ISO-10303-21;`;
  const file = new File([text], 'first.ifc');
  const buffer = await file.arrayBuffer();
  const dataStore = await new IfcParser().parseColumnar(buffer, { disableWorkerScan: true });
  const { geometryMode, mergeLayers } = useViewerStore.getState();
  const tessellationTier = resolveLoadTessellationTier(file.size / 1024 ** 2, geometryMode);
  const skipSmallCuts = geometryMode === 'fast';
  const { hex } = await computeSourceFingerprintFromBlob(file);
  const key = buildGeometryCacheKey(file.size, hex, mergeLayers, undefined, skipSmallCuts, tessellationTier);
  const snapshot = await encodeSceneSnapshot({
    policy: policy.split('~')[0], pieceCount: 0, paged: new Uint32Array(), nextSplitId: 0,
    sharedFrameOrigins: [], activeBuckets: [], batches: [],
    hostData: { fitBounds: bounds, sceneBounds: bounds, orbitAnchorBounds: null, typeIndex: TypeHiddenIndex.metadataOf([]) },
  }).arrayBuffer();
  const coordinateInfo = { originShift: bounds.min, originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: false };
  disk.files = new Map([
    ['gpu.bin', encodeOpfsGpuSnapshot(policy, new Uint8Array(snapshot), shards)],
    ['meta.bin', encodeOpfsMeta(dataStore, { totalVertices: 0, totalTriangles: 0, meshCount: 0, maxExpressId: 7, coordinateInfo }, { analysis: { meshes: [], instanced: {} } })],
    ['source.bin', encodeOpfsSource(dataStore.source.toTransferable())],
  ]);
  disk.purged = [];
  for (const old of Object.keys(disk.entries)) delete disk.entries[old];
  disk.entries[key] = {
    key, optionsKey: buildOpfsOptionsKey({ mergeLayers, skipSmallCuts, tessellationTier, compact: false }), dirName: `e_${key}`,
    fileName: file.name, fileSize: file.size, lastModified: file.lastModified, headHash: computeHeadHash(buffer.slice(0, 4096)),
    sampledFingerprint: hex, sceneSnapshotKey: policy, totalBytes: snapshot.byteLength, createdAt: 1, lastAccessedAt: 1,
    ...(worldView === false ? { worldView } : {}),
  };
  return { file, key };
}

it('#12980 the stored scene of an empty viewer draws before its metadata, which can still withdraw it', async t => {
  replace(t, globalThis, 'Worker', SnapshotWorker);
  replace(t, navigator, 'gpu', {});
  replace(t, navigator, 'storage', { getDirectory() {} });
  replace(t, navigator, 'locks', {
    request: async (_name: string, options: object | (() => Promise<void>), callback?: () => Promise<void>) => (typeof options === 'function' ? options : callback!)(),
  });
  const events: string[] = [];
  let direct = false;
  const device = {}, pipeline = {};
  const scene = {
    sceneSnapshotPolicy: () => policy.split('~')[0],
    adoptSceneSnapshot: () => ({}), abandonSceneSnapshot() {},
    addInstancedShard: () => { events.push('part'); }, removeInstancedTemplatesForModel() {},
    commitDirectSnapshot: () => { events.push('drawn'); return direct = true; },
    hasDirectSnapshot: () => direct, clearDirectSnapshot: () => { direct = false; events.push('cleared'); },
    setDirectSnapshotHidden: () => false,
  };
  setGlobalRendererRef({ current: {
    getGPUDevice: () => device, getPipeline: () => pipeline, getScene: () => scene, getCanvas: () => null,
    getCamera: () => new Proxy({}, { get: () => () => {} }), clearCaches() {}, requestRender() {},
    prepareDirectSnapshotPicking: async () => true,
  } as unknown as Renderer });
  t.after(() => setGlobalRendererRef(null));
  t.after(subscribeSnapshotTypeIndex(() => acknowledgeSnapshotTypeIndex(snapshotTypeIndex())));

  const reopen = (file: File, finalizeModel: OpfsFastReopenHookParams['finalizeModel']) => tryOpfsFastReopen({
    file, fileSizeMB: file.size / 1024 ** 2, target: { kind: 'primary' }, modelId: 'first',
    totalStartTime: 0, wasHidden: () => false, isResourceRetryLoad: false, isStale: () => false, trace: NOOP_LOAD_TRACE,
    preflightReplacement: () => true, beginLoad: () => { events.push('begin'); },
    setProgress() {}, setGeometryResult: (g) => { if (g) events.push('geometry'); }, updateModel() {},
    finalizeModel, settleLoadUi: () => { events.push('settled'); },
    revalidateServedCacheHit: async () => {}, watchLoadSupersession: () => ({ signal: new AbortController().signal, stop() {} }),
  });
  const neverPublished = async () => assert.fail('a withdrawn scene must not publish');
  const holdMetadata = () => {
    let release!: () => void;
    disk.metadata = new Promise<void>((done) => { release = () => { events.push('metadata'); done(); }; });
    return release;
  };
  /** Release the metadata once `event` happened, or after 300 ms, so a path that waits for it still ends. */
  const releaseAfter = async (event: string, release: () => void) => {
    for (let waited = 0; waited < 60 && !events.includes(event); waited++) await new Promise((done) => setTimeout(done, 5));
    release();
  };
  const reset = () => { events.length = 0; direct = false; };

  await t.test('draws first, then publishes everything in one synchronous block', async t => {
    reset();
    t.after(() => { clearDirectSnapshotOwner(); useViewerStore.setState({ ifcDataStore: null }); });
    const { file } = await storeModel(false);
    const release = holdMetadata();
    const reopening = reopen(file, async (_store, _geometry, _schema, patch) => {
      assert.ok(patch.publishWith, 'the finalizer is handed the publication');
      patch.publishWith(() => events.push('registered'));
      events.push('block-end');
    });
    await releaseAfter('drawn', release);
    assert.equal(await reopening, 'served');
    assert.deepEqual(events, ['begin', 'drawn', 'metadata', 'geometry', 'registered', 'settled', 'block-end']);
    assert.deepEqual(disk.purged, []);
  });

  await t.test('a corrupt meta.bin found after the draw clears the scene, purges the entry and falls back', async () => {
    reset();
    const { file, key } = await storeModel(false);
    disk.files.set('meta.bin', disk.files.get('meta.bin')!.slice(0, 40));
    const release = holdMetadata();
    const reopening = reopen(file, neverPublished);
    await releaseAfter('drawn', release);
    assert.equal(await reopening, 'miss', 'the ordinary load takes over');
    assert.deepEqual(events, ['begin', 'drawn', 'metadata', 'cleared']);
    assert.equal(hasActiveDirectSnapshotOwner(), false);
    assert.equal(snapshotTypeIndex(), null);
    assert.deepEqual(disk.purged, [key]);
  });

  await t.test('a World View model whose entry claims otherwise is withdrawn, and the entry purged', async () => {
    reset();
    const { file, key } = await storeModel(false, "#7=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,$);\n");
    const release = holdMetadata();
    const reopening = reopen(file, neverPublished);
    await releaseAfter('drawn', release);
    assert.equal(await reopening, 'miss');
    assert.deepEqual(events, ['begin', 'drawn', 'metadata', 'cleared']);
    assert.deepEqual(disk.purged, [key], 'kept, it would draw and withdraw again on every open');
  });

  for (const [entry, worldView, before] of [['draws first', false, ['begin']], ['is validated first', undefined, []]] as const) {
    await t.test(`a stored model with a part that cannot be read is never drawn, and is read from the file again (an entry that ${entry})`, async () => {
      reset();
      disk.metadata = Promise.resolve();
      const { file, key } = await storeModel(worldView, '', [buildShardBytes(7), new ArrayBuffer(12)]);
      assert.equal(await reopen(file, neverPublished), 'miss', 'the ordinary load reads the file, and tells the user if the part is still missing');
      assert.deepEqual(events, before, 'nothing of the stored scene was drawn');
      assert.equal(hasActiveDirectSnapshotOwner(), false);
      assert.deepEqual(disk.purged, [key], 'kept, it would be refused on every open');
    });
  }

  await t.test('an entry without the World View record validates its metadata before it resets or draws', async t => {
    reset();
    t.after(() => { clearDirectSnapshotOwner(); useViewerStore.setState({ ifcDataStore: null }); });
    const { file } = await storeModel(undefined);
    const release = holdMetadata();
    const reopening = reopen(file, async (_store, _geometry, _schema, patch) => { patch.publishWith!(() => events.push('registered')); });
    await releaseAfter('drawn', release);
    assert.equal(await reopening, 'served');
    assert.deepEqual(events, ['metadata', 'begin', 'drawn', 'geometry', 'registered', 'settled']);
  });
});
