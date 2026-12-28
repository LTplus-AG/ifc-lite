/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14770: BIM ↔ scan deviation on a model reopened from the browser's stored copy (OPFS).
 * On reopen, flat meshes stay in OPFS (`geometryResult.meshes` is empty) while GPU-instanced
 * shapes live in the Scene. Deviation must read back stored flat meshes, include instanced
 * occurrences and placement, never mutate `geometryResult.meshes`, preserve cached BVH across
 * COPC LOD refreshes, and refuse cleanly when shapes are unreadable, displaced or changed.
 */

import 'fake-indexeddb/auto';
import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, it } from 'node:test';
import { createStore } from 'zustand/vanilla';
import type { MeshData } from '@ifc-lite/geometry';
import { ToolErrorCode, ToolExecutionError } from '@ifc-lite/mcp/browser';
import type { CopcLodNode } from '@ifc-lite/pointcloud';
import type { DeviationDistances, Renderer } from '@ifc-lite/renderer';
import { DeviationComputer, type DeviationComputeContext, type DeviationComputeOptions } from '../../../../../packages/renderer/src/deviation/deviation-computer.js';
import type { Scene } from '../../../../../packages/renderer/src/scene.js';
import { DeviationPanel } from '@/components/viewer/DeviationPanel';
import { subscribeModelRotationSync } from '@/components/viewer/useModelRotationSync';
import { tellPartMissing } from '@/components/viewer/tell-part-missing';
import { createCopcLodSink } from '@/hooks/ingest/copc/copcLodSink';
import { convergeFederationRtcFrame } from '@/hooks/ingest/federationRtcRebase';
import { setGlobalRendererRef } from '@/hooks/useBCF';
import { analysisStampOf, isAnalysisStale } from '@/hooks/useAnalysisStaleness';
import { analyticsDeviationOperations } from '@/lib/agent-tools/operations/analytics-deviation';
import type { OperationExecutionContext } from '@/lib/agent-tools/operations/contract';
import { getOpfsAnalysisBacking, setOpfsAnalysisBacking } from '@/services/opfs-cache/opfs-analysis-backing';
import { geometryBackingCommand } from '@/lib/geometry-backing/backing-debug-hook';
import type { TapState } from '@/lib/geometry-backing/store-backing-tap';
import { ModelShapesChangedError, ModelShapesUnreadableError } from '@/lib/geometry-backing/stored-flat-meshes';
import { withStoredModelsInMemory } from '@/lib/geometry-backing/stored-model-residency';
import { storedSceneDrawn } from '@/lib/geometry-backing/stored-scene-read';
import { releaseCpuMeshBuffers } from '@/lib/geometry-cpu-release';
import { modelRotationBaker } from '@/lib/model-placement/rotation-bake';
import { createPreviewAnalysis } from '@/lib/model-placement/preview-analysis';
import { placementMoved } from '@/lib/model-placement/spatial-invalidation';
import { emptyPlacementState, importPlacements, placementFor } from '@/lib/model-placement/state';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { useViewerStore } from '@/store';
import { discardInstancedShards } from '@/store/instancedShardQueue';
import { advance, cleanup, click, render } from '@/test/render';
import { addStoredModel, disk, editable, firstOpening, installBrowser, MODEL, reopen, restoreBrowser, SHAPE_EDITS, SHAPELESS_EDITS, wall } from '@/test/reopened-model-fixture';
import { holdReads, moveToSharedFrame, rebuildScene, turnInstancedShapes } from '@/test/reopened-model-control';
import { fixtureModel } from '@/test/store-fixture';
import { withReleasedExportGeometry } from '@/utils/instancedExport';
import { computeNativeDeviation, NativeDeviationError } from './compute-native-deviation';

Object.assign(globalThis, {
  GPUShaderStage: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 },
  GPUBufferUsage: { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512 },
});

const DISPLACED = /“house” was turned, or moved to line up with another model/;
const UNREADABLE = /Some shapes of “house” could not be read/;
const CHANGED = /The model changed while the result was being prepared/;
const state = () => useViewerStore.getState();
const model = () => {
  const found = state().models.get(MODEL);
  assert.ok(found?.ifcDataStore && found.geometryResult);
  return { ...found, ifcDataStore: found.ifcDataStore, geometryResult: found.geometryResult };
};

interface DeviationHarness {
  renderer: Renderer;
  computer: DeviationComputer;
  computeCalls: number;
  dispatches: number;
  bvhUploads: number;
  lastResult: Awaited<ReturnType<DeviationComputer['compute']>> | null;
}

/** Attach a real `DeviationComputer` onto the fixture's live `Scene` and fake WebGPU device. */
function installDeviationRenderer(scene: Scene, opts: {
  onBeforeCompute?: () => void;
  delayCompute?: () => Promise<void>;
  delayRead?: () => Promise<void>;
} = {}): DeviationHarness {
  let computeCalls = 0;
  let dispatches = 0;
  let bvhUploads = 0;
  let lastResult: Awaited<ReturnType<DeviationComputer['compute']>> | null = null;
  const fakeBuf = () => ({ size: 64, destroy() {} }) as unknown as GPUBuffer;
  const device = {
    createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
    createPipelineLayout: () => ({}) as GPUPipelineLayout,
    createShaderModule: () => ({}) as GPUShaderModule,
    createComputePipeline: () => ({}) as GPUComputePipeline,
    createCommandEncoder: () => ({
      beginComputePass: () => ({
        setPipeline() {},
        setBindGroup() {},
        dispatchWorkgroups() { dispatches++; },
        end() {},
      }),
      finish: () => ({}),
    }) as unknown as GPUCommandEncoder,
    createBindGroup: () => ({}) as GPUBindGroup,
    createBuffer: () => fakeBuf(),
    queue: {
      writeBuffer(_buf: GPUBuffer, _off: number, data: BufferSource) {
        if (data instanceof Float32Array && data.length >= 12 && data.length % 12 === 0) bvhUploads++;
      },
      submit() {},
      onSubmittedWorkDone: () => opts.delayCompute ? opts.delayCompute() : Promise.resolve(),
    },
  } as unknown as GPUDevice;

  const computer = new DeviationComputer();
  computer.init(device);
  const chunks = [{ vertexBuffer: fakeBuf(), deviationBuffer: fakeBuf(), pointCount: 4 }];
  const ctx: DeviationComputeContext = {
    device: { getDevice: () => device } as unknown as DeviationComputeContext['device'],
    scene,
    pointCloudRenderer: {
      getInternalNodes: () => [{ chunks, model: undefined }],
    } as unknown as DeviationComputeContext['pointCloudRenderer'],
    requestRender() {},
  };
  const distances: DeviationDistances = {
    values: new Float32Array([0.002, -0.003, 0.001, 0.004]),
    assets: [{ expressId: 100, modelIndex: 0, offset: 0, count: 4 }],
  };
  const base = getGlobalRenderer();
  assert.ok(base);
  const renderer = {
    ...base,
    getScene: () => scene,
    computeDeviations: async (computeOpts: DeviationComputeOptions = {}) => {
      computeCalls++;
      opts.onBeforeCompute?.();
      const result = await computer.compute(computeOpts, ctx);
      lastResult = result;
      return result;
    },
    readDeviationDistances: async () => {
      if (opts.delayRead) await opts.delayRead();
      return distances;
    },
    appendPointCloudChunk() {},
    removePointCloudChunk: () => 0,
  } as unknown as Renderer;
  setGlobalRendererRef({ current: renderer });
  return {
    renderer,
    computer,
    get computeCalls() { return computeCalls; },
    get dispatches() { return dispatches; },
    get bvhUploads() { return bvhUploads; },
    get lastResult() { return lastResult; },
  };
}

const place = (x: number, angle = 0) => {
  const scene = getGlobalRenderer()?.getScene();
  assert.ok(scene);
  (scene as unknown as Scene).setModelTranslation(0, [x, 0, 0]);
  useViewerStore.setState({
    modelPlacement: importPlacements(emptyPlacementState(), new Map([[MODEL, { translation: [x, 0, 0], rotation: { angle, pivot: [0, 0, 0] }, locked: false }]])),
  });
  modelRotationBaker.reconcile(new Map([[MODEL, { geometry: model().geometryResult, rotation: { angle, pivot: [0, 0, 0] } }]]));
};

before(installBrowser);
after(restoreBrowser);
beforeEach(() => {
  discardInstancedShards();
  modelRotationBaker.clear();
  useViewerStore.setState({
    mutationViews: new Map(),
    modelPlacement: emptyPlacementState(),
    pendingMeshTranslations: null,
    pointCloudAssetCount: 1,
    pointCloudDeviationComputed: false,
    pointCloudDeviationStatistics: null,
    pointCloudColorMode: 'rgb',
  });
});
afterEach(() => { cleanup(); });

it('#14787 a reopened model that was moved to a shared frame is compared there, like on a first opening', async () => {
  // Only a model without instanced shapes is moved by convergeFederationRtcFrame.
  // First in this file: the store remembers which model ids ever had instanced shards.
  const inSharedFrame = async (scene: Scene, move: () => void | Promise<void>, reopened = false) => {
    const harness = installDeviationRenderer(scene);
    const before = (await computeNativeDeviation(harness.renderer, 1.0)).result;
    const annex = { ...fixtureModel('annex', { idOffset: 100 }), loadedAt: 1 };
    const { geometryResult } = model();
    annex.geometryResult = { ...geometryResult, meshes: [wall(101, 0, [1, 0, 0, 1])], coordinateInfo: { ...geometryResult.coordinateInfo, wasmRtcOffset: { x: 1000, y: 2000, z: 0 } } };
    useViewerStore.setState(({ models }) => ({ models: new Map(models).set('annex', annex) }));
    await move();
    assert.deepEqual(model().geometryResult.coordinateInfo.wasmRtcOffset, { x: 1000, y: 2000, z: 0 }, 'the house followed annex');
    // Of a reopened model also before the viewport draws its next frame, which the scene waits for.
    const early = reopened && (await computeNativeDeviation(harness.renderer, 1.0)).result;
    rebuildScene();
    const { result } = await computeNativeDeviation(harness.renderer, 1.0);
    if (early) assert.deepEqual([early.bvhTriangles, early.bounds], [result.bvhTriangles, result.bounds]);
    assert.notDeepEqual(result.bounds, before.bounds);
    return { triangles: result.bvhTriangles, bounds: result.bounds };
  };
  const first = await inSharedFrame(await firstOpening([]), convergeFederationRtcFrame);
  await firstOpening([]);
  assert.deepEqual(await inSharedFrame(await reopen(), () => moveToSharedFrame(MODEL), true), first);
});

it('#14770 reopened model builds the exact same deviation BVH triangles and bounds as first opening without retaining meshes', async () => {
  const firstScene = await firstOpening();
  const firstHarness = installDeviationRenderer(firstScene);
  const firstRun = await computeNativeDeviation(firstHarness.renderer, 1.0);
  assert.equal(firstRun.result.bvhTriangles, 72, 'first opening: 3 flat walls (36) + 3 instanced walls (36)');
  assert.deepEqual(firstRun.result.bounds, { min: [-0.5, 0, -1], max: [21, 1, 1] });

  const reopenedScene = await reopen();
  const reopenedHarness = installDeviationRenderer(reopenedScene);
  assert.equal(model().geometryResult.meshes.length, 0, 'before compute: flat meshes stay in OPFS');
  const reopenedRun = await computeNativeDeviation(reopenedHarness.renderer, 1.0);
  assert.equal(reopenedRun.result.bvhTriangles, firstRun.result.bvhTriangles, 'reopened model includes both stored flat and instanced triangles');
  assert.deepEqual(reopenedRun.result.bounds, firstRun.result.bounds, 'reopened model bounds match first opening');
  assert.equal(model().geometryResult.meshes.length, 0, 'stored flat meshes are never retained in geometryResult.meshes');
});

it('#14770 reopened model with only flat meshes (no instanced shapes) computes deviation instead of failing with noMeshError', async () => {
  const firstScene = await firstOpening([]);
  const firstHarness = installDeviationRenderer(firstScene);
  const firstRun = await computeNativeDeviation(firstHarness.renderer, 1.0);
  assert.equal(firstRun.result.bvhTriangles, 36);
  assert.deepEqual(firstRun.result.bounds, { min: [0, 0, 0], max: [21, 1, 1] });

  const reopenedScene = await reopen();
  const reopenedHarness = installDeviationRenderer(reopenedScene);
  const reopenedRun = await computeNativeDeviation(reopenedHarness.renderer, 1.0);
  assert.equal(reopenedRun.result.bvhTriangles, 36);
  assert.deepEqual(reopenedRun.result.bounds, firstRun.result.bounds);
  assert.equal(model().geometryResult.meshes.length, 0);
});

it('#14770 translated reopened model (heading 0) matches first opening placement in deviation BVH', async () => {
  const firstScene = await firstOpening();
  const firstHarness = installDeviationRenderer(firstScene);
  place(50, 0);
  const firstRun = await computeNativeDeviation(firstHarness.renderer, 1.0);
  assert.deepEqual(firstRun.result.bounds, { min: [49.5, 0, -1], max: [71, 1, 1] });

  const reopenedScene = await reopen();
  const reopenedHarness = installDeviationRenderer(reopenedScene);
  place(50, 0);
  const reopenedRun = await computeNativeDeviation(reopenedHarness.renderer, 1.0);
  assert.equal(reopenedRun.result.bvhTriangles, firstRun.result.bvhTriangles);
  assert.deepEqual(reopenedRun.result.bounds, firstRun.result.bounds);
});

it('#14770 corrupt OPFS copy refuses deviation cleanly without dispatching GPU work', async () => {
  await firstOpening();
  disk.files.set('cpu.bin', new ArrayBuffer(64));
  const scene = await reopen();
  const harness = installDeviationRenderer(scene);
  await assert.rejects(computeNativeDeviation(harness.renderer, 1.0), (err: unknown) => {
    assert.ok(err instanceof ModelShapesUnreadableError);
    assert.match(err.message, UNREADABLE);
    return true;
  });
  assert.equal(harness.dispatches, 0, 'no GPU dispatch on unreadable stored shapes');
  assert.equal(state().pointCloudDeviationComputed, false);
});

it('#14770 lost instanced shapes or missing uploaded part refuses deviation instead of computing partially', async () => {
  await firstOpening();
  const scene = await reopen();
  const harness = installDeviationRenderer(scene);
  scene.removeInstancedTemplatesForModel(0);
  await assert.rejects(computeNativeDeviation(harness.renderer, 1.0), ModelShapesUnreadableError);
  assert.equal(harness.dispatches, 0);
  assert.equal(state().pointCloudDeviationComputed, false);

  const firstScene = await firstOpening();
  const firstHarness = installDeviationRenderer(firstScene);
  tellPartMissing(MODEL);
  await assert.rejects(computeNativeDeviation(firstHarness.renderer, 1.0), ModelShapesUnreadableError);
  assert.equal(firstHarness.dispatches, 0);
});

it('#14770 active appearance preview refuses deviation on reopened model and succeeds once cancelled', async () => {
  await firstOpening();
  const scene = await reopen();
  const harness = installDeviationRenderer(scene);
  const preview = scene.retainInstancedOccurrence(3, 0);
  preview.setSuppressed(true);
  await assert.rejects(computeNativeDeviation(harness.renderer, 1.0), /appearance preview/);
  assert.equal(harness.dispatches, 0);
  preview.setSuppressed(false);
  const run = await computeNativeDeviation(harness.renderer, 1.0);
  assert.equal(run.result.bvhTriangles, 72);
});

it('#14770 turned reopened model refuses deviation until heading 0', async () => {
  await firstOpening();
  const scene = await reopen();
  const harness = installDeviationRenderer(scene);
  place(0, Math.PI / 2);
  await assert.rejects(computeNativeDeviation(harness.renderer, 1.0), DISPLACED);
  assert.equal(harness.dispatches, 0);
  place(0, 0);
  const run = await computeNativeDeviation(harness.renderer, 1.0);
  assert.equal(run.result.bvhTriangles, 72);
});

it('#14770 model changes during async readback refuse with ModelShapesChangedError while shapeless edits succeed', async () => {
  const changes: Record<string, () => void> = {
    'meshed again': () => state().replaceEntityMeshes(MODEL, new Map([[1, [wall(1, 30, [1, 0, 0, 1])]]])),
    'closed': () => useViewerStore.setState({ models: new Map() }),
    'geometry cleared': () => useViewerStore.setState(({ models }) => {
      const current = models.get(MODEL);
      return current ? { models: new Map(models).set(MODEL, { ...current, geometryResult: null }) } : {};
    }),
    'moved': () => place(50, 0),
    'shape edit': () => SHAPE_EDITS['a deletion'](editable()),
  };
  for (const [what, mutate] of Object.entries(changes)) {
    await firstOpening();
    const scene = await reopen();
    const harness = installDeviationRenderer(scene);
    let releaseQueue = () => {};
    const blocker = withReleasedExportGeometry(() => new Promise<void>((resolve) => { releaseQueue = resolve; }), []);
    await new Promise((resolve) => setTimeout(resolve, 10));
    const pending = assert.rejects(computeNativeDeviation(harness.renderer, 1.0), (err: unknown) => {
      assert.ok(err instanceof ModelShapesChangedError, `${what}: expected ModelShapesChangedError, got ${err}`);
      assert.match(err.message, CHANGED);
      return true;
    }, what);
    mutate();
    releaseQueue();
    await Promise.all([blocker, pending]);
    assert.equal(harness.dispatches, 0, `${what}: no GPU dispatch`);
  }

  await firstOpening();
  const scene = await reopen();
  const harness = installDeviationRenderer(scene);
  const view = editable();
  let releaseQueue = () => {};
  const blocker = withReleasedExportGeometry(() => new Promise<void>((resolve) => { releaseQueue = resolve; }), []);
  await new Promise((resolve) => setTimeout(resolve, 10));
  const pending = computeNativeDeviation(harness.renderer, 1.0);
  SHAPELESS_EDITS['a property'](view);
  releaseQueue();
  await blocker;
  const run = await pending;
  assert.equal(run.result.bvhTriangles, 72, 'shapeless property edit during readback still succeeds');
});

it('#14770 federates all loaded stored models regardless of visibility, matching first-opening scene meshes', async () => {
  await firstOpening();
  const scene = await reopen();
  const harness = installDeviationRenderer(scene);

  // A second stored model contributes its triangles whether shown or hidden, matching collectAllSceneMeshes.
  addStoredModel('annex', [wall(1, 30, [1, 0, 0, 1])], false);
  const withHiddenAnnex = await computeNativeDeviation(harness.renderer, 1.0);
  assert.equal(withHiddenAnnex.result.bvhTriangles, 84);
  assert.deepEqual(withHiddenAnnex.result.bounds, { min: [-0.5, 0, -1], max: [31, 1, 1] });

  // Hiding the primary model to inspect the scan still computes the same complete triangles.
  useViewerStore.getState().setModelVisibility(MODEL, false);
  const allHidden = await computeNativeDeviation(harness.renderer, 1.0);
  assert.equal(allHidden.result.bvhTriangles, 84);

  // A corrupt loaded stored model refuses cleanly rather than silently computing partial triangles.
  addStoredModel('broken', null, false);
  await assert.rejects(computeNativeDeviation(harness.renderer, 1.0), (err: unknown) => {
    assert.ok(err instanceof ModelShapesUnreadableError);
    assert.match(err.message, /Some shapes of “broken” could not be read/);
    return true;
  });
});

it('#14770 COPC LOD chunk refresh reuses the cached complete BVH on a reopened model instead of dropping stored flat meshes', async () => {
  await firstOpening();
  const scene = await reopen();
  const harness = installDeviationRenderer(scene);
  const initial = await computeNativeDeviation(harness.renderer, 1.0);
  assert.equal(initial.result.bvhTriangles, 72);
  const uploadsAfterInitial = harness.bvhUploads;

  const sink = createCopcLodSink({ renderer: harness.renderer, handle: { id: 1 } });
  const revBefore = state().pointCloudDeviationRevision;
  sink.append(
    { id: '3-0-0-0', entry: { key: { d: 3, x: 0, y: 0, z: 0 } } } as unknown as CopcLodNode,
    { positions: new Float32Array(3), normalState: 'absent', pointCount: 1, bbox: { min: [0, 0, 0], max: [0, 0, 0] } },
  );
  sink.passSettled();
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.equal(state().pointCloudDeviationRevision, revBefore + 1);
  assert.equal(harness.lastResult?.bvhTriangles, 72, 'COPC refresh kept all 72 triangles from the cached BVH');
  assert.equal(harness.bvhUploads, uploadsAfterInitial, 'COPC refresh reused the cached BVH without rebuilding');
});

it('#14770 DeviationPanel shows computing state during readback, computes full triangles on reopen, and shows ModelShapesUnreadableError on corrupt copy', async () => {
  await firstOpening();
  const scene = await reopen();
  let finishCompute = () => {};
  let computeEntered = false;
  installDeviationRenderer(scene, {
    delayCompute: () => new Promise<void>((resolve) => {
      computeEntered = true;
      finishCompute = resolve;
    }),
  });

  render(<DeviationPanel triangleCount={36} />);
  const btn = () => [...document.querySelectorAll('button')].find((b) => /Compute deviation|Computing…|Recompute/.test(b.textContent ?? ''));
  assert.ok(btn());
  click(btn()!);
  for (let i = 0; i < 50 && !computeEntered; i++) await advance(10);
  assert.ok(computeEntered, 'compute entered GPU stage');
  assert.equal(btn()?.textContent?.trim(), 'Computing…');
  assert.equal(btn()?.disabled, true);
  finishCompute();
  for (let i = 0; i < 50 && !/72 tris/.test(document.body.textContent ?? ''); i++) await advance(15);
  assert.match(document.body.textContent ?? '', /72 tris/);
  assert.equal(state().pointCloudDeviationComputed, true);

  cleanup();
  await firstOpening();
  disk.files.set('cpu.bin', new ArrayBuffer(64));
  const brokenScene = await reopen();
  installDeviationRenderer(brokenScene);
  useViewerStore.setState({ pointCloudDeviationComputed: false, pointCloudDeviationStatistics: null });

  render(<DeviationPanel triangleCount={36} />);
  click(btn()!);
  for (let i = 0; i < 50 && !UNREADABLE.test(document.body.textContent ?? ''); i++) await advance(15);
  assert.match(document.body.textContent ?? '', UNREADABLE);
  assert.equal(state().pointCloudDeviationComputed, false);
});

it('#14770 pointclouds.computeDeviation operation succeeds on reopen and refuses cleanly on corrupt copy', async () => {
  const op = analyticsDeviationOperations.find((entry) => entry.id === 'pointclouds.computeDeviation');
  assert.ok(op);
  const makeExecCtx = () => ({
    model: { id: MODEL, store: model().ifcDataStore },
    commit: <T,>(fn: () => T) => fn(),
    commitAsync: <T,>(fn: () => Promise<T>) => fn(),
  }) as unknown as OperationExecutionContext;

  await firstOpening();
  const scene = await reopen();
  const harness = installDeviationRenderer(scene);
  const report = await op.execute({ tolerance_metres: 0.01 }, makeExecCtx());
  assert.ok(report);
  assert.equal(harness.lastResult?.bvhTriangles, 72);

  await firstOpening();
  disk.files.set('cpu.bin', new ArrayBuffer(64));
  const brokenScene = await reopen();
  installDeviationRenderer(brokenScene);
  useViewerStore.setState({ pointCloudDeviationComputed: false, pointCloudDeviationStatistics: null });
  await assert.rejects(op.execute({ tolerance_metres: 0.01 }, makeExecCtx()), (err: unknown) => {
    assert.ok(err instanceof ToolExecutionError);
    assert.equal(err.code, ToolErrorCode.UNSUPPORTED_OPERATION);
    assert.match(err.message, UNREADABLE);
    return true;
  });
});

it('#14770 COPC LOD settle keeps reusing the cached BVH after hiding a model, and invalidates to rgb on real changes', async () => {
  await firstOpening();
  const scene = await reopen();
  addStoredModel('annex', [wall(1, 30, [0, 0, 1, 1])], true);
  const harness = installDeviationRenderer(scene);

  const initial = await computeNativeDeviation(harness.renderer, 1.0);
  assert.equal(initial.result.bvhTriangles, 84, 'primary (72) + annex (12)');
  assert.equal(state().pointCloudDeviationComputed, true);
  assert.equal(state().pointCloudColorMode, 'deviation');

  // Hide annex (and primary) to inspect the coloured scan: the next settled COPC pass keeps reusing the same BVH.
  useViewerStore.getState().setModelVisibility('annex', false);
  useViewerStore.getState().setModelVisibility(MODEL, false);

  const sink = createCopcLodSink({ renderer: harness.renderer, handle: { id: 1 } });
  const revAfterInitial = state().pointCloudDeviationRevision;
  const uploadsAfterInitial = harness.bvhUploads;
  sink.append(
    { id: '3-0-0-0', entry: { key: { d: 3, x: 0, y: 0, z: 0 } } } as unknown as CopcLodNode,
    { positions: new Float32Array(3), normalState: 'absent', pointCount: 1, bbox: { min: [0, 0, 0], max: [0, 0, 0] } },
  );
  sink.passSettled();
  await new Promise((resolve) => setTimeout(resolve, 25));

  assert.equal(state().pointCloudDeviationRevision, revAfterInitial + 1, 'hiding models keeps the heat map live across COPC refreshes');
  assert.equal(state().pointCloudDeviationComputed, true);
  assert.equal(state().pointCloudColorMode, 'deviation');
  assert.equal(harness.bvhUploads, uploadsAfterInitial, 'same BVH reused without rebuilding');
  assert.equal(harness.lastResult?.bvhTriangles, 84);

  // Now perform real changes (edit, placement move, model list change): each must refuse reuse,
  // clear pointCloudDeviationComputed and reset pointCloudColorMode back to rgb (queued refreshes included).
  const realChanges: Record<string, () => void> = {
    'shape edit': () => SHAPE_EDITS['a deletion'](editable()),
    'placement move': () => place(25, 0),
    'model list change': () => useViewerStore.setState(({ models }) => { const next = new Map(models); next.delete('annex'); return { models: next }; }),
  };
  for (const [what, mutate] of Object.entries(realChanges)) {
    await firstOpening();
    const freshScene = await reopen();
    addStoredModel('annex', [wall(1, 30, [0, 0, 1, 1])], true);
    const freshHarness = installDeviationRenderer(freshScene);
    await computeNativeDeviation(freshHarness.renderer, 1.0);
    assert.equal(state().pointCloudDeviationComputed, true, `${what}: computed before change`);
    assert.equal(state().pointCloudColorMode, 'deviation', `${what}: colorMode is deviation before change`);

    mutate();
    const revBefore = state().pointCloudDeviationRevision;
    const uploadsBefore = freshHarness.bvhUploads;
    const freshSink = createCopcLodSink({ renderer: freshHarness.renderer, handle: { id: 1 } });
    freshSink.append(
      { id: '3-1-0-0', entry: { key: { d: 3, x: 1, y: 0, z: 0 } } } as unknown as CopcLodNode,
      { positions: new Float32Array(3), normalState: 'absent', pointCount: 1, bbox: { min: [0, 0, 0], max: [0, 0, 0] } },
    );
    freshSink.passSettled();
    freshSink.append(
      { id: '3-1-0-1', entry: { key: { d: 3, x: 1, y: 0, z: 1 } } } as unknown as CopcLodNode,
      { positions: new Float32Array(3), normalState: 'absent', pointCount: 1, bbox: { min: [0, 0, 0], max: [0, 0, 0] } },
    );
    freshSink.passSettled();
    await new Promise((resolve) => setTimeout(resolve, 25));

    assert.equal(state().pointCloudDeviationRevision, revBefore, `${what}: stale distances are never stamped current`);
    assert.equal(state().pointCloudDeviationComputed, false, `${what}: stale run is invalidated`);
    assert.equal(state().pointCloudColorMode, 'rgb', `${what}: color mode returns to rgb on invalidation`);
    assert.equal(freshHarness.bvhUploads, uploadsBefore);
  }
});

it('#14770 explicit recompute rebuilds BVH when a remeshed wall keeps vertex 0, origin, IDs and lengths but moves its opposite end', async () => {
  await firstOpening();
  const scene = await reopen();
  const harness = installDeviationRenderer(scene);

  const first = await computeNativeDeviation(harness.renderer, 1.0);
  const maxBefore = first.result.bounds!.max[0];

  // Remesh wall 1 keeping positions[0..2] (0,0,0), origin, expressId and buffer lengths identical,
  // while extending its opposite end along +X to x = 42.
  const movedWall = wall(1, 0, [1, 0, 0, 1]);
  movedWall.positions[3] = 42;
  movedWall.positions[6] = 42;
  movedWall.positions[15] = 42;
  movedWall.positions[18] = 42;
  state().replaceEntityMeshes(MODEL, new Map([[1, [movedWall]]]));

  const uploadsBefore = harness.bvhUploads;
  const second = await computeNativeDeviation(harness.renderer, 1.0);
  assert.ok(harness.bvhUploads > uploadsBefore, 'BVH was rebuilt for the remeshed wall');
  assert.ok(second.result.bounds!.max[0] >= 42 && second.result.bounds!.max[0] > maxBefore, 'new bounds reflect the moved opposite end');
});

it('#14770 a superseded or ModelShapesChangedError failure never clears a newer computed run', async () => {
  await firstOpening();
  const scene = await reopen();
  let releaseOld = () => {};
  let oldEntered = false;
  installDeviationRenderer(scene, {
    delayCompute: () => new Promise<void>((resolve) => {
      oldEntered = true;
      releaseOld = resolve;
    }),
  });

  render(<DeviationPanel triangleCount={36} />);
  const btn = () => [...document.querySelectorAll('button')].find((b) => /Compute deviation|Computing…|Recompute/.test(b.textContent ?? ''));
  assert.ok(btn());
  click(btn()!);
  for (let i = 0; i < 50 && !oldEntered; i++) await advance(10);
  assert.ok(oldEntered);

  // While the older reopened run is still blocked inside withReleasedExportGeometry, a replacement
  // model and renderer complete a newer run without waiting on the old export queue.
  const freshScene = await firstOpening();
  const freshHarness = installDeviationRenderer(freshScene);
  await computeNativeDeviation(freshHarness.renderer, 1.0);
  assert.equal(state().pointCloudDeviationComputed, true);
  assert.equal(state().pointCloudColorMode, 'deviation');
  const newerRevision = state().pointCloudDeviationRevision;

  // Release the older run: its model was replaced so it rejects with ModelShapesChangedError,
  // which must never clear the newer run's computed state or colour mode.
  releaseOld();
  await advance(25);

  assert.equal(state().pointCloudDeviationRevision, newerRevision);
  assert.equal(state().pointCloudDeviationComputed, true, 'old rejected run never clears the newer run');
  assert.equal(state().pointCloudColorMode, 'deviation');
  cleanup();

  // Also cover post-publication readback supersession on the same reopened model (exportTail already free).
  await firstOpening();
  const reopenedScene = await reopen();
  let releaseRead = () => {};
  let readEntered = false;
  const oldReadHarness = installDeviationRenderer(reopenedScene, {
    delayRead: () => new Promise<void>((resolve) => {
      readEntered = true;
      releaseRead = resolve;
    }),
  });
  const pendingOldRead = computeNativeDeviation(oldReadHarness.renderer, 1.0);
  for (let i = 0; i < 50 && !readEntered; i++) await advance(10);
  assert.ok(readEntered);

  const replacementHarness = installDeviationRenderer(reopenedScene);
  await computeNativeDeviation(replacementHarness.renderer, 1.0);
  const replacementRevision = state().pointCloudDeviationRevision;
  assert.equal(state().pointCloudDeviationComputed, true);

  // Mutate the model before releasing the superseded readback; it must reject without invalidating replacementRevision.
  editable().deleteEntity(1);
  releaseRead();
  await assert.rejects(pendingOldRead, /superseded/);
  assert.equal(state().pointCloudDeviationRevision, replacementRevision);
  assert.equal(state().pointCloudDeviationComputed, true, 'superseded post-publication check never clears the newer run');
  assert.equal(state().pointCloudColorMode, 'deviation');
});

it('#14770/#14752 pointclouds.computeDeviation waits during storedSceneRead and stamps the published state', async () => {
  await firstOpening();
  const reopenedScene = await reopen();
  const harness = installDeviationRenderer(reopenedScene);
  const reopenedModel = state().models.get(MODEL)!;
  const computeOp = analyticsDeviationOperations.find((op) => op.id === 'pointclouds.computeDeviation')!;
  const opCtx = {
    signal: new AbortController().signal,
    model: { id: MODEL, name: MODEL, expressIdOffset: 0, maxExpressId: 7 },
    commitAsync: <T,>(fn: () => Promise<T>) => fn(),
  } as unknown as OperationExecutionContext;

  // Publish bumps geometryContentVersion and applies a translation placement.
  useViewerStore.setState({
    models: new Map([[MODEL, { ...reopenedModel, ifcDataStore: null, geometryResult: null }]]),
    ifcDataStore: null,
    geometryResult: null,
  });
  const endOpRead = storedSceneDrawn({ id: MODEL, name: MODEL });
  try {
    let settled = false;
    const pending = computeOp.execute({ tolerance_metres: 0.05 }, opCtx).then((res) => { settled = true; return res; });
    await advance(15);
    assert.equal(settled, false, 'computeDeviation operation waits while storedSceneRead is active');
    assert.equal(harness.computeCalls, 0);

    const movedPlacement = importPlacements(emptyPlacementState(), new Map([[MODEL, { translation: [0.5, 0, 0], locked: false }]]));
    useViewerStore.setState((s) => ({
      models: new Map([[MODEL, reopenedModel]]),
      ifcDataStore: reopenedModel.ifcDataStore,
      geometryResult: reopenedModel.geometryResult,
      geometryContentVersion: s.geometryContentVersion + 1,
      modelPlacement: movedPlacement,
    }));
    endOpRead(true);

    const report = await pending as { revision: number; overall: { count: number } };
    assert.ok(report.overall.count > 0, 'operation returns its report instead of stale');
    assert.equal(state().pointCloudDeviationComputed, true);
    const saved = state().pointCloudDeviationStatistics;
    assert.ok(saved);
    assert.equal(isAnalysisStale(analysisStampOf(saved), state()), false, 'operation report is stamped with post-publish state');
  } finally {
    endOpRead(true);
  }
});

it('#14770/#14752 DeviationPanel waits during storedSceneRead, ignores a second click, and stamps the published state', async () => {
  await firstOpening();
  const reopenedScene = await reopen();
  const reopenedModel = state().models.get(MODEL)!;

  useViewerStore.setState({
    pointCloudDeviationComputed: false,
    pointCloudDeviationStatistics: null,
    pointCloudColorMode: 'rgb',
    models: new Map([[MODEL, { ...reopenedModel, ifcDataStore: null, geometryResult: null }]]),
    ifcDataStore: null,
    geometryResult: null,
  });
  const panelHarness = installDeviationRenderer(reopenedScene);
  const endPanelRead = storedSceneDrawn({ id: MODEL, name: MODEL });
  try {
    render(<DeviationPanel triangleCount={36} />);
    const btn = () => [...document.querySelectorAll('button')].find((b) => /Compute deviation|Computing…|Recompute/.test(b.textContent ?? '')) as HTMLButtonElement | undefined;
    assert.ok(btn());
    click(btn()!);
    assert.equal(btn()?.disabled, true, 'panel is running while waiting on storedSceneRead');
    assert.match(btn()?.textContent ?? '', /Computing…/);
    click(btn()!); // second click while waiting must start nothing
    await advance(15);
    assert.equal(panelHarness.computeCalls, 0);

    const nextPlacement = importPlacements(state().modelPlacement, new Map([[MODEL, { translation: [1.0, 0, 0], locked: false }]]));
    useViewerStore.setState((s) => ({
      models: new Map([[MODEL, reopenedModel]]),
      ifcDataStore: reopenedModel.ifcDataStore,
      geometryResult: reopenedModel.geometryResult,
      geometryContentVersion: s.geometryContentVersion + 1,
      modelPlacement: nextPlacement,
    }));
    endPanelRead(true);

    for (let i = 0; i < 60 && !state().pointCloudDeviationStatistics; i++) await advance(10);
    assert.equal(panelHarness.computeCalls, 1, 'second click during wait did not trigger a second run');
    assert.equal(panelHarness.dispatches, 1, 'second click during wait did not dispatch a second GPU pass');
    assert.match(document.body.textContent ?? '', /72 tris/);
    const panelStats = state().pointCloudDeviationStatistics;
    assert.ok(panelStats, 'panel derived deviation statistics');
    assert.equal(isAnalysisStale(analysisStampOf(panelStats), state()), false, 'panel statistics are not outdated after publish');
    assert.equal(btn()?.disabled, false);
  } finally {
    endPanelRead(true);
    cleanup();
  }
});

it('#14770/#14752 pointclouds.computeDeviation answers stale and DeviationPanel shows error and stops running on withdrawn storedSceneRead', async () => {
  await firstOpening();
  const reopenedScene = await reopen();
  const harness = installDeviationRenderer(reopenedScene);
  const reopenedModel = state().models.get(MODEL)!;
  const computeOp = analyticsDeviationOperations.find((op) => op.id === 'pointclouds.computeDeviation')!;
  const opCtx = {
    signal: new AbortController().signal,
    model: { id: MODEL, name: MODEL, expressIdOffset: 0, maxExpressId: 7 },
    commitAsync: <T,>(fn: () => Promise<T>) => fn(),
  } as unknown as OperationExecutionContext;

  // 1. Operation path: withdrawn scene answers stale with 0 BVH uploads.
  useViewerStore.setState({
    models: new Map([[MODEL, { ...reopenedModel, ifcDataStore: null, geometryResult: null }]]),
    ifcDataStore: null,
    geometryResult: null,
  });
  const endOpRead = storedSceneDrawn({ id: MODEL, name: MODEL });
  try {
    const pending = computeOp.execute({ tolerance_metres: 0.05 }, opCtx);
    endOpRead(false);
    await assert.rejects(
      pending,
      (err: unknown) => err instanceof ToolExecutionError && err.code === ToolErrorCode.STATE_CHANGED,
    );
    assert.equal(harness.bvhUploads, 0);
    assert.equal(state().pointCloudDeviationComputed, false);
  } finally {
    endOpRead(false);
  }

  // 2. Panel path: withdrawn scene shows error, clears running state, and dispatches no BVH.
  const panelHarness = installDeviationRenderer(reopenedScene);
  const endPanelRead = storedSceneDrawn({ id: MODEL, name: MODEL });
  try {
    render(<DeviationPanel triangleCount={36} />);
    const btn = () => [...document.querySelectorAll('button')].find((b) => /Compute deviation|Computing…|Recompute/.test(b.textContent ?? '')) as HTMLButtonElement | undefined;
    assert.ok(btn());
    click(btn()!);
    assert.equal(btn()?.disabled, true);
    endPanelRead(false);

    for (let i = 0; i < 40 && btn()?.disabled; i++) await advance(10);
    assert.equal(btn()?.disabled, false, 'panel stops running after withdrawn storedSceneRead');
    assert.match(document.body.textContent ?? '', CHANGED);
    assert.equal(panelHarness.computeCalls, 0);
    assert.equal(state().pointCloudDeviationComputed, false);
  } finally {
    endPanelRead(false);
    cleanup();
  }
});

async function raceDeadline<T>(promise: Promise<T>, ms: number): Promise<
  | { status: 'resolved' }
  | { status: 'rejected'; reason: unknown }
  | { status: 'pending' }
> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise.then(
        () => ({ status: 'resolved' as const }),
        (reason: unknown) => ({ status: 'rejected' as const, reason }),
      ),
      new Promise<{ status: 'pending' }>((resolve) => {
        timer = setTimeout(() => resolve({ status: 'pending' }), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

it('#14770 pointclouds.computeDeviation honors cancellation during storedSceneRead and async OPFS readback before GPU dispatch', async () => {
  const computeOp = analyticsDeviationOperations.find((op) => op.id === 'pointclouds.computeDeviation')!;

  // 1. Abort while waiting on storedSceneRead: must reject without admitting commitAsync or dispatching GPU.
  await firstOpening();
  const scene1 = await reopen();
  const harness1 = installDeviationRenderer(scene1);
  const model1 = state().models.get(MODEL)!;
  useViewerStore.setState({
    models: new Map([[MODEL, { ...model1, ifcDataStore: null, geometryResult: null }]]),
    ifcDataStore: null,
    geometryResult: null,
  });
  const endRead = storedSceneDrawn({ id: MODEL, name: MODEL });
  const abort1 = new AbortController();
  let commitCalls1 = 0;
  const ctx1 = {
    signal: abort1.signal,
    model: { id: MODEL, name: MODEL, expressIdOffset: 0, maxExpressId: 7 },
    commitAsync: <T,>(fn: () => Promise<T>) => { commitCalls1++; return fn(); },
  } as unknown as OperationExecutionContext;
  const pending1 = computeOp.execute({ tolerance_metres: 0.05 }, ctx1);
  try {
    await advance(10);
    abort1.abort(new Error('cancelled during storedSceneRead'));
    const outcome1 = await raceDeadline(pending1, 50);
    if (outcome1.status !== 'rejected') {
      assert.fail(`aborting during storedSceneRead should reject before storedSceneRead settles (got ${outcome1.status})`);
    }
    assert.match(String(outcome1.reason), /cancelled during storedSceneRead/);
    useViewerStore.setState({
      models: new Map([[MODEL, model1]]),
      ifcDataStore: model1.ifcDataStore,
      geometryResult: model1.geometryResult,
    });
    endRead(true);
    await advance(15);
    assert.equal(commitCalls1, 0, 'commitAsync was not admitted while cancelled during storedSceneRead');
    assert.equal(harness1.computeCalls, 0, 'no GPU dispatch after cancellation during storedSceneRead');
    assert.equal(state().pointCloudDeviationComputed, false);
  } finally {
    endRead(true);
    await pending1.catch(() => { /* swallow-ok: drain rejected or late-settled promise on failure */ });
  }

  // 2. Abort while waiting on async OPFS geometry readback (export queue): rejects immediately, never enters commitAsync or GPU.
  await firstOpening();
  const scene2 = await reopen();
  const harness2 = installDeviationRenderer(scene2);
  let releaseQueue = () => {};
  const blocker = withReleasedExportGeometry(() => new Promise<void>((resolve) => { releaseQueue = resolve; }), []);
  await advance(10);
  const abort2 = new AbortController();
  let commitCalls2 = 0;
  const ctx2 = {
    signal: abort2.signal,
    model: { id: MODEL, name: MODEL, expressIdOffset: 0, maxExpressId: 7 },
    commitAsync: <T,>(fn: () => Promise<T>) => { commitCalls2++; return fn(); },
  } as unknown as OperationExecutionContext;
  const pending2 = computeOp.execute({ tolerance_metres: 0.05 }, ctx2);
  try {
    await advance(10);
    abort2.abort(new Error('cancelled during OPFS readback'));
    const outcome2 = await raceDeadline(pending2, 50);
    if (outcome2.status !== 'rejected') {
      assert.fail(`aborting during OPFS readback should reject before export queue settles (got ${outcome2.status})`);
    }
    assert.match(String(outcome2.reason), /cancelled during OPFS readback/);
    assert.equal(commitCalls2, 0, 'commitAsync was not admitted while cancelled during OPFS readback');
    assert.equal(harness2.computeCalls, 0, 'no GPU dispatch after cancellation during OPFS readback');
  } finally {
    releaseQueue();
    await blocker;
    await pending2.catch(() => { /* swallow-ok: drain rejected or late-settled promise on failure */ });
  }
  await advance(15);
  assert.equal(commitCalls2, 0, 'released readback queue still did not enter commitAsync');
  assert.equal(harness2.computeCalls, 0, 'released readback queue still did not dispatch GPU');
  assert.equal(state().pointCloudDeviationComputed, false);

  // 3. Abort AFTER GPU dispatch is admitted: admitted GPU work is non-cancellable and completes.
  await firstOpening();
  const scene3 = await reopen();
  let releaseGpu = () => {};
  let gpuEntered = false;
  const harness3 = installDeviationRenderer(scene3, {
    delayCompute: () => new Promise<void>((resolve) => {
      gpuEntered = true;
      releaseGpu = resolve;
    }),
  });
  const abort3 = new AbortController();
  let commitCalls3 = 0;
  const ctx3 = {
    signal: abort3.signal,
    model: { id: MODEL, name: MODEL, expressIdOffset: 0, maxExpressId: 7 },
    commitAsync: <T,>(fn: () => Promise<T>) => { commitCalls3++; return fn(); },
  } as unknown as OperationExecutionContext;
  const pending3 = computeOp.execute({ tolerance_metres: 0.05 }, ctx3);
  for (let i = 0; i < 50 && !gpuEntered; i++) await advance(10);
  assert.ok(gpuEntered, 'GPU dispatch was admitted');
  abort3.abort(new Error('late cancellation after dispatch'));
  releaseGpu();
  const report3 = await pending3 as { overall: { count: number } };
  assert.equal(commitCalls3, 1);
  assert.equal(harness3.dispatches, 1);
  assert.ok(report3.overall.count > 0, 'admitted GPU work completes despite late abort');
  assert.equal(state().pointCloudDeviationComputed, true);
});

it('#14770 deleted instanced wall is excluded from deviation BVH while hidden undeleted instanced wall stays included', async () => {
  await firstOpening();
  const scene = await reopen();
  const harness = installDeviationRenderer(scene);

  // Baseline: 3 flat (36) + 3 instanced (36) = 72 triangles.
  const baseline = await computeNativeDeviation(harness.renderer, 1.0);
  assert.equal(baseline.result.bvhTriangles, 72);

  // Hide undeleted instanced wall 4: still included in BVH (72 triangles).
  state().hideEntities([4]);
  const hiddenOnly = await computeNativeDeviation(harness.renderer, 1.0);
  assert.equal(hiddenOnly.result.bvhTriangles, 72, 'hidden undeleted instanced wall stays in BVH');

  // Delete instanced wall 3 (tombstone): its 12 triangles must drop out (60 triangles left).
  editable().deleteEntity(3);
  const afterDelete = await computeNativeDeviation(harness.renderer, 1.0);
  assert.equal(afterDelete.result.bvhTriangles, 60, 'deleted instanced wall 3 is excluded from deviation BVH');

  // Also verify first-opening parity when instanced wall 3 is deleted.
  const firstScene = await firstOpening();
  const firstHarness = installDeviationRenderer(firstScene);
  editable().deleteEntity(3);
  const firstAfterDelete = await computeNativeDeviation(firstHarness.renderer, 1.0);
  assert.equal(firstAfterDelete.result.bvhTriangles, 60, 'first-opening deviation also excludes deleted instanced wall 3');
});

it('#14770 deleting primary or secondary owner of a colour-merged shared mesh filters only deleted triangles from deviation BVH', async () => {
  const makeSharedMesh = (primary: MeshData, secondary: MeshData): MeshData => {
    const pVerts = primary.positions.length / 3;
    const sVerts = secondary.positions.length / 3;
    const positions = new Float32Array(primary.positions.length + secondary.positions.length);
    positions.set(primary.positions, 0);
    positions.set(secondary.positions, primary.positions.length);
    const normals = new Float32Array(primary.normals.length + secondary.normals.length);
    normals.set(primary.normals, 0);
    normals.set(secondary.normals, primary.normals.length);
    const indices = new Uint32Array(primary.indices.length + secondary.indices.length);
    indices.set(primary.indices, 0);
    for (let i = 0; i < secondary.indices.length; i++) {
      indices[primary.indices.length + i] = secondary.indices[i] + pVerts;
    }
    const entityIds = new Uint32Array(pVerts + sVerts);
    entityIds.fill(primary.expressId, 0, pVerts);
    entityIds.fill(secondary.expressId, pVerts);
    return {
      ...primary,
      positions,
      normals,
      indices,
      entityIds,
    };
  };

  // Replace flat walls 1 and 2 with one colour-merged shared mesh (primary = 1, secondary = 2; 24 tris) + dedicated wall 5 (12 tris) + 3 instanced (36 tris) = 72 tris.
  const scene = await firstOpening();
  const current = state().models.get(MODEL)!;
  const orig = current.geometryResult!.meshes;
  const wall1 = orig.find((m) => m.expressId === 1)!;
  const wall2 = orig.find((m) => m.expressId === 2)!;
  const others = orig.filter((m) => m.expressId !== 1 && m.expressId !== 2);
  const sharedMeshes = [makeSharedMesh(wall1, wall2), ...others];
  const geometryResult = { ...current.geometryResult!, meshes: sharedMeshes };
  useViewerStore.setState({
    models: new Map([[MODEL, { ...current, geometryResult }]]),
    geometryResult,
  });
  const harness = installDeviationRenderer(scene);

  // Baseline: 24 (shared 1+2) + 12 (wall 5) + 36 (instanced) = 72 triangles.
  const baseline = await computeNativeDeviation(harness.renderer, 1.0);
  assert.equal(baseline.result.bvhTriangles, 72);

  // 1. Delete primary owner (wall 1): surviving secondary owner (wall 2) must stay in the BVH (72 - 12 = 60).
  const edits = editable();
  edits.deleteEntity(1);
  const afterPrimaryDelete = await computeNativeDeviation(harness.renderer, 1.0);
  assert.equal(afterPrimaryDelete.result.bvhTriangles, 60, 'deleting primary owner keeps surviving secondary triangles in BVH');

  // 2. Delete secondary owner (wall 2) as well: both owners gone (60 - 12 = 48).
  edits.deleteEntity(2);
  const afterBothDeleted = await computeNativeDeviation(harness.renderer, 1.0);
  assert.equal(afterBothDeleted.result.bvhTriangles, 48, 'deleting both owners drops the entire shared mesh');

  // 3. Fresh run deleting ONLY secondary owner (wall 2): primary owner (wall 1) stays in BVH (72 - 12 = 60).
  const scene2 = await firstOpening();
  const current2 = state().models.get(MODEL)!;
  const orig2 = current2.geometryResult!.meshes;
  const sharedMeshes2 = [
    makeSharedMesh(orig2.find((m) => m.expressId === 1)!, orig2.find((m) => m.expressId === 2)!),
    ...orig2.filter((m) => m.expressId !== 1 && m.expressId !== 2),
  ];
  const geometryResult2 = { ...current2.geometryResult!, meshes: sharedMeshes2 };
  useViewerStore.setState({
    models: new Map([[MODEL, { ...current2, geometryResult: geometryResult2 }]]),
    geometryResult: geometryResult2,
  });
  const harness2 = installDeviationRenderer(scene2);
  editable().deleteEntity(2);
  const afterSecondaryDelete = await computeNativeDeviation(harness2.renderer, 1.0);
  assert.equal(afterSecondaryDelete.result.bvhTriangles, 60, 'deleting secondary owner drops its triangles while keeping primary owner');
});

it('#14770 deleting all remaining geometry invalidates the previous deviation result before throwing noMeshError', async () => {
  // Flat-only model (no instanced occurrences): 3 walls = 36 triangles.
  const scene = await firstOpening([]);
  const harness = installDeviationRenderer(scene);
  const initial = await computeNativeDeviation(harness.renderer, 1.0);
  assert.equal(initial.result.bvhTriangles, 36);
  assert.equal(state().pointCloudDeviationComputed, true);
  assert.equal(state().pointCloudColorMode, 'deviation');

  // Delete all remaining walls and recompute: must invalidate the previous computed state before throwing noMeshError.
  const edits = editable();
  edits.deleteEntity(1);
  edits.deleteEntity(2);
  edits.deleteEntity(5);
  await assert.rejects(
    computeNativeDeviation(harness.renderer, 1.0),
    (err: unknown) => err instanceof NativeDeviationError && err.key === 'deviationPanel.noMeshError',
    'recomputing after deleting all geometry must throw noMeshError',
  );
  assert.equal(state().pointCloudDeviationComputed, false, 'previous deviation run must be invalidated when dispatch produces 0 BVH triangles');
  assert.equal(state().pointCloudColorMode, 'rgb', 'point cloud colour mode must revert from deviation after invalidation');
});

it('#14770 reopened model with stored colour-merged [1+2, 5] backing computes deviation and preserves surviving sibling on delete', async () => {
  const makeSharedMesh = (primary: MeshData, secondary: MeshData): MeshData => {
    const pVerts = primary.positions.length / 3;
    const sVerts = secondary.positions.length / 3;
    const positions = new Float32Array(primary.positions.length + secondary.positions.length);
    positions.set(primary.positions, 0);
    positions.set(secondary.positions, primary.positions.length);
    const normals = new Float32Array(primary.normals.length + secondary.normals.length);
    normals.set(primary.normals, 0);
    normals.set(secondary.normals, primary.normals.length);
    const indices = new Uint32Array(primary.indices.length + secondary.indices.length);
    indices.set(primary.indices, 0);
    for (let i = 0; i < secondary.indices.length; i++) {
      indices[primary.indices.length + i] = secondary.indices[i] + pVerts;
    }
    const entityIds = new Uint32Array(pVerts + sVerts);
    entityIds.fill(primary.expressId, 0, pVerts);
    entityIds.fill(secondary.expressId, pVerts);
    return { ...primary, positions, normals, indices, entityIds };
  };

  const setupReopenedShared = async () => {
    await firstOpening();
    const scene = await reopen();
    const storedModel = state().models.get(MODEL)!;
    const origBacking = getOpfsAnalysisBacking(storedModel.ifcDataStore!)!;
    const merged = makeSharedMesh(wall(1, 0, [1, 0, 0, 1]), wall(2, 10, [1, 0, 0, 1]));
    setOpfsAnalysisBacking(storedModel.ifcDataStore!, {
      ...origBacking,
      flatEvidence: [{ expressId: 1 }, { expressId: 5 }],
      readMeshes: async () => [merged, wall(5, 20, [1, 0, 0, 1])],
    });
    return installDeviationRenderer(scene);
  };

  // 1. Live reopened [1+2, 5] backing + 3 instanced = 72 triangles (owner 2 must not fail as missing).
  const harness = await setupReopenedShared();
  const live = await computeNativeDeviation(harness.renderer, 1.0);
  assert.equal(live.result.bvhTriangles, 72, 'live reopened [1+2, 5] backing includes both shared owners');

  // 2. Delete primary owner 1: surviving secondary owner 2 must remain in the BVH (72 - 12 = 60).
  const edits = editable();
  edits.deleteEntity(1);
  const afterPrimaryDelete = await computeNativeDeviation(harness.renderer, 1.0);
  assert.equal(afterPrimaryDelete.result.bvhTriangles, 60, 'deleting primary owner 1 keeps surviving sibling 2 from stored shared mesh');

  // 3. Delete secondary owner 2 as well: both owners dropped (60 - 12 = 48).
  edits.deleteEntity(2);
  const afterBothDeleted = await computeNativeDeviation(harness.renderer, 1.0);
  assert.equal(afterBothDeleted.result.bvhTriangles, 48, 'deleting both owners drops the entire stored shared mesh');

  // 4. Fresh reopen deleting only secondary owner 2: primary owner 1 survives (72 - 12 = 60).
  const harness2 = await setupReopenedShared();
  editable().deleteEntity(2);
  const afterSecondaryDelete = await computeNativeDeviation(harness2.renderer, 1.0);
  assert.equal(afterSecondaryDelete.result.bvhTriangles, 60, 'deleting secondary owner 2 keeps primary owner 1 from stored shared mesh');
});

it('#14770 COPC LOD refresh waits for unrelated stored scene read, coalesces chunks into one refresh, and invalidates if model closes while waiting', async () => {
  await firstOpening();
  const scene = await reopen();
  const harness = installDeviationRenderer(scene);
  const initial = await computeNativeDeviation(harness.renderer, 1.0);
  assert.equal(initial.result.bvhTriangles, 72);
  const uploadsAfterInitial = harness.bvhUploads;

  const sink = createCopcLodSink({ renderer: harness.renderer, handle: { id: 1 } });
  const pushChunk = (id: string) => {
    sink.append(
      { id, entry: { key: { d: 3, x: 0, y: 0, z: 0 } } } as unknown as CopcLodNode,
      { positions: new Float32Array(3), normalState: 'absent', pointCount: 1, bbox: { min: [0, 0, 0], max: [0, 0, 0] } },
    );
    sink.passSettled();
  };

  // 1. Unrelated stored scene read active during append/passSettled, then withdrawn and camera stops moving.
  const revBefore1 = state().pointCloudDeviationRevision;
  const callsBefore1 = harness.computeCalls;
  const finishRead1 = storedSceneDrawn({ id: 'unrelated-1', name: 'unrelated-1.ifc' });
  pushChunk('3-0-0-1');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(harness.computeCalls, callsBefore1, 'no GPU refresh runs while stored scene read is active');
  assert.equal(state().pointCloudDeviationRevision, revBefore1);

  finishRead1(false);
  for (let i = 0; i < 40 && state().pointCloudDeviationRevision === revBefore1; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(state().pointCloudDeviationRevision, revBefore1 + 1, 'deferred refresh runs once unrelated read withdraws');
  assert.equal(harness.computeCalls, callsBefore1 + 1, 'exactly one GPU refresh runs after withdrawal');
  assert.equal(harness.bvhUploads, uploadsAfterInitial, 'deferred refresh reuses cached BVH');
  assert.equal(harness.lastResult?.bvhTriangles, 72);

  // 2. Several chunks arrive during one stored scene read -> coalesced into ONE refresh at the end.
  const revBefore2 = state().pointCloudDeviationRevision;
  const callsBefore2 = harness.computeCalls;
  const finishRead2 = storedSceneDrawn({ id: 'unrelated-2', name: 'unrelated-2.ifc' });
  pushChunk('3-0-0-2');
  pushChunk('3-0-0-3');
  pushChunk('3-0-0-4');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(harness.computeCalls, callsBefore2, 'coalesced chunks wait while read is active');

  finishRead2(false);
  for (let i = 0; i < 40 && state().pointCloudDeviationRevision === revBefore2; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(state().pointCloudDeviationRevision, revBefore2 + 1, 'multiple chunks during one read bump revision once');
  assert.equal(harness.computeCalls, callsBefore2 + 1, 'multiple chunks during one read trigger exactly one refresh');
  assert.equal(harness.bvhUploads, uploadsAfterInitial);

  // 3. Model is closed while the update waits -> no GPU dispatch, stale run invalidated.
  const revBefore3 = state().pointCloudDeviationRevision;
  const callsBefore3 = harness.computeCalls;
  const finishRead3 = storedSceneDrawn({ id: 'unrelated-3', name: 'unrelated-3.ifc' });
  pushChunk('3-0-0-5');
  useViewerStore.setState({ models: new Map(), geometryResult: null, ifcDataStore: null });
  finishRead3(false);
  for (let i = 0; i < 40 && state().pointCloudDeviationComputed; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(harness.computeCalls, callsBefore3, 'closing the model while waiting prevents stale GPU refresh');
  assert.equal(state().pointCloudDeviationRevision, revBefore3, 'closing the model does not bump deviation revision');
  assert.equal(state().pointCloudDeviationComputed, false, 'stale deviation run is invalidated when model closes while waiting');
  assert.equal(state().pointCloudColorMode, 'rgb', 'colour mode reverts from deviation when invalidated');
});

it('#14770 replacing the OPFS analysis backing with different vertices refuses in-flight readback and rebuilds cached BVH', async () => {
  // 1. Backing changes from A to B (same IDs, different vertices) while A's readMeshes is still in flight.
  await firstOpening();
  const scene1 = await reopen();
  const harness1 = installDeviationRenderer(scene1);
  const store1 = model().ifcDataStore;
  const orig1 = getOpfsAnalysisBacking(store1)!;
  let readsA = 0;
  let resolveA!: (meshes: MeshData[]) => void;
  setOpfsAnalysisBacking(store1, {
    ...orig1,
    readMeshes: () => {
      readsA += 1;
      return new Promise<MeshData[]>((resolve) => { resolveA = resolve; });
    },
  });

  const pending = computeNativeDeviation(harness1.renderer, 1.0);
  for (let i = 0; i < 40 && readsA === 0; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(readsA, 1, 'backing A read started');

  setOpfsAnalysisBacking(store1, {
    ...orig1,
    readMeshes: async () => [wall(1, 0, [1, 0, 0, 1]), wall(2, 0.5, [0, 0, 1, 1]), wall(5, 40, [1, 0, 0, 1])],
  });
  resolveA([wall(1, 0, [1, 0, 0, 1]), wall(2, 0.5, [0, 0, 1, 1]), wall(5, 20, [1, 0, 0, 1])]);

  await assert.rejects(pending, ModelShapesChangedError, 'stale backing A readback must be refused when backing B replaced it');
  assert.equal(harness1.dispatches, 0, 'no GPU dispatch with stale backing A vertices');

  // 2. After computing on backing A, swapping to backing B (same IDs, shifted wall 5) must rebuild the cached BVH.
  await firstOpening();
  const scene2 = await reopen();
  const harness2 = installDeviationRenderer(scene2);
  const runA = await computeNativeDeviation(harness2.renderer, 1.0);
  assert.deepEqual(runA.result.bounds, { min: [-0.5, 0, -1], max: [21, 1, 1] });
  const uploadsAfterA = harness2.bvhUploads;

  const store2 = model().ifcDataStore;
  const orig2 = getOpfsAnalysisBacking(store2)!;
  setOpfsAnalysisBacking(store2, {
    ...orig2,
    readMeshes: async () => [wall(1, 0, [1, 0, 0, 1]), wall(2, 0.5, [0, 0, 1, 1]), wall(5, 40, [1, 0, 0, 1])],
  });
  const runB = await computeNativeDeviation(harness2.renderer, 1.0);
  assert.ok(harness2.bvhUploads > uploadsAfterA, 'BVH must be rebuilt when OPFS analysis backing changes');
  assert.deepEqual(runB.result.bounds, { min: [-0.5, 0, -1], max: [41, 1, 1] }, 'rebuilt BVH reflects backing B vertices');

  // 3. Restoring backing A while shifted backing B is mid-GPU must still invalidate A because B already overwrote the GPU BVH/buffers.
  await firstOpening();
  const scene3 = await reopen();
  let holdGpu3 = false;
  let gpuEntered3 = false;
  let releaseGpu3 = () => {};
  const harness3 = installDeviationRenderer(scene3, {
    delayCompute: () => {
      if (!holdGpu3) return Promise.resolve();
      gpuEntered3 = true;
      return new Promise<void>((resolve) => { releaseGpu3 = resolve; });
    },
  });
  const store3 = model().ifcDataStore;
  const backingA3 = getOpfsAnalysisBacking(store3)!;
  await computeNativeDeviation(harness3.renderer, 1.0);
  assert.equal(state().pointCloudDeviationComputed, true);
  assert.equal(state().pointCloudColorMode, 'deviation');

  setOpfsAnalysisBacking(store3, {
    ...backingA3,
    readMeshes: async () => [wall(1, 0, [1, 0, 0, 1]), wall(2, 0.5, [0, 0, 1, 1]), wall(5, 40, [1, 0, 0, 1])],
  });
  holdGpu3 = true;
  const pendingB3 = computeNativeDeviation(harness3.renderer, 1.0);
  for (let i = 0; i < 50 && !gpuEntered3; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(gpuEntered3, 'shifted backing B entered GPU dispatch and overwrote GPU buffers');

  // Restore the exact same backingA3 object before B finishes GPU work.
  setOpfsAnalysisBacking(store3, backingA3);
  releaseGpu3();
  await assert.rejects(pendingB3, ModelShapesChangedError, 'restoring A mid-GPU rejects B');
  assert.equal(state().pointCloudDeviationComputed, false, 'post-dispatch failure must invalidate A even when A matches again');
  assert.equal(state().pointCloudColorMode, 'rgb', 'colour mode reverts from deviation after GPU overwrite');

  const sink3 = createCopcLodSink({ renderer: harness3.renderer, handle: { id: 1 } });
  const callsAfterFail3 = harness3.computeCalls;
  sink3.append(
    { id: '3-0-0-99', entry: { key: { d: 3, x: 0, y: 0, z: 0 } } } as unknown as CopcLodNode,
    { positions: new Float32Array(3), normalState: 'absent', pointCount: 1, bbox: { min: [0, 0, 0], max: [0, 0, 0] } },
  );
  sink3.passSettled();
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(harness3.computeCalls, callsAfterFail3, 'LOD refresh must not reuse B BVH under invalidated A');
});

it('#14770 released and reopened OPFS __legacy__ models without a models map entry compute deviation instead of failing with noMeshError', async () => {
  // 1. Sealed, released CPU buffers on __legacy__ (empty models map).
  const scene = await firstOpening([]);
  const loaded = state().models.get(MODEL)!;
  const legacyGeometry = loaded.geometryResult!;
  const legacyStore = loaded.ifcDataStore!;
  const tapStore = createStore<TapState>(() => ({
    models: new Map([['__legacy__', { geometryResult: legacyGeometry }]]),
    geometryContentVersion: 0,
  }));
  useViewerStore.setState({ models: new Map(), geometryResult: legacyGeometry, ifcDataStore: legacyStore });
  const harness = installDeviationRenderer(scene);
  await geometryBackingCommand(tapStore, undefined, {
    action: 'start',
    options: { database: { name: `deviation-legacy-released-${process.pid}`, locks: null } } as never,
  });
  try {
    const rows = await geometryBackingCommand(tapStore, undefined, { action: 'seal' }) as Array<{ complete: boolean }>;
    assert.ok(rows.length > 0 && rows.every((r) => r.complete), 'legacy backing sealed');
    releaseCpuMeshBuffers(legacyGeometry.meshes);
    const run = await computeNativeDeviation(harness.renderer, 1.0);
    assert.equal(run.result.bvhTriangles, 36, 'released __legacy__ flat meshes are read back for deviation');
    assert.deepEqual(run.result.bounds, { min: [0, 0, 0], max: [21, 1, 1] });
  } finally {
    await geometryBackingCommand(tapStore, undefined, { action: 'stop' });
  }

  // 2. Reopened OPFS model moved to __legacy__ (empty models map, empty geometryResult.meshes).
  await firstOpening([]);
  const reopenedScene = await reopen();
  const reopenedModel = state().models.get(MODEL)!;
  assert.equal(reopenedModel.geometryResult!.meshes.length, 0, 'reopened flat meshes stay in OPFS');
  useViewerStore.setState({
    models: new Map(),
    geometryResult: reopenedModel.geometryResult,
    ifcDataStore: reopenedModel.ifcDataStore,
  });
  const reopenedHarness = installDeviationRenderer(reopenedScene);
  const reopenedRun = await computeNativeDeviation(reopenedHarness.renderer, 1.0);
  assert.equal(reopenedRun.result.bvhTriangles, 36, 'reopened OPFS __legacy__ flat meshes are read back for deviation');
  assert.deepEqual(reopenedRun.result.bounds, { min: [0, 0, 0], max: [21, 1, 1] });
});

it('#14770 deleting an element while GPU recomputes invalidates stale colours while preserving a newer completed run', async () => {
  // 1. Direct computeNativeDeviation + DeviationPanel: recompute, delete during GPU work -> stale Run 1 is invalidated.
  await firstOpening();
  const scene1 = await reopen();
  let holdGpu = false;
  let gpuEntered = false;
  let releaseGpu = () => {};
  const harness1 = installDeviationRenderer(scene1, {
    delayCompute: () => {
      if (!holdGpu) return Promise.resolve();
      gpuEntered = true;
      return new Promise<void>((resolve) => { releaseGpu = resolve; });
    },
  });

  await computeNativeDeviation(harness1.renderer, 1.0);
  assert.equal(state().pointCloudDeviationComputed, true);
  assert.equal(state().pointCloudColorMode, 'deviation');

  holdGpu = true;
  render(<DeviationPanel triangleCount={36} />);
  const btn = () => [...document.querySelectorAll('button')].find((b) => /Compute deviation|Computing…|Recompute/.test(b.textContent ?? ''));
  assert.ok(btn());
  click(btn()!);
  for (let i = 0; i < 50 && !gpuEntered; i++) await advance(10);
  assert.ok(gpuEntered, 'recompute entered GPU compute pass');

  editable().deleteEntity(1);
  releaseGpu();
  for (let i = 0; i < 50 && !CHANGED.test(document.body.textContent ?? ''); i++) await advance(15);
  assert.match(document.body.textContent ?? '', CHANGED, 'panel reports model changed during recompute');
  assert.equal(state().pointCloudDeviationComputed, false, 'stale previous deviation run must be invalidated after deletion during recompute');
  assert.equal(state().pointCloudColorMode, 'rgb', 'colour mode reverts from deviation when stale run is invalidated');
  cleanup();

  // 2. A newer completed run on the updated geometry must stay intact when an older superseded recompute fails.
  await firstOpening();
  const scene2 = await reopen();
  let callIndex = 0;
  let run2Entered = false;
  let releaseRun2 = () => {};
  const harness2 = installDeviationRenderer(scene2, {
    delayCompute: () => {
      callIndex += 1;
      if (callIndex !== 2) return Promise.resolve();
      run2Entered = true;
      return new Promise<void>((resolve) => { releaseRun2 = resolve; });
    },
  });

  await computeNativeDeviation(harness2.renderer, 1.0);
  const run2 = computeNativeDeviation(harness2.renderer, 1.0);
  for (let i = 0; i < 50 && !run2Entered; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(run2Entered, 'run 2 entered GPU pass');

  editable().deleteEntity(1);
  const run3 = await computeNativeDeviation(harness2.renderer, 1.0);
  assert.equal(run3.result.bvhTriangles, 60, 'newer run 3 succeeds on post-delete geometry');
  const rev3 = state().pointCloudDeviationRevision;
  assert.equal(state().pointCloudDeviationComputed, true);
  assert.equal(state().pointCloudColorMode, 'deviation');

  releaseRun2();
  await assert.rejects(run2, ModelShapesChangedError, 'older run 2 rejects with ModelShapesChangedError');
  assert.equal(state().pointCloudDeviationComputed, true, 'newer completed run 3 remains computed');
  assert.equal(state().pointCloudColorMode, 'deviation', 'newer completed run 3 keeps deviation colour mode');
  assert.equal(state().pointCloudDeviationRevision, rev3, 'newer completed run 3 revision is unchanged');
});

it('#14770 COPC tiles appended or removed during a deviation Recompute stay in deviation mode and are coloured after Recompute settles', async () => {
  await firstOpening();
  const scene = await reopen();
  let holdGpu = false;
  let gpuEntered = false;
  let releaseGpu = () => {};
  const residentTiles = new Set<string>(['base']);
  const coveredPerCompute: Array<string[]> = [];

  const baseHarness = installDeviationRenderer(scene, {
    onBeforeCompute: () => {
      coveredPerCompute.push([...residentTiles].sort());
    },
    delayCompute: () => {
      if (!holdGpu) return Promise.resolve();
      gpuEntered = true;
      return new Promise<void>((resolve) => { releaseGpu = resolve; });
    },
  });
  const renderer = {
    ...baseHarness.renderer,
    appendPointCloudChunk(_handle: unknown, _chunk: unknown, key?: string) {
      if (key) residentTiles.add(key);
    },
    removePointCloudChunk(_handle: unknown, key?: string) {
      if (key) residentTiles.delete(key);
      return 1;
    },
  } as unknown as Renderer;

  const sink = createCopcLodSink({ renderer, handle: { id: 1 } });
  const nodeOf = (id: string) => ({ id, entry: { key: { d: 3, x: 0, y: 0, z: 0 } } }) as unknown as CopcLodNode;
  const chunk = { positions: new Float32Array(3), normalState: 'absent' as const, pointCount: 1, bbox: { min: [0, 0, 0] as [number, number, number], max: [0, 0, 0] as [number, number, number] } };

  // Initial deviation run over 'base'.
  await computeNativeDeviation(renderer, 1.0);
  assert.equal(state().pointCloudDeviationComputed, true);
  assert.equal(state().pointCloudColorMode, 'deviation');
  assert.deepEqual(coveredPerCompute.at(-1), ['base']);

  // 1. Single tile arrives and settles during a Recompute: must not flash RGB, and must be coloured after Recompute settles.
  holdGpu = true;
  gpuEntered = false;
  const recompute1 = computeNativeDeviation(renderer, 1.0);
  for (let i = 0; i < 50 && !gpuEntered; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(gpuEntered, 'recompute 1 entered GPU');

  sink.append(nodeOf('tile-1'), chunk);
  sink.passSettled();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(state().pointCloudDeviationComputed, true, 'tile settling during Recompute must not flip computed to false');
  assert.equal(state().pointCloudColorMode, 'deviation', 'tile settling during Recompute must not jump colours to rgb');

  holdGpu = false;
  releaseGpu();
  const out1 = await recompute1;
  for (let i = 0; i < 40 && state().pointCloudDeviationRevision === out1.revision; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(state().pointCloudDeviationComputed, true);
  assert.equal(state().pointCloudColorMode, 'deviation');
  assert.equal(state().pointCloudDeviationRevision, out1.revision + 1, 'deferred LOD refresh bumped revision after Recompute');
  assert.deepEqual(coveredPerCompute.at(-1), ['base', 'tile-1'], 'new tile-1 is coloured without any further load');

  // 2. Two tiles arrive during the same Recompute run: both are coloured after Recompute settles.
  const uploadsBefore2 = baseHarness.bvhUploads;
  holdGpu = true;
  gpuEntered = false;
  const recompute2 = computeNativeDeviation(renderer, 1.0);
  for (let i = 0; i < 50 && !gpuEntered; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(gpuEntered, 'recompute 2 entered GPU');

  sink.append(nodeOf('tile-2a'), chunk);
  sink.passSettled();
  sink.append(nodeOf('tile-2b'), chunk);
  sink.passSettled();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(state().pointCloudDeviationComputed, true);
  assert.equal(state().pointCloudColorMode, 'deviation');

  holdGpu = false;
  releaseGpu();
  const out2 = await recompute2;
  for (let i = 0; i < 40 && state().pointCloudDeviationRevision === out2.revision; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(state().pointCloudDeviationComputed, true);
  assert.equal(state().pointCloudColorMode, 'deviation');
  assert.ok(state().pointCloudDeviationRevision > out2.revision, 'refresh ran after Recompute 2');
  assert.deepEqual(coveredPerCompute.at(-1), ['base', 'tile-1', 'tile-2a', 'tile-2b'], 'both tiles arriving mid-Recompute are coloured');
  assert.equal(baseHarness.bvhUploads, uploadsBefore2, 'refresh reused cached BVH');

  // 3. A tile is removed during a Recompute run: refresh runs afterwards over the post-removal tile set.
  holdGpu = true;
  gpuEntered = false;
  const recompute3 = computeNativeDeviation(renderer, 1.0);
  for (let i = 0; i < 50 && !gpuEntered; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(gpuEntered, 'recompute 3 entered GPU');

  sink.remove(nodeOf('tile-1'));
  sink.passSettled();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(state().pointCloudDeviationComputed, true);
  assert.equal(state().pointCloudColorMode, 'deviation');

  holdGpu = false;
  releaseGpu();
  const out3 = await recompute3;
  for (let i = 0; i < 40 && state().pointCloudDeviationRevision === out3.revision; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(state().pointCloudDeviationComputed, true);
  assert.equal(state().pointCloudColorMode, 'deviation');
  assert.equal(state().pointCloudDeviationRevision, out3.revision + 1, 'post-removal refresh bumped revision');
  assert.deepEqual(coveredPerCompute.at(-1), ['base', 'tile-2a', 'tile-2b'], 'removed tile-1 is excluded from post-Recompute refresh');

  // 4. Cancelled reposition preview drag during Recompute (temporarily clears computed, then restores it):
  //    waiting COPC tile refresh must NOT exit early and must still colour the new tile when Recompute finishes.
  const previewAnalysis = createPreviewAnalysis();
  const unsubPreview = useViewerStore.subscribe((next, prev) => {
    if (next.modelPlacement === prev.modelPlacement) return;
    const restored = previewAnalysis(next, prev, renderer);
    if (!placementMoved(next, prev)) return;
    if (restored) { useViewerStore.setState(restored); return; }
    next.setPointCloudDeviationComputed(false);
    if (next.pointCloudColorMode === 'deviation') next.setPointCloudColorMode('rgb');
  });
  try {
    holdGpu = true;
    gpuEntered = false;
    const recompute4 = computeNativeDeviation(renderer, 1.0);
    for (let i = 0; i < 50 && !gpuEntered; i++) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.ok(gpuEntered, 'recompute 4 entered GPU');

    sink.append(nodeOf('tile-preview'), chunk);
    sink.passSettled();
    await new Promise((resolve) => setTimeout(resolve, 15));

    // Drag in reposition preview (clears computed) and cancel before Recompute finishes (restores computed).
    state().openReposition([MODEL]);
    state().previewModelTranslation([5, 0, 0]);
    assert.equal(state().pointCloudDeviationComputed, false, 'preview drag temporarily clears computed');
    state().closeReposition();
    assert.equal(state().pointCloudDeviationComputed, true, 'closing cancelled preview restores computed');

    holdGpu = false;
    releaseGpu();
    const out4 = await recompute4;
    for (let i = 0; i < 40 && state().pointCloudDeviationRevision === out4.revision; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(
      state().pointCloudDeviationRevision,
      out4.revision + 1,
      'tile settling during Recompute must still refresh after cancelled reposition preview drag',
    );
    assert.deepEqual(
      coveredPerCompute.at(-1),
      ['base', 'tile-2a', 'tile-2b', 'tile-preview'],
      'tile-preview is coloured after Recompute settles despite cancelled preview drag',
    );
  } finally {
    unsubPreview();
  }
});

it('#14770 stalled Recompute does not block a newer Recompute from unblocking COPC LOD refresh, and late settle preserves newer colours', async () => {
  const nodeOf = (id: string) => ({ id, entry: { key: { d: 3, x: 0, y: 0, z: 0 } } }) as unknown as CopcLodNode;
  const chunk = { positions: new Float32Array(3), normalState: 'absent' as const, pointCount: 1, bbox: { min: [0, 0, 0] as [number, number, number], max: [0, 0, 0] as [number, number, number] } };

  // 1. Stalled Recompute 1 superseded by Recompute 2: Recompute 2 wins and unblocks waiting LOD refresh immediately;
  //    late settlement of Recompute 1 must not overwrite Recompute 2's colours or revision.
  await firstOpening();
  const scene1 = await reopen();
  let call1 = 0;
  let run1Entered = false;
  let releaseRun1 = () => {};
  const tiles1 = new Set<string>(['base']);
  const covered1: Array<string[]> = [];
  const harness1 = installDeviationRenderer(scene1, {
    onBeforeCompute: () => { covered1.push([...tiles1].sort()); },
    delayCompute: () => {
      call1 += 1;
      if (call1 !== 2) return Promise.resolve();
      run1Entered = true;
      return new Promise<void>((resolve) => { releaseRun1 = resolve; });
    },
  });
  const renderer1 = {
    ...harness1.renderer,
    appendPointCloudChunk(_h: unknown, _c: unknown, key?: string) { if (key) tiles1.add(key); },
    removePointCloudChunk(_h: unknown, key?: string) { if (key) tiles1.delete(key); return 1; },
  } as unknown as Renderer;
  const sink1 = createCopcLodSink({ renderer: renderer1, handle: { id: 1 } });

  await computeNativeDeviation(renderer1, 1.0);
  const stalledRun1 = computeNativeDeviation(renderer1, 1.0);
  for (let i = 0; i < 50 && !run1Entered; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(run1Entered, 'stalled run 1 entered GPU');

  sink1.append(nodeOf('tile-after-stall'), chunk);
  sink1.passSettled();

  // Recompute 2 starts and finishes while Recompute 1 is STILL stalled.
  const run2 = await computeNativeDeviation(renderer1, 1.0);
  for (let i = 0; i < 20 && state().pointCloudDeviationRevision === run2.revision; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(
    state().pointCloudDeviationRevision,
    run2.revision + 1,
    'recompute 2 must unblock waiting LOD refresh even while recompute 1 stays stalled',
  );
  assert.deepEqual(covered1.at(-1), ['base', 'tile-after-stall'], 'waiting tile is coloured after recompute 2 wins');
  const revAfterRefresh = state().pointCloudDeviationRevision;

  // Now stalled Recompute 1 settles late: must reject and leave Recompute 2's colours and revision untouched.
  releaseRun1();
  await assert.rejects(stalledRun1, ModelShapesChangedError, 'late stalled recompute 1 rejects as superseded');
  assert.equal(state().pointCloudDeviationComputed, true, 'late recompute 1 must not clear recompute 2 computed state');
  assert.equal(state().pointCloudColorMode, 'deviation', 'late recompute 1 must not revert recompute 2 colour mode');
  assert.equal(state().pointCloudDeviationRevision, revAfterRefresh, 'late recompute 1 must not alter recompute 2 revision');
});

it('#14770 model close or GPU device loss during a stalled Recompute ends the COPC LOD wait without stale refresh', async () => {
  const nodeOf = (id: string) => ({ id, entry: { key: { d: 3, x: 0, y: 0, z: 0 } } }) as unknown as CopcLodNode;
  const chunk = { positions: new Float32Array(3), normalState: 'absent' as const, pointCount: 1, bbox: { min: [0, 0, 0] as [number, number, number], max: [0, 0, 0] as [number, number, number] } };

  // 1. Model closed while a Recompute never settles: waiting LOD refresh exits immediately and invalidates stale colours.
  await firstOpening();
  const scene2 = await reopen();
  let call2 = 0;
  let run2Entered = false;
  const harness2 = installDeviationRenderer(scene2, {
    delayCompute: () => {
      call2 += 1;
      if (call2 !== 2) return Promise.resolve();
      run2Entered = true;
      return new Promise<void>(() => { /* intentionally never settles (hung GPU driver) */ });
    },
  });
  const renderer2 = {
    ...harness2.renderer,
    appendPointCloudChunk() {},
    removePointCloudChunk: () => 1,
  } as unknown as Renderer;
  const sink2 = createCopcLodSink({ renderer: renderer2, handle: { id: 2 } });

  await computeNativeDeviation(renderer2, 1.0);
  const callsAfterInit2 = harness2.computeCalls;
  void computeNativeDeviation(renderer2, 1.0).catch(() => { /* swallow-ok: intentionally hung GPU run */ });
  for (let i = 0; i < 50 && !run2Entered; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(run2Entered, 'hung recompute entered GPU');

  sink2.append(nodeOf('tile-on-close'), chunk);
  sink2.passSettled();
  useViewerStore.setState({ models: new Map(), geometryResult: null, ifcDataStore: null });

  for (let i = 0; i < 20 && state().pointCloudDeviationComputed; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(
    state().pointCloudDeviationComputed,
    false,
    'closing model during stalled Recompute must end LOD wait and invalidate stale colours',
  );
  assert.equal(state().pointCloudColorMode, 'rgb', 'colour mode reverts to rgb when model closes during stalled Recompute');
  assert.equal(harness2.computeCalls, callsAfterInit2 + 1, 'no stale LOD GPU dispatch runs after model close');

  // 3. GPU device loss rejects Recompute, invalidates previous run, and ends the LOD wait cleanly without reusing BVH.
  await firstOpening();
  const scene3 = await reopen();
  let call3 = 0;
  let run3Entered = false;
  let rejectDeviceLost!: (err: Error) => void;
  const harness3 = installDeviationRenderer(scene3, {
    delayCompute: () => {
      call3 += 1;
      if (call3 !== 2) return Promise.resolve();
      run3Entered = true;
      return new Promise<void>((_resolve, reject) => { rejectDeviceLost = reject; });
    },
  });
  const renderer3 = {
    ...harness3.renderer,
    appendPointCloudChunk() {},
    removePointCloudChunk: () => 1,
  } as unknown as Renderer;
  const sink3 = createCopcLodSink({ renderer: renderer3, handle: { id: 3 } });

  await computeNativeDeviation(renderer3, 1.0);
  const callsAfterInit3 = harness3.computeCalls;
  const lostRun = computeNativeDeviation(renderer3, 1.0);
  for (let i = 0; i < 50 && !run3Entered; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(run3Entered, 'device-loss run entered GPU');

  sink3.append(nodeOf('tile-on-loss'), chunk);
  sink3.passSettled();
  rejectDeviceLost(new Error('WebGPU device lost'));

  await assert.rejects(lostRun, /WebGPU device lost/, 'device loss surfaces rejection');
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(state().pointCloudDeviationComputed, false, 'device loss invalidates previous deviation run');
  assert.equal(state().pointCloudColorMode, 'rgb', 'device loss reverts colour mode to rgb');
  assert.equal(harness3.computeCalls, callsAfterInit3 + 1, 'no stale LOD refresh runs after GPU device loss');
});

it('#14770 pre-dispatch abort of run C does not invalidate live GPU run B or drop its waiting COPC tile refresh', async () => {
  await firstOpening();
  const scene = await reopen();
  let holdGpu = false;
  let gpuEntered = false;
  let releaseGpu = () => {};
  const tiles = new Set<string>(['base']);
  const covered: Array<string[]> = [];
  const baseHarness = installDeviationRenderer(scene, {
    onBeforeCompute: () => { covered.push([...tiles].sort()); },
    delayCompute: () => {
      if (!holdGpu) return Promise.resolve();
      gpuEntered = true;
      return new Promise<void>((resolve) => { releaseGpu = resolve; });
    },
  });
  const renderer = {
    ...baseHarness.renderer,
    appendPointCloudChunk(_h: unknown, _c: unknown, key?: string) { if (key) tiles.add(key); },
    removePointCloudChunk(_h: unknown, key?: string) { if (key) tiles.delete(key); return 1; },
  } as unknown as Renderer;
  const sink = createCopcLodSink({ renderer, handle: { id: 1 } });
  const nodeOf = (id: string) => ({ id, entry: { key: { d: 3, x: 0, y: 0, z: 0 } } }) as unknown as CopcLodNode;
  const chunk = { positions: new Float32Array(3), normalState: 'absent' as const, pointCount: 1, bbox: { min: [0, 0, 0] as [number, number, number], max: [0, 0, 0] as [number, number, number] } };

  // Compute A on reopened OPFS.
  await computeNativeDeviation(renderer, 1.0);
  assert.equal(state().pointCloudDeviationComputed, true);

  // Hold Recompute B after GPU submission.
  holdGpu = true;
  const runB = computeNativeDeviation(renderer, 1.0);
  for (let i = 0; i < 50 && !gpuEntered; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(gpuEntered, 'recompute B is live on GPU');

  // Append a COPC tile and call passSettled while B is on GPU.
  sink.append(nodeOf('tile-during-c-abort'), chunk);
  sink.passSettled();
  await new Promise((resolve) => setTimeout(resolve, 15));

  // Start C and abort its OPFS read before GPU dispatch.
  let releaseQueue = () => {};
  const blocker = withReleasedExportGeometry(() => new Promise<void>((resolve) => { releaseQueue = resolve; }), []);
  await new Promise((resolve) => setTimeout(resolve, 10));
  const abortC = new AbortController();
  const runC = computeNativeDeviation(renderer, 1.0, undefined, { signal: abortC.signal });
  await new Promise((resolve) => setTimeout(resolve, 10));
  abortC.abort(new Error('cancelled C before dispatch'));
  await assert.rejects(runC, /cancelled C before dispatch/);
  releaseQueue();
  await blocker;

  // C never owned the GPU, so it must NOT flip computed to false or colour mode to rgb while B is running.
  assert.equal(state().pointCloudDeviationComputed, true, 'pre-dispatch abort of C must not invalidate live GPU run B');
  assert.equal(state().pointCloudColorMode, 'deviation', 'pre-dispatch abort of C must not flip colours to rgb');

  // Let B finish cleanly: waiting tile refresh must follow and colour tile-during-c-abort.
  holdGpu = false;
  releaseGpu();
  const outB = await runB;
  for (let i = 0; i < 40 && state().pointCloudDeviationRevision === outB.revision; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(
    state().pointCloudDeviationRevision,
    outB.revision + 1,
    'waiting tile refresh must still run after B finishes despite C aborting pre-dispatch',
  );
  assert.deepEqual(covered.at(-1), ['base', 'tile-during-c-abort']);
});

it('#14770 COPC tile settling during a retry after a failed GPU run is coloured once the retry publishes', async () => {
  await firstOpening();
  const scene = await reopen();
  let callIndex = 0;
  let retryEntered = false;
  let releaseRetry = () => {};
  const tiles = new Set<string>(['base']);
  const covered: Array<string[]> = [];
  const baseHarness = installDeviationRenderer(scene, {
    onBeforeCompute: () => { covered.push([...tiles].sort()); },
    delayCompute: () => {
      callIndex += 1;
      if (callIndex === 2) return Promise.reject(new Error('transient GPU failure'));
      if (callIndex === 3) {
        retryEntered = true;
        return new Promise<void>((resolve) => { releaseRetry = resolve; });
      }
      return Promise.resolve();
    },
  });
  const renderer = {
    ...baseHarness.renderer,
    appendPointCloudChunk(_h: unknown, _c: unknown, key?: string) { if (key) tiles.add(key); },
    removePointCloudChunk(_h: unknown, key?: string) { if (key) tiles.delete(key); return 1; },
  } as unknown as Renderer;
  const sink = createCopcLodSink({ renderer, handle: { id: 1 } });
  const nodeOf = (id: string) => ({ id, entry: { key: { d: 3, x: 0, y: 0, z: 0 } } }) as unknown as CopcLodNode;
  const chunk = { positions: new Float32Array(3), normalState: 'absent' as const, pointCount: 1, bbox: { min: [0, 0, 0] as [number, number, number], max: [0, 0, 0] as [number, number, number] } };

  // 1. Initial run succeeds; second run fails on GPU -> computed becomes false.
  await computeNativeDeviation(renderer, 1.0);
  await assert.rejects(computeNativeDeviation(renderer, 1.0), /transient GPU failure/);
  assert.equal(state().pointCloudDeviationComputed, false);
  assert.equal(state().pointCloudColorMode, 'rgb');

  // 2. Start retry (call 3) while computed is false; tile settles mid-GPU -> must be coloured once retry publishes.
  const retryRun = computeNativeDeviation(renderer, 1.0);
  for (let i = 0; i < 50 && !retryEntered; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(retryEntered, 'retry entered GPU');

  sink.append(nodeOf('tile-during-retry'), chunk);
  sink.passSettled();

  releaseRetry();
  const retryOut = await retryRun;
  for (let i = 0; i < 40 && state().pointCloudDeviationRevision === retryOut.revision; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(
    state().pointCloudDeviationRevision,
    retryOut.revision + 1,
    'tile settling during retry after GPU failure must refresh once retry publishes',
  );
  assert.deepEqual(covered.at(-1), ['base', 'tile-during-retry'], 'tile-during-retry is coloured after retry settles');
});

it('#15335 a scan immediately after a turn uses the new flat and instanced positions before the next frame', async () => {
  const stopSync = subscribeModelRotationSync();
  try {
    const scene = await firstOpening();
    const { renderer } = installDeviationRenderer(scene);
    turnInstancedShapes();
    const straight = await computeNativeDeviation(renderer, 1.0);
    assert.equal(straight.result.bounds?.max[0], 21);
    await state().setModelRotation([MODEL], { angle: Math.PI / 2, pivot: [4, 0, 0] });
    const early = await computeNativeDeviation(renderer, 1.0);
    assert.equal(early.result.bounds?.max[0], 5);
    rebuildScene();
    const fresh = installDeviationRenderer(scene).renderer; // independent BVH from the rebuilt scene
    const drawn = await fresh.computeDeviations({ maxRange: 1.0, forceRebuild: true });
    assert.deepEqual(early.result.bounds, drawn.bounds);
    assert.equal(early.result.bvhTriangles, drawn.bvhTriangles);
  } finally {
    stopSync();
    modelRotationBaker.clear();
    useViewerStore.setState({ modelPlacement: emptyPlacementState() });
  }
});

it('#14787 a comparison started while a reopened model is being turned waits, and takes the model where it stands then', async () => {
  const turn = () => { void state().setModelRotation([MODEL], { angle: Math.PI / 2, pivot: [4, 0, 0] }); };
  const move = (scene: Scene) => {
    scene.setModelTranslation(0, [50, 0, 0]);
    useViewerStore.setState(({ modelPlacement }) => ({ modelPlacement: importPlacements(modelPlacement, new Map([[MODEL, { ...placementFor(modelPlacement, MODEL), translation: [50, 0, 0] }]])) }));
  };
  const stopSync = subscribeModelRotationSync();
  try {
    const firstScene = await firstOpening(), first = installDeviationRenderer(firstScene);
    turnInstancedShapes();
    const straight = await computeNativeDeviation(first.renderer, 1.0);
    turn();
    rebuildScene(); // as the viewport does with its next frame
    const turned = await computeNativeDeviation(first.renderer, 1.0);
    assert.notDeepEqual(turned.result.bounds, straight.result.bounds);
    move(firstScene);
    const moved = await computeNativeDeviation(first.renderer, 1.0);
    assert.notDeepEqual(moved.result.bounds, turned.result.bounds);
    modelRotationBaker.clear();
    useViewerStore.setState({ modelPlacement: emptyPlacementState() });

    const scene = await reopen(), harness = installDeviationRenderer(scene);
    turnInstancedShapes();
    const read = holdReads(MODEL);
    const turning = withStoredModelsInMemory(useViewerStore, { modelIds: [MODEL], rewrites: [MODEL], commit: turn });
    assert.ok(turning, 'the turn waits for the shapes');
    const stop = new AbortController();
    const stopped = assert.rejects(computeNativeDeviation(harness.renderer, 1.0, undefined, { signal: stop.signal }), { name: 'AbortError' });
    const running = computeNativeDeviation(harness.renderer, 1.0);
    stop.abort();
    await stopped; // at once, not only after the read
    assert.equal(harness.dispatches, 0);
    read.release();
    await turning;
    const { result } = await running;
    assert.equal(result.bvhTriangles, turned.result.bvhTriangles);
    assert.deepEqual(result.bounds, turned.result.bounds);

    // Started only after the turn, but before the next frame: the scene still lacks the shapes that came in.
    const next = await computeNativeDeviation(harness.renderer, 1.0);
    assert.equal(next.result.bvhTriangles, turned.result.bvhTriangles);
    assert.deepEqual(next.result.bounds, turned.result.bounds);
    move(scene);
    assert.deepEqual((await computeNativeDeviation(harness.renderer, 1.0)).result.bounds, moved.result.bounds);
  } finally { stopSync(); }
});
