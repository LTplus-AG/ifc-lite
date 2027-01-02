/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A model opened a first time and then again from the browser's stored copy (#14760, #14770).
 * `firstOpening` lays the copy out as the writer does; `reopen` drives the real reopen
 * (`tryOpfsFastReopen`) into a real renderer Scene. The model holds ordinary and GPU-instanced
 * shapes: on a reopen only the instanced ones are in memory, so a tool that skips the stored copy
 * still finds something and looks as if it worked.
 */

import assert from 'node:assert/strict';
import { computeSourceFingerprintFromBlob } from '@ifc-lite/cache';
import { decodeInstancedShard, encodeInstancedShard, type GeometryResult, type MeshData } from '@ifc-lite/geometry';
import { NOOP_LOAD_TRACE } from '@ifc-lite/load-trace';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { encodeSceneSnapshot, federationRegistry, type RenderPipeline, type Renderer, type SceneSnapshot } from '@ifc-lite/renderer';
import type { StoreApi } from 'zustand';
import { Scene } from '../../../../packages/renderer/src/scene.js';
import { sceneSnapshotKey } from '../components/viewer/sceneSnapshotOwnership.js';
import { acknowledgeSnapshotTypeIndex, snapshotTypeIndex, subscribeSnapshotTypeIndex } from '../components/viewer/snapshot-type-index.js';
import { TypeHiddenIndex } from '../components/viewer/type-hidden-index.js';
import { buildGeometryCacheKey, buildOpfsOptionsKey } from '../hooks/geometryCacheKey.js';
import type { ServedCacheHit } from '../hooks/ingest/cacheRevalidation.js';
import { tryOpfsFastReopen } from '../hooks/opfsReopen.js';
import { setGlobalRendererRef } from '../hooks/useBCF.js';
import { geometryBackingCommand } from '../lib/geometry-backing/backing-debug-hook.js';
import type { TapState } from '../lib/geometry-backing/store-backing-tap.js';
import { endGeometryRestore } from '../lib/geometry-restore-gate.js';
import { emptyPlacementState } from '../lib/model-placement/state.js';
import { seedSharedMeshedIds } from '../lib/object-count.js';
import { setOpfsAnalysisBacking } from '../services/opfs-cache/opfs-analysis-backing.js';
import { encodeOpfsCpuGeometry } from '../services/opfs-cache/opfs-cpu-geometry.js';
import { computeHeadHash, OPFS_SNAPSHOT_FORMAT_VERSION, type OpfsManifestEntry } from '../services/opfs-cache/opfs-format.js';
import { encodeOpfsGpuSnapshot } from '../services/opfs-cache/opfs-gpu-codec.js';
import type { OpfsWorkerRequest, OpfsWorkerResponse } from '../services/opfs-cache/opfs-io.worker.js';
import { encodeOpfsMeta } from '../services/opfs-cache/opfs-meta-codec.js';
import { encodeOpfsSource } from '../services/opfs-cache/opfs-source-codec.js';
import { resolveLoadTessellationTier } from '../store/constants.js';
import { useViewerStore } from '../store/index.js';
import { completeInstancedShardSupply, discardInstancedShards, drainInstancedShards, enqueueInstancedShards, instancedShardSupplyToken } from '../store/instancedShardQueue.js';
import { configureMutationView } from '../utils/configureMutationView.js';
import { fixtureModel, fixtureModels } from './store-fixture.js';

Object.assign(globalThis, { GPUBufferUsage: { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256 } });

export const device = {
  limits: { maxBufferSize: 1 << 28, maxStorageBufferBindingSize: 1 << 28 },
  createBuffer: ({ size }: GPUBufferDescriptor) => ({ size, destroy() {} }),
  createBindGroup: () => ({}),
  createCommandEncoder: () => ({ copyBufferToBuffer() {}, finish: () => ({}) }),
  queue: { writeBuffer() {}, submit() {} },
} as unknown as GPUDevice;
export const pipeline = { getUniformBufferSize: () => 256, getBindGroupLayout: () => ({}) } as unknown as RenderPipeline;

export const MODEL = 'house';
const BOUNDS = { min: { x: 0, y: 0, z: 0 }, max: { x: 9, y: 2, z: 2 } };
const coordinateInfo = { originShift: BOUNDS.min, originalBounds: BOUNDS, shiftedBounds: BOUNDS, hasLargeCoordinates: false };
const BOX_INDICES = new Uint32Array([0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0]);
const boxPositions = (x: number) => new Float32Array([x, 0, 0, x + 1, 0, 0, x + 1, 1, 0, x, 1, 0, x, 0, 1, x + 1, 0, 1, x + 1, 1, 1, x, 1, 1]);
const boxNormals = () => new Float32Array(24).fill(Math.SQRT1_2);

export const wall = (expressId: number, x: number, color: MeshData['color']): MeshData =>
  ({ expressId, ifcType: 'IfcWall', modelIndex: 0, color, positions: boxPositions(x), normals: boxNormals(), indices: BOX_INDICES.slice(),
    geometryAabb: { min: [x, 0, 0], max: [x + 1, 1, 1] }, geometryVolume: expressId / 2 }); // each element its own volume, so a swapped one shows
/** A room and an opening, which the viewport hides at first. */
export const roomAndOpening = (): MeshData[] => [{ ...wall(6, 40, [0, 0, 1, 0.3]), ifcType: 'IfcSpace' }, { ...wall(7, 60, [1, 0.5, 0.5, 1]), ifcType: 'IfcOpeningElement' }];
/** Walls 1 and 2 overlap and keep their own mesh; walls 3 and 4 share one instanced shape. Wall 5 has both kinds: its mesh stands alone. */
const flatWalls = () => [wall(1, 0, [1, 0, 0, 1]), wall(2, 0.5, [0, 0, 1, 1]), wall(5, 20, [1, 0, 0, 1])];
/** Occurrences as [wall, x, opacity]. Wall 5's is the part of it that touches another wall (1). */
export const OCCURRENCES: [number, number, number?][] = [[3, 0], [4, 6], [5, -0.5]];
const shard = (occurrences: [number, number, number?][]) => encodeInstancedShard(
  [{ positions: boxPositions(0), normals: boxNormals(), indices: BOX_INDICES, origin: [0, 0, 0] }],
  occurrences.map(([entityId, x, alpha = 1]) => ({ templateIndex: 0, entityId, color: [0, 1, 0, alpha] as const, transform: [1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] })),
);

/** The stand-in disk the reopen's I/O worker reads; `meta.bin` and `source.bin` wait for `metadata`. */
export const disk = { entries: {} as Record<string, OpfsManifestEntry>, files: new Map<string, ArrayBuffer>(), metadata: Promise.resolve(), /** The generation of each stored copy a reopen asked to delete. */ deleted: [] as (string | undefined)[], /** Memory runs out in the worker on the way to this file. */ tooLarge: '', /** Copies a reopen let go of, so that they may be evicted. */ released: 0 };
class DiskWorker {
  onmessage?: (event: { data: OpfsWorkerResponse }) => void;
  onerror?: (event: { message: string }) => void;
  terminate() {}
  postMessage(request: OpfsWorkerRequest) {
    const { id } = request;
    const send = (data: OpfsWorkerResponse) => this.onmessage?.({ data });
    if (request.kind === 'deleteEntry') {
      disk.deleted.push(request.expectedDirName);
      const entry = disk.entries[request.key];
      if (entry && (!request.expectedDirName || entry.dirName === request.expectedDirName)) delete disk.entries[request.key];
    }
    if (request.kind === 'reclaimGeneration') disk.released++;
    if (request.kind === 'readFiles' && request.files.includes(disk.tooLarge)) {
      queueMicrotask(() => { // the files before it have arrived
        for (const name of request.files.slice(0, request.files.indexOf(disk.tooLarge))) send({ kind: 'fileReady', id, name, buffer: disk.files.get(name)?.slice(0) ?? null });
        send({ kind: 'error', id, ok: false, message: 'Array buffer allocation failed' });
      });
    } else if (request.kind === 'readFiles') {
      const serve = (metadata: boolean) => {
        for (const name of request.files) if ((name === 'meta.bin' || name === 'source.bin') === metadata) send({ kind: 'fileReady', id, name, buffer: disk.files.get(name)?.slice(0) ?? null });
      };
      serve(false);
      void disk.metadata.then(() => { serve(true); send({ kind: 'done', id, ok: true }); });
    } else if (request.kind === 'reclaimGeneration') {
      send({ kind: 'done', id, ok: true });
    } else if (!['init', 'touchEntry', 'deleteEntry'].includes(request.kind)) {
      queueMicrotask(() => this.onerror?.({ message: 'no such worker here' })); // the source fingerprint's, the clash engine's
    } else {
      send({ kind: 'manifest', id, ok: true, manifest: { version: OPFS_SNAPSHOT_FORMAT_VERSION, entries: disk.entries } });
    }
  }
}

/** Make `scene` the one the viewport draws. */
export function show(scene: Scene): void {
  setGlobalRendererRef({ current: {
    isReady: () => true, isGpuTessellationEnabled: () => false, getCanvas: () => null, clearCaches() {}, requestRender() {}, getFrameStats: () => null,
    setModelRotation: (index: number, yaw: number, pivot: [number, number, number]) => { scene.setModelRotation(index, yaw, pivot); },
    getGPUDevice: () => device, getPipeline: () => pipeline, getScene: () => scene,
    getCamera: () => new Proxy({}, { get: () => () => {} }), prepareDirectSnapshotPicking: async () => true,
  } as unknown as Renderer });
}
const newScene = () => { const scene = new Scene(undefined, () => true); scene.setQuantizedBatches(true); return scene; };

function publish(ifcDataStore: IfcDataStore, geometryResult: GeometryResult): void {
  useViewerStore.setState(fixtureModels({ ...fixtureModel(MODEL), ifcDataStore, maxExpressId: 7, geometryResult }));
}

export let file: File;
/** Open the model the first time and store its copy, as the writer lays it out. Without `occurrences` it has no instanced shapes at all. `records`: more STEP lines, such as storeys. */
export async function firstOpening(occurrences = OCCURRENCES, more: MeshData[] = [], records = ''): Promise<Scene> {
  const text = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('house.ifc','',(),(),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
${[1, 2, 3, 4, 5].map(id => `#${id}=IFCWALL('${String(id).repeat(22).replace(/^./, '0')}',$,'Wall ${id}',$,$,$,$,$,.STANDARD.);`).join('\n')}
#6=IFCSPACE('0666666666666666666666',$,'Room',$,$,$,$,$,$,$,$);
#7=IFCOPENINGELEMENT('0777777777777777777777',$,'Opening',$,$,$,$,$,.OPENING.);${records}
/*${' '.repeat(4096)}*/
ENDSEC;
END-ISO-10303-21;`;
  file = new File([text], 'house.ifc');
  const buffer = await file.arrayBuffer();
  const store = await new IfcParser().parseColumnar(buffer, { disableWorkerScan: true });
  const meshes = [...flatWalls(), ...more];
  const shards = occurrences.length ? [shard(occurrences)] : [];
  const scene = newScene();
  let snapshot: SceneSnapshot | undefined;
  scene.captureNextFinalize(captured => { snapshot = captured; });
  scene.clearFlatGeometry();
  scene.queueMeshes(meshes);
  scene.flushPending(device, pipeline, 1000);
  for (const part of shards) scene.addInstancedShard(device, decodeInstancedShard(part), 0);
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
    ['gpu.bin', encodeOpfsGpuSnapshot(policyKey, new Uint8Array(stored), shards)],
    ['meta.bin', encodeOpfsMeta(store, { totalVertices: 24, totalTriangles: 36, meshCount: meshes.length, maxExpressId: 7, coordinateInfo },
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

interface Reopening {
  drawFirst?: boolean;
  /** Runs right before the scene is drawn, when the model is there but nothing says yet that it is being read. */
  beforeDraw?: (scene: Scene) => void;
  inGap?: () => void | Promise<void>;
  /** Gets the served copy that is to be confirmed. */
  revalidate?: (hit: ServedCacheHit) => void;
  /** Runs just before the model with its data is in the store. */
  whileFinalizing?: () => Promise<void>;
}
/**
 * Open the same file again: served from the stored copy, into an empty scene. It draws before it reads the rest of the
 * copy (#14752), unless `drawFirst` is false. `inGap` runs between the two, with the scene drawn and the model still empty.
 */
export async function reopen(how: Reopening = {}): Promise<Scene> {
  const { scene, outcome, geometry } = await tryReopen(how);
  assert.equal(outcome, 'served', 'the stored copy was used');
  assert.equal(geometry?.meshes.length, 0, 'no mesh was read back at opening');
  return scene;
}
/** {@link reopen} that may also miss. */
export async function tryReopen({ drawFirst = true, beforeDraw, inGap, revalidate = () => {}, whileFinalizing }: Reopening = {}) {
  const scene = newScene();
  show(scene);
  for (const entry of Object.values(disk.entries)) { if (drawFirst) entry.worldView = false; else delete entry.worldView; }
  let gap: Promise<void> | undefined;
  disk.metadata = inGap ? new Promise((read) => {
    const draw = scene.commitDirectSnapshot.bind(scene);
    scene.commitDirectSnapshot = (...args) => {
      beforeDraw?.(scene);
      const drawn = draw(...args);
      gap = new Promise((done) => { setTimeout(done, 20); }).then(inGap); // past the first frame
      void gap.then(read, read);
      return drawn;
    };
  }) : Promise.resolve();
  federationRegistry.clear();
  useViewerStore.setState({ ...fixtureModels(), geometryResult: null, ifcDataStore: null, modelPlacement: emptyPlacementState() });
  let geometry = null as GeometryResult | null;
  const outcome = await tryOpfsFastReopen({
    file, fileSizeMB: file.size / 1024 ** 2, target: { kind: 'primary' }, modelId: MODEL, totalStartTime: 0,
    wasHidden: () => false, isResourceRetryLoad: false, isStale: () => false, trace: NOOP_LOAD_TRACE,
    preflightReplacement: () => true, beginLoad() { useViewerStore.setState(fixtureModels({ ...fixtureModel(MODEL), ifcDataStore: null, geometryResult: null, loadState: 'streaming-geometry' })); }, setProgress() {},
    setGeometryResult: g => { geometry = g; }, updateModel() {},
    finalizeModel: async (store, result, _schema, finish) => {
      await whileFinalizing?.();
      assert.ok(store && result && finish?.publishWith && finish.publishIf?.());
      finish.publishWith(() => publish(store, result));
    },
    settleLoadUi() {}, revalidateServedCacheHit: async (hit) => { revalidate(hit); },
    watchLoadSupersession: () => ({ signal: new AbortController().signal, stop() {} }),
  });
  await gap; // its failure first
  assert.equal(Boolean(gap), Boolean(inGap), 'the scene was drawn before the rest was read');
  return { scene, outcome, geometry };
}

/**
 * Run `work` once `scene`, that of a reopened model, has really released its shapes. `occurrences` are the instanced ones
 * that can be read back. The test file imports `fake-indexeddb/auto`.
 */
export async function withReleasedScene(scene: Scene, occurrences: [number, number, number?][], work: () => Promise<void>): Promise<void> {
  const store = useViewerStore as unknown as StoreApi<TapState>;
  await geometryBackingCommand(store, undefined, { action: 'start', options: { database: { name: `released-${process.pid}-${occurrences.length}`, locks: null } } as never });
  try {
    // The reopen drew its instanced shapes before the backing started, so they count only once supplied anew and stated whole.
    discardInstancedShards();
    const supply = instancedShardSupplyToken(MODEL);
    enqueueInstancedShards(MODEL, [shard(occurrences)], supply);
    drainInstancedShards((shards, settle) => { for (const part of shards) settle(part, 'uploaded'); }); // the scene has them already
    completeInstancedShardSupply(MODEL, 1, supply);
    const [status] = await geometryBackingCommand(store, undefined, { action: 'seal' }) as Array<{ complete: boolean }>;
    assert.equal(status.complete, true);
    scene.releaseGeometryData();
    assert.equal(scene.isGeometryDataReleased(), true);
    assert.equal(scene.getInstancedClashSnapshot().entityMap.size, 0, 'the scene no longer answers for its instanced shapes');
    await work();
  } finally { await geometryBackingCommand(store, undefined, { action: 'stop' }); }
}

const undo: Array<() => void> = [];
/** Stand-ins for the browser parts a reopen needs. Call from `before`, and {@link restoreBrowser} from `after`. */
export function installBrowser(): void {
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
}
export function restoreBrowser(): void {
  endGeometryRestore(MODEL);
  setGlobalRendererRef(null);
  for (const restore of undo.reverse()) restore();
}

/** Another reopened model beside {@link MODEL}: nothing in memory, `meshes` (local ids) in its stored copy; null: a copy that cannot be read. */
export function addStoredModel(id: string, meshes: MeshData[] | null, visible = true): void {
  const store = useViewerStore.getState().models.get(MODEL)?.ifcDataStore;
  assert.ok(store);
  federationRegistry.registerModel(MODEL, 7);
  const ifcDataStore = { ...store }, idOffset = federationRegistry.registerModel(id, 7);
  const geometryResult: GeometryResult = { meshes: [], coordinateInfo, totalVertices: 0, totalTriangles: 0 };
  seedSharedMeshedIds(geometryResult, new Set((meshes ?? [wall(1, 0, [1, 0, 0, 1])]).map((mesh) => mesh.expressId + idOffset)));
  setOpfsAnalysisBacking(ifcDataStore, { flatEvidence: meshes ?? [{ expressId: 1 }], coordinateInfo,
    readMeshes: async () => { if (!meshes) throw new Error('no copy'); return meshes; } });
  const model = { ...fixtureModel(id, { idOffset }), ifcDataStore, maxExpressId: 7, visible, geometryResult };
  useViewerStore.setState(({ models }) => ({ models: new Map(models).set(id, model) }));
}

/** Upload instanced shapes of another model, in global ids, as the drain of a streamed load does. */
export function addOccurrences(scene: Pick<Scene, 'addInstancedShard'>, occurrences: [number, number, number?][], modelIndex: number): void {
  scene.addInstancedShard(device, decodeInstancedShard(shard(occurrences)), modelIndex);
}

/** Give the model a view of edits, as the panels and a shared session do before the first one. */
export function editable(): MutablePropertyView {
  const view = new MutablePropertyView(null, MODEL), store = useViewerStore.getState().models.get(MODEL)?.ifcDataStore;
  assert.ok(store);
  configureMutationView(view, store);
  useViewerStore.setState({ mutationViews: new Map([[MODEL, view]]) });
  return view;
}
type Edits = Record<string, (view: MutablePropertyView) => void>;
/** Edits that change nothing a file draws, as they arrive from other people in a shared session. */
export const SHAPELESS_EDITS: Edits = {
  'a property': (view) => { view.setProperty(1, 'Pset_WallCommon', 'FireRating', 'EI60'); },
  'a property that is deleted': (view) => { view.setProperty(2, 'Pset_WallCommon', 'IsExternal', true); assert.ok(view.deleteProperty(2, 'Pset_WallCommon', 'IsExternal')); },
  'a property that is undone': (view) => { view.setProperty(1, 'Pset_WallCommon', 'Status', 'NEW'); view.deleteProperty(1, 'Pset_WallCommon', 'Status', true); },
  'a new property set': (view) => { view.createPropertySet(2, 'Pset_Own', [{ name: 'Room', value: '1.01' }]); },
  'a property set that is deleted': (view) => { view.deletePropertySet(2, 'Pset_Own'); },
  'a quantity': (view) => { view.setQuantity(1, 'Qto_WallBaseQuantities', 'Length', 3); },
  'a name': (view) => { view.setPositionalAttribute(1, 2, 'Renamed'); view.setAttribute(2, 'Name', 'Renamed'); },
};
/** Edits that can change a shape and are known before anything else of the model changes. */
export const SHAPE_EDITS: Edits = {
  'a deletion': (view) => { assert.ok(view.deleteEntity(1)); },
  'a deletion after which all edits are discarded': (view) => { assert.ok(view.deleteEntity(1)); view.clear(); },
  'a property and a deletion': (view) => { view.setProperty(1, 'Pset_WallCommon', 'FireRating', 'EI60'); assert.ok(view.deleteEntity(1)); },
  'a deletion that is undone': (view) => { assert.ok(view.deleteEntity(1) && view.restoreFromTombstone(1)); },
  'a new element': (view) => { view.createEntity('IfcWall', []); },
  'another type': (view) => { view.setEntityType(1, 'IfcColumn'); },
  'another representation': (view) => { view.setPositionalAttribute(1, 6, null); },
  'a point that moves': (view) => { view.setPositionalAttribute(900, 0, [1, 2, 3]); }, // not an element: it has no name in this place
  'the third value of a record without a GlobalId': (view) => { view.setPositionalAttribute(900, 2, 5); },
};
