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
import { afterEach, beforeEach, it, mock } from 'node:test';
import assert from 'node:assert/strict';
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
import type { ModelGeometryBacking } from '@/lib/geometry-backing/geometry-backing-registry';
import { setRemeshClientFactory } from '@/lib/remesh/remesh-service';
import { withInstancedMeshes } from '@/utils/instancedExport';
import { subscribeModelRotationSync } from '@/components/viewer/useModelRotationSync';
import { useInstancedShardDrain } from '@/components/viewer/useInstancedShardDrain';
import { StepExporter } from '@ifc-lite/export';
import { GeometryEditCard } from '@/components/viewer/GeometryEditCard';
import { GizmoOverlay } from '@/components/viewer/tools/GizmoOverlay';
import { resolve } from '@/i18n/registry';
import { cleanup, click, render } from '@/test/render';
import { displayedMove } from '@/lib/model-placement/displayed-move';
import { createStoreAdapter } from '@/sdk/adapters/store-adapter';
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

interface Body { frame: MapFrame; /** Length of the body, metres. */ size?: number; mesh?: boolean; end?: Deferred<void>; id?: number;
  /** The ordinary wall's id, drawn as the mesh. */ wall?: number;
  /** Where the kernel put its origin (IFC metres), as for a model from the cache. */ rtc?: Point; /** Leave out the height system. */ noHeights?: boolean }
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
  const { crs, east, north, axis = [1, 0] } = body.frame;
  const real = (v: number) => (Number.isInteger(v) ? `${v}.` : `${v}`);
  const geo = `#900001=IFCPROJECTEDCRS('${crs}',$,$,${body.noHeights ? '$' : "'EPSG:5729'"},$,$,$);\n`
    + `#900002=IFCMAPCONVERSION(${context},#900001,${real(east)},${real(north)},0.,${real(axis[0])},${real(axis[1])},1.);\n`;
  const end = text.lastIndexOf('ENDSEC;');
  return new File([text.slice(0, end) + geo + text.slice(end)], `${name}.ifc`);
}

const AT = [20, 30, 0] as const; // IFC metres
const positions = (size: number) => Float32Array.of(0, 0, 0, size, 0, 0, size, 0.2, 3, 0, 0.2, 3);
const shape = { normals: new Float32Array(12), indices: Uint32Array.of(0, 1, 2, 0, 2, 3) };
/** The same body as an ordinary mesh, Y-up, where the file places its element. */
const meshAt = (size: number, { x, y, z }: Point) => ({ ...meshOf(size), origin: [AT[0] + x, AT[2] + z, -AT[1] - y] as [number, number, number] });
/** The same body as an ordinary mesh, Y-up. */
function meshOf(size: number): Pick<MeshData, 'positions' | 'normals' | 'indices' | 'origin' | 'color'> {
  const p = positions(size), up = new Float32Array(p.length);
  for (let i = 0; i < p.length; i += 3) up.set([p[i], p[i + 2], -p[i + 1]], i);
  return { positions: up, ...shape, origin: [AT[0], AT[2], -AT[1]], color: [1, 1, 1, 1] };
}

/** Where the file places an element, IFC metres. It starts at zero; an edit that was saved moves it. */
function placed(text: string, id: number): Point {
  const refs = (at: string) => (new RegExp(`${at}\\s*=\\s*IFC\\w+\\((.*)\\);`).exec(text)![1]);
  const placement = [...refs(`#${id}`).matchAll(/#\d+/g)].map(([ref]) => refs(ref)).find((row) => /^(#\d+|\$),#\d+$/.test(row))!;
  const point = refs(/^#\d+/.exec(refs(placement.split(',')[1]))![0]);
  const [x, y, z] = point.replace(/[()]/g, '').split(',').map(Number);
  return { x, y, z };
}

async function* kernel(this: GeometryProcessor, bytes: Uint8Array): AsyncGenerator<StreamingGeometryEvent> {
  const text = new TextDecoder().decode(new Uint8Array(bytes));
  const [, body] = [...bodies].find(([name]) => text.includes(`'${name}'`))!;
  const size = body.size ?? 6;
  yield { type: 'start', totalEstimate: 1 };
  const { rtc } = body, part = placed(text, body.id!);
  yield { type: 'rtcOffset', rtcOffset: rtc ?? { x: 0, y: 0, z: 0 }, hasRtc: !!rtc };
  const box = { min: { x: 20, y: 0, z: -30.2 }, max: { x: 20 + size, y: 3, z: -30 } };
  const coordinateInfo: CoordinateInfo = { originShift: { x: 0, y: 0, z: 0 }, originalBounds: box, shiftedBounds: box,
    hasLargeCoordinates: false, wasmRtcFrame: { ...(rtc ?? { x: 0, y: 0, z: 0 }), needsShift: !!rtc }, ...(rtc ? { wasmRtcOffset: rtc } : {}) };
  const shard = encodeInstancedShard([{ positions: positions(size), ...shape, origin: [5, 0, 0] }],
    [{ templateIndex: 0, entityId: body.id!, color: [1, 1, 1, 1], transform: [1, 0, 0, AT[0] - 5 + part.x, 0, 1, 0, AT[1] + part.y, 0, 0, 1, AT[2] + part.z, 0, 0, 0, 1] }]);
  const meshes = body.mesh === false ? [] : [{ expressId: body.wall!, ...meshAt(size, placed(text, body.wall!)) }];
  yield { type: 'batch', meshes, instancedShards: [shard], coordinateInfo, totalSoFar: 1 };
  await body.end?.promise;
  yield { type: 'complete', totalMeshes: meshes.length, coordinateInfo };
}

let native: ReturnType<typeof appearanceInstanceScene>, renderer: Renderer, root: Root, stops: (() => void)[];
let toolbar: ReturnType<typeof useIfcLoader>, federation: ReturnType<typeof useIfcFederation>;
let FIRST: string, ADDED: string, test = 0;
/** The shard bytes each load handed over, copied when they were queued. */
let handedOver: Map<string, { live: ArrayBuffer; copy: Uint8Array }>;
const remeshed: RemeshRequest[] = [];

function Viewer(): null {
  toolbar = useIfcLoader();
  const panel = useIfcLoader();
  federation = useIfcFederation(panel.loadFile, panel.loadProcessedModel);
  const models = useViewerStore((s) => s.models);
  const box = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
  useInstancedShardDrain({ rendererRef: useRef(renderer), isInitialized: true, gpuRecoveryEpoch: 0, geometryKernel: 'exact', geometry: null,
    modelIdToIndex: modelIndices(models), modelIdToOffset: new Map([...models].map(([id, model]) => [id, model.idOffset])),
    cameraFittedRef: useRef(true), cameraSnapshotRef: useRef(null), geometryBoundsRef: useRef(box),
    finalBoundsRefittedRef: useRef(true), lastFitPolicyKindRef: useRef(null), lastGeometryRef: useRef(null) });
  return null;
}

beforeEach(async () => {
  state().resetViewerState(); state().clearAllModels(); state().clearPendingMeshTranslations();
  test += 1; FIRST = `first-${test}`; ADDED = `added-${test}`;
  bodies.clear(); handedOver = new Map(); remeshed.length = 0;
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
  setRemeshClientFactory(async () => ({
    alive: true, setConfig() {}, dispose() {},
    styleWire: async () => ({ styleIds: new Uint32Array(), styleColors: new Uint8Array(),
      materialElementIds: new Uint32Array(), materialColorCounts: new Uint32Array(), materialColors: new Uint8Array() }),
    remesh: async (request) => {
      remeshed.push(request);
      const { size = 6 } = [...bodies.values()].find((body) => body.id === request.targets[0] && (body.size ?? 0) > 50) ?? {};
      const text = new TextDecoder().decode(new Uint8Array(request.buffer));
      return { meshes: [...request.targets].map((id) => ({ expressId: id, ...meshAt(size, placed(text, id)) })), csgFailures: 0, ms: { prepass: 0, produce: 0 } } as unknown as RemeshResult;
    },
  }));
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
  const backing = { modelId: id, generation: 1, isCurrent: true, isComplete: true, directory: { shardsOf: () => [0] },
    reader: { async *instancedShards() { yield shard; } } } as unknown as ModelGeometryBacking;
  const read = await readInstancedOccurrences(backing, new Set([globalId(id)]), 1);
  assert.ok(furthest(vertices(read), mesh) < tolerance, 'read back from storage');
  for await (const group of materializeBackedOccurrences(backing, 1, () => true)) assert.ok(furthest(vertices(group), mesh) < tolerance, 'in a 2D drawing');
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
  native.scene.translateMeshesForEntities(pending);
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

it('drags an element along the arrow that is drawn, and saves it in the axes of its file (#14907)', async () => {
  await both({ frame: LV95 }, { frame: LV95_ACROSS });
  const { wall } = bodies.get(ADDED)!, scale = 10; // pixels per metre, seen from above
  useViewerStore.setState({ workspaceMode: 'view', editEnabled: true });
  state().translateEntity(ADDED, wall!, [0, 0, 0]); // opens the editor
  state().clearPendingMeshTranslations();
  state().setCameraCallbacks({ projectToScreen: (p) => ({ x: p.x * scale, y: p.z * scale }) });
  useViewerStore.setState({ activeTool: 'select', selectedEntityId: model(ADDED).idOffset + wall!, selectedEntity: { modelId: ADDED, expressId: wall! } }); // check-ok: the test's own expectation
  await panels();
  const ui = render(<GizmoOverlay />), x = ui.querySelector('line[stroke="transparent"]')!;
  assert.ok(x, 'the arrows are drawn');
  const [x1, y1, x2, y2] = ['x1', 'y1', 'x2', 'y2'].map((name) => Number(x.getAttribute(name)));
  assert.ok(Math.abs(x2 - x1) < 0.01 && y2 < y1, 'the file\'s x arrow points north');
  const pointer = (type: string, clientY: number) => act(() => { x.dispatchEvent(new window.PointerEvent(type, { bubbles: true, clientX: 0, clientY, pointerId: 1 })); });
  pointer('pointerdown', 0); pointer('pointermove', -20); pointer('pointerup', -20);
  isMove(shownMove(wall!), [0, 0, -2], 1e-4);
  assert.ok(Math.abs(state().readEntityPosition(ADDED, wall!)![0] - 2) < 1e-4);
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

/** An Exploded lift that waits for the next drawn frame, as `useLevelDisplayEffect` queues it. */
const lift = (y: number) => state().setPendingMeshTranslations(new Map([bodies.get(ADDED)!.id!, bodies.get(ADDED)!.wall!].map((local) => [model(ADDED).idOffset + local, [0, y, 0]]))); // check-ok: the test's own expectation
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
