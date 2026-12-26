/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A stored model with an ordinary mesh and a repeated shape, whose shapes are moved, released and read back (#14895).
 * The scene, the stored copy, the release and the hooks that apply the moves are the real ones.
 */

import './setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { StoreApi } from 'zustand';
import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import { IfcParser } from '@ifc-lite/parser';
import type { Renderer } from '@ifc-lite/renderer';
import { Scene } from '../../../../packages/renderer/src/scene.js';
import { useInstancedShardDrain } from '@/components/viewer/useInstancedShardDrain';
import { usePlacementMutationDrain } from '@/components/viewer/usePlacementMutationDrain';
import { setGlobalRendererRef } from '@/hooks/useBCF';
import { releaseVerifiedGeometry, runningGeometryBacking, startGeometryBacking, stopGeometryBacking, type ReleaseState } from '@/lib/geometry-backing/active-backing';
import { GpuOnlyResidency, PRODUCT_DEPS, type GpuOnlyState } from '@/lib/geometry-backing/gpu-only-residency';
import { rebuildReleasedScene } from '@/lib/geometry-backing/released-device-recovery';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { useViewerStore, type FederatedModel } from '@/store';
import { enqueueInstancedShards, hasPendingInstancedShards, instancedShardSupplyToken } from '@/store/instancedShardQueue';
import { withInstancedMeshes, withReleasedExportGeometry } from '@/utils/instancedExport';
import { buildShardBytes } from './instanced-shard-fixture.js';

Object.assign(globalThis, {
  GPUBufferUsage: { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512 },
});
export const device = {
  limits: { maxBufferSize: 1 << 28, maxStorageBufferBindingSize: 1 << 28 },
  createBuffer: ({ size }: GPUBufferDescriptor) => ({ size, getMappedRange: () => new ArrayBuffer(size), unmap() {}, destroy() {} }),
  createBindGroup: () => ({}), queue: { submit() {}, writeBuffer() {} },
} as unknown as GPUDevice;

export const FLAT = 1, INSTANCED = 2;
const store = useViewerStore as unknown as StoreApi<ReleaseState>;
let root: Root | null = null;
let ids = 0;

/** Take the viewport down: nothing applies waiting moves any more. */
export async function unmount(): Promise<void> {
  const mounted = root;
  root = null;
  if (mounted) await act(async () => mounted.unmount());
}

/** Take the viewport down and forget the models. For `afterEach`. */
export async function cleanUp(): Promise<void> {
  await unmount();
  const tap = await runningGeometryBacking();
  if (tap) await stopGeometryBacking(tap);
  setGlobalRendererRef({ current: null });
  useViewerStore.setState({ models: new Map(), geometryResult: null, appliedEntityLevelOffsets: new Map(), pendingMeshTranslations: null, pendingElementMoves: null, levelOffsetsBeforePending: null, pendingMeshRotations: null });
}

export const triangle = (expressId: number): MeshData => ({ expressId, ifcType: 'IfcWall', positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1] });

/** What the viewport mounts to move shapes. */
function Drains({ renderer, modelId, lift, epoch = 0 }: { renderer: Renderer; modelId: string; lift: number; epoch?: number }): null {
  const rendererRef = useRef<Renderer | null>(renderer);
  const s = useViewerStore();
  const common = { rendererRef, isInitialized: true, gpuRecoveryEpoch: epoch };
  usePlacementMutationDrain({ ...common, kind: 'translations', pending: s.pendingMeshTranslations, clearPending: s.clearPendingMeshTranslations });
  usePlacementMutationDrain({ ...common, kind: 'rotations', pending: s.pendingMeshRotations, clearPending: s.clearPendingMeshRotations });
  useInstancedShardDrain({ ...common, geometry: s.models.get(modelId)?.geometryResult?.meshes ?? [], currentLevelY: new Map(lift ? [[INSTANCED, lift]] : []),
    modelIdToIndex: modelIndices(s.models), modelIdToOffset: new Map([...s.models].map(([id, model]) => [id, model.idOffset ?? 0])) } as unknown as Parameters<typeof useInstancedShardDrain>[0]);
  return null;
}

/** The controller behind `?perf.gpuOnly`, armed as at the start of a load. The returned release is the one it makes once the scene has settled. */
function armGpuOnly(t: TestContext, model: FederatedModel, renderer: Renderer, startTap: typeof PRODUCT_DEPS.startTap): () => Promise<void> {
  let settled: ((ok: boolean) => void) | undefined;
  useViewerStore.setState({ models: new Map([[model.id, { ...model, geometryResult: null, fileSize: 1, loadState: 'streaming-geometry' }]]) } as never);
  const controller = new GpuOnlyResidency(useViewerStore as unknown as StoreApi<GpuOnlyState>, { ...PRODUCT_DEPS, requested: () => true, startTap,
    renderer: () => renderer, whenSettled: (done) => { settled = done; return () => {}; } });
  t.after(controller.install());
  Object.assign(model, { fileSize: 1, loadState: 'complete' });
  return async () => {
    assert.ok(settled, 'setup: the load is complete');
    settled(true);
    while (controller.status().phase === 'streaming' || controller.status().phase === 'releasing') await new Promise((resolve) => setTimeout(resolve, 1));
    assert.equal(controller.status().phase, 'released', controller.status().error);
  };
}

/**
 * A stored model with an ordinary mesh and a repeated shape, both drawn. Each mesh gets its own chunk. `lift`: the height
 * the repeated shape arrived at. `inApp`: the app's own controller stores and releases it, not the test. `map`: the model was aligned with it.
 */
export async function load(t: TestContext, lift = 0, instancedAt?: [number, number, number], inApp = false,
  map?: (x: number, y: number, z: number) => [number, number, number]) {
  const id = `moved-${++ids}`, scene = new Scene(), gpu = { scene, device: device as GPUDevice | null }, mesh = triangle(FLAT);
  const model = { id, name: id, ifcDataStore: {}, idOffset: 0, maxExpressId: 9, visible: true,
    geometryResult: { meshes: [mesh], totalTriangles: 1, totalVertices: 3, coordinateInfo: {} } as unknown as GeometryResult } as unknown as FederatedModel;
  if (map) Object.assign(model, { instanceAlignment: { frame: { map }, oversized: new Set() } });
  const renderer = { getScene: () => gpu.scene, getGPUDevice: () => gpu.device, getPipeline: () => ({}), clearCaches() {}, requestRender() {},
    setModelRotation: (...turn: Parameters<Scene['setModelRotation']>) => gpu.scene.setModelRotation(...turn),
    setModelInstanceFrame: (...aligned: Parameters<Scene['setModelInstanceFrame']>) => gpu.scene.setModelInstanceFrame(...aligned) } as unknown as Renderer;
  scene.rebuildPendingBatches = () => { scene.pendingBatchKeys.clear(); }; // no GPU to rebuild on
  const startTap = () => startGeometryBacking(store, { chunkBytes: 64, database: { name: `${t.name}-${process.pid}`, locks: null } } as never);
  useViewerStore.setState({ models: new Map(), geometryResult: null, removedMeshes: new Map() } as never);
  const releaseInApp = inApp ? armGpuOnly(t, model, renderer, startTap) : undefined;
  if (inApp) await startTap(); // the one that the controller started
  useViewerStore.setState({ models: new Map([[id, model]]) } as never);
  setGlobalRendererRef({ current: renderer });
  const tap = await startTap();
  scene.addMeshData(mesh);
  enqueueInstancedShards(id, [buildShardBytes(INSTANCED, instancedAt)], instancedShardSupplyToken(id));
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => { root!.render(<Drains renderer={renderer} modelId={id} lift={lift} />); });
  assert.ok(scene.isInstancedEntity(INSTANCED), 'setup: the repeated shape is drawn');
  /** Ordinary meshes uploaded after a device loss, and where. */
  const redrawn: (readonly [number, number[]])[] = [];
  /** The graphics device is lost and comes back; `meanwhile` happens in between. */
  const loseDevice = async (meanwhile: () => Promise<void> | void) => {
    gpu.device = null;
    await act(async () => { await meanwhile(); });
    gpu.scene = new Scene();
    gpu.scene.rebuildPendingBatches = () => { gpu.scene.pendingBatchKeys.clear(); };
    gpu.scene.appendToBatches = (meshes) => { redrawn.push(...meshes.map((mesh) => [mesh.expressId, at(mesh)] as const)); };
    const index = modelIndices(useViewerStore.getState().models).get(id)!;
    assert.equal(await rebuildReleasedScene({ device, pipeline: {}, scene: gpu.scene, instancedModelIndices: new Set([index]), isCurrent: () => true, requestRender() {} } as never), true);
    gpu.device = device;
    await act(async () => { root!.render(<Drains renderer={renderer} modelId={id} lift={lift} epoch={1} />); });
    return gpu.scene;
  };
  const release = async (): Promise<void> => { if (releaseInApp) await releaseInApp(); else await releaseVerifiedGeometry(tap, store, renderer); };
  return { scene, tap, mesh, model, renderer, redrawn, loseDevice, release };
}
/** A parsed file with one wall per given id. */
export const storeOf = (...walls: number[]) => new IfcParser().parseColumnar(new TextEncoder().encode(['ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
  "FILE_NAME('','',(''),(''),'','','');", "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
  ...walls.map((wall, i) => `#${wall}=IFCWALL('0aaaTW4LLX4xv5uCqZZG${String(i).padStart(2, '0')}',$,'Wall',$,$,#53,$,$,.STANDARD.);`),
  '#51=IFCCARTESIANPOINT((0.,0.,0.));', '#52=IFCAXIS2PLACEMENT3D(#51,$,$);', '#53=IFCLOCALPLACEMENT($,#52);',
  'ENDSEC;', 'END-ISO-10303-21;', ''].join('\n')).buffer as ArrayBuffer, { disableWorkerScan: true });
export type Loaded = Awaited<ReturnType<typeof load>>;

export const at = (mesh: MeshData) => [0, 1, 2].map((axis) => Math.round((mesh.positions[axis] + (mesh.origin?.[axis] ?? 0)) * 1000) / 1000 + 0);
export const move = (moves: [number, [number, number, number]][]) => act(async () => { useViewerStore.getState().setPendingMeshTranslations(new Map(moves), undefined, 'own'); });
export const lift = (y: number, { model }: Loaded) => useViewerStore.setState({ appliedEntityLevelOffsets: y === 0 ? new Map()
  : new Map([[model.id, { store: model.ifcDataStore!, offsets: new Map([[FLAT, y], [INSTANCED, y]]), geometryRefs: new Map() }]]) });
/** Exploded lifts the storey by `y`, or Stacked takes it down (0): what `useLevelDisplayEffect` records and queues. */
export const queueExploded = (y: number, loaded: Loaded) => {
  const before = useViewerStore.getState().appliedEntityLevelOffsets;
  const dy = y - (before.get(loaded.model.id)?.offsets.get(FLAT) ?? 0);
  lift(y, loaded);
  useViewerStore.getState().queueLevelMoves(new Map([[FLAT, [0, dy, 0]], [INSTANCED, [0, dy, 0]]]), before);
};

/** Where an export of the model finds both elements. */
export async function exported({ model }: Loaded): Promise<Record<number, number[]>> {
  const { meshes } = await withReleasedExportGeometry((context) =>
    withInstancedMeshes(model.geometryResult!, { modelId: model.id, idOffset: 0, maxExpressId: 9 }, context), [model.id]);
  return Object.fromEntries(meshes.map((mesh) => [mesh.expressId, at(mesh)]));
}

/** What the ids of the second model are moved by. */
export const SECOND = 100;
/** A second model joins: the viewport builds the ordinary shapes anew and uploads the second one's repeated shape, at `[3, 0, 0]`. */
export async function addSecond({ model, scene }: Loaded, loadState = model.loadState): Promise<FederatedModel> {
  const mesh = triangle(SECOND + FLAT);
  const second = { ...model, id: `${model.id}-second`, idOffset: SECOND, loadState, geometryResult: { ...model.geometryResult!, meshes: [mesh] } as GeometryResult };
  scene.clearFlatGeometry();
  scene.addMeshData(mesh);
  await act(async () => {
    useViewerStore.setState((state) => ({ models: new Map([...state.models, [second.id, second]]) }));
    enqueueInstancedShards(second.id, [buildShardBytes(INSTANCED, [3, 0, 0])], instancedShardSupplyToken(second.id));
  });
  // The viewport uploads it in a task of its own.
  await act(async () => { for (let i = 0; i < 200 && hasPendingInstancedShards(second.id); i++) await new Promise((resolve) => setTimeout(resolve, 5)); });
  assert.ok(scene.isInstancedEntity(SECOND + INSTANCED), 'setup: the repeated shape of the second model is drawn');
  return second;
}

/** An element made in the session joins the first model. */
export async function addMesh({ model, scene }: Loaded, made: MeshData): Promise<void> {
  await act(async () => useViewerStore.setState((state) => ({ models: new Map([...state.models].map(([id, m]) => [id,
    id === model.id ? { ...m, geometryResult: { ...m.geometryResult!, meshes: [...m.geometryResult!.meshes, made] } } : m])) })));
  scene.addMeshData(made);
}
