/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Repeated parts of a federated model follow its alignment (#14862).
 *
 * Every file holds the same body twice in the same place: once as an ordinary
 * mesh, once as a GPU-instanced occurrence. The alignment rewrites the first
 * vertex by vertex, so wherever the second ends up, it has to be on top of the
 * first. The kernel is a stand-in that emits both; the loader, the federation,
 * the store, the shard drain and the renderer's scene are real.
 */
import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import v8 from 'node:v8';
import vm from 'node:vm';
import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { IfcCreator } from '@ifc-lite/create';
import { decodeInstancedShard, encodeInstancedShard, GeometryProcessor, type CoordinateInfo, type MeshData, type StreamingGeometryEvent } from '@ifc-lite/geometry';
import type { RemeshRequest, RemeshResult } from '@ifc-lite/geometry/remesh';
import type { Renderer } from '@ifc-lite/renderer';
import { useViewerStore } from '@/store';
import { discardInstancedShards, hasPendingInstancedShards, subscribeInstancedShards } from '@/store/instancedShardQueue';
import { appearanceInstanceScene } from '@/test/appearance-instance-scene.js';
import { deferred, type Deferred } from '@/test/race.js';
import { setGlobalRendererRef } from '@/lib/renderer-ref';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { createClashEngine } from '@ifc-lite/clash';
import { createSectionConfig, Drawing2DGenerator } from '@ifc-lite/drawing-2d';
import { buildClashCatalog } from '@/lib/clash/clash-catalog';
import { gatherClashElements } from '@/lib/clash/gather-elements';
import { liveDrawingGeometry } from '@/lib/drawing/drawing-geometry-context';
import { pruneRemovedInstancedModels } from '@/components/viewer/geometry-rebuild';
import { materializeBackedOccurrences } from '@/lib/drawing/drawing-instanced-readback';
import { readInstancedOccurrences } from '@/lib/geometry-backing/instanced-readback';
import { ShapesMovedError } from '@/lib/geometry-backing/shapes-moved';
import { moveShapes } from '@/lib/geometry-backing/moved-shapes';
import type { ModelGeometryBacking } from '@/lib/geometry-backing/geometry-backing-registry';
import { releaseVerifiedGeometry, startGeometryBacking, stopGeometryBacking } from '@/lib/geometry-backing/active-backing';
import { useMeshEditDrain } from '@/components/viewer/useMeshEditDrain';
import { requestRemesh, setRemeshClientFactory } from '@/lib/remesh/remesh-service';
import { InstanceAlignmentPass } from '@/lib/geo/instance-alignment';
import { alignGeometryToReference, extractModelSpatialPlacement } from './ingest/federationAlign.js';
import { withInstancedMeshes } from '@/utils/instancedExport';
import { subscribeModelRotationSync, withModelRotationsUnbaked } from '@/components/viewer/useModelRotationSync';
import { useInstancedShardDrain } from '@/components/viewer/useInstancedShardDrain';
import { StepExporter } from '@ifc-lite/export';
import { GeometryEditCard } from '@/components/viewer/GeometryEditCard';
import { resolve } from '@/i18n/registry';
import { cleanup, click, render } from '@/test/render';
import { toast } from '@/components/ui/toast';
import { displayedMove, isTurned } from '@/lib/model-placement/displayed-move';
import { placementFrameKey } from '@/lib/model-placement/persistence';
import { createStoreAdapter } from '@/sdk/adapters/store-adapter';
import { configureCrsLoaders, type CrsLoaders } from '@ifc-lite/geo';
import { restartCrsNetwork } from '@/lib/geo/crs-network';
import { bringToLevel } from '@/lib/held-lift';
import { moveElementMesh } from '@/lib/model-placement/move-element';
import { findReferenceSpatialModel } from './ingest/federationAlign.js';
import { registerPointCloudAlignment, unregisterPointCloudAlignment } from './ingest/pointCloudAlignment.js';
import { ownPlacement as georeferenceOf } from './ingest/realignReference.js';
import { useIfcFederation } from './useIfcFederation.js';
import { useIfcLoader } from './useIfcLoader.js';

interface MapFrame { crs: string; east: number; north: number; /** Direction of the model's x axis on the map. */ axis?: readonly [number, number] }
/** One place near Zurich in the Swiss grid and in UTM 32, which differ by a turn, a scale and a curve. */
const LV95: MapFrame = { crs: 'EPSG:2056', east: 2_683_000, north: 1_248_000 };
const LV95_NEXT_DOOR: MapFrame = { crs: 'EPSG:2056', east: 2_683_100, north: 1_247_960, axis: [0.8, 0.6] };
/** Turned a quarter, so that the added part crosses the first one at (21, 30) of the first model's plan. */
const LV95_ACROSS: MapFrame = { crs: 'EPSG:2056', east: 2_683_051, north: 1_248_008, axis: [0, 1] };
const UTM32: MapFrame = { crs: 'EPSG:25832', east: 465_130, north: 5_247_760, axis: [0.96, 0.28] };
const WEB: MapFrame = { crs: 'EPSG:3857', east: 950_700, north: 6_003_300 };

interface Body { /** Leave out for a file without map coordinates. */ frame?: MapFrame; /** Leave out the repeated part. */ repeats?: false; /** Length of the body, metres. */ size?: number; mesh?: boolean; end?: Deferred<void>; /** After `end`, the elements come once more: they have several meshes. */ late?: boolean; id?: number;
  /** The ordinary wall's id, drawn as the mesh. */ wall?: number;
  /** Where the kernel put its origin (IFC metres), as for a model from the cache. */ rtc?: Point; /** Leave out the height system. */ noHeights?: boolean;
  /** Direction of the storey's x axis in the building, as a turned storey placement gives it. */ storeyAxis?: readonly [number, number];
  /** The storey's z axis points down. */ upsideDown?: boolean }
type Point = { x: number; y: number; z: number }
const bodies = new Map<string, Body>();
const state = () => useViewerStore.getState();

function ifc(name: string, body: Body): File {
  const creator = new IfcCreator({ Name: name });
  const storey = creator.addIfcBuildingStorey({ Name: 'Level 1', Elevation: 0 });
  body.id = creator.addIfcWall(storey, { Start: [0, 0, 0], End: [body.size ?? 6, 0, 0], Height: 3, Thickness: 0.2 });
  body.wall = creator.addIfcWall(storey, { Start: [0, 0, 0], End: [body.size ?? 6, 0, 0], Height: 3, Thickness: 0.2 });
  bodies.set(name, body);
  const text = String(creator.toIfc().content);
  const context = /(#\d+)=IFCGEOMETRICREPRESENTATIONCONTEXT\(/.exec(text)![1];
  const real = (v: number) => (Number.isInteger(v) ? `${v}.` : `${v}`);
  const turnedStorey = body.storeyAxis && `#900003=IFCDIRECTION((${body.storeyAxis.map(real)},0.));\n#900004=IFCCARTESIANPOINT((0.,0.,0.));\n#900005=IFCAXIS2PLACEMENT3D(#900004,${body.upsideDown ? '#900006' : '$'},#900003);\n${body.upsideDown ? '#900006=IFCDIRECTION((0.,0.,-1.));\n' : ''}`;
  const { crs, east, north, axis = [1, 0] } = body.frame ?? LV95;
  const geo = !body.frame ? turnedStorey ?? '' : `${turnedStorey ?? ''}#900001=IFCPROJECTEDCRS('${crs}',$,$,${body.noHeights ? '$' : "'EPSG:5729'"},$,$,$);\n`
    + `#900002=IFCMAPCONVERSION(${context},#900001,${real(east)},${real(north)},0.,${real(axis[0])},${real(axis[1])},1.);\n`;
  const own = turnedStorey && /=IFCBUILDINGSTOREY\([^;]*?\$,\$,(#\d+),/.exec(text)![1];
  const placedText = own ? text.replace(new RegExp(`(${own}=IFCLOCALPLACEMENT\\([^,]+,)#\\d+`), '$1#900005') : text;
  const end = placedText.lastIndexOf('ENDSEC;');
  return new File([placedText.slice(0, end) + geo + placedText.slice(end)], `${name}.ifc`);
}

const AT = [20, 30, 0] as const; // IFC metres
const positions = (size: number) => Float32Array.of(0, 0, 0, size, 0, 0, size, 0.2, 3, 0, 0.2, 3);
const shape = { normals: new Float32Array(12), indices: Uint32Array.of(0, 1, 2, 0, 2, 3) };
/** The same body as an ordinary mesh, Y-up, where the file places its element, turned about its placement point. */
function meshAt(size: number, { x, y, z }: Point, yaw = 0): ReturnType<typeof meshOf> {
  const mesh = meshOf(size), c = Math.cos(yaw), s = Math.sin(yaw);
  const turned = (at: ArrayLike<number>): [number, number, number] => [c * at[0] + s * at[2], at[1], c * at[2] - s * at[0]];
  for (let i = 0; i < mesh.positions.length; i += 3) mesh.positions.set(turned(mesh.positions.subarray(i, i + 3)), i);
  const [east, up, south] = turned(mesh.origin!);
  return { ...mesh, origin: [east + x, up + z, south - y] };
}
/** The same body as an ordinary mesh, Y-up. */
function meshOf(size: number): Pick<MeshData, 'positions' | 'normals' | 'indices' | 'origin' | 'color'> {
  const p = positions(size), up = new Float32Array(p.length);
  for (let i = 0; i < p.length; i += 3) up.set([p[i], p[i + 2], -p[i + 1]], i);
  return { positions: up, ...shape, origin: [AT[0], AT[2], -AT[1]], color: [1, 1, 1, 1] };
}

const refsOf = (text: string, at: string) => (new RegExp(`${at}\\s*=\\s*IFC\\w+\\((.*)\\);`).exec(text)![1]);
const triple = (row: string) => row.replace(/[()]/g, '').split(',').map(Number);
/** Point and directions of the element's own placement, as the file has them. */
function ownPlacement(text: string, id: number): string[] {
  const placement = [...refsOf(text, `#${id}`).matchAll(/#\d+/g)].map(([ref]) => refsOf(text, ref)).find((row) => /^(#\d+|\$),#\d+$/.test(row))!;
  return refsOf(text, placement.split(',')[1]).split(',');
}
/** Where the file places an element, IFC metres. It starts at zero; an edit that was saved moves it. */
function placed(text: string, id: number): Point {
  const [x, y, z] = triple(refsOf(text, ownPlacement(text, id)[0]));
  return { x, y, z };
}
/** How far the file turns an element about its placement point. */
function yawOf(text: string, id: number): number {
  const ref = ownPlacement(text, id)[2];
  if (!ref?.startsWith('#')) return 0;
  const [x, y] = triple(refsOf(text, ref));
  return Math.atan2(y, x);
}

/** The same place along the axes of the model: the storey may be turned. */
function inModel(text: string, id: number): Point {
  const { x, y, z } = placed(text, id), axis = /#900003\s*=\s*IFCDIRECTION\(\(([^)]*)\)/.exec(text);
  const [c, s] = axis ? triple(axis[1]) : [1, 0];
  return { x: c * x - s * y, y: s * x + c * y, z };
}

async function* kernel(this: GeometryProcessor, bytes: Uint8Array): AsyncGenerator<StreamingGeometryEvent> {
  const text = new TextDecoder().decode(new Uint8Array(bytes));
  const [, body] = [...bodies].find(([name]) => text.includes(`'${name}'`))!;
  const size = body.size ?? 6;
  yield { type: 'start', totalEstimate: 1 };
  const { rtc } = body, part = inModel(text, body.id!), yaw = yawOf(text, body.id!), c = Math.cos(yaw), s = Math.sin(yaw);
  yield { type: 'rtcOffset', rtcOffset: rtc ?? { x: 0, y: 0, z: 0 }, hasRtc: !!rtc };
  const box = { min: { x: 20, y: 0, z: -30.2 }, max: { x: 20 + size, y: 3, z: -30 } };
  const coordinateInfo: CoordinateInfo = { originShift: { x: 0, y: 0, z: 0 }, originalBounds: box, shiftedBounds: box,
    hasLargeCoordinates: false, wasmRtcFrame: { ...(rtc ?? { x: 0, y: 0, z: 0 }), needsShift: !!rtc }, ...(rtc ? { wasmRtcOffset: rtc } : {}) };
  const shard = encodeInstancedShard([{ positions: positions(size), ...shape, origin: [5, 0, 0] }],
    [{ templateIndex: 0, entityId: body.id!, color: [1, 1, 1, 1], transform: [c, -s, 0, c * (AT[0] - 5) - s * AT[1] + part.x, s, c, 0, s * (AT[0] - 5) + c * AT[1] + part.y, 0, 0, 1, AT[2] + part.z, 0, 0, 0, 1] }]);
  const meshes = body.mesh === false ? [] : [{ expressId: body.wall!, ...meshAt(size, inModel(text, body.wall!), yawOf(text, body.wall!)) }];
  // Copied before the viewer has the first ones and moves them in place.
  const late = body.late && { meshes: meshes.map((mesh) => ({ ...mesh, positions: mesh.positions.slice() })), instancedShards: [shard.slice(0)] };
  yield { type: 'batch', meshes, instancedShards: body.repeats === false ? [] : [shard], coordinateInfo, totalSoFar: 1 };
  await body.end?.promise;
  if (late) yield { type: 'batch', ...late, coordinateInfo, totalSoFar: 2 };
  yield { type: 'complete', totalMeshes: meshes.length, coordinateInfo };
}

let native: ReturnType<typeof appearanceInstanceScene>, renderer: Renderer, root: Root, stops: (() => void)[];
let toolbar: ReturnType<typeof useIfcLoader>, federation: ReturnType<typeof useIfcFederation>;
/** The same hook in another component. */
let elsewhere: ReturnType<typeof useIfcFederation>;
let FIRST: string, ADDED: string, test = 0;
/** The shard bytes each load handed over, copied when they were queued. */
let handedOver: Map<string, { live: ArrayBuffer; copy: Uint8Array }>;
const remeshed: RemeshRequest[] = [];
let brokenMesher = false;

const remeshClient = async () => ({
  alive: true, setConfig() {}, dispose() {},
  styleWire: async () => ({ styleIds: new Uint32Array(), styleColors: new Uint8Array(),
    materialElementIds: new Uint32Array(), materialColorCounts: new Uint32Array(), materialColors: new Uint8Array() }),
  remesh: async (request: RemeshRequest) => {
    remeshed.push(request);
    if (brokenMesher) throw new Error('the mesher is broken');
    const { size = 6 } = [...bodies.values()].find((body) => body.id === request.targets[0] && (body.size ?? 0) > 50) ?? {};
    const text = new TextDecoder().decode(new Uint8Array(request.buffer));
    // Meshed around the origin that is asked for, which need not be the one the file was loaded with.
    const { rtc: own = { x: 0, y: 0, z: 0 } } = [...bodies].find(([name]) => text.includes(`'${name}'`))?.[1] ?? {}, { frame } = request;
    const around = ({ x, y, z }: Point): Point => ({ x: x + own.x - frame.x, y: y + own.y - frame.y, z: z + own.z - frame.z });
    return { meshes: [...request.targets].map((id) => ({ expressId: id, ...meshAt(size, around(inModel(text, id)), yawOf(text, id)) })), csgFailures: 0, ms: { prepass: 0, produce: 0 } } as unknown as RemeshResult;
  },
});

/** A model the drain does not know the place of yet, as before React has committed it. */
let unlisted: string | null = null;

function Viewer(): null {
  toolbar = useIfcLoader();
  const panel = useIfcLoader();
  federation = useIfcFederation(panel.loadFile, panel.loadProcessedModel);
  elsewhere = useIfcFederation(panel.loadFile);
  const models = useViewerStore((s) => s.models);
  const box = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
  useInstancedShardDrain({ rendererRef: useRef(renderer), isInitialized: true, gpuRecoveryEpoch: 0, geometryKernel: 'exact', geometry: null,
    modelIdToIndex: new Map([...modelIndices(models)].filter(([id]) => id !== unlisted)), modelIdToOffset: new Map([...models].map(([id, model]) => [id, model.idOffset])),
    cameraFittedRef: useRef(true), cameraSnapshotRef: useRef(null), geometryBoundsRef: useRef(box),
    finalBoundsRefittedRef: useRef(true), lastFitPolicyKindRef: useRef(null), lastGeometryRef: useRef(null) });
  return null;
}

beforeEach(async () => {
  state().resetViewerState(); state().clearAllModels(); state().clearPendingMeshTranslations();
  test += 1; FIRST = `first-${test}`; ADDED = `added-${test}`;
  unlisted = null; bodies.clear(); handedOver = new Map(); remeshed.length = 0; brokenMesher = false;
  for (const level of ['log', 'info', 'warn', 'error'] as const) mock.method(console, level, () => undefined);
  mock.method(GeometryProcessor.prototype, 'init', async () => undefined);
  mock.method(GeometryProcessor.prototype, 'processAdaptive', kernel);
  native = appearanceInstanceScene([]);
  const { scene } = native;
  renderer = { getScene: () => scene, getGPUDevice: () => native.device, requestRender() {}, clearCaches() {}, isReady: () => false, isGpuTessellationEnabled: () => false,
    setModelTranslation: scene.setModelTranslation.bind(scene), setModelRotation: scene.setModelRotation.bind(scene),
    setModelInstanceFrame: scene.setModelInstanceFrame?.bind(scene) } as unknown as Renderer;
  setGlobalRendererRef({ current: renderer });
  stops = [subscribeModelRotationSync(), subscribeInstancedShards((event) => {
    if (event.kind === 'enqueued') for (const { modelId, bytes } of event.shards ?? []) handedOver.set(modelId, { live: bytes, copy: new Uint8Array(bytes.slice(0)) });
  })];
  setRemeshClientFactory(remeshClient as never);
  root = createRoot(document.createElement('div'));
  await act(async () => { root.render(<Viewer />); });
});

afterEach(async () => {
  state().activeLoadCanceller?.();
  for (const { end } of bodies.values()) end?.resolve();
  await act(async () => { root.unmount(); });
  cleanup();
  for (const stop of stops) stop();
  state().setIfcSharedVerticalDatum(false);
  setGlobalRendererRef(null); setRemeshClientFactory(null); discardInstancedShards();
  state().resetViewerState(); state().clearAllModels(); state().clearPendingMeshTranslations();
  mock.restoreAll();
});

const settle = () => new Promise((done) => setTimeout(done, 30));
const openFirst = (body: Body) => toolbar.loadFile(ifc(FIRST, body), { kind: 'primary', modelId: FIRST });
const add = (body: Body) => federation.addModel(ifc(ADDED, body), { modelId: ADDED });
async function both(first: Body, added: Body): Promise<void> {
  await act(async () => { await openFirst(first); await add(added); await settle(); });
  assert.deepEqual([...state().models.keys()], [FIRST, ADDED]);
}
async function alignTo(modelId: string): Promise<void> {
  await act(async () => { state().setAnchorModelIdOverride(modelId); await federation.realignFederation(); await settle(); });
}

type Points = number[][];
const vertices = (meshes: readonly MeshData[]): Points => meshes.flatMap((mesh) => Array.from({ length: mesh.positions.length / 3 },
  (_, i) => [0, 1, 2].map((axis) => mesh.positions[i * 3 + axis] + (mesh.origin?.[axis] ?? 0))));
const model = (id: string) => state().models.get(id)!;
const globalId = (id: string) => model(id).idOffset + bodies.get(id)!.id!; // check-ok: the test's own expectation
const flat = (id: string) => vertices(model(id).geometryResult!.meshes.slice(0, 1));
const parts = (id: string) => vertices(native.scene.getInstancedMeshDataPieces(globalId(id)) ?? []);
const furthest = (a: Points, b: Points) => { assert.equal(a.length, b.length); assert.ok(a.length > 0); return Math.max(...a.map((p, i) => Math.hypot(...p.map((v, axis) => v - b[i][axis])))); };

/** The part lies on the mesh, for everyone who asks where it is. */
async function together(id: string, tolerance: number): Promise<void> {
  const mesh = flat(id);
  assert.ok(furthest(parts(id), mesh) < tolerance, `drawn, picked and cut ${furthest(parts(id), mesh)} m away`);
  const box = native.scene.getInstancedEntityBounds(globalId(id))!, info = model(id).geometryResult!.coordinateInfo.shiftedBounds;
  for (const [axis, i] of [['x', 0], ['y', 1], ['z', 2]] as const) {
    const low = Math.min(...mesh.map((p) => p[i])), high = Math.max(...mesh.map((p) => p[i]));
    assert.ok(box.min[axis] <= low + 0.01 && box.max[axis] >= high - 0.01, `selection box on ${axis}`);
    assert.ok(info.min[axis] <= low + 0.01 && info.max[axis] >= high - 0.01, `model box on ${axis}`);
  }
  const exported = withInstancedMeshes({ meshes: [], totalTriangles: 0, totalVertices: 0, coordinateInfo: {} as never }, null)
    .meshes.filter((m) => m.expressId === globalId(id));
  assert.ok(furthest(vertices(exported), mesh) < tolerance, 'exported');
  const shard = decodeInstancedShard(handedOver.get(id)!.copy.slice().buffer);
  for (const instance of shard.instances) instance.entityId = globalId(id);
  const index = modelIndices(state().models).get(id)!; // a stored copy's own id names its generation, not the model
  const backing = { modelId: `${id}\u00011`, generation: 1, isCurrent: true, isComplete: true, directory: { shardsOf: () => [0] },
    reader: { async *instancedShards() { yield shard; } } } as unknown as ModelGeometryBacking;
  const read = await readInstancedOccurrences(backing, new Set([globalId(id)]), index);
  assert.ok(furthest(vertices(read), mesh) < tolerance, 'read back from storage');
  for await (const group of materializeBackedOccurrences(backing, index, () => true)) assert.ok(furthest(vertices(group), mesh) < tolerance, 'in a 2D drawing');
  const { live, copy } = handedOver.get(id)!;
  assert.deepEqual(new Uint8Array(live), copy, 'the bytes the cache stores are as the kernel made them');
}

it('moves the parts with the walls when both files use one coordinate system', async () => {
  await both({ frame: LV95 }, { frame: LV95_NEXT_DOOR });
  assert.equal(model(ADDED).federationAlignmentStatus, 'same-crs');
  assert.ok(flat(ADDED)[0][0] > 80, 'the added model did move');
  await together(ADDED, 1e-4);
  await together(FIRST, 1e-4);
});

it('moves them within a millimetre when the files use different coordinate systems', async () => {
  await both({ frame: LV95 }, { frame: UTM32, size: 40 });
  assert.equal(model(ADDED).federationAlignmentStatus, 'reprojected');
  await together(ADDED, 0.001);
  assert.equal(model(ADDED).instanceAlignment!.oversized.size, 0);
});

it('follows a changed reference model, and the way back ends where it began', async () => {
  await both({ frame: LV95 }, { frame: UTM32 });
  const first = parts(FIRST), added = parts(ADDED), own = model(FIRST).geometryResult!.coordinateInfo.shiftedBounds;
  await alignTo(ADDED);
  assert.equal(model(FIRST).federationAlignmentStatus, 'reprojected');
  assert.equal(model(ADDED).instanceAlignment, undefined, 'the reference stands in its own frame');
  assert.ok(furthest(parts(FIRST), first) > 1, 'the first model moved');
  await together(FIRST, 0.001);
  await together(ADDED, 1e-4);
  await alignTo(FIRST);
  assert.deepEqual(parts(FIRST), first);
  assert.deepEqual(parts(ADDED), added);
  assert.deepEqual(model(FIRST).geometryResult!.coordinateInfo.shiftedBounds, own);
  await together(ADDED, 0.001);
});

for (const [what, frame, status] of [['one coordinate system', LV95_NEXT_DOOR, 'same-crs'], ['different ones', UTM32, 'reprojected']] as const) {
  it(`aligns a model that has repeated parts only, in ${what}`, async () => {
    await both({ frame: LV95 }, { frame });
    const expected = flat(ADDED);
    await act(async () => { state().clearAllModels(); discardInstancedShards(); native.scene.clear(); });
    test += 1; FIRST = `first-${test}`; ADDED = `added-${test}`;
    await both({ frame: LV95 }, { frame, mesh: false });
    assert.equal(model(ADDED).federationAlignmentStatus, status);
    assert.ok(furthest(parts(ADDED), expected) < 0.001);
    const box = model(ADDED).geometryResult!.coordinateInfo.shiftedBounds;
    assert.ok(Math.abs(box.min.x - Math.min(...expected.map((p) => p[0]))) < 0.5, 'the model box is where the parts are');
  });
}

it('aligns a model added while the first one is still loading', async () => {
  const end = deferred();
  await act(async () => {
    const opening = openFirst({ frame: LV95, end });
    await settle();
    const adding = add({ frame: LV95_NEXT_DOOR });
    await settle();
    end.resolve();
    await opening; await adding; await settle();
  });
  await together(ADDED, 1e-4);
  await together(FIRST, 1e-4);
  await alignTo(FIRST);
  assert.equal(model(ADDED).federationAlignmentStatus, 'same-crs');
  await together(ADDED, 1e-4);
});

it('draws a part too large for one transform as a mesh, and keeps the small ones', async () => {
  await both({ frame: LV95 }, { frame: WEB, size: 400 });
  assert.equal(model(ADDED).federationAlignmentStatus, 'reprojected');
  assert.deepEqual([...model(ADDED).instanceAlignment!.oversized], [bodies.get(ADDED)!.id]);
  await act(async () => { for (let i = 0; i < 40 && !state().pendingMeshEdits; i++) await settle(); });
  assert.deepEqual(remeshed.map((request) => [...request.targets]), [[bodies.get(ADDED)!.id]], 'asked for once');
  const replacement = model(ADDED).geometryResult!.meshes.filter((mesh) => mesh.expressId === globalId(ADDED));
  assert.ok(furthest(vertices(replacement), flat(ADDED)) < 1e-4, 'its vertices are reprojected one by one');
  assert.ok(state().pendingMeshEdits?.ids.has(globalId(ADDED)), 'the scene is told to swap it in');
});

it('asks for a part too large for one transform only once it has arrived', async () => {
  unlisted = `added-${test}`;
  await both({ frame: LV95 }, { frame: WEB, size: 400 });
  assert.ok(model(ADDED).instanceAlignment!.oversized.size > 0 && hasPendingInstancedShards(ADDED), 'fixture: the large part waits');
  for (let i = 0; i < 5; i++) await act(settle);
  assert.equal(remeshed.length, 0);
  unlisted = null;
  await act(async () => { state().updateModel(ADDED, {}); });
  await act(async () => { for (let i = 0; i < 40 && remeshed.length === 0; i++) await settle(); });
  assert.ok(!hasPendingInstancedShards(ADDED), 'fixture: it was drawn');
  assert.deepEqual(remeshed.map((request) => [...request.targets]), [[bodies.get(ADDED)!.id]]);
});

it('never gives parts from before and after a re-alignment in one read', async () => {
  await both({ frame: LV95 }, { frame: LV95_NEXT_DOOR });
  const shard = decodeInstancedShard(handedOver.get(ADDED)!.copy.slice().buffer), index = modelIndices(state().models).get(ADDED)!;
  for (const instance of shard.instances) instance.entityId = globalId(ADDED);
  const again = () => useViewerStore.setState(({ models }) => ({ models: new Map([...models].map(([id, m]) => [id,
    m.instanceAlignment ? { ...m, instanceAlignment: { ...m.instanceAlignment, frame: { map: (x: number, y: number, z: number): [number, number, number] => [x + 5, y, z] } } } : m])) }));
  const backing = (between: () => void, closing: () => void = () => undefined) => ({ modelId: `${ADDED}\u00011`, generation: 1, isCurrent: true, isComplete: true, directory: { shardsOf: () => [0, 1] },
    reader: { async *instancedShards() { try { yield shard; between(); yield shard; } finally { await Promise.resolve(); closing(); } } } } as unknown as ModelGeometryBacking);
  const drawing = async (between: () => void, closing?: () => void) => { let count = 0; for await (const group of materializeBackedOccurrences(backing(between, closing), index, () => true)) count += group.length; return count; };
  assert.equal((await readInstancedOccurrences(backing(() => undefined), new Set([globalId(ADDED)]), index)).length, 2);
  assert.equal(await drawing(() => undefined), 2);
  await assert.rejects(readInstancedOccurrences(backing(again), new Set([globalId(ADDED)]), index), ShapesMovedError);
  await assert.rejects(drawing(again), ShapesMovedError);
  // Both have all parts by then, and only the reader is still closing.
  await assert.rejects(readInstancedOccurrences(backing(() => undefined, again), new Set([globalId(ADDED)]), index), ShapesMovedError);
  await assert.rejects(drawing(() => undefined, again), ShapesMovedError);
});

// In their own files both parts lie in the same place, so only the alignment tells the two cases apart.
for (const [what, frame, found] of [['finds the clash of repeated parts that cross', LV95_ACROSS, 1], ['finds none where the alignment parts them', LV95_NEXT_DOOR, 0]] as const) it(what, async () => {
  await both({ frame: LV95, mesh: false }, { frame, mesh: false });
  const { elements, exclusions } = await gatherClashElements();
  const { clashes } = await createClashEngine({ backend: 'ts' }).run(elements, [{ id: 'all', name: 'All', a: '*', mode: 'hard' }], { exclusions });
  assert.equal(elements.length, 2);
  assert.equal(clashes.length, found);
  const { count, refs, aabbs } = await buildClashCatalog(); // the boxes the app's own detection starts from
  const at = Array.from({ length: count }, (_, i) => i).find((i) => refs[i] === globalId(ADDED))!;
  const own = parts(ADDED);
  for (const axis of [0, 1, 2]) {
    assert.ok(Math.abs(aabbs[at * 6 + axis] - Math.min(...own.map((p) => p[axis]))) < 0.001);
    assert.ok(Math.abs(aabbs[at * 6 + 3 + axis] - Math.max(...own.map((p) => p[axis]))) < 0.001);
  }
});

it('cuts the part and the wall in one place on a section', async () => {
  await both({ frame: LV95 }, { frame: UTM32 });
  const { meshes } = model(ADDED).geometryResult!, wall = meshes[0].expressId;
  const geometry = await liveDrawingGeometry(meshes, () => true, renderer);
  const drawing = await new Drawing2DGenerator().generateFromSource(geometry.source(() => true, { instanced: true }), createSectionConfig('y', 1.5));
  const cut = (id: number) => drawing.lines.filter((line) => line.category === 'cut' && line.entityId === id)
    .flatMap(({ line: { start, end } }) => [start, end].sort((a, b) => a.x - b.x).map((p) => [p.x, p.y]));
  assert.ok(furthest(cut(globalId(ADDED)), cut(wall)) < 0.001);
});

it('leaves nothing of a model that was aligned, hidden and removed', async () => {
  await both({ frame: LV95 }, { frame: UTM32 });
  const { scene } = native, id = globalId(ADDED), index = modelIndices(state().models).get(ADDED)!, first = parts(FIRST);
  assert.ok(scene.modelTranslations.getInstanceFrame(index));
  await act(async () => { state().setModelVisibility(ADDED, false); await settle(); });
  await act(async () => {
    federation.removeModel(ADDED);
    // What the geometry stream does on the next render; this harness mounts the shard drain alone.
    pruneRemovedInstancedModels(scene, new Set(modelIndices(state().models).values()));
    await settle();
  });
  assert.deepEqual(scene.getInstancedModelIndices(), [modelIndices(state().models).get(FIRST)]);
  assert.equal(scene.modelTranslations.getInstanceFrame(index), null);
  assert.equal(scene.getInstancedMeshDataPieces(id)?.length ?? 0, 0);
  assert.equal(scene.getInstancedEntityBounds(id) ?? null, null);
  assert.ok(![...scene.getInstancedEntityIds()].includes(id));
  assert.equal(hasPendingInstancedShards(ADDED), false);
  assert.ok(![...(await buildClashCatalog()).refs].includes(id));
  assert.deepEqual(parts(FIRST), first, 'the other model stays as it was');
});

it('keeps a model from the cache together when it becomes the reference and goes back', async () => {
  // A cached model keeps the origin it was stored with; the first one brings another.
  await both({ frame: LV95, rtc: { x: 1000, y: 2000, z: 0 } }, { frame: LV95_NEXT_DOOR, rtc: { x: 500, y: 700, z: 10 } });
  assert.equal(model(ADDED).federationAlignmentStatus, 'same-crs');
  await together(ADDED, 1e-3);
  const there = flat(ADDED);
  await alignTo(ADDED);
  await together(ADDED, 1e-3);
  await together(FIRST, 1e-3);
  await alignTo(FIRST);
  await together(ADDED, 1e-3);
  assert.ok(furthest(flat(ADDED), there) < 1e-3, 'back where it was');
});

it('reprojects a large part of a model that was placed on an assumed height system', async () => {
  state().setIfcSharedVerticalDatum(true);
  await both({ frame: LV95, noHeights: true }, { frame: WEB, size: 400, noHeights: true });
  assert.equal(model(ADDED).federationAlignmentStatus, 'reprojected');
  await act(async () => { for (let i = 0; i < 40 && !state().pendingMeshEdits; i++) await settle(); });
  const replacement = model(ADDED).geometryResult!.meshes.filter((mesh) => mesh.expressId === globalId(ADDED));
  assert.ok(furthest(vertices(replacement), flat(ADDED)) < 1e-4);
});

/** Where the model's file puts `move` (IFC axes) in the scene: x is east of the first model, z is south. */
const shownMove = (local: number) => [...state().pendingMeshTranslations!.get(model(ADDED).idOffset + local)!]; // check-ok: the test's own expectation
const isMove = (actual: number[], expected: number[], tolerance = 1e-6) => assert.ok(Math.hypot(...actual.map((v, i) => v - expected[i])) < tolerance, `${actual}`);

for (const [what, frame, turned] of [['aligned by its map position', LV95_ACROSS, 0], ['turned by hand', LV95, Math.PI / 2]] as const) {
  it(`shows a moved element where the saved file will place it, in a model ${what} (#14907)`, async () => {
    await both({ frame: LV95 }, { frame }); // either way the file's +x is the scene's north, -z
    state().setEditEnabled(true);
    if (turned) await act(async () => { state().setModelRotation([ADDED], { angle: turned, pivot: [0, 0, 0] }); await settle(); });
    const { id, wall } = bodies.get(ADDED)!;
    for (const local of [wall!, id!]) {
      assert.ok(state().translateEntity(ADDED, local, [1, 0, 0]).ok);
      isMove(shownMove(local), [0, 0, -1]);
      state().undo(ADDED);
      isMove(shownMove(local), [0, 0, 0]);
      state().redo(ADDED);
      isMove(shownMove(local), [0, 0, -1]);
      const [x, y, z] = state().readEntityPosition(ADDED, local)!;
      assert.ok(state().setEntityPosition(ADDED, local, [x, y + 2, z + 3]).ok);
      isMove(shownMove(local), [-2, 3, -1]);
    }
  });
}

/** What the geometry stream does with a queued move; this harness mounts the shard drain alone, so the scene holds the parts only. */
function draw(): void {
  const pending = state().pendingMeshTranslations ?? new Map<number, [number, number, number]>();
  for (const { geometryResult } of state().models.values()) for (const { expressId, positions } of geometryResult!.meshes) {
    pending.get(expressId)?.forEach((by, axis) => { for (let i = axis; i < positions.length; i += 3) positions[i] += by; });
  }
  moveShapes(native.scene, pending, () => {}, () => native.scene.translateMeshesForEntities(pending));
  state().clearPendingMeshTranslations();
}
/** Panels show an edit up to 250 ms after it was made. */
const panels = () => act(() => new Promise<void>((done) => setTimeout(done, 300)));
const turn = (angle: number) => act(async () => { state().setModelRotation([ADDED], { angle, pivot: [0, 0, 0] }); await settle(); });
const standing = () => ({ wall: flat(ADDED), part: parts(ADDED) });
const same = (now: ReturnType<typeof standing>, then: ReturnType<typeof standing>, tolerance: number, when: string) => {
  for (const what of ['wall', 'part'] as const) assert.ok(furthest(now[what], then[what]) < tolerance, `${what} ${furthest(now[what], then[what])} m away ${when}`);
};

for (const [what, frame, angle] of [['a map position turns', LV95_ACROSS, 0], ['is turned by hand', LV95, 0.7], ['a projection stretches', WEB, 0], ['a projection stretches and is turned by hand', WEB, 0.7]] as const) {
  it(`keeps a moved element in place in a model that ${what} (#14907)`, async () => {
    await both({ frame: LV95 }, { frame });
    if (angle) await turn(angle);
    state().setEditEnabled(true);
    const { id, wall } = bodies.get(ADDED)!, before = standing();
    for (const local of [wall!, id!]) assert.ok(state().translateEntity(ADDED, local, [3, 2, 0.5]).ok);
    draw();
    const moved = standing();
    assert.ok(furthest(moved.wall, before.wall) > 2);
    same(moved, { wall: moved.part, part: moved.wall }, 0.001, 'from each other');

    await alignTo(ADDED);
    await alignTo(FIRST);
    same(standing(), moved, 0.001, 'after changing the reference model and back');
    await turn(1.2);
    await turn(angle);
    same(standing(), moved, 0.001, 'after turning the model and back');

    const store = model(ADDED).ifcDataStore!, saved = new StepExporter(store, state().mutationViews.get(ADDED)!).export({ schema: 'IFC4', applyMutations: true }).content;
    await act(async () => { state().clearAllModels(); discardInstancedShards(); native.scene.clear(); await openFirst({ frame: LV95 }); });
    await act(async () => { await federation.addModel(new File([saved as Uint8Array<ArrayBuffer>], `${ADDED}.ifc`), { modelId: ADDED }); await settle(); });
    if (angle) await turn(angle);
    same(standing(), moved, 0.001, 'after saving and opening again');
  });
}

it('shows what a script moved along the axes of the file (#14907)', async () => {
  await both({ frame: LV95 }, { frame: LV95_ACROSS });
  await turn(0.7);
  state().setEditEnabled(true);
  const { id, wall } = bodies.get(ADDED)!, before = standing().wall;
  const meshesOf = (local: number) => vertices(model(ADDED).geometryResult!.meshes.filter((mesh) => mesh.expressId === model(ADDED).idOffset + local)); // check-ok: the test's own expectation
  createStoreAdapter(useViewerStore).transformElements!(ADDED, [wall!, id!], { kind: 'move', delta: [3, 2] });
  await act(async () => { for (let i = 0; i < 40 && !state().pendingMeshEdits; i++) await settle(); await settle(); });
  const [x, , z] = displayedMove(state(), ADDED, [3, 0, -2]);
  assert.ok(Math.abs(x - 3) > 1, 'the scene shows it elsewhere than along its own axes');
  for (const local of [wall!, id!]) assert.ok(furthest(meshesOf(local), before.map((p) => [p[0] + x, p[1], p[2] + z])) < 1e-3, `${local}`);
});

it('undoes a move the way the model stands by then (#14907)', async () => {
  await both({ frame: LV95 }, { frame: LV95_ACROSS });
  state().setEditEnabled(true);
  const { id, wall } = bodies.get(ADDED)!, before = standing();
  for (const local of [wall!, id!]) assert.ok(state().translateEntity(ADDED, local, [1, 0, 0]).ok);
  draw();
  await alignTo(ADDED); // the added model now stands in its own axes
  state().undo(ADDED); state().undo(ADDED);
  isMove(shownMove(id!), [-1, 0, 0]);
  draw();
  await alignTo(FIRST);
  same(standing(), before, 1e-4, 'after undo');
});

it('moves only the height when only the height is edited, as a wall offset does (#14907)', async () => {
  await both({ frame: LV95 }, { frame: LV95_ACROSS });
  state().setEditEnabled(true);
  assert.ok(state().translateEntity(ADDED, bodies.get(ADDED)!.wall!, [0, 0, 0.4]).ok);
  isMove(shownMove(bodies.get(ADDED)!.wall!), [0, 0.4, 0]);
});

it('says on the edit card that the axes are those of the file, only where the model is turned (#14907)', async () => {
  await both({ frame: LV95 }, { frame: LV95_ACROSS });
  state().setEditEnabled(true);
  for (const id of [FIRST, ADDED]) assert.ok(state().translateEntity(id, bodies.get(id)!.wall!, [0, 0, 0]).ok); // opens the editor
  state().clearPendingMeshTranslations();
  await panels();
  const card = (id: string) => render(<GeometryEditCard modelId={id} entityId={bodies.get(id)!.wall!} />);
  const hint = resolve('geometryExport.editCard.turnedModelHint');
  const turnedCard = card(ADDED);
  assert.ok(turnedCard.textContent!.includes(hint));
  click([...turnedCard.querySelectorAll('button')].find((button) => button.textContent === '+')!);
  isMove(shownMove(bodies.get(ADDED)!.wall!), [0, 0, -0.5]);
  assert.ok(!card(FIRST).textContent!.includes(hint));
});

it('says so as well where only the height and the depth point elsewhere (#14907)', async () => {
  await both({ frame: LV95, storeyAxis: [1, 0] }, { frame: LV95, storeyAxis: [1, 0], upsideDown: true });
  state().setEditEnabled(true);
  for (const id of [FIRST, ADDED]) assert.ok(state().translateEntity(id, bodies.get(id)!.wall!, [0, 0, 0]).ok); // opens the editor
  assert.deepEqual([FIRST, ADDED].map((id) => isTurned(state(), id, bodies.get(id)!.wall!)), [false, true]);
});

/** An Exploded lift that waits for the next drawn frame, as `useLevelDisplayEffect` queues it. */
const lift = (y: number) => state().setPendingMeshTranslations(new Map([bodies.get(ADDED)!.id!, bodies.get(ADDED)!.wall!].map((local) => [model(ADDED).idOffset + local, [0, y, 0]])), undefined, 'view'); // check-ok: the test's own expectation
const raised = ({ wall, part }: ReturnType<typeof standing>, y: number) => ({ wall: wall.map((p) => [p[0], p[1] + y, p[2]]), part: part.map((p) => [p[0], p[1] + y, p[2]]) });

// A script can move and turn in one step, and nothing is drawn while the graphics device is being recovered.
for (const [what, frame, angle, change] of [
  ['a new heading', LV95_ACROSS, 0.7, () => turn(1.2)],
  ['the first heading', LV95_ACROSS, 0, () => turn(1.2)],
  ['no heading any more', LV95_ACROSS, 0.7, () => turn(0)],
  ['another reference model', LV95_ACROSS, 0, () => alignTo(ADDED)],
  ['another reference model, turned by hand', WEB, 0.7, () => alignTo(ADDED)],
] as const) {
  it(`counts a move once that is still to be drawn when the model gets ${what} (#14907)`, async () => {
    await both({ frame: LV95 }, { frame });
    if (angle) await turn(angle);
    state().setEditEnabled(true);
    const { id, wall } = bodies.get(ADDED)!, before = standing();
    const back = async () => { await alignTo(FIRST); await turn(angle); };
    const move = () => { for (const local of [wall!, id!]) assert.ok(state().translateEntity(ADDED, local, [3, 2, 0.5]).ok); };
    move(); draw();
    const moved = standing();
    await change();
    const expected = standing();
    await back();
    state().undo(ADDED); state().undo(ADDED); draw();
    same(standing(), before, 0.001, 'before the second move');

    move(); lift(3.5);
    await change();
    draw();
    same(standing(), raised(expected, 3.5), 0.001, 'when it is drawn');
    lift(-3.5); draw();
    same(standing(), expected, 0.001, 'with the storey down again');
    await back();
    same(standing(), moved, 0.001, 'after going back');
  });
}

/** A coordinate system that is not in the bundled list, so its definition has to be downloaded. */
const TO_DOWNLOAD: MapFrame = { crs: 'EPSG:987654', east: 465_130, north: 5_247_760, axis: [0.96, 0.28] };
let download: Deferred<void> | null = null, asked = 0, loaders: CrsLoaders | null = null;
async function bothWithDownload(angle: number, repeats?: false): Promise<void> {
  loaders = configureCrsLoaders({ gridFile: null, epsgDefinition: async () => {
    asked += 1; await download?.promise;
    return '+proj=utm +zone=32 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs';
  } });
  await both({ frame: LV95, repeats }, { frame: TO_DOWNLOAD, repeats });
  if (angle) await turn(angle);
  state().setEditEnabled(true);
}
afterEach(() => { download?.resolve(); download = null; if (loaders) configureCrsLoaders(loaders); loaders = null; });

/** Until something waits for the definition, also on a busy machine. */
const downloading = async () => { await settle(); for (let i = 0; i < 100 && asked === 0; i++) await settle(); };
/** Change the reference model, and do `meanwhile` while the definition is being downloaded. */
async function alignWithDownload(to: string, meanwhile: () => unknown): Promise<void> {
  restartCrsNetwork(); download = deferred(); asked = 0;
  await act(async () => {
    let finished = false;
    state().setAnchorModelIdOverride(to);
    const pass = federation.realignFederation().finally(() => { finished = true; });
    await downloading();
    assert.ok(asked > 0 && !finished, 'the pass is waiting');
    await meanwhile();
    download!.resolve();
    await pass; await settle();
  });
  download = null;
}
const moveBoth = (by: [number, number, number]) => { for (const local of [bodies.get(ADDED)!.wall!, bodies.get(ADDED)!.id!]) assert.ok(state().translateEntity(ADDED, local, by).ok); };
/** Wall and part stand where the saved file puts them, with this reference model and with the other one. */
async function asSaved(angle: number, reference: string, expected: Point): Promise<void> {
  const other = reference === ADDED ? FIRST : ADDED, now = standing();
  await alignTo(other);
  const next = standing(), { id, wall } = bodies.get(ADDED)!;
  const saved = new StepExporter(model(ADDED).ifcDataStore!, state().mutationViews.get(ADDED)!).export({ schema: 'IFC4', applyMutations: true }).content as Uint8Array<ArrayBuffer>;
  for (const local of [wall!, id!]) {
    const at = placed(new TextDecoder().decode(saved), local);
    assert.ok(Math.hypot(at.x - expected.x, at.y - expected.y, at.z - expected.z) < 1e-4, `the file has ${JSON.stringify(at)}`);
  }
  await act(async () => { state().clearAllModels(); discardInstancedShards(); native.scene.clear(); state().setAnchorModelIdOverride(null); await openFirst({ frame: LV95 }); });
  await act(async () => { await federation.addModel(new File([saved], `${ADDED}.ifc`), { modelId: ADDED }); await settle(); });
  if (angle) await turn(angle);
  await alignTo(reference);
  same(now, standing(), 0.001, 'from the saved file');
  await alignTo(other);
  same(next, standing(), 0.001, 'from the saved file, after the next change');
}

for (const angle of [0, 0.7]) for (const to of ['the added model', 'the first model']) for (const drawn of [true, false]) {
  it(`shows a move made while ${to} becomes the reference where the file has it, ${angle ? 'turned by hand' : 'not turned'}, ${drawn ? 'with' : 'without'} a frame in between (#14907)`, async () => {
    await bothWithDownload(angle);
    const reference = to === 'the added model' ? ADDED : FIRST;
    if (reference === FIRST) await alignTo(ADDED);
    await alignWithDownload(reference, () => { moveBoth([3, 2, 0.5]); if (drawn) draw(); });
    draw();
    await asSaved(angle, reference, { x: 3, y: 2, z: 0.5 });
  });
}

it('undoes and redoes while a re-alignment waits (#14907)', async () => {
  await bothWithDownload(0.7);
  moveBoth([3, 2, 0.5]); draw();
  await alignWithDownload(ADDED, () => { state().undo(ADDED); draw(); state().undo(ADDED); draw(); state().redo(ADDED); state().redo(ADDED); draw(); state().undo(ADDED); state().undo(ADDED); });
  draw();
  await asSaved(0.7, ADDED, { x: 0, y: 0, z: 0 });
});

it('ends a drag that began before the re-alignment where the file has it (#14907)', async () => {
  await bothWithDownload(0.7);
  const { id } = bodies.get(ADDED)!, step = (batch: string) => { for (const local of [bodies.get(ADDED)!.wall!, id!]) assert.ok(state().translateEntity(ADDED, local, [1, 0.5, 0], batch).ok); };
  step('drag'); draw(); step('drag'); // the second step is still to be drawn when the pass begins
  await alignWithDownload(ADDED, () => { step('drag'); draw(); step('drag'); });
  step('drag'); draw();
  await asSaved(0.7, ADDED, { x: 5, y: 2.5, z: 0 });
});

it('shows a move from a shared session after the re-alignment, beside the same move made here (#14907)', async () => {
  await bothWithDownload(0.7);
  const { id, wall } = bodies.get(ADDED)!;
  await alignWithDownload(ADDED, () => {
    moveElementMesh(state(), ADDED, model(ADDED).idOffset + wall!, [3, 0.5, -2], 'peer'); // check-ok: as `collabSlice` shows it, Y-up
    assert.ok(state().translateEntity(ADDED, id!, [3, 2, 0.5]).ok);
    draw();
  });
  draw();
  const there = standing();
  same(there, { wall: there.part, part: there.wall }, 0.001, 'from each other');
  await alignTo(FIRST);
  const back = standing();
  same(back, { wall: back.part, part: back.wall }, 0.001, 'from each other after the next change');
});

/** A move is shown again at once, as it is outside a re-alignment. */
async function released(angle: number, reference: string): Promise<void> {
  state().clearPendingMeshTranslations();
  const before = standing();
  moveBoth([1, 0, 0]);
  assert.equal(state().pendingMeshTranslations?.size, 2, 'the next move is not held back');
  draw();
  assert.ok(furthest(standing().wall, before.wall) > 0.9);
  await asSaved(angle, reference, { x: 4, y: 2, z: 0.5 });
}

it('shows moves again after a re-alignment that failed (#14907)', async () => {
  await bothWithDownload(0.7);
  await act(async () => {
    await assert.rejects(withModelRotationsUnbaked(async () => { await settle(); moveBoth([3, 2, 0.5]); throw new Error('no reference'); }), /no reference/);
  });
  draw();
  await released(0.7, FIRST);
});

it('shows moves again after a re-alignment that was cancelled (#14907)', async () => {
  await bothWithDownload(0.7);
  await alignTo(ADDED);
  moveBoth([3, 2, 0.5]); draw();
  const moved = standing();
  state().undo(ADDED); state().undo(ADDED); draw();
  // The model that was to become the reference is closed, so the change of reference cannot finish.
  await alignWithDownload(FIRST, () => { moveBoth([3, 2, 0.5]); draw(); state().removeModel(FIRST); });
  assert.equal(model(ADDED).federationAlignmentStatus, 'anchor', 'nothing was aligned');
  draw();
  same(standing(), moved, 0.001, 'after the pass that was cancelled');
  state().setEditEnabled(true); // editing ended with the model that was closed
  moveBoth([1, 0, 0]);
  assert.equal(state().pendingMeshTranslations?.size, 2, 'the next move is not held back');
});

it('finishes the change of reference when a model is renamed meanwhile (#14950)', async () => {
  await bothWithDownload(0.7);
  await alignWithDownload(ADDED, () => { moveBoth([3, 2, 0.5]); draw(); state().updateModel(ADDED, { name: 'renamed' }); });
  draw();
  assert.equal(model(ADDED).federationAlignmentStatus, 'anchor');
  assert.equal(model(ADDED).name, 'renamed');
  await asSaved(0.7, ADDED, { x: 3, y: 2, z: 0.5 });
});

/** Every body an element has as an ordinary mesh: the wall from the start, the part once it was meshed again. */
const meshed = (id: string, local: number) => vertices(model(id).geometryResult!.meshes.filter((mesh) => mesh.expressId === model(id).idOffset + local)); // check-ok: the test's own expectation
/** The first wall and the added wall stay unedited; the part of `edited` was moved by a script, which meshes it again. */
const everything = (edited: string, part: Points) => ({ [FIRST]: flat(FIRST), [ADDED]: flat(ADDED), [`the new shape in ${edited}`]: part });
const nowhereElse = (now: ReturnType<typeof everything>, then: ReturnType<typeof everything>, when: string) => {
  for (const what of Object.keys(now)) assert.ok(furthest(now[what], then[what]) < 0.001, `${what} ${furthest(now[what], then[what])} m away ${when}`);
};

for (const angle of [0, 0.7]) for (const to of ['the added model', 'the first model']) for (const which of ['the first model', 'the added model']) {
  it(`makes ${to} the reference when an element of ${which} is meshed again meanwhile, ${angle ? 'turned by hand' : 'not turned'} (#14950)`, async () => {
    await bothWithDownload(angle);
    const reference = to === 'the added model' ? ADDED : FIRST, other = reference === ADDED ? FIRST : ADDED;
    const edited = which === 'the added model' ? ADDED : FIRST, local = bodies.get(edited)!.id!;
    if (reference === FIRST) await alignTo(ADDED);
    const landed = async () => { for (let i = 0; i < 40 && !meshed(edited, local).length; i++) await settle(); };
    await alignWithDownload(reference, async () => {
      createStoreAdapter(useViewerStore).transformElements!(edited, [local], { kind: 'move', delta: [3, 2] });
      if (edited === reference) { // aligned to the former reference, so the new shape waits for the same download
        await settle();
        assert.equal(meshed(edited, local).length, 0, 'fixture: the new shape is still to come');
      } else {
        await landed();
        assert.ok(meshed(edited, local).length > 0, 'fixture: the new shape is in before the pass ends');
      }
    });
    await act(async () => { await landed(); await settle(); });
    assert.equal(model(reference).federationAlignmentStatus, 'anchor', 'the change of reference went through');
    assert.equal(model(other).federationAlignmentStatus, 'reprojected');
    assert.equal(state().anchorModelIdOverride, reference);
    const now = everything(edited, meshed(edited, local));
    await alignTo(other);
    const next = everything(edited, meshed(edited, local));

    const saved = new StepExporter(model(edited).ifcDataStore!, state().mutationViews.get(edited)!).export({ schema: 'IFC4', applyMutations: true }).content as Uint8Array<ArrayBuffer>;
    assert.deepEqual(placed(new TextDecoder().decode(saved), local), { x: 3, y: 2, z: 0 });
    const file = new File([saved], `${edited}.ifc`);
    await act(async () => {
      state().clearAllModels(); discardInstancedShards(); native.scene.clear(); state().setAnchorModelIdOverride(null);
      if (edited === FIRST) { await toolbar.loadFile(file, { kind: 'primary', modelId: FIRST }); await add({ frame: TO_DOWNLOAD }); }
      else { await openFirst({ frame: LV95 }); await federation.addModel(file, { modelId: ADDED }); }
      await settle();
    });
    if (angle) await turn(angle);
    await alignTo(reference);
    nowhereElse(now, everything(edited, parts(edited)), 'from the saved file');
    await alignTo(other);
    nowhereElse(next, everything(edited, parts(edited)), 'from the saved file, after the next change');
  });
}

it('leaves every model where it is, chooses the former reference again and says so when the change cannot finish (#14950)', async () => {
  await bothWithDownload(0);
  const third = `third-${test}`, said: string[] = [];
  mock.method(toast, 'error', (message: string) => { said.push(message); });
  await act(async () => { await federation.addModel(ifc(third, { frame: LV95_NEXT_DOOR }), { modelId: third }); await settle(); });
  await alignTo(ADDED);
  const before = everything(ADDED, parts(ADDED)), records = [FIRST, ADDED].map((id) => model(id).alignmentReference);
  await alignWithDownload(third, () => { state().removeModel(third); });
  nowhereElse(everything(ADDED, parts(ADDED)), before, 'although nothing was aligned');
  assert.deepEqual([FIRST, ADDED].map((id) => model(id).federationAlignmentStatus), ['reprojected', 'anchor']);
  assert.deepEqual([FIRST, ADDED].map((id) => model(id).alignmentReference), records);
  assert.equal(state().anchorModelIdOverride ?? ADDED, ADDED, 'the menu does not name the closed model');
  assert.equal(findReferenceSpatialModel()?.modelId, ADDED, 'the next model is aligned to where these stand');
  assert.deepEqual(said, [resolve('notices.federation.notRealigned')]);
});

const eastings = (value: number) => state().setGeorefField(ADDED, 'mapConversion', 'eastings', value, TO_DOWNLOAD.east);
/** The added wall, meshed again from its file as after an edit of its shape. */
async function wallMeshedAgain(): Promise<Points> {
  const { wall } = bodies.get(ADDED)!;
  await act(async () => { assert.equal((await requestRemesh(useViewerStore.getState, ADDED, [wall!], 'shape')).status, 'applied'); });
  return meshed(ADDED, wall!);
}

it('tells the store about every model and the frame at once (#14950)', async () => {
  await bothWithDownload(0);
  eastings(TO_DOWNLOAD.east + 100);
  await act(async () => { state().openReposition([FIRST]); state().previewModelTranslation([3, 0, 0]); state().applyModelTranslation(); });
  const seen = new Set<string>(), look = () => { seen.add(JSON.stringify([placementFrameKey(state()), ...[...state().models.values()].map((m) => m.federationAlignmentStatus)])); };
  look();
  const stop = useViewerStore.subscribe(look);
  await alignTo(ADDED);
  stop();
  assert.equal(model(ADDED).federationAlignmentStatus, 'anchor');
  assert.equal(seen.size, 2, `the state before and the state after, and none between: ${[...seen].join('\n')}`);
});

it('aligns with a georeference that is edited meanwhile, and meshes an element again beside the others (#14950)', async () => {
  await bothWithDownload(0);
  await alignTo(ADDED); await alignTo(FIRST);
  const unedited = flat(ADDED);
  await alignTo(ADDED);
  await alignWithDownload(FIRST, () => eastings(TO_DOWNLOAD.east + 100));
  const wall = flat(ADDED);
  assert.ok(Math.abs(furthest(wall, unedited) - 100) < 1, `the wall moved ${furthest(wall, unedited)} m`);
  assert.ok(furthest(parts(ADDED), wall) < 0.001);
  assert.ok(furthest(await wallMeshedAgain(), wall) < 0.001, 'meshed again');
  eastings(TO_DOWNLOAD.east + 300); // moves nothing before the next alignment
  assert.ok(furthest(await wallMeshedAgain(), wall) < 0.001, 'meshed again after an edit nothing is aligned with yet');
  await alignTo(FIRST);
  assert.ok(Math.abs(furthest(flat(ADDED), wall) - 200) < 1);
});

it('meshes an element again beside the others when the first alignment was the one at load (#14950)', async () => {
  await bothWithDownload(0);
  const wall = flat(ADDED);
  eastings(TO_DOWNLOAD.east + 100);
  assert.ok(furthest(await wallMeshedAgain(), wall) < 0.001);
});

for (const waiting of [false, true]) it(`meshes an element where its model stands ${waiting ? 'when a far model moves the origin meanwhile' : 'after a far model moved the origin'} (#14950)`, async () => {
  await bothWithDownload(0, false);
  const near = flat(ADDED), first = flat(FIRST), far = `far-${test}`;
  const addFar = () => federation.addModel(ifc(far, { repeats: false, rtc: { x: 50_000, y: 80_000, z: 0 } }), { modelId: far });
  const { wall } = bodies.get(ADDED)!;
  if (waiting) {
    restartCrsNetwork(); download = deferred(); asked = 0;
    await act(async () => {
      const again = requestRemesh(useViewerStore.getState, ADDED, [wall!], 'shape');
      await downloading();
      assert.ok(asked > 0, 'fixture: the new shape is waiting for the download');
      await addFar();
      download!.resolve();
      assert.equal((await again).status, 'applied');
      await settle();
    });
  } else {
    await act(async () => { await addFar(); await settle(); });
    await wallMeshedAgain();
  }
  const by = flat(FIRST)[0].map((v, axis) => v - first[0][axis]), wanted = near.map((p) => p.map((v, axis) => v + by[axis]));
  assert.ok(Math.abs(Math.hypot(...by) - Math.hypot(50_000, 80_000)) < 0.01, 'fixture: the far model moved the others');
  assert.ok(furthest(meshed(ADDED, wall!), wanted) < 0.02, `the wall is ${furthest(meshed(ADDED, wall!), wanted)} m away`);
  await alignTo(ADDED); await alignTo(FIRST);
  const aligned = flat(ADDED);
  assert.ok(furthest(await wallMeshedAgain(), aligned) < 0.001);
});

const records = () => [FIRST, ADDED].map((id) => [model(id).federationAlignmentStatus, model(id).alignmentReference]);
const listen = () => { const said: string[] = []; mock.method(toast, 'error', (message: string) => { said.push(message); }); return said; };

it('aligns nothing to a reference model that is no longer chosen, and keeps the new choice (#14950)', async () => {
  await bothWithDownload(0);
  const said = listen(), before = standing(), then = records();
  await alignWithDownload(ADDED, () => state().setAnchorModelIdOverride(null));
  same(standing(), before, 0.001, 'although nothing was aligned');
  assert.deepEqual(records(), then);
  assert.equal(state().anchorModelIdOverride, null);
  assert.deepEqual(said, [resolve('notices.federation.anchorChanged')]);
});

it('keeps the reference chosen in another part of the viewer when an older request fails (#14950)', async () => {
  await bothWithDownload(0);
  const third = `third-${test}`, said = listen();
  await act(async () => { await federation.addModel(ifc(third, { frame: LV95_NEXT_DOOR }), { modelId: third }); await settle(); });
  let newer: Promise<boolean> | undefined;
  await alignWithDownload(third, () => {
    state().setAnchorModelIdOverride(ADDED);
    newer = elsewhere.realignFederation();
    state().removeModel(third);
  });
  await act(async () => { assert.equal(await newer, true); await settle(); });
  assert.equal(state().anchorModelIdOverride, ADDED);
  assert.equal(model(ADDED).federationAlignmentStatus, 'anchor');
  assert.deepEqual(said, []);
});

it('does not take another model for a saved reference model that has no georeference (#14950)', async () => {
  await act(async () => { await openFirst({ frame: LV95 }); await add({}); await settle(); });
  const said = listen(), before = standing(), then = records();
  await act(async () => { state().setAnchorModelIdOverride(ADDED); assert.equal(await federation.realignFederation(ADDED), false); });
  same(standing(), before, 0.001, 'although nothing was aligned');
  assert.deepEqual(records(), then);
  assert.equal(state().anchorModelIdOverride, null, 'the menu names the model the others stand in');
  assert.deepEqual(said, [resolve('notices.federation.anchorNotGeoreferenced')]);
});

it('aligns a model that is still loading to the reference the others were moved to meanwhile (#14950)', async () => {
  const late = `late-${test}`;
  loaders = configureCrsLoaders({ gridFile: null, epsgDefinition: async () => {
    asked += 1; await download?.promise;
    return '+proj=utm +zone=32 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs';
  } });
  await both({ frame: LV95 }, { frame: LV95_NEXT_DOOR });
  restartCrsNetwork(); download = deferred(); asked = 0;
  let registered: unknown;
  stops.push(useViewerStore.subscribe(({ models }) => { registered ??= models.get(late)?.alignmentReference; }));
  await act(async () => {
    const loading = federation.addModel(ifc(late, { frame: TO_DOWNLOAD }), { modelId: late });
    await downloading();
    assert.ok(asked > 0 && !state().models.has(late), 'fixture: the new model is waiting for the download');
    state().setAnchorModelIdOverride(ADDED);
    assert.equal(await federation.realignFederation(), true);
    download!.resolve();
    await loading; await settle();
  });
  assert.deepEqual(registered, model(FIRST).alignmentReference, 'from the first moment');
  assert.equal(model(late).alignmentReference, registered);
  const loaded = flat(late), part = parts(late);
  assert.ok(furthest(loaded, part) < 0.001);
  await alignTo(ADDED);
  assert.ok(furthest(loaded, flat(late)) < 0.001, `the model loaded ${furthest(loaded, flat(late))} m away`);
});

/** A scan in the same map system as both models, and where the renderer has it. */
async function withScan(run: (matrix: () => number[], fail: (on: boolean) => void) => Promise<void>): Promise<void> {
  await both({ frame: LV95 }, { frame: LV95_NEXT_DOOR });
  const handle = { id: 14_950 }, second = { id: 14_951 }, { spatialReference: source } = georeferenceOf(model(FIRST), undefined)!;
  const at = new Map<number, number[]>();
  let failing = false;
  Object.assign(renderer, { setPointCloudTransform({ id }: { id: number }, matrix: Float64Array) {
    if (failing && id === second.id) throw new Error('GPU write failed');
    at.set(id, [...matrix]);
  } });
  for (const scan of [handle, second]) registerPointCloudAlignment(scan, undefined, true, { sourceSpatialReference: source, sourceUnit: 'metre' });
  try {
    await alignTo(FIRST);
    await run(() => at.get(handle.id)!, (on) => { failing = on; });
  } finally { for (const { id } of [handle, second]) unregisterPointCloudAlignment(id); }
}

it('moves the scans to the reference the models are aligned to, whatever is chosen right after (#14950)', async () => {
  await withScan(async (matrix) => {
    const first = matrix();
    await alignTo(ADDED);
    const added = matrix();
    assert.notDeepEqual(added, first, 'fixture');
    await alignTo(FIRST);
    assert.deepEqual(matrix(), first);
    const stop = useViewerStore.subscribe(({ models }) => {
      if (models.get(ADDED)?.federationAlignmentStatus === 'anchor' && state().anchorModelIdOverride === ADDED) state().setAnchorModelIdOverride(FIRST);
    });
    await alignTo(ADDED);
    stop();
    assert.equal(model(ADDED).federationAlignmentStatus, 'anchor');
    assert.equal(state().anchorModelIdOverride, FIRST, 'fixture: another reference was chosen as soon as the models moved');
    assert.deepEqual(matrix(), added);
  });
});

it('leaves models, scans and the saved frame where they are when a scan cannot be moved (#14950)', async () => {
  await withScan(async (matrix, fail) => {
    const scan = matrix(), before = standing(), then = records(), frame = placementFrameKey(state());
    fail(true);
    await act(async () => { state().setAnchorModelIdOverride(ADDED); await assert.rejects(federation.realignFederation(), /GPU write failed/); await settle(); });
    fail(false);
    assert.deepEqual(matrix(), scan);
    same(standing(), before, 0.001, 'although nothing was aligned');
    assert.deepEqual(records(), then);
    assert.equal(placementFrameKey(state()), frame);
    assert.equal(findReferenceSpatialModel()?.modelId, FIRST, 'the former reference is chosen again');
    await alignTo(ADDED);
    assert.equal(model(ADDED).federationAlignmentStatus, 'anchor', 'the next request goes through');
    assert.notDeepEqual(matrix(), scan);
  });
});

it('shows moves again after two re-alignments that overlap (#14907)', async () => {
  await bothWithDownload(0.7);
  let second: Promise<boolean> | undefined;
  await alignWithDownload(ADDED, () => {
    moveBoth([3, 0, 0]); draw();
    state().setAnchorModelIdOverride(FIRST);
    second = federation.realignFederation();
    moveBoth([0, 2, 0.5]); draw();
  });
  await act(async () => { await second; await settle(); });
  draw();
  assert.equal(model(FIRST).federationAlignmentStatus, 'anchor');
  await released(0.7, FIRST);
});

it('forgets a move of a model that was closed meanwhile (#14907)', async () => {
  await bothWithDownload(0);
  await alignWithDownload(ADDED, () => { moveBoth([3, 2, 0.5]); state().removeModel(ADDED); });
  assert.equal(state().pendingMeshTranslations, null);
});

it('does not move the elements of a file that was closed and opened again meanwhile (#14907)', async () => {
  await bothWithDownload(0);
  const before = standing(), { frame } = bodies.get(ADDED)!;
  let again: Promise<unknown> | undefined;
  await alignWithDownload(FIRST, async () => {
    moveBoth([3, 2, 0.5]);
    state().removeModel(ADDED);
    again = add({ frame }); // the same ids, from the file without the edit
    await settle();
  });
  await act(async () => { await again; await settle(); });
  assert.equal(state().pendingMeshTranslations, null);
  same(standing(), before, 0.001, 'from the file as it was');
});

it('keeps a storey lift apart from a move that waits for the re-alignment (#14907)', async () => {
  await bothWithDownload(0.7);
  await alignWithDownload(ADDED, () => { lift(3.5); moveBoth([3, 2, 0.5]); });
  for (const delta of state().pendingMeshTranslations!.values()) isMove([...delta], [0, 3.5, 0]);
  const flatNow = standing();
  draw();
  same(standing(), raised(flatNow, 3.5), 0.001, 'with the storey lifted');
  lift(-3.5); draw();
  await asSaved(0.7, ADDED, { x: 3, y: 2, z: 0.5 });
});

// The file stores a position along the axes of the parent placement. In the first case both turns cancel.
for (const [what, frame, storeyAxis, east] of [['a turned map that the storey turns back', LV95_ACROSS, [0, -1], [1, 0, 0]], ['its own coordinate system', LV95, [0.6, 0.8], [0.6, 0, -0.8]]] as const) {
  it(`shows a move on a turned storey where the saved file has it, in ${what} (#14907)`, async () => {
    await both({ frame: LV95 }, { frame, storeyAxis });
    state().setEditEnabled(true);
    const { id, wall } = bodies.get(ADDED)!;
    moveBoth([1, 0, 0]);
    for (const local of [wall!, id!]) isMove(shownMove(local), [...east], 1e-4);
    draw();
    for (const local of [wall!, id!]) {
      const [x, y, z] = state().readEntityPosition(ADDED, local)!;
      assert.ok(state().setEntityPosition(ADDED, local, [x + 2, y + 2, z + 0.5]).ok);
    }
    state().undo(ADDED); state().redo(ADDED);
    draw();
    await asSaved(0, FIRST, { x: 3, y: 2, z: 0.5 });
  });
}

it('measures a moved part where it stands when its model is aligned again (#14862)', async () => {
  await both({ frame: LV95 }, { frame: UTM32, mesh: false });
  state().setEditEnabled(true);
  assert.ok(state().translateEntity(ADDED, bodies.get(ADDED)!.id!, [100, 0, 0]).ok);
  draw();
  await alignTo(FIRST);
  const { min, max } = model(ADDED).geometryResult!.coordinateInfo.shiftedBounds, x = parts(ADDED).map((p) => p[0]);
  assert.ok(min.x <= Math.min(...x) + 0.01 && max.x >= Math.max(...x) - 0.01, `the model box ends at ${max.x}, the part at ${Math.max(...x)}`);
});

for (const closed of ['one by one', 'all at once']) it(`forgets the moves and lifts of closed models that were still to be drawn, ${closed} (#14907)`, async () => {
  await both({ frame: LV95 }, { frame: LV95_NEXT_DOOR });
  state().setEditEnabled(true);
  const kept = globalId(FIRST);
  assert.ok(state().translateEntity(FIRST, bodies.get(FIRST)!.id!, [1, 0, 0]).ok);
  moveBoth([3, 2, 0.5]); lift(3.5);
  state().removeModel(ADDED);
  assert.deepEqual([...state().pendingMeshTranslations!.keys()], [kept]);
  assert.deepEqual([...state().pendingElementMoves!.keys()], [kept]);
  const before = new Map([[FIRST, { store: model(FIRST).ifcDataStore!, offsets: new Map([[kept, 3.5]]), geometryRefs: new Map() }]]);
  state().queueLevelMoves(new Map([[kept, [0, -3.5, 0]]]), before as never);
  assert.ok(state().levelOffsetsBeforePending, 'setup: a lift waits');
  if (closed === 'one by one') state().removeModel(FIRST); else state().clearAllModels();
  assert.equal(state().levelOffsetsBeforePending, null, 'it would keep the closed file in memory');
  assert.equal(state().pendingMeshTranslations, null);
  assert.equal(state().pendingElementMoves, null);
});

type Tap = Awaited<ReturnType<typeof startGeometryBacking>>;
let tap: Tap | null = null;
afterEach(async () => { if (tap) await stopGeometryBacking(tap); tap = null; });
/** Keep stored copies of the models that are loaded from here on, as the app does to free its memory. */
const store = async () => { tap = await startGeometryBacking(useViewerStore as never, { chunkBytes: 64, database: { name: `aligned-${process.pid}-${test}`, locks: null } } as never); };
/** Where the stored copy has the repeated part of `id`, and nothing of it without one. */
const storedPart = async (id: string) => vertices(await readInstancedOccurrences(tap!.backing(id)!, new Set([globalId(id)]), modelIndices(state().models).get(id)!));
/** The viewport's drain of deleted and re-meshed elements. */
function Edits(): null {
  const s = useViewerStore(), empty = useRef(null), count = useRef(0);
  useMeshEditDrain({ rendererRef: useRef({ ...renderer, getPipeline: () => native.pipeline } as Renderer), isInitialized: true, isStreaming: false,
    geometry: [...s.models.values()].flatMap((m) => m.geometryResult?.meshes ?? []), pendingMeshRemovals: s.pendingMeshRemovals,
    clearPendingMeshRemovals: s.clearPendingMeshRemovals, pruneGeometryMeshes: s.pruneGeometryMeshes, lastGeometryLengthRef: count, lastGeometryRef: empty,
    geometryReplacementVersion: 0, lastReplacementVersionRef: useRef(0), processedMeshIdsRef: useRef(new Set<string>()) });
  return null;
}

it('keeps the stored copy and the moves of repeated parts when the models are aligned again (#14862)', async () => {
  await store();
  await both({ frame: LV95 }, { frame: UTM32 });
  state().setEditEnabled(true);
  moveBoth([3, 2, 0.5]); draw();
  await alignTo(ADDED); await alignTo(FIRST);
  const at = { [FIRST]: flat(FIRST), [ADDED]: flat(ADDED) };
  assert.ok(furthest(parts(ADDED), at[ADDED]) < 0.001, 'setup: the part went along with the wall');
  await assert.doesNotReject(releaseVerifiedGeometry(tap!, useViewerStore as never, renderer), 'the stored copies are whole');
  for (const id of [FIRST, ADDED]) assert.ok(furthest(await storedPart(id), at[id]) < 0.001, `${id} is stored once, where it stands`);
});

it('stores a part that became a mesh as that mesh only, also after the models are aligned again (#14862)', async () => {
  await store();
  render(<Edits />);
  await both({ frame: LV95 }, { frame: WEB, size: 400 });
  await act(async () => { for (let i = 0; i < 40 && native.scene.isInstancedEntity(globalId(ADDED)); i++) await settle(); });
  assert.equal(native.scene.isInstancedEntity(globalId(ADDED)), false, 'setup: the scene draws it as a mesh');
  await alignTo(ADDED); await alignTo(FIRST);
  assert.equal(model(ADDED).geometryResult!.meshes.filter((mesh) => mesh.expressId === globalId(ADDED)).length, 1);
  await releaseVerifiedGeometry(tap!, useViewerStore as never, renderer);
  assert.deepEqual(await storedPart(ADDED), [], 'read back');
  // A lost graphics device is filled again from these.
  for await (const { instances } of tap!.backing(ADDED)!.reader.instancedShards()) assert.equal(instances.length, 0, 'drawn again');
  assert.equal((await storedPart(FIRST)).length, 4);
});

it('asks again for a part too large for one transform when another one was edited meanwhile (#14862)', async () => {
  const start = deferred(), { remesh } = await remeshClient();
  const asked: number[][] = [];
  setRemeshClientFactory(async () => ({ ...await remeshClient(), remesh: async (request: RemeshRequest) => {
    const i = asked.push([...request.targets]) - 1;
    if (i === 0) await start.promise;
    return remesh(request);
  } }) as never);
  await both({ frame: LV95 }, { frame: WEB, size: 400 });
  await act(async () => { for (let i = 0; i < 40 && asked.length === 0; i++) await settle(); });
  // An edit of the same element asks for its own mesh, and the first request is out of date.
  const { wall, id } = bodies.get(ADDED)!;
  const edited = requestRemesh(useViewerStore.getState, ADDED, [wall!, id!], 'shape');
  let outcome: Awaited<typeof edited> | undefined;
  await act(async () => { start.resolve(); outcome = await edited; });
  await act(async () => { for (let i = 0; i < 40 && asked.length < 4; i++) await settle(); });
  assert.equal(asked.filter((t) => t.length === 1 && t[0] === id).length, 2, 'oversized part asked again after stale');
  assert.equal(outcome?.status, 'applied', 'the concurrent edit still meshes its unaffected wall (#14913)');
});

// The reference model is meshed again at once; an aligned one waits for the same download as the re-alignment.
for (const which of ['reference', 'aligned']) it(`counts a move once when its element is meshed again while the re-alignment waits, in the ${which} model (#14907)`, async () => {
  await bothWithDownload(0);
  const id = which === 'reference' ? FIRST : ADDED, wall = bodies.get(id)!.wall!;
  const wallAt = () => vertices(model(id).geometryResult!.meshes.filter((mesh) => mesh.expressId === model(id).idOffset + wall)); // check-ok: the test's own expectation
  if (id === FIRST) assert.ok(state().translateEntity(FIRST, wall, [0, 0, 0]).ok); // opens the editor
  assert.ok(state().translateEntity(id, wall, [3, 2, 0.5]).ok); draw();
  const once = wallAt();
  state().undo(id); draw();
  let again: ReturnType<typeof requestRemesh>;
  await alignWithDownload(FIRST, async () => {
    assert.ok(state().translateEntity(id, wall, [3, 2, 0.5]).ok);
    again = requestRemesh(useViewerStore.getState, id, [wall], 'shape');
    if (id === FIRST) await again;
  });
  assert.equal((await again!).status, 'applied');
  draw();
  assert.ok(furthest(wallAt(), once) < 0.001, `${furthest(wallAt(), once)} m away`);
  await alignTo(ADDED); await alignTo(FIRST);
  assert.ok(furthest(wallAt(), once) < 0.001, `${furthest(wallAt(), once)} m away after the next change`);
});

it('leaves an Exploded lift out of the model box when the models are aligned again (#14862)', async () => {
  await both({ frame: LV95 }, { frame: UTM32, mesh: false });
  const top = () => model(ADDED).geometryResult!.coordinateInfo.shiftedBounds.max.y, before = top();
  const offsets = new Map([[globalId(ADDED), 45]]), there = parts(ADDED);
  await act(async () => {
    useViewerStore.setState({ appliedEntityLevelOffsets: new Map([[ADDED, { store: model(ADDED).ifcDataStore!, offsets, geometryRefs: new Map() }]]) } as never);
    state().queueLevelMoves(new Map([...offsets].map(([id, y]) => [id, [0, y, 0]])), new Map());
    draw();
  });
  assert.ok(parts(ADDED)[0][1] - there[0][1] > 44, 'setup: the storey is lifted');
  await alignTo(FIRST);
  assert.ok(Math.abs(top() - before) < 0.01, `the box ends at ${top()}, before at ${before}`);
  assert.ok(Math.abs(parts(ADDED)[0][1] - there[0][1] - 45) < 0.01, 'still lifted');
});

for (const reference of ['the added model', 'the first model']) it(`keeps the storeys apart that were moved while the change to ${reference} waited (#14950)`, async () => {
  await bothWithDownload(0);
  const [to, from] = reference === 'the added model' ? [ADDED, FIRST] : [FIRST, ADDED];
  await alignTo(to);
  const walls = () => vertices([FIRST, ADDED].flatMap((id) => model(id).geometryResult!.meshes)), stacked = walls();
  await alignTo(from);
  /** As `useLevelDisplayEffect` switches Exploded and the scene then draws it. */
  const explode = (by: number) => {
    const offsets = new Map([FIRST, ADDED].map((id) => [id, new Map(model(id).geometryResult!.meshes.map(({ expressId }) => [expressId, by]))]));
    useViewerStore.setState({ appliedEntityLevelOffsets: new Map([...offsets].map(([id, of]) => [id, { store: model(id).ifcDataStore!, offsets: of, geometryRefs: new Map() }])) } as never);
    for (const [id, of] of offsets) bringToLevel(model(id).geometryResult!.meshes, of);
  };
  await alignWithDownload(to, () => explode(4.5));
  assert.equal(model(to).federationAlignmentStatus, 'anchor');
  assert.ok(furthest(walls(), stacked.map(([x, y, z]) => [x, y + 4.5, z])) < 0.001, `${furthest(walls(), stacked.map(([x, y, z]) => [x, y + 4.5, z]))} m away`);
  explode(0);
  assert.ok(furthest(walls(), stacked) < 0.001, `${furthest(walls(), stacked)} m away, stacked again`);
});

it('does not hold the vertices of an aligned model through its alignment (#14862)', async () => {
  await both({ frame: LV95 }, { frame: LV95_NEXT_DOOR });
  v8.setFlagsFromString('--expose-gc');
  const gc = vm.runInNewContext('gc') as () => void;
  const box = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }, kept: unknown[] = [];
  const geometry = await (async () => {
    const pass = new InstanceAlignmentPass(() => ({ count: 0, min: [0, 0, 0], max: [0, 0, 0], unmapped: 0, oversized: new Set() }) as never);
    const made = { meshes: [{ expressId: 1, ...meshOf(6) }], totalTriangles: 2, totalVertices: 4,
      coordinateInfo: { originShift: { x: 0, y: 0, z: 0 }, originalBounds: box, shiftedBounds: box, hasLargeCoordinates: false } };
    const place = (id: string) => extractModelSpatialPlacement(model(id).ifcDataStore!, model(id).geometryResult!.coordinateInfo, undefined)!;
    const status = await alignGeometryToReference(made as never, place(ADDED), place(FIRST), { unknownVertical: 'refuse', instances: pass } as never);
    kept.push(pass.record(status));
    assert.equal(status, 'same-crs');
    return new WeakRef<object>(made);
  })();
  for (let i = 0; i < 10 && geometry.deref(); i++) { await new Promise((done) => setTimeout(done, 0)); gc(); }
  assert.ok(kept[0], 'the alignment is still held');
  assert.equal(geometry.deref(), undefined);
});
/** The added wall and part, each as the body it is drawn with: an element that was meshed again has an ordinary mesh. */
const bodiesNow = () => {
  const { id, wall } = bodies.get(ADDED)!, part = meshed(ADDED, id!);
  return { wall: meshed(ADDED, wall!), part: part.length ? part : parts(ADDED) };
};
const turnBoth = (by: number) => { for (const local of [bodies.get(ADDED)!.wall!, bodies.get(ADDED)!.id!]) assert.ok(state().rotateEntity(ADDED, local, by).ok); };
const landed = () => act(async () => { for (let i = 0; i < 4; i++) await settle(); });
/** Both stand as the saved file has them, now and when the other model is the reference. */
async function turnedAsSaved(angle: number, reference: string, added: Body, at: Point, yaw: number): Promise<void> {
  const other = reference === ADDED ? FIRST : ADDED, now = bodiesNow(), { id, wall } = bodies.get(ADDED)!;
  await alignTo(other);
  const next = bodiesNow();
  const saved = new StepExporter(model(ADDED).ifcDataStore!, state().mutationViews.get(ADDED)!).export({ schema: 'IFC4', applyMutations: true }).content as Uint8Array<ArrayBuffer>;
  const text = new TextDecoder().decode(saved);
  for (const local of [wall!, id!]) {
    const { x, y, z } = placed(text, local);
    assert.ok(Math.hypot(x - at.x, y - at.y, z - at.z) < 1e-6, `the file has ${x}, ${y}, ${z}`);
    assert.ok(Math.abs(yawOf(text, local) - yaw) < 1e-6, `the file turns it by ${yawOf(text, local)}`);
  }
  await act(async () => { state().clearAllModels(); discardInstancedShards(); native.scene.clear(); state().setAnchorModelIdOverride(null); await openFirst({ frame: LV95 }); });
  bodies.set(ADDED, { ...added, id, wall });
  await act(async () => { await federation.addModel(new File([saved], `${ADDED}.ifc`), { modelId: ADDED }); await settle(); });
  if (angle) await turn(angle);
  await alignTo(reference);
  same(now, bodiesNow(), 0.001, 'from the saved file');
  await alignTo(other);
  same(next, bodiesNow(), 0.001, 'from the saved file, after the next change');
}

for (const [what, added, angle] of [['a map position turns', { frame: LV95_ACROSS }, 0], ['is turned by hand', { frame: LV95 }, 0.7],
  ['a projection stretches and is turned by hand', { frame: WEB }, 0.7], ['has a turned storey', { frame: LV95, storeyAxis: [0.6, 0.8] }, 0]] as [string, Body, number][]) {
  it(`shows a turned element where the saved file has it, in a model that ${what} (#14913)`, async () => {
    await both({ frame: LV95 }, added);
    state().setEditEnabled(true);
    if (angle) await turn(angle);
    const before = bodiesNow();
    turnBoth(0.5); await landed();
    const turned = bodiesNow();
    assert.ok(furthest(turned.wall, before.wall) > 5, 'about the placement point, which is 36 m away');
    state().undo(ADDED); state().undo(ADDED); await landed();
    same(bodiesNow(), before, 0.001, 'after undo');
    state().redo(ADDED); state().redo(ADDED); await landed();
    same(bodiesNow(), turned, 0.001, 'after redo');
    await turnedAsSaved(angle, FIRST, added, { x: 0, y: 0, z: 0 }, 0.5);
  });
}

for (const [what, edit] of [
  ['moved and turned before the move is drawn', () => { moveBoth([3, 2, 0.5]); turnBoth(0.5); }],
  ['turned and moved before the new shape is in', () => { turnBoth(0.5); moveBoth([3, 2, 0.5]); }],
  ['moved, turned and moved again before the new shape is in', () => { moveBoth([1, 2, 0]); turnBoth(0.5); moveBoth([2, 0, 0.5]); }],
  ['turned and moved, and drawn before the new shape is in', () => { turnBoth(0.5); moveBoth([3, 2, 0.5]); draw(); }],
] as const) {
  it(`counts a move once when the element is ${what} (#14913)`, async () => {
    const added = { frame: LV95 };
    await both({ frame: LV95 }, added);
    state().setEditEnabled(true);
    await turn(0.7);
    edit(); await landed(); draw();
    await turnedAsSaved(0.7, FIRST, added, { x: 3, y: 2, z: 0.5 }, 0.5);
  });
  it(`counts a move once when the element is ${what}, while the reference model changes (#14913)`, async () => {
    await bothWithDownload(0.7);
    await alignWithDownload(ADDED, async () => { edit(); for (let i = 0; i < 3; i++) await settle(); draw(); });
    await landed(); draw();
    await turnedAsSaved(0.7, ADDED, { frame: TO_DOWNLOAD }, { x: 3, y: 2, z: 0.5 }, 0.5);
  });
}

for (const [what, edit, expected] of [
  ['moved', (id: number) => state().translateEntity(FIRST, id, [3, 2, 0.5]), { at: { x: 3, y: 2, z: 0.5 }, yaw: 0 }],
  ['turned', (id: number) => state().rotateEntity(FIRST, id, 0.5), { at: { x: 0, y: 0, z: 0 }, yaw: 0.5 }],
] as const) {
  it(`shows every part of an element that is ${what} while its file is still loading where the file has it (#14913)`, async () => {
    const end = deferred();
    await act(async () => {
      const opening = openFirst({ frame: LV95, end, late: true });
      for (let i = 0; i < 60 && !(model(FIRST)?.ifcDataStore && model(FIRST).geometryResult?.meshes.length); i++) await settle();
      assert.equal(model(FIRST).loadState, 'streaming-geometry', 'fixture: more geometry is to come');
      state().setEditEnabled(true);
      const { id, wall } = bodies.get(FIRST)!;
      for (const local of [wall!, id!]) assert.ok(edit(local).ok);
      for (let i = 0; i < 4; i++) await settle();
      draw();
      const asked = remeshed.length;
      end.resolve();
      await opening;
      for (let i = 0; i < 120 && remeshed.length === asked; i++) await settle();
      await settle(); draw();
    });
    const { id, wall } = bodies.get(FIRST)!, { at, yaw } = expected;
    const there = vertices([meshAt(6, at, yaw) as MeshData]);
    for (const local of [wall!, id!]) {
      const now = meshed(FIRST, local);
      assert.ok(now.length > 0 && now.length % there.length === 0);
      for (let i = 0; i < now.length; i++) assert.ok(Math.hypot(...now[i].map((v, axis) => v - there[i % there.length][axis])) < 1e-4, `a corner of #${local} is at ${now[i]}, the file has it at ${there[i % there.length]}`);
    }
  });
}

for (const [what, added, direction, offset] of [['a map position turns', { frame: LV95_ACROSS }, '+X', [6, 0, 0]], ['a projection stretches', { frame: WEB }, '-Y', [0, -0.2, 0]],
  ['has a turned storey', { frame: LV95, storeyAxis: [0, 1] }, '+Y', [0, 6, 0]]] as [string, Body, '+X' | '-Y' | '+Y', number[]][]) {
  it(`shows a copy where the file has it, also before it is meshed, in a model that ${what} (#14913)`, async () => {
    await both({ frame: LV95 }, added);
    state().setEditEnabled(true);
    const { wall } = bodies.get(ADDED)!;
    brokenMesher = true;
    const copy = state().duplicateEntity(ADDED, wall!, direction);
    assert.ok('expressId' in copy);
    await landed();
    isMove(state().readEntityPosition(ADDED, copy.expressId)!, offset, 0.002); // the wall itself is placed at zero
    const first = meshed(ADDED, copy.expressId);
    await alignTo(ADDED); await alignTo(FIRST);
    const again = meshed(ADDED, copy.expressId);
    brokenMesher = false;
    await act(async () => { assert.equal((await requestRemesh(useViewerStore.getState, ADDED, [copy.expressId], 'created')).status, 'applied'); });
    const file = meshed(ADDED, copy.expressId);
    assert.ok(furthest(first, file) < 0.002, `${furthest(first, file)} m away at first`);
    assert.ok(furthest(again, file) < 0.002, `${furthest(again, file)} m away after the next alignments`);
  });
}
