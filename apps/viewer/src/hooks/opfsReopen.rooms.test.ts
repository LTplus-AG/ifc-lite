/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14770: Rooms by the assistant (`prepareNativeRoomCommand`), interactive Room
 * derivation (`storeyRooms`), and `MutablePropertyView.hasGlobalId` for created
 * elements on a model reopened from the browser's stored copy (OPFS).
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { after, before, beforeEach, it } from 'node:test';
import { computeSourceFingerprintFromBlob } from '@ifc-lite/cache';
import { decodeInstancedShard, encodeInstancedShard, type GeometryResult, type MeshData } from '@ifc-lite/geometry';
import { NOOP_LOAD_TRACE } from '@ifc-lite/load-trace';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { encodeSceneSnapshot, federationRegistry, type RenderPipeline, type Renderer, type SceneSnapshot } from '@ifc-lite/renderer';
import { Scene } from '../../../../packages/renderer/src/scene.js';
import { getGlobalRenderer } from '../lib/renderer-ref.js';
import { sceneSnapshotKey } from '../components/viewer/sceneSnapshotOwnership.js';
import { acknowledgeSnapshotTypeIndex, snapshotTypeIndex, subscribeSnapshotTypeIndex } from '../components/viewer/snapshot-type-index.js';
import { TypeHiddenIndex } from '../components/viewer/type-hidden-index.js';
import { syncModelPlacements } from '../components/viewer/useModelPlacementSync.js';
import { subscribeModelRotationSync, withModelRotationsUnbaked } from '../components/viewer/useModelRotationSync.js';
import { buildGeometryCacheKey, buildOpfsOptionsKey } from './geometryCacheKey.js';
import { tryOpfsFastReopen } from './opfsReopen.js';
import { setGlobalRendererRef } from './useBCF.js';
import { buildStoreyWorkplane } from '../lib/commands/modeling/workplane.js';
import { assertBoundInPlace, bindStoredModels, ModelShapesChangedError } from '../lib/geometry-backing/stored-flat-meshes.js';
import { storedFlatElements } from '../lib/geometry-backing/stored-flat-evidence.js';
import { storedSceneDrawn } from '../lib/geometry-backing/stored-scene-read.js';
import { endGeometryRestore } from '../lib/geometry-restore-gate.js';
import { modelIndices } from '../lib/model-placement/model-indices.js';
import { modelRotationBaker } from '../lib/model-placement/rotation-bake.js';
import { emptyPlacementState, importPlacements, placementFor } from '../lib/model-placement/state.js';
import { toRenderTranslation } from '../lib/model-placement/translation.js';
import { setRemeshClientFactory } from '../lib/remesh/remesh-service.js';
import { clearModelLayouts } from '../lib/rooms/room-layout.js';
import { subscribeStoredRoomMeshes } from '../lib/rooms/stored-room-meshes.js';
import { ensureSpaceWasm } from '../lib/rooms/space-wasm.js';
import { clearStoreyRoomsCache, storeyRoomGeometryIds, storeyRooms, storeyWalls, type StoreyRooms } from '../lib/rooms/storey-rooms.js';
import { prepareNativeRoomCommand } from '../sdk/adapters/store-adapter-room.js';
import { encodeOpfsCpuGeometry } from '../services/opfs-cache/opfs-cpu-geometry.js';
import { computeHeadHash, OPFS_SNAPSHOT_FORMAT_VERSION, type OpfsManifestEntry } from '../services/opfs-cache/opfs-format.js';
import { encodeOpfsGpuSnapshot } from '../services/opfs-cache/opfs-gpu-codec.js';
import type { OpfsWorkerRequest, OpfsWorkerResponse } from '../services/opfs-cache/opfs-io.worker.js';
import { encodeOpfsMeta } from '../services/opfs-cache/opfs-meta-codec.js';
import { encodeOpfsSource } from '../services/opfs-cache/opfs-source-codec.js';
import { resolveLoadTessellationTier } from '../store/constants.js';
import { useViewerStore, type FederatedModel } from '../store/index.js';
import { discardInstancedShards } from '../store/instancedShardQueue.js';
import { BOX, corners, ensureRoomWasm, wallMesh } from '../test/room-walls-fixture.js';
import { shapes, turnModel } from '../test/reopened-model-control.js';
import { fixtureModel, fixtureModels } from '../test/store-fixture.js';
import { configureMutationView } from '../utils/configureMutationView.js';

Object.assign(globalThis, { GPUBufferUsage: { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256 } });

const MODEL = 'rooms-reopen';
const OTHER = 'rooms-other';
type InstanceAlignment = NonNullable<FederatedModel['instanceAlignment']>;
const STOREY = 10;
const BOUNDS = { min: { x: -1, y: 0, z: -6 }, max: { x: 9, y: 3, z: 1 } };
const frame = { x: 0, y: 0, z: 0, needsShift: false };
const defaultCoordinates = { wasmRtcFrame: frame, originShift: { x: 0, y: 0, z: 0 }, originalBounds: BOUNDS, shiftedBounds: BOUNDS, hasLargeCoordinates: false };
const COMMAND = { action: 'auto', weld: 0.05, minArea: 0.3, boundary: 'inner', height: 3, z: 0, namePattern: 'Room {n}' } as const;
const device = {
  limits: { maxBufferSize: 1 << 28, maxStorageBufferBindingSize: 1 << 28 },
  createBuffer: ({ size }: GPUBufferDescriptor) => ({ size, destroy() {} }),
  createBindGroup: () => ({}),
  createCommandEncoder: () => ({ copyBufferToBuffer() {}, finish: () => ({}) }),
  queue: { writeBuffer() {}, submit() {} },
} as unknown as GPUDevice;
const pipeline = { getUniformBufferSize: () => 256, getBindGroupLayout: () => ({}) } as unknown as RenderPipeline;

const IFC_TEXT = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('rooms-reopen.ifc','',(),(),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Project',$,$,$,$,(#4),#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#5,$);
#5=IFCAXIS2PLACEMENT3D(#6,$,$);
#6=IFCCARTESIANPOINT((0.,0.,0.));
#7=IFCLOCALPLACEMENT($,#5);
#8=IFCSITE('0000000000000000000008',$,'Site',$,$,#7,$,$,.ELEMENT.,$,$,$,$,$);
#9=IFCBUILDING('0000000000000000000009',$,'Building',$,$,#7,$,$,.ELEMENT.,$,$,$);
#10=IFCBUILDINGSTOREY('0000000000000000000010',$,'L0',$,$,#7,$,$,.ELEMENT.,0.);
#11=IFCRELAGGREGATES('0000000000000000000011',$,$,$,#1,(#8));
#12=IFCRELAGGREGATES('0000000000000000000012',$,$,$,#8,(#9));
#13=IFCRELAGGREGATES('0000000000000000000013',$,$,$,#9,(#10));
#21=IFCWALL('0000000000000000000021',$,'Wall 1',$,$,#7,$,$,.STANDARD.);
#22=IFCWALL('0000000000000000000022',$,'Wall 2',$,$,#7,$,$,.STANDARD.);
#23=IFCWALL('0000000000000000000023',$,'Wall 3',$,$,#7,$,$,.STANDARD.);
#24=IFCWALL('0000000000000000000024',$,'Wall 4',$,$,#7,$,$,.STANDARD.);
#25=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000025',$,$,$,(#21,#22,#23,#24),#10);
/*${' '.repeat(4096)}*/
ENDSEC;
END-ISO-10303-21;`;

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
      queueMicrotask(() => this.onerror?.({ message: 'no such worker here' }));
    } else {
      send({ kind: 'manifest', id, ok: true, manifest: { version: OPFS_SNAPSHOT_FORMAT_VERSION, entries: disk.entries } });
    }
  }
}

const undoBrowser: Array<() => void> = [];
function installBrowser(): void {
  const replace = (target: object, key: PropertyKey, value: unknown) => {
    const old = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, { configurable: true, value });
    undoBrowser.push(() => { if (old) Object.defineProperty(target, key, old); else Reflect.deleteProperty(target, key); });
  };
  replace(globalThis, 'Worker', DiskWorker);
  replace(navigator, 'gpu', {});
  replace(navigator, 'storage', { getDirectory() {} });
  replace(navigator, 'locks', { request: async (_name: string, options: unknown, callback?: () => unknown) => (callback ?? (options as () => unknown))() });
  undoBrowser.push(subscribeSnapshotTypeIndex(() => acknowledgeSnapshotTypeIndex(snapshotTypeIndex())));
}
function restoreBrowser(): void {
  endGeometryRestore(MODEL);
  setGlobalRendererRef(null);
  for (const restore of undoBrowser.reverse()) restore();
}

function show(scene: Scene): void {
  setGlobalRendererRef({ current: {
    isReady: () => true, isGpuTessellationEnabled: () => false, getCanvas: () => null, clearCaches() {}, requestRender() {}, getFrameStats: () => null,
    setModelRotation: (index: number, yaw: number, pivot: [number, number, number]) => { scene.setModelRotation(index, yaw, pivot); },
    setModelInstanceFrame: (index: number, drawn: Parameters<Scene['setModelInstanceFrame']>[1]) => { scene.setModelInstanceFrame(index, drawn); },
    getGPUDevice: () => device, getPipeline: () => pipeline, getScene: () => scene,
    getCamera: () => new Proxy({}, { get: () => () => {} }), prepareDirectSnapshotPicking: async () => true,
  } as unknown as Renderer });
}
const newScene = () => { const scene = new Scene(undefined, () => true); scene.setQuantizedBatches(true); return scene; };

const allWalls = (): MeshData[] => BOX.map(([a, b], i) => wallMesh(21 + i, a, b, 0, 3, 0.2));
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] as const;

let file: File;
function publish(ifcDataStore: IfcDataStore, geometryResult: GeometryResult, editEnabled = true): void {
  useViewerStore.setState({
    ...fixtureModels({ ...fixtureModel(MODEL), ifcDataStore, maxExpressId: 25, geometryResult }),
    geometryResult, editEnabled, collabRoomId: null, canCollabEdit: () => true,
    mutationViews: new Map(), storeEditors: new Map(), undoStacks: new Map(), redoStacks: new Map(),
    modelPlacement: emptyPlacementState(),
  });
}

/** Instanced shards store template geometry in producer-native IFC Z-up; the renderer applies `(x, y, z) -> (x, z, -y)` on upload. */
const repeatedWalls = (walls: readonly MeshData[], idOffset = 0) => encodeInstancedShard(
  walls.map(({ positions, normals, indices }) => ({
    positions: Float32Array.from(positions, (value, i) => (i % 3 === 1 ? -positions[i + 1] : i % 3 === 2 ? positions[i - 1] : value)),
    normals, indices, origin: [0, 0, 0] as [number, number, number],
  })),
  walls.map((wall, templateIndex) => ({
    templateIndex, entityId: wall.expressId + idOffset, color: [0.8, 0.8, 0.8, 1] as [number, number, number, number], transform: [...IDENTITY],
  })),
);

async function openFirstTime(opts: { ifcText?: string; flatCount?: number; wallTypes?: readonly string[]; frameInfo?: GeometryResult['coordinateInfo'] } = {}): Promise<void> {
  const coordinateInfo = opts.frameInfo ?? defaultCoordinates;
  const ifcText = opts.ifcText ?? IFC_TEXT;
  const flatCount = opts.flatCount ?? 3;
  file = new File([ifcText], 'rooms-reopen.ifc');
  const buffer = await file.arrayBuffer();
  const store = await new IfcParser().parseColumnar(buffer, { disableWorkerScan: true });
  const walls = allWalls().map((w, i) => (opts.wallTypes?.[i] ? { ...w, ifcType: opts.wallTypes[i] } : w));
  const flatMeshes = walls.slice(0, flatCount);
  const instancedWalls = walls.slice(flatCount);
  const shards = instancedWalls.length > 0 ? [repeatedWalls(instancedWalls)] : [];
  const scene = newScene();
  let snapshot: SceneSnapshot | undefined;
  scene.captureNextFinalize((captured) => { snapshot = captured; });
  scene.clearFlatGeometry();
  if (flatMeshes.length > 0) {
    scene.queueMeshes(flatMeshes);
    scene.flushPending(device, pipeline, 1000);
  }
  for (const part of shards) scene.addInstancedShard(device, decodeInstancedShard(part), 0);
  await scene.finalizeStreamingAsync(device, pipeline);
  const resolvedSnapshot: SceneSnapshot = flatMeshes.length > 0
    ? (() => { assert.ok(snapshot, 'the finished scene was captured'); return snapshot; })()
    : {
        policy: scene.sceneSnapshotPolicy(),
        pieceCount: 0,
        paged: new Uint32Array(),
        nextSplitId: 0,
        sharedFrameOrigins: [],
        activeBuckets: [],
        batches: [],
      };
  show(scene);
  publish(store, { meshes: walls, coordinateInfo, totalVertices: 32, totalTriangles: 48 });

  const { geometryMode, mergeLayers } = useViewerStore.getState();
  const tessellationTier = resolveLoadTessellationTier(file.size / 1024 ** 2, geometryMode);
  const skipSmallCuts = geometryMode === 'fast';
  const { hex } = await computeSourceFingerprintFromBlob(file);
  const key = buildGeometryCacheKey(file.size, hex, mergeLayers, undefined, skipSmallCuts, tessellationTier);
  const policyKey = sceneSnapshotKey(scene.sceneSnapshotPolicy());
  const stored = await encodeSceneSnapshot({
    ...resolvedSnapshot,
    hostData: { fitBounds: BOUNDS, sceneBounds: BOUNDS, orbitAnchorBounds: null, typeIndex: TypeHiddenIndex.metadataOf(flatMeshes) },
  }).arrayBuffer();
  disk.files = new Map([
    ['gpu.bin', encodeOpfsGpuSnapshot(policyKey, new Uint8Array(stored), shards)],
    ['meta.bin', encodeOpfsMeta(store, { totalVertices: 32, totalTriangles: 48, meshCount: flatMeshes.length, maxExpressId: 25, coordinateInfo },
      { meshedExpressIds: new Uint32Array([21, 22, 23, 24]), analysis: { meshes: flatMeshes, instanced: {} } })],
    ['source.bin', encodeOpfsSource(store.source.toTransferable())],
    ['cpu.bin', await encodeOpfsCpuGeometry(flatMeshes, coordinateInfo)],
  ]);
  for (const old of Object.keys(disk.entries)) delete disk.entries[old];
  disk.entries[key] = {
    key, optionsKey: buildOpfsOptionsKey({ mergeLayers, skipSmallCuts, tessellationTier, compact: false }), dirName: `e_${key}`,
    fileName: file.name, fileSize: file.size, lastModified: file.lastModified, headHash: computeHeadHash(buffer.slice(0, 4096)),
    sampledFingerprint: hex, sceneSnapshotKey: policyKey, totalBytes: stored.byteLength, createdAt: 1, lastAccessedAt: 1,
  };
}

async function reopenFromOpfs(): Promise<Scene> {
  const scene = newScene();
  show(scene);
  federationRegistry.clear();
  useViewerStore.setState({ ...fixtureModels(), geometryResult: null, ifcDataStore: null, editEnabled: false, modelPlacement: emptyPlacementState() });
  let geometry: GeometryResult | null = null;
  const outcome = await tryOpfsFastReopen({
    file, fileSizeMB: file.size / 1024 ** 2, target: { kind: 'primary' }, modelId: MODEL, totalStartTime: 0,
    wasHidden: () => false, isResourceRetryLoad: false, isStale: () => false, trace: NOOP_LOAD_TRACE,
    preflightReplacement: () => true,
    beginLoad() {
      useViewerStore.setState(fixtureModels({ ...fixtureModel(MODEL), ifcDataStore: null, geometryResult: null, loadState: 'streaming-geometry' }));
    },
    setProgress() {}, setGeometryResult: (g) => { geometry = g; }, updateModel() {},
    finalizeModel: async (store, result, _schema, finish) => {
      assert.ok(store && result && finish?.publishWith && finish.publishIf?.());
      finish.publishWith(() => publish(store, result, false));
    },
    settleLoadUi() {}, revalidateServedCacheHit: async () => {},
    watchLoadSupersession: () => ({ signal: new AbortController().signal, stop() {} }),
  });
  assert.equal(outcome, 'served', 'the stored copy was used');
  assert.equal((geometry as GeometryResult | null)?.meshes.length, 0, 'no flat mesh was read back at opening');
  useViewerStore.setState({ editEnabled: true });
  return scene;
}

before(installBrowser);
after(restoreBrowser);
beforeEach(() => {
  discardInstancedShards();
  clearModelLayouts(MODEL);
  clearStoreyRoomsCache();
  setRemeshClientFactory(null);
  useViewerStore.setState({ appliedEntityLevelOffsets: new Map() });
});

it('#16113 reopened spanning wall uses its stored world height, including both offsets', async (t) => {
  if (!ensureRoomWasm(t)) return;
  // The fourth wall has no containment on this floor. Its stored placement
  // box is the only evidence that it crosses the floor at world Z = 430.
  const ifcText = IFC_TEXT.replace('#21,#22,#23,#24', '#21,#22,#23')
    .replace('#6=IFCCARTESIANPOINT((0.,0.,0.))', '#6=IFCCARTESIANPOINT((0.,0.,430.))');
  const rtc = { x: 0, y: 0, z: 400 };
  await openFirstTime({ ifcText, flatCount: 4, frameInfo: {
    ...defaultCoordinates, wasmRtcOffset: rtc, wasmRtcFrame: { ...rtc, needsShift: true },
    originShift: { x: 0, y: 30, z: 0 }, hasLargeCoordinates: true,
  } });
  await reopenFromOpfs();
  clearStoreyRoomsCache();
  const state = useViewerStore.getState;
  const model = state().models.get(MODEL)!;
  assert.ok(model.ifcDataStore && model.geometryResult);
  assert.equal(model.geometryResult.meshes.length, 0);
  assert.ok(!model.geometryResult.instancedGeometryAabbs?.size);
  const stored = [...storedFlatElements(state(), model)].find(row => row.globalId === 24);
  assert.equal(stored?.worldBox?.min[1], 430);
  assert.equal(stored?.worldBox?.max[1], 433);
  const ids = () => {
    const plane = buildStoreyWorkplane(state(), MODEL, STOREY, 0);
    assert.ok(!('refused' in plane));
    return storeyRoomGeometryIds(state(), MODEL, STOREY, plane).sort((a, b) => a - b);
  };
  assert.deepEqual(ids(), [21, 22, 23, 24]);
  const prepared = await prepareNativeRoomCommand(useViewerStore, MODEL, STOREY, COMMAND);
  try {
    assert.equal(prepared.result.candidates.length, 1);
    assert.deepEqual(corners(prepared.result.candidates[0].inner), ['0.1,0.1', '0.1,4.9', '7.9,0.1', '7.9,4.9']);
  } finally {
    prepared.dispose();
  }
  const edits = new MutablePropertyView(null, MODEL);
  configureMutationView(edits, model.ifcDataStore);
  assert.ok(edits.deleteEntity(24));
  const other = fixtureModel(OTHER, { idOffset: 100, entities: [{ expressId: 24, type: 'IfcWall' }] });
  useViewerStore.setState({ ...fixtureModels(model, other), mutationViews: new Map([[MODEL, edits]]) });
  assert.deepEqual(ids(), [21, 22, 23], 'the other model’s wall 24 cannot replace a deleted wall');
});

it('#14770 assistant rooms find the same room on a reopened model without remeshing or keeping flat meshes in memory', async (t) => {
  if (!ensureRoomWasm(t)) return;
  await openFirstTime();
  // First opening: remesh worker returns all 4 walls as on a live session.
  setRemeshClientFactory(async () => ({
    alive: true, setConfig() {}, dispose() {},
    styleWire: async () => ({ styleIds: new Uint32Array(), styleColors: new Uint8Array(), materialElementIds: new Uint32Array(), materialColorCounts: new Uint32Array(), materialColors: new Uint8Array() }),
    remesh: async () => ({ meshes: allWalls(), csgFailures: 0, ms: { prepass: 0, produce: 0 } }),
  }));
  const first = await prepareNativeRoomCommand(useViewerStore, MODEL, STOREY, COMMAND);
  const firstCandidates = first.result.candidates.map((c) => ({ grossArea: Math.round(c.grossArea * 100), corners: corners(c.inner) }));
  first.dispose();
  assert.equal(firstCandidates.length, 1);

  await reopenFromOpfs();
  let remeshCalls = 0;
  setRemeshClientFactory(async () => ({
    alive: true, setConfig() {}, dispose() {},
    styleWire: async () => { remeshCalls += 1; throw new Error('must not remesh unedited OPFS walls'); },
    remesh: async () => { remeshCalls += 1; throw new Error('must not remesh unedited OPFS walls'); },
  }));
  const reopened = await prepareNativeRoomCommand(useViewerStore, MODEL, STOREY, COMMAND);
  try {
    const reopenedCandidates = reopened.result.candidates.map((c) => ({ grossArea: Math.round(c.grossArea * 100), corners: corners(c.inner) }));
    assert.deepEqual(reopenedCandidates, firstCandidates);
    assert.equal(remeshCalls, 0, 'unedited walls on a reopened model are read from OPFS rather than remeshed');
    assert.equal(useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes.length, 0, 'flat meshes stay out of memory');
    const created = reopened.commit();
    assert.equal(created.created.length, 1);
  } finally {
    reopened.dispose();
  }
});

it('#14770, #14787 assistant rooms work on a turned reopened model like on a first opening, refuse an unreadable one, and invalidate a held preparation on turn', async (t) => {
  if (!ensureRoomWasm(t)) return;
  setRemeshClientFactory(async () => ({ // an ordinary model's walls are meshed anew first
    alive: true, setConfig() {}, dispose() {},
    styleWire: async () => ({ styleIds: new Uint32Array(), styleColors: new Uint8Array(), materialElementIds: new Uint32Array(), materialColorCounts: new Uint32Array(), materialColors: new Uint8Array() }),
    remesh: async () => ({ meshes: allWalls(), csgFailures: 0, ms: { prepass: 0, produce: 0 } }),
  }));
  const outline = async () => {
    const room = await prepareNativeRoomCommand(useViewerStore, MODEL, STOREY, COMMAND);
    try { return room.result.candidates.map(({ inner }) => corners(inner)); } finally { room.dispose(); }
  };
  await openFirstTime();
  const expected = await outline();
  assert.equal(expected.length, 1);
  for (const open of [openFirstTime, reopenFromOpfs]) {
    await open();
    await turnModel(MODEL, Math.PI / 2);
    assert.deepEqual(await outline(), expected, `${open.name}: in the storey's own plan a turn changes nothing`);
    modelRotationBaker.clear();
  }

  await reopenFromOpfs();
  const held = await prepareNativeRoomCommand(useViewerStore, MODEL, STOREY, COMMAND);
  try {
    await turnModel(MODEL, Math.PI / 4);
    assert.throws(() => held.validate(), /changed|turned|moved/i);
    assert.throws(() => held.commit(), /changed|turned|moved/i);
  } finally {
    held.dispose();
  }

  modelRotationBaker.clear();
  disk.files.set('cpu.bin', new ArrayBuffer(64));
  await reopenFromOpfs();
  await assert.rejects(prepareNativeRoomCommand(useViewerStore, MODEL, STOREY, COMMAND), /“rooms-reopen” could not be read/);
});

it('#14770 interactive storeyRooms reads reopened walls on demand and reports loading/unavailable honestly', async (t) => {
  if (!ensureRoomWasm(t)) return;
  await ensureSpaceWasm();
  await openFirstTime();
  const planeFirst = buildStoreyWorkplane(useViewerStore.getState(), MODEL, STOREY, 0);
  assert.ok(!('refused' in planeFirst));
  const firstRooms = storeyRooms(useViewerStore.getState(), MODEL, STOREY, planeFirst);
  assert.equal(firstRooms.status, 'ready');
  assert.equal(firstRooms.rooms.length, 1);

  await reopenFromOpfs();
  clearStoreyRoomsCache();
  const planeReopened = buildStoreyWorkplane(useViewerStore.getState(), MODEL, STOREY, 0);
  assert.ok(!('refused' in planeReopened));
  assert.deepEqual(storeyRoomGeometryIds(useViewerStore.getState(), MODEL, STOREY, planeReopened).sort((a, b) => a - b), [21, 22, 23, 24]);

  const initial = storeyRooms(useViewerStore.getState(), MODEL, STOREY, planeReopened);
  assert.equal(initial.status, 'loading');
  let ready: StoreyRooms = initial;
  for (let i = 0; i < 40 && ready.status === 'loading'; i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    ready = storeyRooms(useViewerStore.getState(), MODEL, STOREY, planeReopened);
  }
  assert.equal(ready.status, 'ready');
  assert.equal(ready.walls, 4);
  assert.equal(ready.rooms.length, 1);
  assert.deepEqual(corners(ready.rooms[0].inner), corners(firstRooms.rooms[0].inner));

  // Turned, it gives the rooms a first opening gives.
  const turnedRooms = async () => {
    await turnModel(MODEL, Math.PI / 2);
    clearStoreyRoomsCache();
    const plane = buildStoreyWorkplane(useViewerStore.getState(), MODEL, STOREY, 0);
    assert.ok(!('refused' in plane));
    const found = storeyRooms(useViewerStore.getState(), MODEL, STOREY, plane);
    assert.equal(found.status, 'ready');
    return found.rooms.map(({ inner }) => corners(inner));
  };
  const turned = await turnedRooms();
  assert.deepEqual(turned, [corners(firstRooms.rooms[0].inner)], 'in the storey\'s own plan a turn changes nothing');
  modelRotationBaker.clear();
  await openFirstTime();
  assert.deepEqual(await turnedRooms(), turned);
  modelRotationBaker.clear();

  disk.files.set('cpu.bin', new ArrayBuffer(64));
  await reopenFromOpfs();
  clearStoreyRoomsCache();
  const planeBroken = buildStoreyWorkplane(useViewerStore.getState(), MODEL, STOREY, 0);
  assert.ok(!('refused' in planeBroken));
  let broken = storeyRooms(useViewerStore.getState(), MODEL, STOREY, planeBroken);
  for (let i = 0; i < 40 && broken.status === 'loading'; i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    broken = storeyRooms(useViewerStore.getState(), MODEL, STOREY, planeBroken);
  }
  assert.equal(broken.status, 'unavailable');
  assert.match(broken.reason, /“rooms-reopen” could not be read/);
});

it('#14770 unchanged hover over a reopened storey does zero extra OPFS reads or instanced wall materializations', async (t) => {
  if (!ensureRoomWasm(t)) return;
  await ensureSpaceWasm();
  await openFirstTime();
  await reopenFromOpfs();
  clearStoreyRoomsCache();

  const plane = buildStoreyWorkplane(useViewerStore.getState(), MODEL, STOREY, 0);
  assert.ok(!('refused' in plane));
  let res = storeyRooms(useViewerStore.getState(), MODEL, STOREY, plane);
  for (let i = 0; i < 40 && res.status === 'loading'; i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    res = storeyRooms(useViewerStore.getState(), MODEL, STOREY, plane);
  }
  assert.equal(res.status, 'ready');

  // Spy on Scene.getInstancedMeshDataPieces: repeated hover calls must hit cache without rematerializing.
  const { getGlobalRenderer } = await import('../lib/renderer-ref.js');
  const scene = getGlobalRenderer()!.getScene();
  let materializeCalls = 0;
  const orig = scene.getInstancedMeshDataPieces.bind(scene);
  scene.getInstancedMeshDataPieces = (id: number) => {
    materializeCalls += 1;
    return orig(id);
  };
  try {
    // Prime wallsCache once, then verify repeated hover calls do zero mesh/instancing work.
    const { storeyWalls } = await import('../lib/rooms/storey-rooms.js');
    storeyWalls(useViewerStore.getState(), MODEL, STOREY, plane);
    const afterPrime = materializeCalls;
    for (let i = 0; i < 10; i++) {
      assert.equal(storeyRooms(useViewerStore.getState(), MODEL, STOREY, plane).status, 'ready');
      assert.equal(storeyWalls(useViewerStore.getState(), MODEL, STOREY, plane).length, 4);
    }
    assert.equal(materializeCalls, afterPrime, 'unchanged hover performs zero instanced wall materializations');
  } finally {
    scene.getInstancedMeshDataPieces = orig;
  }
});

it('#14770 editing raw Name/Description on a session-created element does not refuse a bound reopened export', async () => {
  await openFirstTime();
  await reopenFromOpfs();
  const store = useViewerStore.getState().models.get(MODEL)!.ifcDataStore!;
  const view = new MutablePropertyView(null, MODEL);
  view.setExpressIdWatermark(100);
  configureMutationView(view, store);
  const createdWall = view.createEntity('IfcWall', ['0999999999999999999999', null, 'New Wall', 'Old Desc']).expressId;
  const createdPoint = view.createEntity('IfcCartesianPoint', [[0, 0, 0]]).expressId;
  useViewerStore.setState({ mutationViews: new Map([[MODEL, view]]) });

  const bound = bindStoredModels([MODEL]);
  assert.ok(bound);
  view.setPositionalAttribute(createdWall, 2, 'Renamed Wall');
  view.setPositionalAttribute(createdWall, 3, 'Renamed Desc');
  assert.doesNotThrow(() => assertBoundInPlace(bound), 'positional Name/Description edits on a created IfcRoot element keep shapeRevision unchanged');

  view.setPositionalAttribute(createdPoint, 2, 5);
  assert.throws(() => assertBoundInPlace(bound), ModelShapesChangedError, 'positional edit on a created non-IfcRoot record still counts as shape-changing');
});

it('#14770/#14752 room tools started while stored scene data is still being read wait and then derive the same room', async (t) => {
  if (!ensureRoomWasm(t)) return;
  await ensureSpaceWasm();
  await openFirstTime();
  setRemeshClientFactory(async () => ({
    alive: true, setConfig() {}, dispose() {},
    styleWire: async () => ({ styleIds: new Uint32Array(), styleColors: new Uint8Array(), materialElementIds: new Uint32Array(), materialColorCounts: new Uint32Array(), materialColors: new Uint8Array() }),
    remesh: async () => ({ meshes: allWalls(), csgFailures: 0, ms: { prepass: 0, produce: 0 } }),
  }));
  const firstRoom = await prepareNativeRoomCommand(useViewerStore, MODEL, STOREY, COMMAND);
  const firstCorners = corners(firstRoom.result.candidates[0].inner);
  firstRoom.dispose();
  setRemeshClientFactory(null);

  await reopenFromOpfs();
  const reopenedModel = useViewerStore.getState().models.get(MODEL)!;
  const plane = buildStoreyWorkplane(useViewerStore.getState(), MODEL, STOREY, 0);
  assert.ok(!('refused' in plane));
  clearStoreyRoomsCache();

  // Simulate #14752's early-draw window: GPU scene is drawn, store has no data/geometry yet.
  useViewerStore.setState({
    models: new Map([[MODEL, { ...reopenedModel, ifcDataStore: null, geometryResult: null }]]),
    ifcDataStore: null,
    geometryResult: null,
  });
  const endRead = storedSceneDrawn({ id: MODEL, name: MODEL });
  let settled = false;
  try {
    assert.equal(storeyRooms(useViewerStore.getState(), MODEL, STOREY, plane).status, 'loading');
    const pending = prepareNativeRoomCommand(useViewerStore, MODEL, STOREY, COMMAND).then((prepared) => {
      settled = true;
      return prepared;
    });
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.equal(settled, false, 'room command waits while storedSceneRead is active');

    useViewerStore.setState({
      models: new Map([[MODEL, reopenedModel]]),
      ifcDataStore: reopenedModel.ifcDataStore,
      geometryResult: reopenedModel.geometryResult,
    });
    endRead(true);

    const prepared = await pending;
    try {
      assert.equal(prepared.result.candidates.length, 1);
      assert.deepEqual(corners(prepared.result.candidates[0].inner), firstCorners);
    } finally {
      prepared.dispose();
    }

    let ready: StoreyRooms = storeyRooms(useViewerStore.getState(), MODEL, STOREY, plane);
    for (let i = 0; i < 40 && ready.status === 'loading'; i++) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      ready = storeyRooms(useViewerStore.getState(), MODEL, STOREY, plane);
    }
    assert.equal(ready.status, 'ready');
    assert.equal(ready.walls, 4);
    assert.deepEqual(corners(ready.rooms[0].inner), firstCorners);
  } finally {
    endRead(true);
  }
});

it('#14770/#14752 room tools clear loading and refuse cleanly when an in-flight stored scene read is withdrawn', async (t) => {
  if (!ensureRoomWasm(t)) return;
  await ensureSpaceWasm();
  await openFirstTime();
  await reopenFromOpfs();
  const reopenedModel = useViewerStore.getState().models.get(MODEL)!;
  const plane = buildStoreyWorkplane(useViewerStore.getState(), MODEL, STOREY, 0);
  assert.ok(!('refused' in plane));
  clearStoreyRoomsCache();

  useViewerStore.setState({
    models: new Map([[MODEL, { ...reopenedModel, ifcDataStore: null, geometryResult: null }]]),
    ifcDataStore: null,
    geometryResult: null,
  });
  const endRead = storedSceneDrawn({ id: MODEL, name: MODEL });
  try {
    assert.equal(storeyRooms(useViewerStore.getState(), MODEL, STOREY, plane).status, 'loading');
    const pending = prepareNativeRoomCommand(useViewerStore, MODEL, STOREY, COMMAND);
    endRead(false);

    await assert.rejects(pending, ModelShapesChangedError);
    assert.equal(storeyRooms(useViewerStore.getState(), MODEL, STOREY, plane).status, 'noWalls');
  } finally {
    endRead(false);
  }
});

it('#14770 all-instanced reopened model keeps exact room outlines when rotated about a pivot and translated', async (t) => {
  if (!ensureRoomWasm(t)) return;
  await ensureSpaceWasm();
  await openFirstTime({ flatCount: 0 });
  const basePlane = buildStoreyWorkplane(useViewerStore.getState(), MODEL, STOREY, 0);
  assert.ok(!('refused' in basePlane));
  const firstRooms = storeyRooms(useViewerStore.getState(), MODEL, STOREY, basePlane);
  assert.equal(firstRooms.status, 'ready');
  assert.equal(firstRooms.rooms.length, 1);
  const expectedCorners = corners(firstRooms.rooms[0].inner);

  const scene = await reopenFromOpfs();
  clearStoreyRoomsCache();
  const angle = Math.PI / 2;
  const pivot: [number, number, number] = [2, 1, 0];
  const translation: [number, number, number] = [3, -2, 0];
  scene.setModelRotation(0, angle, toRenderTranslation(pivot));
  scene.setModelTranslation(0, toRenderTranslation(translation));
  useViewerStore.setState({
    modelPlacement: importPlacements(
      emptyPlacementState(),
      new Map([[MODEL, { translation, rotation: { angle, pivot }, locked: false }]]),
    ),
  });

  const turnedPlane = buildStoreyWorkplane(useViewerStore.getState(), MODEL, STOREY, 0);
  assert.ok(!('refused' in turnedPlane));
  let turned = storeyRooms(useViewerStore.getState(), MODEL, STOREY, turnedPlane);
  for (let i = 0; i < 40 && turned.status === 'loading'; i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    turned = storeyRooms(useViewerStore.getState(), MODEL, STOREY, turnedPlane);
  }
  assert.equal(turned.status, 'ready');
  assert.equal(turned.walls, 4);
  assert.equal(turned.rooms.length, 1);
  assert.deepEqual(corners(turned.rooms[0].inner), expectedCorners);

  const prepared = await prepareNativeRoomCommand(useViewerStore, MODEL, STOREY, COMMAND);
  try {
    assert.equal(prepared.result.candidates.length, 1);
    assert.deepEqual(corners(prepared.result.candidates[0].inner), expectedCorners);
  } finally {
    prepared.dispose();
  }
});

it('#14787 repeated walls of a turned model give the same room while the models are being aligned again', async (t) => {
  if (!ensureRoomWasm(t)) return;
  await ensureSpaceWasm();
  await openFirstTime({ flatCount: 0 });
  await reopenFromOpfs();
  await turnModel(MODEL, Math.PI / 2, [2, 1, 0]);
  const plane = buildStoreyWorkplane(useViewerStore.getState(), MODEL, STOREY, 0);
  assert.ok(!('refused' in plane));
  const found = async (kept = false) => {
    if (!kept) clearStoreyRoomsCache(); // as in a Room tool that is opened now
    const rooms = storeyRooms(useViewerStore.getState(), MODEL, STOREY, plane);
    assert.equal(rooms.status, 'ready');
    return { walls: rooms.walls, rooms: rooms.rooms.map(({ inner }) => corners(inner)) };
  };
  const before = await found();
  assert.deepEqual([before.walls, before.rooms.length], [4, 1]);
  // A re-align takes the turns out of the drawn shapes, and waits in between (for a coordinate system, for instance).
  assert.deepEqual(await withModelRotationsUnbaked(() => found()), before, 'during');
  assert.deepEqual(await found(true), before, 'what the tool keeps from then');
  assert.deepEqual(await found(), before, 'afterwards');
  await assert.rejects(withModelRotationsUnbaked(() => Promise.reject(new Error('no coordinate system'))), /no coordinate system/);
  assert.deepEqual(await found(), before, 'after one that failed');
});

it('#14787 memory that runs out at the end of a re-align does not displace a room, and the repeated walls are turned again with the next change', async (t) => {
  if (!ensureRoomWasm(t)) return;
  await ensureSpaceWasm();
  await openFirstTime(); // three ordinary walls and a repeated one
  await reopenFromOpfs();
  await turnModel(MODEL, Math.PI / 2, [2, 1, 0]);
  const plane = buildStoreyWorkplane(useViewerStore.getState(), MODEL, STOREY, 0);
  assert.ok(!('refused' in plane));
  const room = () => {
    clearStoreyRoomsCache();
    const rooms = storeyRooms(useViewerStore.getState(), MODEL, STOREY, plane);
    assert.equal(rooms.status, 'ready');
    return [rooms.walls, ...rooms.rooms.map(({ inner }) => corners(inner))];
  };
  const before = room(), drawn = await shapes();
  assert.equal(before.length, 2, 'one room');
  const stop = subscribeModelRotationSync(), clone = globalThis.structuredClone;
  const failing = t.mock.method(globalThis, 'structuredClone', (value: unknown) => clone(value));
  try {
    await assert.rejects(withModelRotationsUnbaked(async () => {
      failing.mock.mockImplementation(() => { throw new RangeError('Array buffer allocation failed'); });
    }), RangeError);
    assert.notDeepEqual(await shapes(), drawn, 'the model stands unturned');
    assert.deepEqual(room(), before);
    failing.mock.restore();
    useViewerStore.getState().updateModel(MODEL, {});
    assert.deepEqual(await shapes(), drawn, 'all walls are turned again');
    assert.deepEqual(room(), before);
  } finally { failing.mock.restore(); stop(); }
});

/** Two turned models of repeated walls only. Rooms are read with what the tool kept, unless `fresh`. */
async function twoTurnedModels() {
  await openFirstTime({ flatCount: 0 });
  const scene = await reopenFromOpfs();
  const { models } = useViewerStore.getState(), first = models.get(MODEL)!;
  federationRegistry.registerModel(MODEL, 25);
  const idOffset = federationRegistry.registerModel(OTHER, 25);
  const other = { ...fixtureModel(OTHER, { idOffset }), ifcDataStore: { ...first.ifcDataStore! }, maxExpressId: 25,
    geometryResult: { meshes: [], coordinateInfo: defaultCoordinates, totalVertices: 0, totalTriangles: 0 } };
  useViewerStore.setState({ models: new Map(models).set(OTHER, other) });
  scene.addInstancedShard(device, decodeInstancedShard(repeatedWalls(allWalls(), idOffset)), modelIndices(useViewerStore.getState().models).get(OTHER)!);
  await turnModel(MODEL, Math.PI / 2, [2, 1, 0]);
  await turnModel(OTHER, Math.PI / 6, [1, 3, 0]);
  const planes = new Map([MODEL, OTHER].map((id) => [id, buildStoreyWorkplane(useViewerStore.getState(), id, STOREY, 0)]));
  const room = (id: string, fresh = false) => {
    if (fresh) clearStoreyRoomsCache();
    const plane = planes.get(id)!;
    assert.ok(!('refused' in plane));
    const found = storeyRooms(useViewerStore.getState(), id, STOREY, plane);
    return found.status === 'ready' ? { walls: found.walls, rooms: found.rooms.map(({ inner }) => corners(inner)) } : found.status;
  };
  const indices = [MODEL, OTHER].map((id) => modelIndices(useViewerStore.getState().models).get(id)!);
  const headings = () => indices.map((index) => scene.getModelRotation(index));
  return { scene, indices, room, headings, planes };
}

for (const [when, fail] of [
  ['a re-align', () => withModelRotationsUnbaked(async () => {})],
  ['an ordinary turn', async () => useViewerStore.getState().setModelRotation([MODEL, OTHER], { angle: 1, pivot: [4, 4, 0] })],
] as const) {
  for (const halfway of [false, true]) {
    it(`#14787 memory that runs out ${halfway ? 'within' : 'before'} the second of two models at the end of ${when} displaces no room, then or later`, async (t) => {
      if (!ensureRoomWasm(t)) return;
      await ensureSpaceWasm();
      const { scene, indices, room, headings } = await twoTurnedModels();
      const before = room(MODEL, true);
      assert.ok(typeof before !== 'string');
      assert.deepEqual([before.walls, before.rooms.length], [4, 1]);
      assert.deepEqual(room(OTHER, true), before);
      const stop = subscribeModelRotationSync(), turn = scene.setModelRotation.bind(scene);
      const placed = (scene as unknown as { modelTranslations: { placeInstances(...args: unknown[]): boolean } }).modelTranslations;
      const place = placed.placeInstances.bind(placed);
      let full = false, shapesTurned = 0;
      t.mock.method(scene, 'setModelRotation', (...args: Parameters<Scene['setModelRotation']>) => {
        full = args[0] === indices[1] && args[1] !== 0;
        shapesTurned = 0;
        if (full && !halfway) throw new RangeError('Array buffer allocation failed');
        return turn(...args);
      });
      t.mock.method(placed, 'placeInstances', (...args: unknown[]) => {
        if (full && ++shapesTurned === 3) throw new RangeError('Array buffer allocation failed');
        return place(...args);
      });
      try {
        await assert.rejects(fail, RangeError);
        for (const fresh of [false, true]) {
          assert.deepEqual(room(MODEL, fresh), before, 'the model that was turned');
          assert.deepEqual(room(OTHER, fresh), halfway ? 'unavailable' : before, 'the one that was not, or only in part');
        }
        room(MODEL); // the tool keeps the last one it was asked for
        t.mock.restoreAll();
        useViewerStore.getState().updateModel(OTHER, {});
        assert.deepEqual(headings().map((yaw) => yaw?.angle), [MODEL, OTHER].map((id) => useViewerStore.getState().modelPlacement.placements.get(id)?.rotation.angle));
        for (const id of [MODEL, OTHER, MODEL]) for (const fresh of [false, true]) assert.deepEqual(room(id, fresh), before, `${id} after the next change`);
      } finally { t.mock.restoreAll(); stop(); }
    });
  }
}

it('#14787 a turn that is taken back only in part when memory runs out is taken back completely with the next change', async (t) => {
  if (!ensureRoomWasm(t)) return;
  await ensureSpaceWasm();
  const { scene, room, headings, planes } = await twoTurnedModels();
  const before = room(OTHER, true);
  assert.ok(typeof before !== 'string');
  const placed = (scene as unknown as { modelTranslations: { placeInstances(...args: unknown[]): boolean } }).modelTranslations;
  const place = placed.placeInstances.bind(placed), stop = subscribeModelRotationSync();
  let shapesTurned = 0;
  t.mock.method(placed, 'placeInstances', (...args: unknown[]) => {
    if (++shapesTurned === 3) throw new RangeError('Array buffer allocation failed');
    return place(...args);
  });
  try {
    assert.throws(() => useViewerStore.setState(({ modelPlacement }) => {
      const placements = new Map(modelPlacement.placements), other = placements.get(OTHER)!;
      placements.set(OTHER, { ...other, rotation: { angle: 0, pivot: [0, 0, 0] } });
      return { modelPlacement: { ...modelPlacement, placements, revision: modelPlacement.revision + 1 } };
    }), RangeError);
    assert.equal(headings()[1], null, 'the scene names no turn already');
    planes.set(OTHER, buildStoreyWorkplane(useViewerStore.getState(), OTHER, STOREY, 0)); // it stands with the heading
    assert.equal(room(OTHER), 'unavailable');
    t.mock.restoreAll();
    useViewerStore.getState().updateModel(OTHER, {});
    for (const fresh of [false, true]) assert.deepEqual(room(OTHER, fresh), before);
  } finally { t.mock.restoreAll(); stop(); }
});

const moved: InstanceAlignment = { frame: { map: (x, y, z) => [x + 100, y, z] }, oversized: new Set() };
/** Exploded view lifts the storey by half a metre: in the scene, and in the record of what the scene holds. */
function liftStorey(): void {
  const scene = getGlobalRenderer()?.getScene(), walls = [21, 22, 23, 24];
  for (const id of walls) assert.ok(scene?.translateInstancedEntity?.(id, [0, 0.5, 0]));
  useViewerStore.setState({ appliedEntityLevelOffsets: new Map([[MODEL, { store: useViewerStore.getState().models.get(MODEL)!.ifcDataStore!,
    offsets: new Map(walls.map((id) => [id, 0.5])), geometryRefs: new Map() }]]) });
}
const aligned = (instanceAlignment: InstanceAlignment | undefined) => () => useViewerStore.getState().updateModel(MODEL, { instanceAlignment });
for (const [what, before, change] of [
  ['the frame of another reference model', () => {}, aligned(moved)],
  ['its own frame again', aligned(moved), aligned(undefined)],
  ['the frame of another reference model, with its storey lifted in Exploded view,', liftStorey, aligned(moved)],
  ['another place', () => {}, () => useViewerStore.setState(({ modelPlacement }) => ({ modelPlacement: { ...modelPlacement, revision: modelPlacement.revision + 1,
    placements: new Map([[MODEL, { ...placementFor(modelPlacement, MODEL), translation: [30, 0, 0] as [number, number, number] }]]) } }))],
] as const) {
  it(`#14787 an unturned model whose repeated walls got only in part to ${what} has no rooms until the next change completes it`, async (t) => {
    if (!ensureRoomWasm(t)) return;
    await ensureSpaceWasm();
    /** The walls and the drawn shapes at the end; with `full`, memory runs out at the third wall of the change. */
    const run = async (full: boolean) => {
      await openFirstTime({ flatCount: 0 });
      const scene = await reopenFromOpfs(), renderer = getGlobalRenderer();
      assert.ok(renderer);
      Object.assign(renderer, { setModelTranslation: scene.setModelTranslation.bind(scene) });
      const stopTurns = subscribeModelRotationSync();
      const stopMoves = useViewerStore.subscribe((state, previous) => { syncModelPlacements(renderer, state, modelIndices(state.models), previous); });
      try {
        before();
        const plane = buildStoreyWorkplane(useViewerStore.getState(), MODEL, STOREY, 0);
        assert.ok(!('refused' in plane));
        const walls = () => storeyWalls(useViewerStore.getState(), MODEL, STOREY, plane).map((wall) => wall.corners);
        const status = () => storeyRooms(useViewerStore.getState(), MODEL, STOREY, plane).status;
        const read = async () => { // the stored copy is read first
          for (let i = 0; i < 100 && status() === 'loading'; i++) await new Promise((resolve) => setTimeout(resolve, 5));
          return walls();
        };
        assert.deepEqual([(await read()).length, status()], [4, 'ready']);
        if (full) {
          const placed = (scene as unknown as { modelTranslations: { placeInstances(...args: unknown[]): boolean } }).modelTranslations;
          const place = placed.placeInstances.bind(placed);
          let placings = 0;
          t.mock.method(placed, 'placeInstances', (...args: unknown[]) => {
            if (++placings === 3) throw new RangeError('Array buffer allocation failed');
            return place(...args);
          });
          assert.throws(change, RangeError);
          for (let i = 0; i < 2; i++) { // what the tool kept, and a tool opened now
            assert.deepEqual([await read(), status()], [[], 'unavailable']);
            clearStoreyRoomsCache();
          }
          await read();
          t.mock.restoreAll();
        } else change();
        useViewerStore.getState().updateModel(MODEL, {});
        const kept = walls();
        clearStoreyRoomsCache();
        assert.deepEqual(await read(), kept);
        return { kept, drawn: await shapes() };
      } finally { t.mock.restoreAll(); stopMoves(); stopTurns(); }
    };
    const expected = await run(false);
    assert.equal(expected.kept.length, 4);
    assert.deepEqual(await run(true), expected);
  });
}

for (const [what, fail] of [
  ['before the first of two models is moved', 'offset before'],
  ['while the first of two models is moved', 'offset halfway'],
  ['while they are turned in the same step, and again with the next move', 'turn'],
] as const) {
  it(`#14787 memory that runs out ${what} leaves no model at an old place after the next change`, async (t) => {
    if (!ensureRoomWasm(t)) return;
    await ensureSpaceWasm();
    const { scene, indices } = await twoTurnedModels(), renderer = getGlobalRenderer();
    assert.ok(renderer);
    const move = scene.setModelTranslation.bind(scene), turn = scene.setModelRotation.bind(scene);
    let full = false;
    Object.assign(renderer, { setModelTranslation: (...args: Parameters<Scene['setModelTranslation']>) => {
      if (full && fail !== 'offset halfway') throw new RangeError('Array buffer allocation failed');
      return move(...args);
    }, setPointCloudTranslation: ({ id }: { id: number }, offset: readonly number[]) => { clouds.set(id, offset); } });
    const clouds = new Map<number, readonly number[]>();
    [MODEL, OTHER].forEach((id, i) => useViewerStore.getState().updateModel(id, { pointCloudHandleId: 70 + i })); // each has a scan too
    const placed = (scene as unknown as { modelTranslations: { placeInstances(...args: unknown[]): boolean } }).modelTranslations;
    const place = placed.placeInstances.bind(placed);
    let placings = 0;
    t.mock.method(placed, 'placeInstances', (...args: unknown[]) => {
      if (full && fail === 'offset halfway' && ++placings === 3) throw new RangeError('Array buffer allocation failed');
      return place(...args);
    });
    t.mock.method(scene, 'setModelRotation', (...args: Parameters<Scene['setModelRotation']>) => {
      if (full && fail === 'turn') throw new RangeError('Array buffer allocation failed');
      return turn(...args);
    });
    const stopTurns = subscribeModelRotationSync();
    const stopMoves = useViewerStore.subscribe((state, previous) => {
      if (state.modelPlacement !== previous.modelPlacement) syncModelPlacements(renderer, state, modelIndices(state.models), previous);
    });
    const change = (x: number, angle?: number) => useViewerStore.setState(({ modelPlacement }) => ({ modelPlacement: { ...modelPlacement, revision: modelPlacement.revision + 1,
      placements: new Map([MODEL, OTHER].map((id) => {
        const now = placementFor(modelPlacement, id);
        return [id, { ...now, translation: [x, 0, 0] as [number, number, number], rotation: angle === undefined ? now.rotation : { ...now.rotation, angle } }];
      })) } }));
    try {
      full = true;
      assert.throws(() => change(30, fail === 'turn' ? 1 : undefined), RangeError);
      if (fail === 'turn') assert.throws(() => change(35), RangeError); // not told of the first offset, and now this one
      full = false;
      useViewerStore.getState().updateModel(OTHER, {}); // no move: the offsets are made good all the same
      const { placements } = useViewerStore.getState().modelPlacement;
      for (const [i, id] of [MODEL, OTHER].entries()) {
        const { translation, rotation } = placements.get(id)!;
        assert.deepEqual(scene.getModelTranslation(indices[i]).map((v) => v || 0), toRenderTranslation(translation).map((v) => v || 0), `${id} is drawn at its place`);
        assert.deepEqual(clouds.get(70 + i)?.map((v) => v || 0), toRenderTranslation(translation).map((v) => v || 0), `and so is the scan of ${id}`);
        assert.equal(scene.getModelRotation(indices[i])?.angle, rotation.angle);
      }
      const drawn = await shapes();
      stopMoves();
      stopTurns();
      // The same end without a failure, in a new scene.
      const { modelPlacement } = useViewerStore.getState();
      t.mock.restoreAll();
      const other = await twoTurnedModels();
      const again = getGlobalRenderer()!;
      Object.assign(again, { setModelTranslation: other.scene.setModelTranslation.bind(other.scene) });
      useViewerStore.setState({ modelPlacement });
      syncModelPlacements(again, useViewerStore.getState(), modelIndices(useViewerStore.getState().models));
      assert.deepEqual(drawn, await shapes());
    } finally { full = false; t.mock.restoreAll(); stopMoves(); stopTurns(); }
  });
}

it('#14787 a Room tool that is open while the reference model changes does not keep repeated walls at their old place', async (t) => {
  if (!ensureRoomWasm(t)) return;
  await ensureSpaceWasm();
  const { room } = await twoTurnedModels();
  const plane = buildStoreyWorkplane(useViewerStore.getState(), MODEL, STOREY, 0);
  assert.ok(!('refused' in plane));
  const walls = () => storeyWalls(useViewerStore.getState(), MODEL, STOREY, plane).map((wall) => wall.corners);
  const old = walls();
  assert.equal(old.length, 4);
  let told = 0;
  const stop = subscribeModelRotationSync(), leave = subscribeStoredRoomMeshes(() => { told++; });
  try {
    await withModelRotationsUnbaked(async () => {
      useViewerStore.getState().updateModel(MODEL, { instanceAlignment: { frame: { map: (x, y, z) => [x + 100, y, z] }, oversized: new Set() } });
      useViewerStore.setState(({ modelPlacement }) => ({ modelPlacement: { ...modelPlacement, revision: modelPlacement.revision + 1 } })); // as `commitRealignmentFrame` does
      assert.deepEqual([room(MODEL), walls()], ['unavailable', []], 'not drawn in the new frame yet');
      told = 0;
    });
    assert.ok(told > 0, 'the tool reads again');
    const kept = walls();
    clearStoreyRoomsCache();
    assert.deepEqual(kept, walls());
    assert.equal(kept.length, 4);
    assert.notDeepEqual(kept, old);
  } finally { leave(); stop(); }
});

it('#14770 reassigning a stored flat proxy to IfcWall refreshes the cached room subset without remeshing', async (t) => {
  if (!ensureRoomWasm(t)) return;
  await ensureSpaceWasm();
  const proxyWallIfc = IFC_TEXT.replace(
    "#24=IFCWALL('0000000000000000000024',$,'Wall 4',$,$,#7,$,$,.STANDARD.);",
    "#24=IFCBUILDINGELEMENTPROXY('0000000000000000000024',$,'Wall 4',$,$,#7,$,$,.ELEMENT.);",
  );
  await openFirstTime({
    ifcText: proxyWallIfc,
    flatCount: 4,
    wallTypes: ['IfcWall', 'IfcWall', 'IfcWall', 'IfcBuildingElementProxy'],
  });
  await reopenFromOpfs();
  clearStoreyRoomsCache();

  const plane = buildStoreyWorkplane(useViewerStore.getState(), MODEL, STOREY, 0);
  assert.ok(!('refused' in plane));
  let beforeRetype = storeyRooms(useViewerStore.getState(), MODEL, STOREY, plane);
  for (let i = 0; i < 40 && beforeRetype.status === 'loading'; i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    beforeRetype = storeyRooms(useViewerStore.getState(), MODEL, STOREY, plane);
  }
  assert.equal(beforeRetype.status, 'ready');
  assert.equal(beforeRetype.walls, 3, 'proxy wall is initially excluded');
  assert.equal(beforeRetype.rooms.length, 0);

  const store = useViewerStore.getState().models.get(MODEL)!.ifcDataStore!;
  const view = new MutablePropertyView(null, MODEL);
  view.setExpressIdWatermark(100);
  configureMutationView(view, store);
  view.setEntityType(24, 'IfcWall');
  useViewerStore.setState((s) => ({
    mutationViews: new Map([[MODEL, view]]),
    mutationVersion: s.mutationVersion + 1,
  }));

  let afterRetype = storeyRooms(useViewerStore.getState(), MODEL, STOREY, plane);
  for (let i = 0; i < 40 && afterRetype.status === 'loading'; i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    afterRetype = storeyRooms(useViewerStore.getState(), MODEL, STOREY, plane);
  }
  assert.equal(afterRetype.status, 'ready');
  assert.equal(afterRetype.walls, 4, 'reassigned stored flat wall is included after cache refresh');
  assert.equal(afterRetype.rooms.length, 1);
});

it('#14770 editing a non-product source geometry record remeshes storey room inputs instead of reusing stale OPFS walls', async (t) => {
  if (!ensureRoomWasm(t)) return;
  await openFirstTime();
  await reopenFromOpfs();

  const store = useViewerStore.getState().models.get(MODEL)!.ifcDataStore!;
  const view = new MutablePropertyView(null, MODEL);
  view.setExpressIdWatermark(100);
  configureMutationView(view, store);
  // Positional edit on a source IfcCartesianPoint (#6) is shape-changing but expandAffectedSet does not map it to walls.
  view.setPositionalAttribute(6, 0, [1, 0, 0]);
  useViewerStore.setState((s) => ({
    mutationViews: new Map([[MODEL, view]]),
    mutationVersion: s.mutationVersion + 1,
  }));

  const resizedBox: Array<[[number, number], [number, number]]> = [
    [[0, 0], [10, 0]],
    [[10, 0], [10, 5]],
    [[10, 5], [0, 5]],
    [[0, 5], [0, 0]],
  ];
  const resizedWalls = resizedBox.map(([a, b], i) => wallMesh(21 + i, a, b, 0, 3, 0.2));
  const remeshedIds: number[] = [];
  setRemeshClientFactory(async () => ({
    alive: true, setConfig() {}, dispose() {},
    styleWire: async () => ({ styleIds: new Uint32Array(), styleColors: new Uint8Array(), materialElementIds: new Uint32Array(), materialColorCounts: new Uint32Array(), materialColors: new Uint8Array() }),
    remesh: async (req) => {
      remeshedIds.push(...req.targets);
      return { meshes: resizedWalls, csgFailures: 0, ms: { prepass: 0, produce: 0 } };
    },
  }));

  const prepared = await prepareNativeRoomCommand(useViewerStore, MODEL, STOREY, COMMAND);
  try {
    assert.deepEqual([...new Set(remeshedIds)].sort((a, b) => a - b), [21, 22, 23, 24], 'storey walls were remeshed');
    assert.equal(prepared.result.candidates.length, 1);
    assert.ok(prepared.result.candidates[0].grossArea > 40, 'room uses remeshed 10x5 wall dimensions instead of old OPFS walls');
  } finally {
    prepared.dispose();
  }
});

it('#14770/#14752 room wait is scoped to the target model and honours per-command AbortSignal', async (t) => {
  if (!ensureRoomWasm(t)) return;
  await ensureSpaceWasm();
  await openFirstTime();
  await reopenFromOpfs();
  const reopenedModel = useViewerStore.getState().models.get(MODEL)!;
  const plane = buildStoreyWorkplane(useViewerStore.getState(), MODEL, STOREY, 0);
  assert.ok(!('refused' in plane));

  const bounded = <T,>(promise: Promise<T>, label: string, ms = 2000): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([
      promise,
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out: ${label}`)), ms); }),
    ]).finally(() => { if (timer) clearTimeout(timer); });
  };

  // 1. Resident/reopened model A is unaffected by an unrelated pending/withdrawn model B.
  const endB = storedSceneDrawn({ id: 'other-b', name: 'other-b' });
  try {
    const prepA = await bounded(prepareNativeRoomCommand(useViewerStore, MODEL, STOREY, COMMAND), 'resident A blocked on unrelated B');
    try {
      assert.equal(prepA.result.candidates.length, 1, 'target A prepares immediately while unrelated B is pending');
    } finally {
      prepA.dispose();
    }
    // An empty non-reopening model ID does not falsely report loading due to unrelated B.
    assert.notEqual(storeyRooms(useViewerStore.getState(), 'absent-model', STOREY, plane).status, 'loading');
    endB(false);
    const prepAfterBWithdraw = await bounded(prepareNativeRoomCommand(useViewerStore, MODEL, STOREY, COMMAND), 'resident A after B withdraw');
    try {
      assert.equal(prepAfterBWithdraw.result.candidates.length, 1, 'target A succeeds after unrelated B withdraws');
    } finally {
      prepAfterBWithdraw.dispose();
    }
  } finally {
    endB(false);
  }

  // 2. Target A in early-draw waits through unrelated B withdrawal, aborts one waiter independently, and succeeds for another waiter on publish.
  useViewerStore.setState({
    models: new Map([
      [MODEL, { ...reopenedModel, ifcDataStore: null, geometryResult: null }],
      ['other-b', { ...fixtureModel('other-b', { idOffset: 100 }), ifcDataStore: null, geometryResult: null }],
    ]),
    ifcDataStore: null,
    geometryResult: null,
  });
  const endA = storedSceneDrawn({ id: MODEL, name: MODEL });
  const endB2 = storedSceneDrawn({ id: 'other-b', name: 'other-b' });
  try {
    // Already-aborted command rejects immediately without waiting on target A.
    const preAborted = new AbortController();
    const preReason = new Error('pre-aborted');
    preAborted.abort(preReason);
    await assert.rejects(
      bounded(prepareNativeRoomCommand(useViewerStore, MODEL, STOREY, { ...COMMAND, signal: preAborted.signal }), 'pre-aborted command blocked'),
      (err: unknown) => err === preReason,
    );

    const abortOne = new AbortController();
    const cancelReason = new Error('cancelled waiter 1');
    let waiter2Settled = false;
    const waiter1 = prepareNativeRoomCommand(useViewerStore, MODEL, STOREY, { ...COMMAND, signal: abortOne.signal });
    const waiter2 = prepareNativeRoomCommand(useViewerStore, MODEL, STOREY, COMMAND).then((res) => {
      waiter2Settled = true;
      return res;
    });

    // Unrelated B withdraws while A stays pending: waiter2 must keep waiting, not fail with B's error.
    endB2(false);
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.equal(waiter2Settled, false, 'target A waiter continues waiting after unrelated B withdraws');

    // Aborting waiter1 releases only waiter1 immediately while waiter2 continues waiting.
    abortOne.abort(cancelReason);
    await assert.rejects(bounded(waiter1, 'aborted waiter1 blocked'), (err: unknown) => err === cancelReason);
    assert.equal(waiter2Settled, false, 'aborting one waiter leaves another waiter pending on target A');

    // Publishing target A resolves waiter2 with the full room candidate.
    useViewerStore.setState({
      models: new Map([[MODEL, reopenedModel]]),
      ifcDataStore: reopenedModel.ifcDataStore,
      geometryResult: reopenedModel.geometryResult,
    });
    endA(true);
    const prepared2 = await bounded(waiter2, 'waiter2 after A publish');
    try {
      assert.equal(prepared2.result.candidates.length, 1, 'remaining waiter succeeds once target A publishes');
    } finally {
      prepared2.dispose();
    }
  } finally {
    endB2(false);
    endA(true);
  }

  // 3. Target A withdrawal rejects immediately with A's ModelShapesChangedError even when unrelated B withdraws first and C stays pending.
  useViewerStore.setState({
    models: new Map([[MODEL, { ...reopenedModel, ifcDataStore: null, geometryResult: null }]]),
    ifcDataStore: null,
    geometryResult: null,
  });
  const endA3 = storedSceneDrawn({ id: MODEL, name: MODEL });
  const endB3 = storedSceneDrawn({ id: 'other-b', name: 'other-b' });
  const endC3 = storedSceneDrawn({ id: 'other-c', name: 'other-c' });
  try {
    const waitingA = prepareNativeRoomCommand(useViewerStore, MODEL, STOREY, COMMAND);
    endB3(false);
    endA3(false);
    await assert.rejects(
      bounded(waitingA, 'target A withdrawal blocked on unrelated C'),
      (err: unknown) => err instanceof ModelShapesChangedError && err.modelId === MODEL,
      'target A rejects immediately with its own ModelShapesChangedError while unrelated C stays pending',
    );
  } finally {
    endB3(false);
    endA3(false);
    endC3(false);
  }

  // 4. A new same-ID storedSceneRead started mid-flight (after initial wait, during remesh) rejects immediately as stale without blocking.
  useViewerStore.setState({
    models: new Map([[MODEL, reopenedModel]]),
    ifcDataStore: reopenedModel.ifcDataStore,
    geometryResult: reopenedModel.geometryResult,
  });
  const midStore = reopenedModel.ifcDataStore!;
  const midView = new MutablePropertyView(null, MODEL);
  midView.setExpressIdWatermark(100);
  configureMutationView(midView, midStore);
  midView.setPositionalAttribute(6, 0, [1, 0, 0]);
  useViewerStore.setState((s) => ({
    mutationViews: new Map([[MODEL, midView]]),
    mutationVersion: s.mutationVersion + 1,
  }));
  let midReadStarted = false;
  let endMidRead: (published: boolean) => void = () => {};
  setRemeshClientFactory(async () => ({
    alive: true, setConfig() {}, dispose() {},
    styleWire: async () => ({ styleIds: new Uint32Array(), styleColors: new Uint8Array(), materialElementIds: new Uint32Array(), materialColorCounts: new Uint32Array(), materialColors: new Uint8Array() }),
    remesh: async () => {
      // Simulate a same-ID reload starting right before readRoomModelMeshes runs.
      midReadStarted = true;
      endMidRead = storedSceneDrawn({ id: MODEL, name: MODEL });
      return { meshes: allWalls(), csgFailures: 0, ms: { prepass: 0, produce: 0 } };
    },
  }));
  try {
    await assert.rejects(
      bounded(prepareNativeRoomCommand(useViewerStore, MODEL, STOREY, COMMAND), 'mid-flight same-ID storedSceneRead blocked'),
      /changed while the result was being prepared/,
      'mid-flight same-ID storedSceneRead rejects immediately as stale without blocking',
    );
    assert.equal(midReadStarted, true, 'remesh triggered the mid-flight storedSceneRead');
  } finally {
    setRemeshClientFactory(null);
    endMidRead(false);
  }
});
