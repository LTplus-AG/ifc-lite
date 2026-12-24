/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { computeSourceFingerprintFromBlob } from '@ifc-lite/cache';
import { encodeInstancedShard } from '@ifc-lite/geometry';
import { NOOP_LOAD_TRACE } from '@ifc-lite/load-trace';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { IfcParser } from '@ifc-lite/parser';
import { encodeSceneSnapshot, type Renderer } from '@ifc-lite/renderer';
import {
  acknowledgeSnapshotTypeIndex, clearSnapshotTypeIndex, installSnapshotTypeIndex,
  snapshotTypeIndex, subscribeSnapshotTypeIndex,
} from '../components/viewer/snapshot-type-index.js';
import { TypeHiddenIndex } from '../components/viewer/type-hidden-index.js';
import { computeHeadHash, OPFS_GENERATION_LOCK_PREFIX, OPFS_SNAPSHOT_FORMAT_VERSION, type OpfsManifestEntry } from '../services/opfs-cache/opfs-format.js';
import { encodeOpfsGpuSnapshot } from '../services/opfs-cache/opfs-gpu-codec.js';
import type { OpfsWorkerRequest, OpfsWorkerResponse } from '../services/opfs-cache/opfs-io.worker.js';
import { encodeOpfsMeta } from '../services/opfs-cache/opfs-meta-codec.js';
import { encodeOpfsSource } from '../services/opfs-cache/opfs-source-codec.js';
import { useViewerStore } from '../store/index.js';
import { resolveLoadTessellationTier } from '../store/constants.js';
import { buildGeometryCacheKey, buildOpfsOptionsKey } from './geometryCacheKey.js';
import { tryOpfsFastReopen } from './opfsReopen.js';
import type { OpfsFastReopenHookParams } from './opfsReopenBridge.js';
import { setGlobalRendererRef } from './useBCF.js';

const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
const policy = '6|28|f|lod500|32~all-meshes';

it('#12980 a warm replacement preserves the open visibility index on refusal and supplies normal meshes for World View', async t => {
  const entries: Record<string, OpfsManifestEntry> = {};
  const cacheFiles = new Map<string, Map<string, ArrayBuffer>>();
  const purges: Array<{ key: string; expectedDirName?: string }> = [];
  let replaceOn: 'touchEntry' | 'readFiles' | null = null;
  function replaceGeneration(key: string) {
    const entry = entries[key];
    const files = cacheFiles.get(entry.dirName);
    assert.ok(files);
    const dirName = `${entry.dirName}_replacement`;
    entries[key] = { ...entry, dirName };
    cacheFiles.set(dirName, files);
    cacheFiles.delete(entry.dirName);
    replaceOn = null;
  }
  class SnapshotWorker {
    onmessage?: (event: { data: OpfsWorkerResponse }) => void;
    postMessage(request: OpfsWorkerRequest) {
      const { id } = request;
      const send = (data: OpfsWorkerResponse) => this.onmessage?.({ data });
      if (request.kind === 'readFiles') {
        if (replaceOn === request.kind) {
          const entry = Object.values(entries).find(candidate => candidate.dirName === request.dirName);
          assert.ok(entry);
          replaceGeneration(entry.key);
        }
        const files = cacheFiles.get(request.dirName);
        for (const name of request.files) send({ kind: 'fileReady', id, name, buffer: files?.get(name) ?? null });
        send({ kind: 'done', id, ok: true });
        return;
      }
      if (request.kind === 'reclaimGeneration') {
        send({ kind: 'done', id, ok: true });
        return;
      }
      if (request.kind === 'deleteEntry') {
        purges.push({ key: request.key, expectedDirName: request.expectedDirName });
        const entry = entries[request.key];
        if (entry && (!request.expectedDirName || request.expectedDirName === entry.dirName)) {
          cacheFiles.delete(entry.dirName);
          delete entries[request.key];
        }
      } else if (request.kind === 'touchEntry' && replaceOn === 'touchEntry') {
        replaceGeneration(request.key);
      } else {
        assert.ok(request.kind === 'init' || request.kind === 'touchEntry', request.kind);
      }
      send({ kind: 'manifest', id, ok: true, manifest: { version: OPFS_SNAPSHOT_FORMAT_VERSION, entries } });
    }
  }
  const replace = (target: object, key: PropertyKey, value: unknown) => {
    const before = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, { configurable: true, value });
    t.after(() => {
      if (before) Object.defineProperty(target, key, before);
      else Reflect.deleteProperty(target, key);
    });
  };
  replace(globalThis, 'Worker', SnapshotWorker);
  replace(navigator, 'gpu', {});
  replace(navigator, 'storage', { getDirectory() {} });
  const held = new Set<string>();
  replace(navigator, 'locks', {
    async request(name: string, options: object | (() => Promise<void>), callback?: () => Promise<void>) {
      if (!name.startsWith(OPFS_GENERATION_LOCK_PREFIX)) return (typeof options === 'function' ? options : callback!)();
      held.add(name);
      try { return await callback!(); } finally { held.delete(name); }
    },
  });

  const preparePicking = t.mock.fn(async () => true);
  const device = {}, pipeline = {};
  setGlobalRendererRef({ current: {
    getGPUDevice: () => device, getPipeline: () => pipeline,
    getScene: () => ({ sceneSnapshotPolicy: () => policy.split('~')[0] }),
    prepareDirectSnapshotPicking: preparePicking,
  } as unknown as Renderer });
  t.after(() => setGlobalRendererRef(null));

  const typeToken = {};
  const unsubscribe = subscribeSnapshotTypeIndex(() => acknowledgeSnapshotTypeIndex(snapshotTypeIndex()));
  t.after(() => { clearSnapshotTypeIndex(typeToken); unsubscribe(); });
  assert.equal(await installSnapshotTypeIndex(typeToken, TypeHiddenIndex.metadataOf([])), true);
  const originalIndex = snapshotTypeIndex();
  assert.ok(originalIndex);

  for (const worldView of [false, true]) {
    const crs = worldView ? "#7=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,$);\n" : '';
    const text = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('replacement.ifc','',(),(),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Proj00000000000000001',$,'Replacement',$,$,$,$,$,$);
${crs}/*${' '.repeat(4096)}*/
ENDSEC;
END-ISO-10303-21;`;
    const file = new File([text], 'replacement.ifc');
    const buffer = await file.arrayBuffer();
    const dataStore = await new IfcParser().parseColumnar(buffer, { disableWorkerScan: true });
    const fileSizeMB = file.size / 1024 ** 2;
    const { geometryMode, mergeLayers } = useViewerStore.getState();
    const tessellationTier = resolveLoadTessellationTier(fileSizeMB, geometryMode);
    const skipSmallCuts = geometryMode === 'fast';
    const { hex } = await computeSourceFingerprintFromBlob(file);
    const key = buildGeometryCacheKey(file.size, hex, mergeLayers, undefined, skipSmallCuts, tessellationTier);
    const optionsKey = buildOpfsOptionsKey({ mergeLayers, skipSmallCuts, tessellationTier, compact: false });
    const dirName = `e_${key}`;
    const snapshot = await encodeSceneSnapshot({
      policy: policy.split('~')[0], pieceCount: 0, paged: new Uint32Array(), nextSplitId: 0,
      sharedFrameOrigins: [], activeBuckets: [], batches: [],
      hostData: { fitBounds: bounds, sceneBounds: bounds, orbitAnchorBounds: null, typeIndex: TypeHiddenIndex.metadataOf([]) },
    }).arrayBuffer();
    const coordinateInfo = { originShift: bounds.min, originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: false };
    cacheFiles.set(dirName, new Map([
      ['gpu.bin', encodeOpfsGpuSnapshot(policy, new Uint8Array(snapshot), [])],
      ['meta.bin', encodeOpfsMeta(dataStore, { totalVertices: 0, totalTriangles: 0, meshCount: 0, maxExpressId: 7, coordinateInfo }, { analysis: { meshes: [], instanced: {} } })],
      ['source.bin', encodeOpfsSource(dataStore.source.toTransferable())],
    ]));
    entries[key] = { key, optionsKey, dirName, fileName: file.name, fileSize: file.size, lastModified: file.lastModified,
      headHash: computeHeadHash(buffer.slice(0, 4096)), sampledFingerprint: hex, sceneSnapshotKey: policy,
      totalBytes: snapshot.byteLength, createdAt: 1, lastAccessedAt: 1 };
    const refusal = new Error('primary replacement denied');
    const beginLoad = t.mock.fn(() => { throw refusal; });
    const unexpected = () => assert.fail('the warm snapshot must never publish');
    const reopen = (source = file, start: OpfsFastReopenHookParams['beginLoad'] = beginLoad,
      preflightReplacement: OpfsFastReopenHookParams['preflightReplacement'] = () => true) => tryOpfsFastReopen({
      file: source, fileSizeMB, target: { kind: 'primary' }, modelId: 'primary',
      totalStartTime: 0, wasHidden: () => false, isResourceRetryLoad: false, isStale: () => false,
      trace: NOOP_LOAD_TRACE, preflightReplacement, beginLoad: start, setProgress: unexpected, setGeometryResult: unexpected,
      updateModel: unexpected, finalizeModel: unexpected, settleLoadUi: unexpected,
      revalidateServedCacheHit: unexpected, watchLoadSupersession: unexpected,
    } satisfies OpfsFastReopenHookParams);
    if (worldView) {
      assert.equal(await reopen(), 'miss', 'the normal IFC path supplies World View meshes');
      assert.equal(beginLoad.mock.callCount(), 0);
    } else {
      await assert.rejects(reopen, error => error === refusal);
      assert.equal(beginLoad.mock.callCount(), 1);

      await t.test('#12980 Edit mode opens through the mesh-supplying path', async () => {
        useViewerStore.setState({ editEnabled: true });
        try {
          assert.equal(await reopen(), 'miss');
          assert.equal(beginLoad.mock.callCount(), 1);
          assert.equal(preparePicking.mock.callCount(), 1);
        } finally {
          useViewerStore.setState({ editEnabled: false });
        }
      });

      await t.test('#12980 a valid cached replacement waits for preflight before resetting the open model', async t => {
        const { models, activeModelId } = useViewerStore.getState();
        t.after(() => useViewerStore.setState({ models, activeModelId }));
        const openModel = fixtureModel('existing-primary');
        useViewerStore.setState(fixtureModels(openModel));

        const reset = t.mock.fn(() => useViewerStore.setState(fixtureModels()));
        const refuse = t.mock.fn(async () => false);
        const purgeCount = purges.length;
        assert.equal(await reopen(file, reset, refuse), 'miss');
        assert.equal(refuse.mock.callCount(), 1);
        assert.equal(reset.mock.callCount(), 0);
        assert.equal(useViewerStore.getState().getActiveModel(), openModel);
        assert.equal(purges.length, purgeCount, 'a valid cache entry survives a declined replacement');
      });

      await t.test('#12980 an mtime rejection preserves the generation written after lookup', async () => {
        const newerFile = new File([buffer], file.name, { lastModified: file.lastModified + 1 });
        replaceOn = 'touchEntry';
        assert.equal(await reopen(newerFile), 'miss');
        assert.deepEqual(purges.at(-1), { key, expectedDirName: dirName });
        assert.equal(entries[key]?.dirName, `${dirName}_replacement`);
        assert.ok(cacheFiles.has(entries[key].dirName));
      });

      await t.test('#12980 a failed snapshot read preserves the generation written during the read', async () => {
        const oldDirName = entries[key].dirName;
        replaceOn = 'readFiles';
        assert.equal(await reopen(), 'miss');
        assert.deepEqual(purges.at(-1), { key, expectedDirName: oldDirName });
        assert.equal(entries[key]?.dirName, `${oldDirName}_replacement`);
        assert.ok(cacheFiles.has(entries[key].dirName));
      });

      await t.test('#12980 a corrupt later OPFS shard leaves the open model intact before normal admission', async t => {
        const { models, activeModelId } = useViewerStore.getState();
        t.after(() => useViewerStore.setState({ models, activeModelId }));
        const openModel = fixtureModel('already-open');
        useViewerStore.setState(fixtureModels(openModel));

        const candidateDir = entries[key].dirName;
        const files = cacheFiles.get(candidateDir);
        assert.ok(files);
        const validShard = encodeInstancedShard([], []);
        files.set('gpu.bin', encodeOpfsGpuSnapshot(policy, new Uint8Array(snapshot), [validShard, validShard.slice(0, 12)]));

        const reset = t.mock.fn(() => useViewerStore.setState(fixtureModels()));
        assert.equal(await reopen(file, reset), 'miss');
        assert.equal(reset.mock.callCount(), 0, 'normal admission still owns the decision to reset');
        assert.equal(useViewerStore.getState().models.get(openModel.id), openModel);
        assert.equal(useViewerStore.getState().activeModelId, openModel.id);
        assert.deepEqual(purges.at(-1), { key, expectedDirName: candidateDir });
      });
    }
    assert.equal(snapshotTypeIndex(), originalIndex, 'the open model keeps its acknowledged visibility index');
  }
  await new Promise((done) => { setTimeout(done); }); // each lets go once its read has ended
  assert.equal(held.size, 0, 'unadopted reads release their generation locks');
  assert.equal(preparePicking.mock.callCount(), 2, 'World View compatibility is checked before the GPU-only path');
});
