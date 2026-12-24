/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14895: Exploded and the gizmo move shapes in the scene after they were stored. Read back after a release, they
 * must be where the scene has them, and drawing them again must not lift them twice. The scene, the stored copy, the
 * release and the hook that applies the moves are the real ones.
 */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, it, type TestContext } from 'node:test';
import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { StoreApi } from 'zustand';
import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import type { Renderer } from '@ifc-lite/renderer';
import { Scene } from '../../../../../packages/renderer/src/scene.js';
import { useInstancedShardDrain } from '@/components/viewer/useInstancedShardDrain';
import { usePlacementMutationDrain } from '@/components/viewer/usePlacementMutationDrain';
import { setGlobalRendererRef } from '@/hooks/useBCF';
import { liveDrawingGeometry } from '@/lib/drawing/drawing-geometry-context';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { IfcParser } from '@ifc-lite/parser';
import { gatherReleasedElements } from '@/lib/clash/clash-released-shapes';
import { useViewerStore, type FederatedModel } from '@/store';
import { enqueueInstancedShards, instancedShardSupplyToken } from '@/store/instancedShardQueue';
import { buildShardBytes } from '@/test/instanced-shard-fixture';
import { withInstancedMeshes, withReleasedExportGeometry } from '@/utils/instancedExport';
import { releaseVerifiedGeometry, runningGeometryBacking, startGeometryBacking, stopGeometryBacking, type ReleaseState } from './active-backing';
import { noteSceneGeometry } from '@/lib/released-mesh-provenance';
import { rebuildReleasedScene } from './released-device-recovery';
import { placedReleasedBatches } from './released-scene-replay-run';

Object.assign(globalThis, {
  GPUBufferUsage: { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512 },
});
const device = {
  limits: { maxBufferSize: 1 << 28, maxStorageBufferBindingSize: 1 << 28 },
  createBuffer: ({ size }: GPUBufferDescriptor) => ({ size, getMappedRange: () => new ArrayBuffer(size), unmap() {}, destroy() {} }),
  createBindGroup: () => ({}), queue: { submit() {}, writeBuffer() {} },
} as unknown as GPUDevice;

const FLAT = 1, INSTANCED = 2;
const store = useViewerStore as unknown as StoreApi<ReleaseState>;
let root: Root | null = null;
let ids = 0;

afterEach(async () => {
  const mounted = root;
  root = null;
  if (mounted) await act(async () => mounted.unmount());
  const tap = await runningGeometryBacking();
  if (tap) await stopGeometryBacking(tap);
  setGlobalRendererRef({ current: null });
  useViewerStore.setState({ models: new Map(), geometryResult: null, appliedEntityLevelOffsets: new Map(), pendingMeshTranslations: null, pendingMeshRotations: null });
});

const triangle = (expressId: number): MeshData => ({ expressId, ifcType: 'IfcWall', positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1] });

/** What the viewport mounts to move shapes. */
function Drains({ renderer, modelId, lift, epoch = 0 }: { renderer: Renderer; modelId: string; lift: number; epoch?: number }): null {
  const rendererRef = useRef<Renderer | null>(renderer);
  const s = useViewerStore();
  const common = { rendererRef, isInitialized: true, gpuRecoveryEpoch: epoch };
  usePlacementMutationDrain({ ...common, kind: 'translations', pending: s.pendingMeshTranslations, clearPending: s.clearPendingMeshTranslations });
  usePlacementMutationDrain({ ...common, kind: 'rotations', pending: s.pendingMeshRotations, clearPending: s.clearPendingMeshRotations });
  useInstancedShardDrain({ ...common, geometry: s.models.get(modelId)?.geometryResult?.meshes ?? [], currentLevelY: new Map(lift ? [[INSTANCED, lift]] : []),
    modelIdToIndex: modelIndices(s.models), modelIdToOffset: new Map([[modelId, 0]]) } as unknown as Parameters<typeof useInstancedShardDrain>[0]);
  return null;
}

/** A stored model with an ordinary mesh and a repeated shape, both drawn. `lift`: the height the repeated shape arrived at. */
async function load(t: TestContext, lift = 0) {
  const id = `moved-${++ids}`, scene = new Scene(), gpu = { scene, device: device as GPUDevice | null }, mesh = triangle(FLAT);
  const model = { id, name: id, ifcDataStore: {}, idOffset: 0, maxExpressId: 9, visible: true,
    geometryResult: { meshes: [mesh], totalTriangles: 1, totalVertices: 3, coordinateInfo: {} } as unknown as GeometryResult } as unknown as FederatedModel;
  const renderer = { getScene: () => gpu.scene, getGPUDevice: () => gpu.device, getPipeline: () => ({}), clearCaches() {}, requestRender() {} } as unknown as Renderer;
  scene.rebuildPendingBatches = () => { scene.pendingBatchKeys.clear(); }; // no GPU to rebuild on
  useViewerStore.setState({ models: new Map([[id, model]]), geometryResult: null, removedMeshes: new Map() } as never);
  setGlobalRendererRef({ current: renderer });
  const tap = await startGeometryBacking(store, { database: { name: `${t.name}-${process.pid}`, locks: null } } as never);
  scene.addMeshData(mesh);
  enqueueInstancedShards(id, [buildShardBytes(INSTANCED)], instancedShardSupplyToken(id));
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => { root!.render(<Drains renderer={renderer} modelId={id} lift={lift} />); });
  assert.ok(scene.isInstancedEntity(INSTANCED), 'setup: the repeated shape is drawn');
  /** The graphics device is lost and comes back; `meanwhile` happens in between. */
  const loseDevice = async (meanwhile: () => Promise<void> | void) => {
    gpu.device = null;
    await act(async () => { await meanwhile(); });
    gpu.scene = new Scene();
    gpu.scene.rebuildPendingBatches = () => { gpu.scene.pendingBatchKeys.clear(); };
    const index = modelIndices(useViewerStore.getState().models).get(id)!;
    assert.equal(await rebuildReleasedScene({ device, pipeline: {}, scene: gpu.scene, instancedModelIndices: new Set([index]), isCurrent: () => true, requestRender() {} } as never), true);
    gpu.device = device;
    await act(async () => { root!.render(<Drains renderer={renderer} modelId={id} lift={lift} epoch={1} />); });
    return gpu.scene;
  };
  return { scene, tap, mesh, model, loseDevice, release: () => releaseVerifiedGeometry(tap, store, renderer) };
}
/** A parsed file with one wall. */
const storeOf = (wall: number) => new IfcParser().parseColumnar(new TextEncoder().encode(['ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
  "FILE_NAME('','',(''),(''),'','','');", "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;', `#${wall}=IFCWALL('0aaaTW4LLX4xv5uCqZZG05',$,'Wall',$,$,$,$,$,.STANDARD.);`,
  'ENDSEC;', 'END-ISO-10303-21;', ''].join('\n')).buffer as ArrayBuffer, { disableWorkerScan: true });
type Loaded = Awaited<ReturnType<typeof load>>;

const at = (mesh: MeshData) => [0, 1, 2].map((axis) => Math.round((mesh.positions[axis] + (mesh.origin?.[axis] ?? 0)) * 1000) / 1000 + 0);
const move = (moves: [number, [number, number, number]][]) => act(async () => { useViewerStore.getState().setPendingMeshTranslations(new Map(moves)); });
const lift = (y: number, { model }: Loaded) => useViewerStore.setState({ appliedEntityLevelOffsets: y === 0 ? new Map()
  : new Map([[model.id, { store: model.ifcDataStore!, offsets: new Map([[FLAT, y], [INSTANCED, y]]), geometryRefs: new Map() }]]) });
/** Exploded lifts the storey by `y`: what `useLevelDisplayEffect` records and queues. */
const queueExploded = (y: number, loaded: Loaded) => {
  const before = useViewerStore.getState().appliedEntityLevelOffsets;
  lift(y, loaded);
  useViewerStore.getState().queueLevelMoves(new Map([[FLAT, [0, y, 0]], [INSTANCED, [0, y, 0]]]), before);
};

/** Where an export of the model finds both elements. */
async function exported({ model }: Loaded): Promise<Record<number, number[]>> {
  const { meshes } = await withReleasedExportGeometry((context) =>
    withInstancedMeshes(model.geometryResult!, { modelId: model.id, idOffset: 0, maxExpressId: 9 }, context), [model.id]);
  return Object.fromEntries(meshes.map((mesh) => [mesh.expressId, at(mesh)]));
}

for (const when of ['before', 'after'] as const) {
  it(`#14895 shapes moved after they were stored are read back where they are now, moved ${when} the last seal`, async (t) => {
    const loaded = await load(t), before = await exported(loaded);
    if (when === 'after') await loaded.tap.seal();
    await move([[FLAT, [1, 7, -2]], [INSTANCED, [1, 7, -2]]]);
    const shown = await exported(loaded);
    assert.deepEqual(shown[FLAT], before[FLAT].map((v, i) => v + [1, 7, -2][i]), 'setup: the scene moved the ordinary mesh');
    assert.deepEqual(shown[INSTANCED], before[INSTANCED].map((v, i) => v + [1, 7, -2][i]), 'setup: and the repeated shape');
    await loaded.release();
    assert.equal(loaded.mesh.positions.length, 0, 'setup: released');
    assert.deepEqual(await exported(loaded), shown);
  });
}

for (const two of [false, true]) {
  it(`#14895 an element made in the session is read back where it is now${two ? ', with a second model' : ''}`, async (t) => {
    const loaded = await load(t), { model, scene, tap } = loaded, made = triangle(50); // above the file's ids, which end at 9
    const other = { ...model, id: 'other', idOffset: 100, geometryResult: { ...model.geometryResult!, meshes: [triangle(101), triangle(150)] } };
    await act(async () => useViewerStore.setState((s) => ({ models: new Map([
      [model.id, { ...s.models.get(model.id)!, geometryResult: { ...model.geometryResult!, meshes: [...model.geometryResult!.meshes, made] } }],
      ...(two ? [['other', other] as const] : [])]) })));
    for (const mesh of [made, ...(two ? other.geometryResult.meshes : [])]) scene.addMeshData(mesh);
    await tap.seal();
    const untouched = tap.backing('other');
    await move([[50, [1, 7, -2]]]);
    const read = async () => {
      const at50 = async (id: string) => (await exported({ ...loaded, model: useViewerStore.getState().models.get(id)! }));
      return { ...await at50(model.id), ...(two ? await at50('other') : {}) };
    };
    const shown = await read();
    assert.deepEqual(shown[50], [1, 7, -2], 'setup: moved');
    await loaded.release();
    assert.equal(made.positions.length, 0, 'setup: released');
    assert.deepEqual(await read(), shown);
    assert.equal(tap.backing('other'), untouched, 'the other model is not stored again');
  });
}

it('#14895 a storey switch while the graphics device is lost lifts a repeated shape that moved before once', async (t) => {
  const loaded = await load(t), [x, y, z] = (await exported(loaded))[INSTANCED];
  await move([[INSTANCED, [2, 0, 0]]]);
  await loaded.release();
  noteSceneGeometry([]);
  const scene = await loaded.loseDevice(() => queueExploded(7, loaded));
  const expected = [x + 2, y + 7, z];
  assert.equal(useViewerStore.getState().pendingMeshTranslations, null, 'setup: the move has arrived');
  assert.deepEqual(at(scene.getInstancedMeshDataPieces(INSTANCED)![0]), expected, 'drawn');
  assert.deepEqual((await exported(loaded))[INSTANCED], expected, 'and read back');
});

it('#14939 a storey switch while the graphics device is lost lifts a repeated shape that never moved once', async (t) => {
  const loaded = await load(t), [x, y, z] = (await exported(loaded))[INSTANCED];
  await loaded.release();
  noteSceneGeometry([]);
  const scene = await loaded.loseDevice(() => queueExploded(7, loaded));
  assert.equal(useViewerStore.getState().pendingMeshTranslations, null, 'setup: the move has arrived');
  assert.deepEqual(at(scene.getInstancedMeshDataPieces(INSTANCED)![0]), [x, y + 7, z], 'drawn');
  assert.deepEqual((await exported(loaded))[INSTANCED], [x, y + 7, z], 'and read back');
});

it('#14895 a repeated shape moved after the release is read back where it is now', async (t) => {
  const loaded = await load(t), before = await exported(loaded);
  await loaded.release();
  await move([[FLAT, [0, 7, 0]], [INSTANCED, [0, 7, 0]]]);
  const y = (id: number) => before[id][1];
  assert.deepEqual(Object.entries(await exported(loaded)).map(([id, [, now]]) => now - y(Number(id))), [0, 7], 'a released mesh stays where it is drawn');
  await move([[INSTANCED, [0, -7, 0]]]);
  assert.deepEqual(await exported(loaded), before);
});

it('#14895 a repeated shape that arrived in Exploded is read back at its lift, and goes back to its place', async (t) => {
  const loaded = await load(t, 7), shown = await exported(loaded);
  await loaded.release();
  assert.deepEqual(await exported(loaded), shown);
  await move([[INSTANCED, [0, -7, 0]]]);
  assert.equal((await exported(loaded))[INSTANCED][1], shown[INSTANCED][1] - 7);
});

it('#14895 an ordinary mesh that was turned is read back turned', async (t) => {
  const loaded = await load(t);
  await loaded.tap.seal();
  await act(async () => { useViewerStore.getState().setPendingMeshRotations(new Map([[FLAT, { angle: Math.PI / 2, pivot: [5, 0, 0] }]])); });
  const shown = await exported(loaded);
  assert.deepEqual(shown[FLAT], [5, 0, 5], 'setup: turned');
  await loaded.release();
  assert.deepEqual(await exported(loaded), shown);
});

it('#14908 repeated shapes of a turned model are read back turned, in an export and in a drawing', async (t) => {
  const loaded = await load(t), { scene, model } = loaded;
  Object.assign(model.ifcDataStore!, { entities: { getTypeName: () => 'IfcColumn' } }); // the drawing asks for the class
  const index = modelIndices(useViewerStore.getState().models).get(model.id)!;
  const shape = (meshes: readonly MeshData[]) => meshes.filter((mesh) => mesh.expressId === INSTANCED).map((mesh) => ({
    vertices: Array.from(mesh.positions, (v, i) => Math.round((v + (mesh.origin?.[i % 3] ?? 0)) * 1000) / 1000 + 0),
    normals: Array.from(mesh.normals, (v) => Math.round(v * 1000) / 1000 + 0) }));
  const read = async () => {
    const drawn: MeshData[] = [];
    const drawing = await liveDrawingGeometry(model.geometryResult!.meshes, () => true, getGlobalRenderer());
    for await (const meshes of drawing.source(() => true, { instanced: true }).pass('geometry')) drawn.push(...meshes);
    const { meshes } = await withReleasedExportGeometry((context) =>
      withInstancedMeshes(model.geometryResult!, { modelId: model.id, idOffset: 0, maxExpressId: 9 }, context), [model.id]);
    return { drawing: shape(drawn), export: shape(meshes) };
  };
  const unturned = await read();
  scene.setModelRotation(index, Math.PI / 2, [5, 0, 0]);
  await move([[INSTANCED, [1, 2, 3]]]); // in the turned model
  const inMemory = await read();
  assert.notDeepEqual(inMemory, unturned, 'setup: the heading shows');
  assert.deepEqual(inMemory.drawing, inMemory.export);
  await loaded.release();
  assert.deepEqual(await read(), inMemory);

  scene.setModelRotation(index, 0, [0, 0, 0]); // the move stays with the model, not with the heading it was made under
  const back = (await read()).export[0].vertices;
  assert.deepEqual(back.map((v, i) => Math.round((v - unturned.export[0].vertices[i]) * 1000) / 1000), [-3, 2, 1, -3, 2, 1, -3, 2, 1]);
});

it('#14895 nothing is released while a move has not reached the shapes', async (t) => {
  const loaded = await load(t);
  const mounted = root!;
  root = null;
  await act(async () => mounted.unmount());
  useViewerStore.getState().setPendingMeshTranslations(new Map([[FLAT, [0, 7, 0]]]));
  await assert.rejects(loaded.release(), /being moved; nothing was released/);
  assert.equal(loaded.mesh.positions.length, 9);
});

it('#14895 a mesh released in Exploded is drawn again at the current lift, not at two', async (t) => {
  const loaded = await load(t);
  await act(async () => queueExploded(7, loaded));
  await loaded.release();
  assert.equal((await exported(loaded))[FLAT][1], 7, 'setup: stored at its lift');
  for (const now of [7, 0, 3]) {
    const drawn: MeshData[] = [];
    for await (const batch of placedReleasedBatches(loaded.model.geometryResult!.meshes, new Map(now ? [[FLAT, now]] : []))) drawn.push(...batch);
    assert.deepEqual(drawn.map(at), [[0, now, 0]]);
  }
});

it('#14895 a mesh with several elements, moved by hand in Exploded, is drawn again where it was: it holds no lift', async (t) => {
  const loaded = await load(t), { mesh } = loaded;
  mesh.entityIds = new Uint32Array([FLAT, FLAT, 3]);
  lift(7, loaded);
  await act(async () => useViewerStore.getState().setPendingMeshTranslations(new Map([[FLAT, [1, 0, 0]]])));
  const stored = at(mesh);
  await loaded.release();
  const drawn: MeshData[] = [];
  for await (const batch of placedReleasedBatches([mesh], new Map([[FLAT, 7]]))) drawn.push(...batch);
  assert.deepEqual(drawn.map(at), [stored]);
});

it('#14895 a model stays released when only others move, and is stored once while nothing moves', async (t) => {
  const loaded = await load(t), { tap, model } = loaded;
  await tap.seal();
  const stored = tap.backing(model.id);
  await move([[50, [0, 7, 0]]]);
  await tap.seal();
  assert.equal(tap.backing(model.id), stored, 'no new copy');
  await loaded.release();
  assert.ok(stored!.isCurrent);
});

for (const moved of [true, false]) {
  it(`#14895 after the graphics device is lost, a repeated shape ${moved ? 'that was moved stands where it was' : 'at a lift the stored copy was not told of gets it once'}`, async (t) => {
    const loaded = await load(t), { model } = loaded, [x, y, z] = (await exported(loaded))[INSTANCED];
    lift(7, loaded);
    if (moved) await move([[INSTANCED, [0, 7, 0]], [FLAT, [0, 7, 0]]]);
    if (moved) await move([[INSTANCED, [2, 0, 0]]]); // by hand, on top of the lift
    await loaded.release();
    noteSceneGeometry([]); // the ordinary mesh is hidden
    const index = modelIndices(useViewerStore.getState().models).get(model.id)!;
    for (let losses = 0; losses < 2; losses++) {
      const scene = new Scene();
      setGlobalRendererRef({ current: { getScene: () => scene, getGPUDevice: () => device } as unknown as Renderer });
      assert.equal(await rebuildReleasedScene({ device, pipeline: {}, scene, instancedModelIndices: new Set([index]), isCurrent: () => true, requestRender() {} } as never), true);
      const expected = [x + (moved ? 2 : 0), y + 7, z];
      assert.deepEqual(at(scene.getInstancedMeshDataPieces(INSTANCED)![0]), expected, 'drawn');
      assert.deepEqual((await exported(loaded))[INSTANCED], expected, 'and read back');
    }
  });
}

it('#14895 a clash run reads a released repeated shape where a pending move will put it', async (t) => {
  const loaded = await load(t), { model } = loaded;
  Object.assign(model, { ifcDataStore: (await storeOf(INSTANCED)) });
  await loaded.release();
  const height = async () => {
    const { elements } = await gatherReleasedElements();
    return Math.min(...elements.find(({ ref }) => ref === INSTANCED)!.positions.filter((_, i) => i % 3 === 1));
  };
  const before = await height(), moves = new Map<number, [number, number, number]>([[INSTANCED, [0, 7, 0]]]);
  const mounted = root!;
  root = null;
  await act(async () => mounted.unmount()); // nothing applies the move
  useViewerStore.getState().setPendingMeshTranslations(moves);
  assert.equal(await height(), before + 7);
});
