/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14760, #14759: a model opened a second time is drawn from the browser's stored copy, without
 * meshes in memory. Drives the real reopen (`tryOpfsFastReopen`) into a real renderer Scene and
 * compares clash detection's input and the triangle total with the first opening. The model holds
 * ordinary and GPU-instanced shapes: on a reopen only the instanced ones are in memory, so a tool
 * that skips the stored copy still finds something and looks as if it worked.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { after, before, beforeEach, it } from 'node:test';
import { computeSourceFingerprintFromBlob } from '@ifc-lite/cache';
import { decodeInstancedShard, encodeInstancedShard, type GeometryResult, type MeshData } from '@ifc-lite/geometry';
import { NOOP_LOAD_TRACE } from '@ifc-lite/load-trace';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { encodeSceneSnapshot, type RenderPipeline, type Renderer, type SceneSnapshot } from '@ifc-lite/renderer';
import { Scene } from '../../../../packages/renderer/src/scene.js';
import { sceneSnapshotKey } from '../components/viewer/sceneSnapshotOwnership.js';
import { acknowledgeSnapshotTypeIndex, snapshotTypeIndex, subscribeSnapshotTypeIndex } from '../components/viewer/snapshot-type-index.js';
import { tellPartMissing } from '../components/viewer/tell-part-missing.js';
import { TypeHiddenIndex } from '../components/viewer/type-hidden-index.js';
import { buildClashCatalog } from '../lib/clash/clash-catalog.js';
import { createClashDetection } from '../lib/clash/clash-native-detection.js';
import { gatherClashElements } from '../lib/clash/gather-elements.js';
import { geometryWithAppearance } from '../lib/appearance/command-geometry.js';
import { endGeometryRestore } from '../lib/geometry-restore-gate.js';
import { encodeOpfsCpuGeometry } from '../services/opfs-cache/opfs-cpu-geometry.js';
import { computeHeadHash, OPFS_SNAPSHOT_FORMAT_VERSION, type OpfsManifestEntry } from '../services/opfs-cache/opfs-format.js';
import { encodeOpfsGpuSnapshot } from '../services/opfs-cache/opfs-gpu-codec.js';
import type { OpfsWorkerRequest, OpfsWorkerResponse } from '../services/opfs-cache/opfs-io.worker.js';
import { encodeOpfsMeta } from '../services/opfs-cache/opfs-meta-codec.js';
import { encodeOpfsSource } from '../services/opfs-cache/opfs-source-codec.js';
import { resolveLoadTessellationTier } from '../store/constants.js';
import { useViewerStore } from '../store/index.js';
import { discardInstancedShards } from '../store/instancedShardQueue.js';
import { waitFor } from '../test/render.js';
import { fixtureModel, fixtureModels } from '../test/store-fixture.js';
import { buildGeometryCacheKey, buildOpfsOptionsKey } from './geometryCacheKey.js';
import type { ServedCacheHit } from './ingest/cacheRevalidation.js';
import { tryOpfsFastReopen } from './opfsReopen.js';
import { setGlobalRendererRef } from './useBCF.js';

Object.assign(globalThis, { GPUBufferUsage: { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256 } });

const device = {
  limits: { maxBufferSize: 1 << 28, maxStorageBufferBindingSize: 1 << 28 },
  createBuffer: ({ size }: GPUBufferDescriptor) => ({ size, destroy() {} }),
  createBindGroup: () => ({}),
  createCommandEncoder: () => ({ copyBufferToBuffer() {}, finish: () => ({}) }),
  queue: { writeBuffer() {}, submit() {} },
} as unknown as GPUDevice;
const pipeline = { getUniformBufferSize: () => 256, getBindGroupLayout: () => ({}) } as unknown as RenderPipeline;

const MODEL = 'house';
const BOUNDS = { min: { x: 0, y: 0, z: 0 }, max: { x: 9, y: 2, z: 2 } };
const coordinateInfo = { originShift: BOUNDS.min, originalBounds: BOUNDS, shiftedBounds: BOUNDS, hasLargeCoordinates: false };
const BOX_INDICES = new Uint32Array([0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0]);
const boxPositions = (x: number) => new Float32Array([x, 0, 0, x + 1, 0, 0, x + 1, 1, 0, x, 1, 0, x, 0, 1, x + 1, 0, 1, x + 1, 1, 1, x, 1, 1]);
const boxNormals = () => new Float32Array(24).fill(Math.SQRT1_2);

const wall = (expressId: number, x: number, color: MeshData['color']): MeshData =>
  ({ expressId, ifcType: 'IfcWall', modelIndex: 0, color, positions: boxPositions(x), normals: boxNormals(), indices: BOX_INDICES.slice() });
/** Walls 1 and 2 overlap and keep their own mesh; walls 3 and 4 share one instanced shape. Wall 5 has both kinds: its mesh stands alone. */
const flatWalls = () => [wall(1, 0, [1, 0, 0, 1]), wall(2, 0.5, [0, 0, 1, 1]), wall(5, 20, [1, 0, 0, 1])];
/** Occurrences as [wall, x, opacity]. Wall 5's is the part of it that touches another wall (1). */
const OCCURRENCES: [number, number, number?][] = [[3, 0], [4, 6], [5, -0.5]];
const shard = (occurrences: [number, number, number?][]) => encodeInstancedShard(
  [{ positions: boxPositions(0), normals: boxNormals(), indices: BOX_INDICES, origin: [0, 0, 0] }],
  occurrences.map(([entityId, x, alpha = 1]) => ({ templateIndex: 0, entityId, color: [0, 1, 0, alpha] as const, transform: [1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] })),
);

/** The stand-in disk the reopen's I/O worker reads. */
const disk = { entries: {} as Record<string, OpfsManifestEntry>, files: new Map<string, ArrayBuffer>() };
class DiskWorker {
  onmessage?: (event: { data: OpfsWorkerResponse }) => void;
  onerror?: (event: { message: string }) => void;
  terminate() {}
  postMessage(request: OpfsWorkerRequest) {
    const { id } = request;
    const send = (data: OpfsWorkerResponse) => this.onmessage?.({ data });
    if (request.kind === 'readFiles') {
      for (const name of request.files) send({ kind: 'fileReady', id, name, buffer: disk.files.get(name)?.slice(0) ?? null });
      send({ kind: 'done', id, ok: true });
    } else if (request.kind === 'reclaimGeneration') {
      send({ kind: 'done', id, ok: true });
    } else if (!['init', 'touchEntry', 'deleteEntry'].includes(request.kind)) {
      queueMicrotask(() => this.onerror?.({ message: 'no such worker here' })); // the source fingerprint's, the clash engine's
    } else {
      send({ kind: 'manifest', id, ok: true, manifest: { version: OPFS_SNAPSHOT_FORMAT_VERSION, entries: disk.entries } });
    }
  }
}

function show(scene: Scene): void {
  setGlobalRendererRef({ current: {
    isReady: () => true, isGpuTessellationEnabled: () => false, getCanvas: () => null, clearCaches() {}, requestRender() {}, getFrameStats: () => null,
    getGPUDevice: () => device, getPipeline: () => pipeline, getScene: () => scene,
    getCamera: () => new Proxy({}, { get: () => () => {} }), prepareDirectSnapshotPicking: async () => true,
  } as unknown as Renderer });
}
const newScene = () => { const scene = new Scene(undefined, () => true); scene.setQuantizedBatches(true); return scene; };

function publish(ifcDataStore: IfcDataStore, geometryResult: GeometryResult): void {
  useViewerStore.setState(fixtureModels({ ...fixtureModel(MODEL), ifcDataStore, maxExpressId: 5, geometryResult }));
}

/** Everything clash detection computes from, per shape. */
async function clashInput() {
  const { count, keys, refs, tags, aabbs, approxTris, kind } = await buildClashCatalog();
  return Array.from({ length: count }, (_, i) => ({
    key: keys[i], ref: refs[i], tag: tags[i], kind: kind[i], triangles: approxTris[i], box: [...aabbs.subarray(i * 6, i * 6 + 6)],
  })).sort((a, b) => a.ref - b.ref || a.kind - b.kind);
}
const triangles = (scene: Scene) => [...scene.getTriangleCounts() ?? []].sort(([a], [b]) => a - b);

let file: File;
/** Open the model the first time and store its copy, as the writer lays it out. */
async function firstOpening(occurrences = OCCURRENCES): Promise<Scene> {
  const text = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('house.ifc','',(),(),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
${[1, 2, 3, 4, 5].map(id => `#${id}=IFCWALL('${String(id).repeat(22).replace(/^./, '0')}',$,'Wall ${id}',$,$,$,$,$,.STANDARD.);`).join('\n')}
/*${' '.repeat(4096)}*/
ENDSEC;
END-ISO-10303-21;`;
  file = new File([text], 'house.ifc');
  const buffer = await file.arrayBuffer();
  const store = await new IfcParser().parseColumnar(buffer, { disableWorkerScan: true });
  const meshes = flatWalls();
  const scene = newScene();
  let snapshot: SceneSnapshot | undefined;
  scene.captureNextFinalize(captured => { snapshot = captured; });
  scene.clearFlatGeometry();
  scene.queueMeshes(meshes);
  scene.flushPending(device, pipeline, 1000);
  scene.addInstancedShard(device, decodeInstancedShard(shard(occurrences)), 0);
  await scene.finalizeStreamingAsync(device, pipeline);
  assert.ok(snapshot, 'the finished scene was captured');
  show(scene);
  publish(store, { meshes, coordinateInfo, totalVertices: 24, totalTriangles: 36 });

  const { geometryMode, mergeLayers } = useViewerStore.getState();
  const tessellationTier = resolveLoadTessellationTier(file.size / 1024 ** 2, geometryMode);
  const skipSmallCuts = geometryMode === 'fast';
  const { hex } = await computeSourceFingerprintFromBlob(file);
  const key = buildGeometryCacheKey(file.size, hex, mergeLayers, undefined, skipSmallCuts, tessellationTier);
  const policyKey = sceneSnapshotKey(scene.sceneSnapshotPolicy());
  const stored = await encodeSceneSnapshot({ ...snapshot,
    hostData: { fitBounds: BOUNDS, sceneBounds: BOUNDS, orbitAnchorBounds: null, typeIndex: TypeHiddenIndex.metadataOf(meshes) } }).arrayBuffer();
  disk.files = new Map([
    ['gpu.bin', encodeOpfsGpuSnapshot(policyKey, new Uint8Array(stored), [shard(occurrences)])],
    ['meta.bin', encodeOpfsMeta(store, { totalVertices: 24, totalTriangles: 36, meshCount: meshes.length, maxExpressId: 5, coordinateInfo },
      { meshedExpressIds: new Uint32Array(new Set([...meshes.map(m => m.expressId), ...occurrences.map(([id]) => id)])), analysis: { meshes, instanced: {} } })],
    ['source.bin', encodeOpfsSource(store.source.toTransferable())],
    ['cpu.bin', await encodeOpfsCpuGeometry(meshes, coordinateInfo)],
  ]);
  for (const old of Object.keys(disk.entries)) delete disk.entries[old];
  disk.entries[key] = {
    key, optionsKey: buildOpfsOptionsKey({ mergeLayers, skipSmallCuts, tessellationTier, compact: false }), dirName: `e_${key}`,
    fileName: file.name, fileSize: file.size, lastModified: file.lastModified, headHash: computeHeadHash(buffer.slice(0, 4096)),
    sampledFingerprint: hex, sceneSnapshotKey: policyKey, totalBytes: stored.byteLength, createdAt: 1, lastAccessedAt: 1,
  };
  return scene;
}

/** Open the same file again: served from the stored copy, into an empty scene. */
async function reopen(revalidate: (hit: ServedCacheHit) => void = () => {}): Promise<Scene> {
  const scene = newScene();
  show(scene);
  useViewerStore.setState({ ...fixtureModels(), geometryResult: null, ifcDataStore: null });
  let geometry: GeometryResult | null = null;
  const outcome = await tryOpfsFastReopen({
    file, fileSizeMB: file.size / 1024 ** 2, target: { kind: 'primary' }, modelId: MODEL, totalStartTime: 0,
    wasHidden: () => false, isResourceRetryLoad: false, isStale: () => false, trace: NOOP_LOAD_TRACE,
    preflightReplacement: () => true, beginLoad() {}, setProgress() {}, setGeometryResult: g => { geometry = g; }, updateModel() {},
    finalizeModel: async (store, result) => { assert.ok(store && result); publish(store, result); },
    settleLoadUi() {}, revalidateServedCacheHit: async (hit) => { revalidate(hit); },
    watchLoadSupersession: () => ({ signal: new AbortController().signal, stop() {} }),
  });
  assert.equal(outcome, 'served', 'the stored copy was used');
  assert.equal((geometry as GeometryResult | null)?.meshes.length, 0, 'no mesh was read back at opening');
  return scene;
}

const undo: Array<() => void> = [];
before(() => {
  const replace = (target: object, key: PropertyKey, value: unknown) => {
    const old = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, { configurable: true, value });
    undo.push(() => { if (old) Object.defineProperty(target, key, old); else Reflect.deleteProperty(target, key); });
  };
  replace(globalThis, 'Worker', DiskWorker);
  replace(navigator, 'gpu', {});
  replace(navigator, 'storage', { getDirectory() {} });
  replace(navigator, 'locks', { request: async (_name: string, options: unknown, callback?: () => unknown) => (callback ?? (options as () => unknown))() });
  undo.push(subscribeSnapshotTypeIndex(() => acknowledgeSnapshotTypeIndex(snapshotTypeIndex())));
});
after(() => { endGeometryRestore(MODEL); setGlobalRendererRef(null); for (const restore of undo.reverse()) restore(); });
beforeEach(() => { discardInstancedShards(); useViewerStore.setState({ clashResult: null, clashError: null, mutationViews: new Map() }); });

it('#14760 clash detection gets the same shapes, and #14759 the total the same triangles, when the file is opened again', async () => {
  const first = await firstOpening();
  const expected = await clashInput();
  assert.deepEqual(expected.map(({ ref, triangles: t }) => [ref, t]), [[1, 12], [2, 12], [3, 12], [4, 12], [5, 12], [5, 12]]);
  const counted = triangles(first);
  assert.deepEqual(counted, [[1, 12], [2, 12], [3, 12], [4, 12], [5, 24]]);

  const again = await reopen();
  assert.deepEqual(triangles(again), counted);
  assert.deepEqual(await clashInput(), expected);
});

it('#14860 a stored copy without a full hash is not taken for the contents of the file', async () => {
  await firstOpening();
  const hits: ServedCacheHit[] = [];
  await reopen((hit) => { hits.push(hit); });
  await waitFor(() => hits.length > 0, 'the served copy is handed on to be confirmed');
  assert.equal(hits[0].expectedHash, undefined);
});

it('#14760 a stored copy that cannot be read refuses the run instead of reporting no clashes', async () => {
  await firstOpening();
  disk.files.set('cpu.bin', new ArrayBuffer(64));
  await reopen();
  await assert.rejects(buildClashCatalog(), /“house” could not be read/);

  const detection = createClashDetection({ runEpochRef: { current: 0 }, runAbortRef: { current: null }, discardSolidPresentation() {} });
  for (const run of [detection.runAll, detection.runDuplicates]) {
    useViewerStore.setState({ clashError: null, clashErrorKind: null });
    await run();
    const { clashResult, clashError, clashErrorKind } = useViewerStore.getState();
    assert.equal(clashResult, null, 'no result, so no "0 clashes"');
    assert.match(clashError ?? '', /“house” could not be read/);
    assert.equal(clashErrorKind, 'unavailable');
  }
});

it('#14760 a model that is only partly readable refuses the run too', async () => {
  await firstOpening();
  const scene = await reopen();
  assert.equal((await clashInput()).length, 6, 'complete before the loss');
  scene.removeInstancedTemplatesForModel(0);
  for (const gather of [buildClashCatalog, gatherClashElements]) await assert.rejects(gather(), /“house” could not be read/);

  await firstOpening();
  tellPartMissing(MODEL); // as the upload does when a part of a first opening fails
  for (const gather of [buildClashCatalog, gatherClashElements]) await assert.rejects(gather(), /“house” could not be read/);
});

it('#14760 an element\'s own mesh does not stand in for its lost instanced shape', async () => {
  const mixed: [number, number][] = [[5, -0.5]];
  await firstOpening(mixed);
  const scene = await reopen();
  assert.deepEqual((await clashInput()).filter(({ ref }) => ref === 5).map(({ box }) => Math.round(box[0] * 10) / 10), [20, -0.5], 'both kinds of wall 5');
  scene.removeInstancedTemplatesForModel(0);
  for (const gather of [buildClashCatalog, gatherClashElements]) await assert.rejects(gather(), /“house” could not be read/);

  // Meshed again: all of its pieces are in memory now, and the occurrence is meant to be gone.
  useViewerStore.getState().replaceEntityMeshes(MODEL, new Map([[5, [wall(5, 30, [1, 0, 0, 1])]]]));
  assert.deepEqual((await clashInput()).filter(({ ref }) => ref === 5).map(({ box }) => box[0]), [30]);
  assert.equal((await gatherClashElements()).elements.length, 3);
});

it('#14760 a deleted element is not missing', async () => {
  await firstOpening([[5, -0.5]]);
  const scene = await reopen();
  const model = useViewerStore.getState().models.get(MODEL);
  const edits = new MutablePropertyView(model?.ifcDataStore?.properties ?? null, MODEL);
  useViewerStore.setState({ mutationViews: new Map([[MODEL, edits]]) });
  assert.ok(edits.deleteEntity(5));
  scene.removeMeshesForEntity(5);
  assert.deepEqual((await clashInput()).map(({ ref }) => ref), [1, 2]);
  assert.deepEqual((await gatherClashElements()).elements.map(({ ref }) => ref), [1, 2]);
});

it('#14760 a see-through occurrence, which only the flat mesh draws, is not missing', async () => {
  await firstOpening([[3, 0], [2, 0.5, 0.4]]);
  await reopen();
  assert.deepEqual((await clashInput()).map(({ ref }) => ref), [1, 2, 3, 5]);
  assert.deepEqual((await gatherClashElements()).elements.map(({ ref }) => ref).sort(), [1, 2, 3, 5]);
});

it('#14760 an active appearance preview refuses the run and says so; applied, undone, meshed again or deleted, the element does not', async () => {
  for (const id of [3, 5]) { // instanced only, and with its own mesh as well
    await firstOpening([[3, 0], [5, -0.5]]);
    const scene = await reopen();
    const shapesOf = async () => {
      const boxes = (await clashInput()).filter(({ ref }) => ref === id).map(({ box }) => Math.round(box[0] * 10) / 10);
      assert.equal((await gatherClashElements()).elements.filter(({ ref }) => ref === id).length, boxes.length, 'both readers agree');
      return boxes;
    };
    const original = await shapesOf();
    const preview = scene.retainInstancedOccurrence(id, 0);
    preview.setSuppressed(true);
    for (const gather of [buildClashCatalog, gatherClashElements]) {
      await assert.rejects(gather(), /“house” could not be read.* If an appearance preview is open, apply or cancel it first\. Otherwise open the file again/);
    }
    preview.setSuppressed(false);
    assert.deepEqual(await shapesOf(), original, 'cancelled');

    // What applying and undoing an appearance command do: the store takes the replacement, or drops it again.
    const publish = (instanced: boolean) => {
      const replacement = wall(id, 30, [1, 0, 0, 1]);
      const group = { globalId: id, modelIndex: 0, parts: [replacement], materializedOriginals: [replacement], instanced };
      const geometryResult = geometryWithAppearance(MODEL, [group], { getScene: () => scene } as unknown as Renderer);
      useViewerStore.setState(({ models }) => ({ models: new Map(models).set(MODEL, { ...models.get(MODEL)!, geometryResult }) }));
      preview.setSuppressed(!instanced);
    };
    publish(false);
    assert.deepEqual(await shapesOf(), [30], 'applied');
    publish(true);
    assert.deepEqual(await shapesOf(), original, 'undone');

    preview.setSuppressed(true);
    useViewerStore.getState().replaceEntityMeshes(MODEL, new Map([[id, [wall(id, 40, [1, 0, 0, 1])]]]));
    assert.deepEqual(await shapesOf(), [40], 'meshed again');

    const edits = new MutablePropertyView(useViewerStore.getState().models.get(MODEL)?.ifcDataStore?.properties ?? null, MODEL);
    useViewerStore.getState().replaceEntityMeshes(MODEL, new Map([[id, []]]));
    useViewerStore.setState({ mutationViews: new Map([[MODEL, edits]]) });
    assert.ok(edits.deleteEntity(id));
    assert.deepEqual(await shapesOf(), [], 'deleted');
    useViewerStore.setState({ mutationViews: new Map() });
  }
});
