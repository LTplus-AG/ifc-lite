/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { MutableRefObject, RefObject } from 'react';
import type { Renderer } from '@ifc-lite/renderer';
import { IfcParser } from '@ifc-lite/parser';
import type { GeometryResult } from '@ifc-lite/geometry';
import { setGlobalRendererRef } from '@/lib/renderer-ref';
import { cesiumModelScope } from '@/lib/geo/cesium-model-glb';
import { GeometryUnavailableError } from '@/lib/geometry-backing/geometry-readback';
import { withReleasedExportGeometry } from '@/utils/instancedExport';
import { subscribeGpuParametricDrain, type GpuParametricDrainParams } from '@/components/viewer/useGpuParametricDrain';
import { filterCpuReplacedBuckets, triggerCpuFallbackRemesh } from '@/components/viewer/gpu-parametric-fallback';
import { disposeRemeshClient, setRemeshClientFactory } from '@/lib/remesh/remesh-service';
import { useViewerStore } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import {
  clearGpuParametricFailed,
  discardGpuParametricBlobs,
  enqueueGpuParametricBlobs,
  getGpuParametricCpuReplacedEntityIds,
  getGpuParametricEntityIds,
  getGpuParametricFailedEntityIds,
  gpuParametricGeneration,
  gpuParametricGlobalRevision,
  gpuParametricModelGeneration,
  gpuParametricRevision,
  hasFailedGpuParametricEntities,
  hasPendingGpuParametricBlobs,
  hasRetainedGpuParametricBlobs,
  markGpuParametricCpuReplaced,
  markGpuParametricInFlight,
  noteGpuParametricDrained,
  noteGpuParametricFailed,
  replayRetainedGpuParametricBlobs,
  requeueGpuParametricBlobs,
  resetGpuParametricForPrimaryLoad,
  subscribeGpuParametricBlobs,
  takePendingGpuParametricBlobs,
} from './gpuParametricQueue.js';

describe('gpuParametricQueue', () => {
  let nav: PropertyDescriptor | undefined;
  let flag: PropertyDescriptor | undefined;
  beforeEach(() => {
    nav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    flag = Object.getOwnPropertyDescriptor(globalThis, '__IFC_LITE_GPU_TESSELLATION');
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { gpu: {} } });
    Object.defineProperty(globalThis, '__IFC_LITE_GPU_TESSELLATION', { configurable: true, value: 1 });
  });
  afterEach(() => {
    discardGpuParametricBlobs();
    if (nav) Object.defineProperty(globalThis, 'navigator', nav);
    else Reflect.deleteProperty(globalThis, 'navigator');
    if (flag) Object.defineProperty(globalThis, '__IFC_LITE_GPU_TESSELLATION', flag);
    else Reflect.deleteProperty(globalThis, '__IFC_LITE_GPU_TESSELLATION');
  });

  it('keeps the final recovered batch available for a second device loss (#13182)', () => {
    const blob = new ArrayBuffer(16);
    enqueueGpuParametricBlobs('model', [blob], gpuParametricGeneration());
    takePendingGpuParametricBlobs();
    noteGpuParametricDrained('model', [11]);
    assert.equal(replayRetainedGpuParametricBlobs(new Set(['model'])), 1);
    takePendingGpuParametricBlobs();
    markGpuParametricInFlight('model', 1);
    noteGpuParametricDrained('model', [11], [], { completeInFlight: true });
    assert.equal(hasPendingGpuParametricBlobs('model'), false);
    assert.equal(replayRetainedGpuParametricBlobs(new Set(['model'])), 1);
    assert.equal(takePendingGpuParametricBlobs()[0]?.bytes, blob);
  });

  it('enqueues, drains, tracks in-flight/revisions/entityIds, and fences stale generations on reset', () => {
    const events: Array<{ kind: string; modelId?: string }> = [];
    const off = subscribeGpuParametricBlobs((e) => events.push(e));
    try {
      const gen0 = gpuParametricGeneration();
      const b1 = new ArrayBuffer(16);
      const b2 = new ArrayBuffer(20);
      enqueueGpuParametricBlobs('m1', [b1, b2], gen0);
      assert.equal(hasPendingGpuParametricBlobs(), true);
      assert.equal(hasPendingGpuParametricBlobs('m1'), true);
      assert.equal(hasPendingGpuParametricBlobs('m2'), false);
      assert.equal(hasRetainedGpuParametricBlobs('m1'), true);
      assert.deepEqual(events, [{ kind: 'enqueued', modelId: 'm1' }]);

      const taken = takePendingGpuParametricBlobs();
      assert.equal(taken.length, 2);
      assert.equal(hasPendingGpuParametricBlobs(), false);

      markGpuParametricInFlight('m1', 1);
      assert.equal(hasPendingGpuParametricBlobs(), true);
      assert.equal(hasPendingGpuParametricBlobs('m1'), true);
      markGpuParametricInFlight('m1', -1);
      assert.equal(hasPendingGpuParametricBlobs('m1'), false);

      const revBefore = gpuParametricRevision('m1');
      noteGpuParametricDrained('m1', [101, 102]);
      assert.equal(gpuParametricRevision('m1'), revBefore + 1);
      assert.deepEqual([...(getGpuParametricEntityIds('m1') ?? [])], [101, 102]);
      assert.deepEqual(events[events.length - 1], { kind: 'drained', modelId: 'm1' });

      requeueGpuParametricBlobs(taken.slice(0, 1));
      assert.equal(hasPendingGpuParametricBlobs(), true);

      const removedModels: number[] = [];
      resetGpuParametricForPrimaryLoad({
        getGpuTessellatedBatches: () => [{ modelIndices: [0] }, { modelIndices: [2] }],
        removeGpuTessellatedModel: (idx) => { removedModels.push(idx); return true; },
      });
      assert.deepEqual(removedModels, [0, 2]);
      assert.equal(hasPendingGpuParametricBlobs(), false);
      assert.equal(hasRetainedGpuParametricBlobs(), false);
      assert.equal(getGpuParametricEntityIds('m1'), undefined);
      assert.ok(gpuParametricGeneration() > gen0);

      // Stale enqueue from gen0 is ignored.
      enqueueGpuParametricBlobs('m1', [b1], gen0);
      assert.equal(hasPendingGpuParametricBlobs(), false);
      assert.equal(hasRetainedGpuParametricBlobs(), false);
    } finally {
      off();
    }
  });

  it('replays retained blobs only for live models on device recovery and discards per model', () => {
    const gen = gpuParametricGeneration();
    const b1 = new ArrayBuffer(12);
    const b2 = new ArrayBuffer(12);
    enqueueGpuParametricBlobs('m1', [b1], gen);
    enqueueGpuParametricBlobs('m2', [b2], gen);
    takePendingGpuParametricBlobs();

    assert.equal(replayRetainedGpuParametricBlobs(new Set(['m1'])), 1);
    const replayed = takePendingGpuParametricBlobs();
    assert.equal(replayed.length, 1);
    assert.equal(replayed[0]!.modelId, 'm1');
    assert.equal(replayed[0]!.bytes, b1);

    const m1GenBefore = gpuParametricModelGeneration('m1');
    discardGpuParametricBlobs('m1');
    assert.equal(gpuParametricModelGeneration('m1'), m1GenBefore + 1);
    assert.equal(hasRetainedGpuParametricBlobs('m1'), false);
    assert.equal(hasRetainedGpuParametricBlobs('m2'), true);
    assert.equal(replayRetainedGpuParametricBlobs(new Set(['m1', 'm2'])), 1);

    // Late enqueue carrying the pre-removal model generation is fenced out.
    enqueueGpuParametricBlobs('m1', [b1], gen, m1GenBefore);
    assert.equal(hasRetainedGpuParametricBlobs('m1'), false);
    assert.equal(hasPendingGpuParametricBlobs('m1'), false);
    // Re-enqueuing with the current model generation captures it on PendingGpuParametricBlob.
    const currentM1Gen = gpuParametricModelGeneration('m1');
    const globalBefore = gpuParametricGlobalRevision();
    enqueueGpuParametricBlobs('m1', [b1], gen, currentM1Gen);
    assert.ok(gpuParametricGlobalRevision() > globalBefore, 'enqueue advances globalRevision for PDF/exploded subscribers');
    const fresh = takePendingGpuParametricBlobs().filter((b) => b.modelId === 'm1');
    assert.equal(fresh.length, 1);
    assert.equal(fresh[0]!.modelGeneration, currentM1Gen);

    // Failed entity tracking and clearing.
    noteGpuParametricFailed('m1', [42, 43]);
    assert.equal(hasFailedGpuParametricEntities('m1'), true);
    assert.deepEqual([...(getGpuParametricFailedEntityIds('m1') ?? [])], [42, 43]);
    clearGpuParametricFailed('m1', [42]);
    assert.deepEqual([...(getGpuParametricFailedEntityIds('m1') ?? [])], [43]);
    clearGpuParametricFailed('m1', [43]);
    assert.equal(hasFailedGpuParametricEntities('m1'), false);
  });

  it('excludes hidden mixed CPU/GPU models from cesiumModelScope while preserving visible GPU models', () => {
    const gen = gpuParametricGeneration();
    enqueueGpuParametricBlobs('vis-gpu', [new ArrayBuffer(12)], gen);
    enqueueGpuParametricBlobs('hid-gpu', [new ArrayBuffer(12)], gen);
    const models = new Map([
      ['vis-gpu', { visible: true, geometryResult: { meshes: [{ expressId: 1, modelIndex: 0 } as never] } }],
      ['hid-gpu', { visible: false, geometryResult: { meshes: [{ expressId: 2, modelIndex: 1 } as never] } }],
    ]);
    // Merged view has no flat meshes (e.g., vis-gpu flat meshes type-filtered out, hid-gpu hidden).
    const scope = cesiumModelScope({ meshes: [], totalTriangles: 0, totalVertices: 0, coordinateInfo: {} as never }, models);
    assert.deepEqual(scope, ['vis-gpu']);
  });

  it('scopes GPU device requirement in withReleasedExportGeometry, fails on failed GPU entities, and honors isCurrent', async (t) => {
    const initial = useViewerStore.getState();
    t.after(() => {
      useViewerStore.setState(initial, true);
      setGlobalRendererRef({ current: null } as RefObject<Renderer | null>);
    });
    const federation = fixtureModels(fixtureModel('gpuA'), fixtureModel('cpuB', { idOffset: 100 }));
    useViewerStore.setState(federation);
    const fakeScene = {
      hasGpuTessellatedBatches: () => true,
      getGpuTessellatedBatches: () => [{ modelIndices: [0] }],
    };
    // Device lost on gpuA (modelIndex 0); cpuB (modelIndex 1) is resident CPU-only.
    setGlobalRendererRef({
      current: { getScene: () => fakeScene, getGPUDevice: () => null } as unknown as Renderer,
    } as RefObject<Renderer | null>);

    const cpuOut = await withReleasedExportGeometry(() => 'cpu-ok', ['cpuB']);
    assert.equal(cpuOut, 'cpu-ok', 'resident CPU-only model B must export even when GPU model A lost its device');

    await assert.rejects(
      () => withReleasedExportGeometry(() => 'should-fail', ['gpuA']),
      GeometryUnavailableError,
      'GPU model A still fails closed when device is lost',
    );

    // Failed GPU entities in scope also fail closed.
    noteGpuParametricFailed('cpuB', [101]);
    await assert.rejects(
      () => withReleasedExportGeometry(() => 'should-fail', ['cpuB']),
      GeometryUnavailableError,
    );
    clearGpuParametricFailed('cpuB');

    // Superseded request (isCurrent === false) skips execution completely.
    let ran = false;
    const skipped = await withReleasedExportGeometry(() => { ran = true; return 'nope'; }, ['cpuB'], undefined, { isCurrent: () => false });
    assert.equal(ran, false);
    assert.equal(skipped, undefined);

    // Regression for #13182: with a live non-null WebGPU device, a pending or in-flight GPU blob
    // in scope must still fail closed with the draining error (distinguished from device loss).
    const liveScene = { hasGpuTessellatedBatches: () => false, getGpuTessellatedBatches: () => [] };
    setGlobalRendererRef({
      current: { getScene: () => liveScene, getGPUDevice: () => ({}) } as unknown as Renderer,
    } as RefObject<Renderer | null>);
    const pendingGen = gpuParametricGeneration();
    enqueueGpuParametricBlobs('gpuA', [new ArrayBuffer(12)], pendingGen);
    await assert.rejects(
      () => withReleasedExportGeometry(() => 'partial-should-fail', ['gpuA']),
      (err: unknown) => err instanceof GeometryUnavailableError && /still draining/.test(err.message),
      'pending GPU blob in scope blocks partial export even with a live device',
    );
    takePendingGpuParametricBlobs();
    markGpuParametricInFlight('gpuA', 1);
    await assert.rejects(
      () => withReleasedExportGeometry(() => 'inflight-should-fail', ['gpuA']),
      (err: unknown) => err instanceof GeometryUnavailableError && /still draining/.test(err.message),
      'in-flight GPU blob in scope blocks partial export even with a live device',
    );
    markGpuParametricInFlight('gpuA', -1);
    discardGpuParametricBlobs('gpuA');
    setGlobalRendererRef({
      current: { getScene: () => fakeScene, getGPUDevice: () => null } as unknown as Renderer,
    } as RefObject<Renderer | null>);

    // If all IFGP items of a model are rejected and CPU fallback remeshing succeeds (0 GPU entities adopted),
    // retained IFGP blobs are pruned so export succeeds with the replacement CPU meshes instead of throwing.
    const fallbackGen = gpuParametricGeneration();
    enqueueGpuParametricBlobs('cpuB', [new ArrayBuffer(12)], fallbackGen);
    takePendingGpuParametricBlobs();
    noteGpuParametricFailed('cpuB', [101]);
    noteGpuParametricDrained('cpuB', []);
    assert.equal(hasRetainedGpuParametricBlobs('cpuB'), true, 'retained kept while failed entities are unresolved');
    clearGpuParametricFailed('cpuB', [101]);
    assert.equal(hasRetainedGpuParametricBlobs('cpuB'), false, 'retained pruned once 100% CPU-fallback remesh succeeds');
    const afterFallback = await withReleasedExportGeometry(() => 'fallback-export-ok', ['cpuB']);
    assert.equal(afterFallback, 'fallback-export-ok');
  });

  it('prevents disposed drain outer catch from dropping replacement blobs and retries wakes arriving mid-pass (#13182)', async (t) => {
    const initial = useViewerStore.getState();
    t.after(() => useViewerStore.setState(initial, true));
    useViewerStore.setState(fixtureModels(fixtureModel('m1')));

    let rejectFirst!: (err: Error) => void;
    const firstTessPromise = new Promise<null>((_, reject) => { rejectFirst = reject; });
    const makeParams = (getTess: () => Promise<null>, mapReady: boolean): MutableRefObject<GpuParametricDrainParams> => {
      const fakeDevice = { limits: { maxStorageBufferBindingSize: 128 * 1024 * 1024 } };
      const fakePipeline = {};
      return {
        current: {
          rendererRef: {
            current: {
              getGPUDevice: () => fakeDevice,
              getPipeline: () => fakePipeline,
              isGpuTessellationEnabled: () => true,
              getGpuTessellator: getTess,
              getScene: () => ({ getBounds: () => null }),
              requestRender: () => {},
            } as unknown as Renderer,
          },
          isInitialized: true,
          gpuRecoveryEpoch: 0,
          modelIdToIndex: mapReady ? new Map([['m1', 0]]) : new Map(),
          modelIdToOffset: mapReady ? new Map([['m1', 0]]) : new Map(),
          cameraFittedRef: { current: false },
          cameraSnapshotRef: { current: null },
          geometryBoundsRef: { current: { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } } },
          lastFitPolicyKindRef: { current: null },
        },
      };
    };

    const gen = gpuParametricGeneration();
    enqueueGpuParametricBlobs('m1', [new ArrayBuffer(12)], gen);

    const sched1: MutableRefObject<(() => void) | null> = { current: null };
    const dispose1 = subscribeGpuParametricDrain(makeParams(() => firstTessPromise, false), sched1);
    await new Promise((r) => setTimeout(r, 15));
    // Mount replacement drain while first drain's getGpuTessellator() is still pending, then reject first.
    dispose1();
    const sched2: MutableRefObject<(() => void) | null> = { current: null };
    let resolveSecond!: (v: null) => void;
    const secondTessPromise = new Promise<null>((resolve) => { resolveSecond = resolve; });
    const dispose2 = subscribeGpuParametricDrain(makeParams(() => secondTessPromise, true), sched2);
    rejectFirst(new Error('transient chunk failure'));
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(hasPendingGpuParametricBlobs('m1'), true, 'obsolete drain rejection must not drop replacement drain blobs');

    // Cleanly settle replacement drain by resolving null tessellator -> drops terminally.
    resolveSecond(null);
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(hasPendingGpuParametricBlobs('m1'), false, 'live drain terminally drops pending blobs when tessellator is null');
    dispose2();

    // Regression for #13182: commit m2's mapping AFTER m2 has been placed into `waiting` while m1 awaits readiness
    // (with uploaded === 0) so removing `wakePending` leaves m2 stranded in pending, and assert m2's entity is actually adopted.
    const prevBufUsage = (globalThis as Record<string, unknown>).GPUBufferUsage;
    (globalThis as Record<string, unknown>).GPUBufferUsage = { COPY_DST: 8, UNIFORM: 64 };
    try {
      discardGpuParametricBlobs();
      useViewerStore.setState(fixtureModels(fixtureModel('m1'), fixtureModel('m2', { idOffset: 100 })));
      const makeSingleParamBlob = (localId: number): ArrayBuffer => {
        const b = new ArrayBuffer(12 + 124 + 40);
        const d = new DataView(b);
        d.setUint32(0, 0x5047_4649, true); d.setUint32(4, 1, true); d.setUint32(8, 1, true);
        d.setUint32(12, 0, true); d.setUint32(12 + 4, localId, true);
        d.setFloat32(12 + 8, 1, true); d.setFloat32(12 + 12, 1, true); d.setFloat32(12 + 16, 1, true); d.setFloat32(12 + 20, 1, true);
        d.setFloat64(12 + 24, 1, true); d.setFloat64(12 + 64, 1, true); d.setFloat64(12 + 104, 1, true);
        d.setUint32(12 + 120, 40, true); d.setUint32(12 + 124, 0, true);
        d.setFloat32(12 + 128, 2, true); d.setFloat32(12 + 132, 1, true); d.setFloat32(12 + 136, 1, true);
        return b;
      };
      const gen2 = gpuParametricGeneration();
      enqueueGpuParametricBlobs('m2', [makeSingleParamBlob(5)], gen2);
      enqueueGpuParametricBlobs('m1', [makeSingleParamBlob(1)], gen2);
      let resolveM1Ready!: () => void;
      let wakeDispatchCount = 0;
      const wakeAdopted: unknown[] = [];
      const m1Ready = new Promise<null>((resolve) => { resolveM1Ready = () => resolve(null); });
      const wakeTess = {
        dispatchParametricExtrusions: () => {
          wakeDispatchCount++;
          if (wakeDispatchCount === 1) {
            return {
              result: {
                vertexBuffer: { destroy() {} } as unknown as GPUBuffer,
                indexBuffer: { destroy() {} } as unknown as GPUBuffer,
                vertexCount: 0, indexCount: 0, spans: [], fallbackIndices: [], gpuTimeMs: null, destroy() {},
              },
              fallbackBuffer: null, fallbackFlags: Promise.resolve(new Uint32Array()), ready: m1Ready, gpuTimePromise: Promise.resolve(null),
            };
          }
          return {
            result: {
              vertexBuffer: { size: 84, destroy() {} } as unknown as GPUBuffer,
              indexBuffer: { size: 12, usage: 0x08, destroy() {} } as unknown as GPUBuffer,
              vertexCount: 3, indexCount: 3,
              spans: [{
                entityId: 105, inputIndex: 0, vertexOffset: 0, vertexCount: 3, indexOffset: 0, indexCount: 3,
                boundsMin: [0, 0, 0] as [number, number, number], boundsMax: [1, 1, 1] as [number, number, number],
              }],
              fallbackIndices: [], gpuTimeMs: null, destroy() {},
            },
            fallbackBuffer: null, fallbackFlags: Promise.resolve(Uint32Array.of(0)), ready: Promise.resolve(null), gpuTimePromise: Promise.resolve(null),
          };
        },
      };
      const wakeDevice = {
        limits: { maxStorageBufferBindingSize: 128 * 1024 * 1024 },
        createBuffer: () => ({ destroy() {} }),
        createBindGroup: () => ({}),
        queue: { writeBuffer: () => {} },
      };
      const wakePipeline = { getUniformBufferSize: () => 256, getBindGroupLayout: () => ({}) };
      const params3: MutableRefObject<GpuParametricDrainParams> = {
        current: {
          rendererRef: {
            current: {
              getGPUDevice: () => wakeDevice,
              getPipeline: () => wakePipeline,
              isGpuTessellationEnabled: () => true,
              getGpuTessellator: () => Promise.resolve(wakeTess),
              getScene: () => ({ addGpuTessellatedBatch: (batch: unknown) => { wakeAdopted.push(batch); }, getBounds: () => null }),
              requestRender: () => {},
            } as unknown as Renderer,
          },
          isInitialized: true,
          gpuRecoveryEpoch: 0,
          modelIdToIndex: new Map([['m1', 0]]),
          modelIdToOffset: new Map([['m1', 0]]),
          cameraFittedRef: { current: false },
          cameraSnapshotRef: { current: null },
          geometryBoundsRef: { current: { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } } },
          lastFitPolicyKindRef: { current: null },
        },
      };
      const sched3: MutableRefObject<(() => void) | null> = { current: null };
      const dispose3 = subscribeGpuParametricDrain(params3, sched3);
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(wakeDispatchCount, 1, 'm2 is now in waiting while m1 awaits readiness inside the same pass');
      params3.current = {
        ...params3.current,
        modelIdToIndex: new Map([['m1', 0], ['m2', 1]]),
        modelIdToOffset: new Map([['m1', 0], ['m2', 100]]),
      };
      sched3.current?.();
      resolveM1Ready();
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(hasPendingGpuParametricBlobs('m2'), false, 'mapping wake arriving after m2 entered waiting must retry instead of stranding m2');
      assert.equal(wakeAdopted.length, 1, 'm2 batch is adopted automatically without another wake');
      assert.equal(getGpuParametricEntityIds('m2')?.has(105), true, 'm2 entity #105 is adopted rather than dropped');
      dispose3();
      useViewerStore.setState(fixtureModels(fixtureModel('m1')));
    } finally {
      if (prevBufUsage === undefined) delete (globalThis as Record<string, unknown>).GPUBufferUsage;
      else (globalThis as Record<string, unknown>).GPUBufferUsage = prevBufUsage;
    }

    // Primary-load blob enqueued before `finalizeModel` registers `modelId` in `models` (while `loading` is true)
    // must stay waiting rather than being dropped, then drain once `models` and mappings commit.
    discardGpuParametricBlobs();
    useViewerStore.setState({ ...useViewerStore.getState(), models: new Map(), loading: true });
    enqueueGpuParametricBlobs('primary-pending', [new ArrayBuffer(12)], gpuParametricGeneration());
    const paramsPrimary = makeParams(() => Promise.resolve({}) as unknown as Promise<null>, false);
    const schedPrimary: MutableRefObject<(() => void) | null> = { current: null };
    const disposePrimary = subscribeGpuParametricDrain(paramsPrimary, schedPrimary);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(hasPendingGpuParametricBlobs('primary-pending'), true, 'primary-load blob stays waiting before finalizeModel adds model');
    useViewerStore.setState({ ...useViewerStore.getState(), ...fixtureModels(fixtureModel('primary-pending')), loading: false });
    paramsPrimary.current = {
      ...paramsPrimary.current,
      modelIdToIndex: new Map([['primary-pending', 0]]),
      modelIdToOffset: new Map([['primary-pending', 0]]),
    };
    schedPrimary.current?.();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(hasPendingGpuParametricBlobs('primary-pending'), false, 'waiting primary-load blob drains once model and mappings commit');
    disposePrimary();

    // Terminal drop (getGpuTessellator() === null) on a real IFGP blob containing entity #77 must record it as failed
    // rather than silently settling as success with missing geometry.
    const realIfgp = new ArrayBuffer(12 + 124 + 40);
    const dv = new DataView(realIfgp);
    dv.setUint32(0, 0x5047_4649, true);
    dv.setUint32(4, 1, true);
    dv.setUint32(8, 1, true);
    dv.setUint32(12 + 4, 77, true); // local entityId = 77
    dv.setUint32(12 + 120, 40, true); // payloadLen = 40
    enqueueGpuParametricBlobs('m1', [realIfgp], gpuParametricGeneration());
    const sched4: MutableRefObject<(() => void) | null> = { current: null };
    const dispose4 = subscribeGpuParametricDrain(makeParams(() => Promise.resolve(null), true), sched4);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(hasFailedGpuParametricEntities('m1'), true, 'terminal drop with IFGP entity records failure instead of silent success');
    assert.ok(getGpuParametricFailedEntityIds('m1')?.has(77));
    dispose4();

    // Dispatched handle resolving with zero spans / zero indices must record the submitted entity as failed
    // rather than marking the blob drained as success with missing geometry.
    discardGpuParametricBlobs();
    const zeroSpanBlob = new ArrayBuffer(12 + 124 + 40);
    const zdv = new DataView(zeroSpanBlob);
    zdv.setUint32(0, 0x5047_4649, true);
    zdv.setUint32(4, 1, true);
    zdv.setUint32(8, 1, true);
    zdv.setUint32(12, 0, true); // kind = parametric extrusion
    zdv.setUint32(12 + 4, 88, true); // local entityId = 88
    zdv.setFloat32(12 + 8, 1, true); zdv.setFloat32(12 + 12, 1, true); zdv.setFloat32(12 + 16, 1, true); zdv.setFloat32(12 + 20, 1, true);
    zdv.setFloat64(12 + 24, 1, true); zdv.setFloat64(12 + 64, 1, true); zdv.setFloat64(12 + 104, 1, true); // identity 3x4
    zdv.setUint32(12 + 120, 40, true); // payloadLen = 40
    zdv.setUint32(12 + 124, 0, true); // profileKind = Rectangle
    zdv.setFloat32(12 + 128, 2, true); // depth = 2
    zdv.setFloat32(12 + 132, 1, true); // xDim = 1
    zdv.setFloat32(12 + 136, 1, true); // yDim = 1
    enqueueGpuParametricBlobs('m1', [zeroSpanBlob], gpuParametricGeneration());
    const emptyTess = {
      dispatchParametricExtrusions: () => ({
        result: {
          vertexBuffer: { destroy() {} } as unknown as GPUBuffer,
          indexBuffer: { destroy() {} } as unknown as GPUBuffer,
          vertexCount: 0,
          indexCount: 0,
          spans: [],
          fallbackIndices: [],
          destroy() {},
        },
        fallbackBuffer: null,
        ready: Promise.resolve(null),
      }),
    };
    const sched5: MutableRefObject<(() => void) | null> = { current: null };
    const dispose5 = subscribeGpuParametricDrain(makeParams(() => Promise.resolve(emptyTess) as unknown as Promise<null>, true), sched5);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(hasFailedGpuParametricEntities('m1'), true, 'zero-span resolved handle records submitted entity as failed');
    assert.ok(getGpuParametricFailedEntityIds('m1')?.has(88));
    dispose5();
  });

  it('prevents stale CPU fallback completion from decrementing a replacement load with the same modelId (#13182)', async (t) => {
    const initial = useViewerStore.getState();
    t.after(() => useViewerStore.setState(initial, true));
    discardGpuParametricBlobs();

    // Unit-level generation fence on markGpuParametricInFlight.
    const gen0 = gpuParametricGeneration();
    const mGen0 = gpuParametricModelGeneration('reused');
    markGpuParametricInFlight('reused', 1, gen0, mGen0);
    discardGpuParametricBlobs('reused');
    const mGen1 = gpuParametricModelGeneration('reused');
    assert.ok(mGen1 > mGen0);
    markGpuParametricInFlight('reused', 1, gen0, mGen1);
    markGpuParametricInFlight('reused', -1, gen0, mGen0);
    assert.equal(hasPendingGpuParametricBlobs('reused'), true, 'stale model-generation decrement must not consume replacement load in-flight count');
    markGpuParametricInFlight('reused', -1, gen0, mGen1);
    assert.equal(hasPendingGpuParametricBlobs('reused'), false);

    // End-to-end: start a CPU fallback remesh waiting on `loading: true` (no ifcDataStore yet), remove & reuse `m1`, then finish waiting.
    discardGpuParametricBlobs();
    const loadingModel = { ...fixtureModel('m1'), ifcDataStore: undefined as never };
    useViewerStore.setState({ ...useViewerStore.getState(), ...fixtureModels(loadingModel), loading: true });
    const realIfgp = new ArrayBuffer(12 + 124 + 40);
    const dv = new DataView(realIfgp);
    dv.setUint32(0, 0x5047_4649, true);
    dv.setUint32(4, 1, true);
    dv.setUint32(8, 1, true);
    dv.setUint32(12 + 4, 77, true);
    dv.setUint32(12 + 120, 40, true);
    enqueueGpuParametricBlobs('m1', [realIfgp], gpuParametricGeneration());
    const fakeDevice = { limits: { maxStorageBufferBindingSize: 128 * 1024 * 1024 } };
    const params: MutableRefObject<GpuParametricDrainParams> = {
      current: {
        rendererRef: {
          current: {
            getGPUDevice: () => fakeDevice,
            getPipeline: () => ({}),
            isGpuTessellationEnabled: () => true,
            getGpuTessellator: () => Promise.resolve(null),
            getScene: () => ({ getBounds: () => null }),
            requestRender: () => {},
          } as unknown as Renderer,
        },
        isInitialized: true,
        gpuRecoveryEpoch: 0,
        modelIdToIndex: new Map([['m1', 0]]),
        modelIdToOffset: new Map([['m1', 0]]),
        cameraFittedRef: { current: false },
        cameraSnapshotRef: { current: null },
        geometryBoundsRef: { current: { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } } },
        lastFitPolicyKindRef: { current: null },
      },
    };
    const sched: MutableRefObject<(() => void) | null> = { current: null };
    const dispose = subscribeGpuParametricDrain(params, sched);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(hasPendingGpuParametricBlobs('m1'), true, 'old fallback remesh is waiting in flight');

    // Remove old m1 and start replacement m1 with its own in-flight work.
    discardGpuParametricBlobs('m1');
    const replacementGen = gpuParametricGeneration();
    const replacementModelGen = gpuParametricModelGeneration('m1');
    markGpuParametricInFlight('m1', 1, replacementGen, replacementModelGen);

    // Let the old waiting fallback remesh wake and exit its finally block.
    useViewerStore.setState({ ...useViewerStore.getState(), loading: false });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(hasPendingGpuParametricBlobs('m1'), true, 'stale fallback finally must not clear replacement m1 in-flight count');
    markGpuParametricInFlight('m1', -1, replacementGen, replacementModelGen);
    assert.equal(hasPendingGpuParametricBlobs('m1'), false);
    dispose();
  });

  it('fails closed in withReleasedExportGeometry when new GPU blobs arrive or drain mid-readback (#13182)', async (t) => {
    const initial = useViewerStore.getState();
    const prevBufferUsage = (globalThis as Record<string, unknown>).GPUBufferUsage;
    const prevMapMode = (globalThis as Record<string, unknown>).GPUMapMode;
    (globalThis as Record<string, unknown>).GPUBufferUsage = { COPY_DST: 8, MAP_READ: 1 };
    (globalThis as Record<string, unknown>).GPUMapMode = { READ: 1 };
    t.after(() => {
      useViewerStore.setState(initial, true);
      setGlobalRendererRef({ current: null } as RefObject<Renderer | null>);
      if (prevBufferUsage === undefined) delete (globalThis as Record<string, unknown>).GPUBufferUsage;
      else (globalThis as Record<string, unknown>).GPUBufferUsage = prevBufferUsage;
      if (prevMapMode === undefined) delete (globalThis as Record<string, unknown>).GPUMapMode;
      else (globalThis as Record<string, unknown>).GPUMapMode = prevMapMode;
    });

    discardGpuParametricBlobs();
    useViewerStore.setState(fixtureModels(fixtureModel('gpuA')));
    const vertexData = new Float32Array(21); // 3 vertices * 7 words
    vertexData[7] = 1; vertexData[15] = 1;
    const indexData = new Uint32Array([0, 1, 2]);
    const sceneBatches: Array<Record<string, unknown>> = [{
      color: [1, 1, 1, 1],
      expressIds: [1],
      modelIndices: [0],
      indexCount: 3,
      vertexBuffer: { size: vertexData.byteLength },
      indexBuffer: { size: indexData.byteLength },
    }];
    let onMapStart: (() => void) | null = null;
    const fakeDevice = {
      createBuffer: ({ size }: { size: number }) => {
        const bytes = size === vertexData.byteLength ? vertexData.buffer : indexData.buffer;
        return {
          mapAsync: async () => {
            if (onMapStart) {
              const fn = onMapStart;
              onMapStart = null;
              fn();
            }
          },
          getMappedRange: () => bytes,
          unmap: () => {},
          destroy: () => {},
        };
      },
      createCommandEncoder: () => ({
        copyBufferToBuffer: () => {},
        finish: () => ({}),
      }),
      queue: { submit: () => {} },
    };
    const fakeScene = {
      hasGpuTessellatedBatches: () => sceneBatches.length > 0,
      getGpuTessellatedBatches: () => sceneBatches,
    };
    setGlobalRendererRef({
      current: { getScene: () => fakeScene, getGPUDevice: () => fakeDevice } as unknown as Renderer,
    } as RefObject<Renderer | null>);

    // Case 1: a second IFGP blob arrives while async GPU readback is running (still pending at completion).
    onMapStart = () => {
      enqueueGpuParametricBlobs('gpuA', [new ArrayBuffer(12)], gpuParametricGeneration());
    };
    await assert.rejects(
      () => withReleasedExportGeometry(() => 'stale-export', ['gpuA']),
      GeometryUnavailableError,
      'blob arriving during async GPU readback must fail closed',
    );
    discardGpuParametricBlobs('gpuA');

    // Case 2: a second IFGP blob arrives AND drains a new scene batch during async GPU readback.
    onMapStart = () => {
      enqueueGpuParametricBlobs('gpuA', [new ArrayBuffer(12)], gpuParametricGeneration());
      takePendingGpuParametricBlobs();
      sceneBatches.push({
        color: [1, 1, 1, 1],
        expressIds: [2],
        modelIndices: [0],
        indexCount: 3,
        vertexBuffer: { size: vertexData.byteLength },
        indexBuffer: { size: indexData.byteLength },
      });
      noteGpuParametricDrained('gpuA', [2]);
    };
    await assert.rejects(
      () => withReleasedExportGeometry(() => 'stale-partial-export', ['gpuA']),
      GeometryUnavailableError,
      'batch added during async GPU readback must fail closed instead of returning partial snapshot',
    );
  });

  it('preserves retention across multi-blob takes and records partially omitted handle entities as failed (#13182)', async (t) => {
    const initial = useViewerStore.getState();
    const prevBufferUsage = (globalThis as Record<string, unknown>).GPUBufferUsage;
    (globalThis as Record<string, unknown>).GPUBufferUsage = { COPY_DST: 8, UNIFORM: 64 };
    t.after(() => {
      useViewerStore.setState(initial, true);
      if (prevBufferUsage === undefined) delete (globalThis as Record<string, unknown>).GPUBufferUsage;
      else (globalThis as Record<string, unknown>).GPUBufferUsage = prevBufferUsage;
    });
    discardGpuParametricBlobs();
    useViewerStore.setState({ ...useViewerStore.getState(), ...fixtureModels(fixtureModel('m1')), loading: false });

    const makeParamIfgp = (entityIds: readonly number[]): ArrayBuffer => {
      const stride = 124 + 40;
      const buf = new ArrayBuffer(12 + entityIds.length * stride);
      const dv = new DataView(buf);
      dv.setUint32(0, 0x5047_4649, true);
      dv.setUint32(4, 1, true);
      dv.setUint32(8, entityIds.length, true);
      entityIds.forEach((id, idx) => {
        const off = 12 + idx * stride;
        dv.setUint32(off, 0, true);
        dv.setUint32(off + 4, id, true);
        dv.setFloat32(off + 8, 1, true); dv.setFloat32(off + 12, 1, true); dv.setFloat32(off + 16, 1, true); dv.setFloat32(off + 20, 1, true);
        dv.setFloat64(off + 24, 1, true); dv.setFloat64(off + 64, 1, true); dv.setFloat64(off + 104, 1, true);
        dv.setUint32(off + 120, 40, true);
        dv.setUint32(off + 124, 0, true);
        dv.setFloat32(off + 128, 2, true);
        dv.setFloat32(off + 132, 1, true);
        dv.setFloat32(off + 136, 1, true);
      });
      return buf;
    };

    // Blob 1 has 0 items; Blob 2 has entities 101 and 102, where GPU handle resolves only entity 101.
    const emptyBlob = makeParamIfgp([]);
    const twoItemBlob = makeParamIfgp([101, 102]);
    const gen = gpuParametricGeneration();
    enqueueGpuParametricBlobs('m1', [emptyBlob, twoItemBlob], gen);

    const addedBatches: unknown[] = [];
    const fakeDevice = {
      limits: { maxStorageBufferBindingSize: 128 * 1024 * 1024 },
      createBuffer: () => ({ destroy() {} }),
      createBindGroup: () => ({}),
      queue: { writeBuffer: () => {} },
    };
    const fakePipeline = {
      getUniformBufferSize: () => 256,
      getBindGroupLayout: () => ({}),
    };
    const partialTess = {
      dispatchParametricExtrusions: () => ({
        result: {
          vertexBuffer: { size: 84, destroy() {} } as unknown as GPUBuffer,
          indexBuffer: { size: 12, usage: 0x08, destroy() {} } as unknown as GPUBuffer,
          vertexCount: 3,
          indexCount: 3,
          spans: [{
            entityId: 101,
            inputIndex: 0,
            vertexOffset: 0,
            vertexCount: 3,
            indexOffset: 0,
            indexCount: 3,
            boundsMin: [0, 0, 0] as [number, number, number],
            boundsMax: [1, 1, 1] as [number, number, number],
          }],
          fallbackIndices: [],
          gpuTimeMs: null,
          destroy() {},
        },
        fallbackBuffer: null,
        fallbackFlags: Promise.resolve(Uint32Array.of(0)),
        ready: Promise.resolve(null),
        gpuTimePromise: Promise.resolve(null),
      }),
    };
    const params: MutableRefObject<GpuParametricDrainParams> = {
      current: {
        rendererRef: {
          current: {
            getGPUDevice: () => fakeDevice,
            getPipeline: () => fakePipeline,
            isGpuTessellationEnabled: () => true,
            getGpuTessellator: () => Promise.resolve(partialTess),
            getScene: () => ({
              addGpuTessellatedBatch: (batch: unknown) => { addedBatches.push(batch); },
              getBounds: () => null,
            }),
            requestRender: () => {},
          } as unknown as Renderer,
        },
        isInitialized: true,
        gpuRecoveryEpoch: 0,
        modelIdToIndex: new Map([['m1', 0]]),
        modelIdToOffset: new Map([['m1', 0]]),
        cameraFittedRef: { current: false },
        cameraSnapshotRef: { current: null },
        geometryBoundsRef: { current: { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } } },
        lastFitPolicyKindRef: { current: null },
      },
    };
    const sched: MutableRefObject<(() => void) | null> = { current: null };
    const dispose = subscribeGpuParametricDrain(params, sched);
    await new Promise((r) => setTimeout(r, 40));

    assert.equal(addedBatches.length, 1, 'resolved span for entity 101 is adopted');
    assert.equal(getGpuParametricEntityIds('m1')?.has(101), true);
    assert.equal(hasRetainedGpuParametricBlobs('m1'), true, 'earlier zero-entity blob must not prune retention for subsequent taken blobs');
    assert.equal(replayRetainedGpuParametricBlobs(new Set(['m1'])), 2, 'device-recovery replay preserves both blobs');
    assert.equal(getGpuParametricFailedEntityIds('m1')?.has(102), true, 'submitted entity 102 omitted from resolved handle spans is recorded as failed');
    assert.equal(getGpuParametricFailedEntityIds('m1')?.has(101), false);
    dispose();
  });

  it('preserves retained blobs and replays on the replacement device when WebGPU device swaps mid-await (#13182)', async (t) => {
    const initial = useViewerStore.getState();
    const prevBufferUsage = (globalThis as Record<string, unknown>).GPUBufferUsage;
    (globalThis as Record<string, unknown>).GPUBufferUsage = { COPY_DST: 8, UNIFORM: 64 };
    t.after(() => {
      useViewerStore.setState(initial, true);
      if (prevBufferUsage === undefined) delete (globalThis as Record<string, unknown>).GPUBufferUsage;
      else (globalThis as Record<string, unknown>).GPUBufferUsage = prevBufferUsage;
    });
    discardGpuParametricBlobs();
    useViewerStore.setState({ ...useViewerStore.getState(), ...fixtureModels(fixtureModel('m1')), loading: false });

    const buf = new ArrayBuffer(12 + 124 + 40);
    const dv = new DataView(buf);
    dv.setUint32(0, 0x5047_4649, true);
    dv.setUint32(4, 1, true);
    dv.setUint32(8, 1, true);
    dv.setUint32(12, 0, true);
    dv.setUint32(12 + 4, 205, true);
    dv.setFloat32(12 + 8, 1, true); dv.setFloat32(12 + 12, 1, true); dv.setFloat32(12 + 16, 1, true); dv.setFloat32(12 + 20, 1, true);
    dv.setFloat64(12 + 24, 1, true); dv.setFloat64(12 + 64, 1, true); dv.setFloat64(12 + 104, 1, true);
    dv.setUint32(12 + 120, 40, true);
    dv.setUint32(12 + 124, 0, true);
    dv.setFloat32(12 + 128, 2, true);
    dv.setFloat32(12 + 132, 1, true);
    dv.setFloat32(12 + 136, 1, true);
    enqueueGpuParametricBlobs('m1', [buf], gpuParametricGeneration());

    const makeDevice = () => ({
      limits: { maxStorageBufferBindingSize: 128 * 1024 * 1024 },
      createBuffer: () => ({ destroy() {} }),
      createBindGroup: () => ({}),
      queue: { writeBuffer: () => {} },
    });
    const device1 = makeDevice();
    const device2 = makeDevice();
    let currentDevice: ReturnType<typeof makeDevice> | null = device1;
    let resolveFirstReady!: () => void;
    const firstReady = new Promise<null>((resolve) => { resolveFirstReady = () => resolve(null); });
    let dispatches = 0;
    let destroyedOnDevice1 = 0;
    const adoptedBatches: unknown[] = [];
    const fakePipeline = { getUniformBufferSize: () => 256, getBindGroupLayout: () => ({}) };
    const tess = {
      dispatchParametricExtrusions: () => {
        dispatches++;
        const isFirst = dispatches === 1;
        return {
          result: {
            vertexBuffer: { size: 84, destroy() { if (isFirst) destroyedOnDevice1++; } } as unknown as GPUBuffer,
            indexBuffer: { size: 12, usage: 0x08, destroy() {} } as unknown as GPUBuffer,
            vertexCount: 3,
            indexCount: 3,
            spans: [{
              entityId: 205,
              inputIndex: 0,
              vertexOffset: 0,
              vertexCount: 3,
              indexOffset: 0,
              indexCount: 3,
              boundsMin: [0, 0, 0] as [number, number, number],
              boundsMax: [1, 1, 1] as [number, number, number],
            }],
            fallbackIndices: [],
            gpuTimeMs: null,
            destroy() {},
          },
          fallbackBuffer: null,
          fallbackFlags: Promise.resolve(Uint32Array.of(0)),
          ready: isFirst ? firstReady : Promise.resolve(null),
          gpuTimePromise: Promise.resolve(null),
        };
      },
    };
    const params: MutableRefObject<GpuParametricDrainParams> = {
      current: {
        rendererRef: {
          current: {
            getGPUDevice: () => currentDevice,
            getPipeline: () => fakePipeline,
            isGpuTessellationEnabled: () => true,
            getGpuTessellator: () => Promise.resolve(tess),
            getScene: () => ({
              addGpuTessellatedBatch: (batch: unknown) => { adoptedBatches.push(batch); },
              getBounds: () => null,
            }),
            requestRender: () => {},
          } as unknown as Renderer,
        },
        isInitialized: true,
        gpuRecoveryEpoch: 0,
        modelIdToIndex: new Map([['m1', 0]]),
        modelIdToOffset: new Map([['m1', 0]]),
        cameraFittedRef: { current: false },
        cameraSnapshotRef: { current: null },
        geometryBoundsRef: { current: { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } } },
        lastFitPolicyKindRef: { current: null },
      },
    };
    const sched: MutableRefObject<(() => void) | null> = { current: null };
    const dispose = subscribeGpuParametricDrain(params, sched);
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(dispatches, 1, 'sole blob dispatched on device1');

    // Device swaps to null (lost) while handle is awaiting readiness; resolve handle and assert retention is preserved.
    currentDevice = null;
    resolveFirstReady();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(destroyedOnDevice1, 1, 'stale handle on lost device1 is destroyed');
    assert.equal(adoptedBatches.length, 0, 'stale handle on lost device1 is never adopted');
    assert.equal(hasRetainedGpuParametricBlobs('m1'), true, 'retained blob must NOT be pruned when device changes mid-await');
    assert.equal(hasPendingGpuParametricBlobs('m1'), true, 'interrupted blob stays pending for recovery replay');

    // Replacement device2 comes online -> drain replays and adopts entity 205 cleanly.
    currentDevice = device2;
    sched.current?.();
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(dispatches, 2, 'requeued blob dispatches on replacement device2');
    assert.equal(adoptedBatches.length, 1, 'blob adopts cleanly on replacement device2');
    assert.equal(getGpuParametricEntityIds('m1')?.has(205), true);
    assert.equal(hasRetainedGpuParametricBlobs('m1'), true);
    dispose();
  });

  it('excludes CPU-replaced entities from replay and reconciles prior failures only after full replay coverage (#13182)', () => {
    discardGpuParametricBlobs();
    const gen = gpuParametricGeneration();
    const b1 = new ArrayBuffer(12);
    const b2 = new ArrayBuffer(16);
    enqueueGpuParametricBlobs('m1', [b1, b2], gen);
    takePendingGpuParametricBlobs();

    // Entity 101 stays on GPU; entity 102 is replaced by CPU fallback; entity 103 fails on GPU with unsuccessful CPU fallback.
    noteGpuParametricDrained('m1', [101]);
    noteGpuParametricFailed('m1', [102, 103]);
    markGpuParametricCpuReplaced('m1', [102]);
    clearGpuParametricFailed('m1', [102]);
    assert.deepEqual([...(getGpuParametricCpuReplacedEntityIds('m1') ?? [])], [102]);
    assert.deepEqual([...(getGpuParametricFailedEntityIds('m1') ?? [])], [103]);

    // Recovery filter skips CPU-replaced 102 while preserving GPU 101 and still-failed 103 for recovery.
    const filtered = filterCpuReplacedBuckets([{
      colorKey: '255_255_255_255_0.5_0.25',
      color: [1, 1, 1, 1],
      finish: { metallic: 0.5, roughness: 0.25 },
      parametric: [101, 102, 103].map((entityId) => ({
        entityId, kind: 0, depth: 1,
        params: [1, 1, 0, 0, 0, 0, 0, 0] as [number, number, number, number, number, number, number, number],
        transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] as [number, number, number, number, number, number, number, number, number, number, number, number],
      })),
      arbitrary: [], sweptDisk: [], revolved: [], surfaceSweep: [],
    }], getGpuParametricCpuReplacedEntityIds('m1'));
    assert.deepEqual(filtered[0]!.parametric.map((p) => p.entityId), [101, 103]);
    assert.deepEqual(filtered[0]!.finish, { metallic: 0.5, roughness: 0.25 }, 'filtering keeps the bucket finish');

    // Full replay: adopting one piece of 103 in blob 1 must NOT clear failure while blob 2 is still in flight or fails 103.
    assert.equal(replayRetainedGpuParametricBlobs(new Set(['m1'])), 2);
    takePendingGpuParametricBlobs();
    markGpuParametricInFlight('m1', 2, gen, gpuParametricModelGeneration('m1'));
    markGpuParametricInFlight('m1', -1, gen, gpuParametricModelGeneration('m1'));
    noteGpuParametricDrained('m1', [101, 103], []);
    assert.equal(hasFailedGpuParametricEntities('m1'), true, 'partial replay coverage must not clear prior failure while blob 2 is still in flight');
    markGpuParametricInFlight('m1', -1, gen, gpuParametricModelGeneration('m1'));
    noteGpuParametricFailed('m1', [103]);
    noteGpuParametricDrained('m1', [], [103]);
    assert.equal(hasFailedGpuParametricEntities('m1'), true, 'replay that still fails 103 in blob 2 keeps 103 failed');

    // Second full replay where BOTH blobs succeed for 103 clears 103 before drained event fires.
    assert.equal(replayRetainedGpuParametricBlobs(new Set(['m1'])), 2);
    takePendingGpuParametricBlobs();
    markGpuParametricInFlight('m1', 2, gen, gpuParametricModelGeneration('m1'));
    markGpuParametricInFlight('m1', -1, gen, gpuParametricModelGeneration('m1'));
    noteGpuParametricDrained('m1', [101, 103], []);
    let failedDuringDrainedEvent = true;
    const off = subscribeGpuParametricBlobs((ev) => {
      if (ev.kind === 'drained' && ev.modelId === 'm1') failedDuringDrainedEvent = hasFailedGpuParametricEntities('m1');
    });
    try {
      markGpuParametricInFlight('m1', -1, gen, gpuParametricModelGeneration('m1'));
      noteGpuParametricDrained('m1', [103], []);
    } finally {
      off();
    }
    assert.equal(failedDuringDrainedEvent, false, 'complete replay coverage clears prior failure before reporting drained');
    assert.equal(hasFailedGpuParametricEntities('m1'), false);

    // Regression for #13182: requeueGpuParametricBlobs & replayRetainedGpuParametricBlobs key deduplication
    // by (modelId, buffer) so two models sharing the same ArrayBuffer both replay and requeue cleanly.
    discardGpuParametricBlobs();
    const dupGen = gpuParametricGeneration();
    const sharedBuf = new ArrayBuffer(12);
    enqueueGpuParametricBlobs('m1', [sharedBuf], dupGen);
    enqueueGpuParametricBlobs('m2', [sharedBuf], dupGen);
    takePendingGpuParametricBlobs();
    assert.equal(replayRetainedGpuParametricBlobs(new Set(['m1', 'm2'])), 2, 'shared ArrayBuffer replays for both m1 and m2');
    const replayedPair = takePendingGpuParametricBlobs();
    assert.deepEqual(replayedPair.map((b) => b.modelId), ['m1', 'm2']);
    requeueGpuParametricBlobs([
      { modelId: 'm1', bytes: sharedBuf, modelGeneration: gpuParametricModelGeneration('m1') },
      { modelId: 'm1', bytes: sharedBuf, modelGeneration: gpuParametricModelGeneration('m1') },
      { modelId: 'm2', bytes: sharedBuf, modelGeneration: gpuParametricModelGeneration('m2') },
    ]);
    const requeuedPair = takePendingGpuParametricBlobs();
    assert.deepEqual(requeuedPair.map((b) => b.modelId), ['m1', 'm2'], 'requeue deduplicates per (modelId, buffer) without dropping another model');

    // Regression for #13182: if entity 101 was adopted before device loss, then recovery replay fails and CPU remesh
    // replaces 101, stale adoption state is cleared so retained blobs prune and exporting the CPU-only model succeeds.
    discardGpuParametricBlobs();
    const recGen = gpuParametricGeneration();
    enqueueGpuParametricBlobs('m1', [new ArrayBuffer(12)], recGen);
    takePendingGpuParametricBlobs();
    noteGpuParametricDrained('m1', [101]);
    assert.equal(getGpuParametricEntityIds('m1')?.has(101), true);
    assert.equal(replayRetainedGpuParametricBlobs(new Set(['m1'])), 1);
    assert.equal(getGpuParametricEntityIds('m1'), undefined, 'device-loss replay clears pre-loss adopted entity IDs');
    takePendingGpuParametricBlobs();
    noteGpuParametricFailed('m1', [101]);
    noteGpuParametricDrained('m1', [], [101]);
    markGpuParametricCpuReplaced('m1', [101]);
    clearGpuParametricFailed('m1', [101]);
    assert.equal(hasRetainedGpuParametricBlobs('m1'), false, 'retained blobs prune once recovery-failed entity is replaced on CPU');
  });

  it('preserves held waiting blobs on epoch-0 unmount/remount while blocking stale requeue after recovery replay (#13182)', async (t) => {
    const initial = useViewerStore.getState();
    const prevBufUsage = (globalThis as Record<string, unknown>).GPUBufferUsage;
    (globalThis as Record<string, unknown>).GPUBufferUsage = { COPY_DST: 8, UNIFORM: 64 };
    t.after(() => {
      useViewerStore.setState(initial, true);
      if (prevBufUsage === undefined) delete (globalThis as Record<string, unknown>).GPUBufferUsage;
      else (globalThis as Record<string, unknown>).GPUBufferUsage = prevBufUsage;
    });

    const makeBlob = (localId: number): ArrayBuffer => {
      const b = new ArrayBuffer(12 + 124 + 40);
      const d = new DataView(b);
      d.setUint32(0, 0x5047_4649, true); d.setUint32(4, 1, true); d.setUint32(8, 1, true);
      d.setUint32(12, 0, true); d.setUint32(12 + 4, localId, true);
      d.setFloat32(12 + 8, 1, true); d.setFloat32(12 + 12, 1, true); d.setFloat32(12 + 16, 1, true); d.setFloat32(12 + 20, 1, true);
      d.setFloat64(12 + 24, 1, true); d.setFloat64(12 + 64, 1, true); d.setFloat64(12 + 104, 1, true);
      d.setUint32(12 + 120, 40, true); d.setUint32(12 + 124, 0, true);
      d.setFloat32(12 + 128, 2, true); d.setFloat32(12 + 132, 1, true); d.setFloat32(12 + 136, 1, true);
      return b;
    };
    const makeHandle = (entityId: number, ready: Promise<null>) => ({
      result: {
        vertexBuffer: { size: 84, destroy() {} } as unknown as GPUBuffer,
        indexBuffer: { size: 12, usage: 0x08, destroy() {} } as unknown as GPUBuffer,
        vertexCount: 3, indexCount: 3,
        spans: [{
          entityId, inputIndex: 0, vertexOffset: 0, vertexCount: 3, indexOffset: 0, indexCount: 3,
          boundsMin: [0, 0, 0] as [number, number, number], boundsMax: [1, 1, 1] as [number, number, number],
        }],
        fallbackIndices: [], gpuTimeMs: null, destroy() {},
      },
      fallbackBuffer: null, fallbackFlags: Promise.resolve(Uint32Array.of(0)), ready, gpuTimePromise: Promise.resolve(null),
    });
    const fakeDev = {
      limits: { maxStorageBufferBindingSize: 128 * 1024 * 1024 },
      createBuffer: () => ({ destroy() {} }),
      createBindGroup: () => ({}),
      queue: { writeBuffer: () => {} },
    };
    const fakePipe = { getUniformBufferSize: () => 256, getBindGroupLayout: () => ({}) };

    // Case 1: unmount/remount at epoch 0 (no replay) while m2 is in `waiting` and m1 awaits readiness.
    discardGpuParametricBlobs();
    useViewerStore.setState(fixtureModels(fixtureModel('m1'), fixtureModel('m2', { idOffset: 100 })));
    enqueueGpuParametricBlobs('m2', [makeBlob(7)], gpuParametricGeneration());
    enqueueGpuParametricBlobs('m1', [makeBlob(1)], gpuParametricGeneration());
    let resolveFirst!: () => void;
    const firstReady = new Promise<null>((r) => { resolveFirst = () => r(null); });
    const adopted1: number[] = [];
    let call1 = 0;
    const tess1 = {
      dispatchParametricExtrusions: () => {
        call1++;
        return call1 === 1 ? makeHandle(1, firstReady) : makeHandle(107, Promise.resolve(null));
      },
    };
    const makeDrainParams = (mapped: Map<string, number>, offsets: Map<string, number>, tess: unknown): MutableRefObject<GpuParametricDrainParams> => ({
      current: {
        rendererRef: {
          current: {
            getGPUDevice: () => fakeDev, getPipeline: () => fakePipe, isGpuTessellationEnabled: () => true,
            getGpuTessellator: () => Promise.resolve(tess),
            getScene: () => ({ addGpuTessellatedBatch: (b: { expressIds: number[] }) => adopted1.push(...b.expressIds), getBounds: () => null }),
            requestRender: () => {},
          } as unknown as Renderer,
        },
        isInitialized: true, gpuRecoveryEpoch: 0, modelIdToIndex: mapped, modelIdToOffset: offsets,
        cameraFittedRef: { current: false }, cameraSnapshotRef: { current: null },
        geometryBoundsRef: { current: { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } } },
        lastFitPolicyKindRef: { current: null },
      },
    });
    const disposeOld = subscribeGpuParametricDrain(makeDrainParams(new Map([['m1', 0]]), new Map([['m1', 0]]), tess1), { current: null });
    t.after(() => disposeOld());
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(call1, 1);
    // Unmount drain 1 (no recovery replay), then resolve drain 1's pending handle.
    disposeOld();
    resolveFirst();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(hasPendingGpuParametricBlobs('m2'), true, 'unmount at epoch 0 preserves held waiting m2 blob in pending');
    // Remount drain 2 at epoch 0 (without replayRetainedGpuParametricBlobs): tessellator reads actual entityId from packed spans
    // so the test proves BOTH interrupted m1 entity #1 AND waiting m2 entity #107 are restored (#13182).
    const tess2 = {
      dispatchParametricExtrusions: (packed: { spans: ReadonlyArray<{ entityId: number }> }) => {
        const entityId = packed.spans[0]!.entityId;
        return makeHandle(entityId, Promise.resolve(null));
      },
    };
    const disposeRemount = subscribeGpuParametricDrain(
      makeDrainParams(new Map([['m1', 0], ['m2', 1]]), new Map([['m1', 0], ['m2', 100]]), tess2),
      { current: null },
    );
    t.after(() => disposeRemount());
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(getGpuParametricEntityIds('m1')?.has(1), true, 'remount at epoch 0 restores interrupted m1 entity #1');
    assert.equal(getGpuParametricEntityIds('m2')?.has(107), true, 'remount at epoch 0 restores preserved m2 entity #107');
    disposeRemount();

    // Case 2: recovery replay runs before stale drain exits -> stale drain must NOT requeue waiting blobs.
    discardGpuParametricBlobs();
    useViewerStore.setState(fixtureModels(fixtureModel('m1'), fixtureModel('m2', { idOffset: 100 })));
    enqueueGpuParametricBlobs('m2', [makeBlob(8)], gpuParametricGeneration());
    enqueueGpuParametricBlobs('m1', [makeBlob(2)], gpuParametricGeneration());
    let resolveStale!: () => void;
    const staleReady = new Promise<null>((r) => { resolveStale = () => r(null); });
    const staleTess = { dispatchParametricExtrusions: () => makeHandle(2, staleReady) };
    const disposeStale = subscribeGpuParametricDrain(makeDrainParams(new Map([['m1', 0]]), new Map([['m1', 0]]), staleTess), { current: null });
    t.after(() => disposeStale());
    await new Promise((r) => setTimeout(r, 25));
    disposeStale();
    // Recovery replay takes ownership of both models' retained blobs and a replacement drain takes them.
    assert.equal(replayRetainedGpuParametricBlobs(new Set(['m1', 'm2'])), 2);
    const replayedNow = takePendingGpuParametricBlobs();
    assert.equal(replayedNow.length, 2);
    // Now stale drain finishes awaiting -> must NOT requeue m1/m2 back into pending.
    resolveStale();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(hasPendingGpuParametricBlobs(), false, 'stale drain must not requeue waiting blobs after recovery replay took ownership');
  });

  it('routes unknown-kind IFGP records to CPU fallback failure tracking instead of draining as success (#13182)', async (t) => {
    const initial = useViewerStore.getState();
    t.after(() => useViewerStore.setState(initial, true));
    discardGpuParametricBlobs();
    useViewerStore.setState(fixtureModels(fixtureModel('m1', { idOffset: 100 })));

    // IFGP v1 blob with 1 record carrying an unknown kind (99) for local entity #42 (globalId 142).
    const unknownKindBlob = new ArrayBuffer(12 + 124 + 16);
    const dv = new DataView(unknownKindBlob);
    dv.setUint32(0, 0x5047_4649, true);
    dv.setUint32(4, 1, true);
    dv.setUint32(8, 1, true);
    dv.setUint32(12, 99, true); // unknown kind
    dv.setUint32(12 + 4, 42, true); // local entityId = 42
    dv.setUint32(12 + 120, 16, true); // payloadLen = 16
    enqueueGpuParametricBlobs('m1', [unknownKindBlob], gpuParametricGeneration());

    const fakeDev = { limits: { maxStorageBufferBindingSize: 128 * 1024 * 1024 } };
    const params: MutableRefObject<GpuParametricDrainParams> = {
      current: {
        rendererRef: {
          current: {
            getGPUDevice: () => fakeDev,
            getPipeline: () => ({}),
            isGpuTessellationEnabled: () => true,
            getGpuTessellator: () => Promise.resolve({}),
            getScene: () => ({ getBounds: () => null }),
            requestRender: () => {},
          } as unknown as Renderer,
        },
        isInitialized: true,
        gpuRecoveryEpoch: 0,
        modelIdToIndex: new Map([['m1', 0]]),
        modelIdToOffset: new Map([['m1', 100]]),
        cameraFittedRef: { current: false },
        cameraSnapshotRef: { current: null },
        geometryBoundsRef: { current: { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } } },
        lastFitPolicyKindRef: { current: null },
      },
    };
    const dispose = subscribeGpuParametricDrain(params, { current: null });
    t.after(() => dispose());
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(hasFailedGpuParametricEntities('m1'), true, 'unknown-kind IFGP entity must be recorded as failed instead of silent success');
    assert.equal(getGpuParametricFailedEntityIds('m1')?.has(142), true, 'global entityId 142 is flagged for CPU fallback');
    assert.equal(getGpuParametricEntityIds('m1'), undefined);
    dispose();
  });

  it('reconciles recovery when a disposed drain releases the last in-flight count, waits for RTC frame, serializes fallback, and routes aligned federated models to CPU (#13182)', async (t) => {
    const initial = useViewerStore.getState();
    t.after(() => {
      disposeRemeshClient();
      setRemeshClientFactory(null);
      useViewerStore.setState(initial, true);
    });

    // 1) Out-of-order drain settling (PRRT_kwDOQ3UF-87CVGv9): replacement drain restores failed entity #103
    // while disposed old drain still holds inFlight=1; when old drain releases its count, reconciliation clears #103 and emits drained.
    discardGpuParametricBlobs();
    const gen = gpuParametricGeneration();
    enqueueGpuParametricBlobs('m1', [new ArrayBuffer(12)], gen);
    takePendingGpuParametricBlobs();
    noteGpuParametricFailed('m1', [103]);
    const mGen = gpuParametricModelGeneration('m1');
    markGpuParametricInFlight('m1', 1, gen, mGen); // old disposed drain still awaiting
    assert.equal(replayRetainedGpuParametricBlobs(new Set(['m1'])), 1);
    takePendingGpuParametricBlobs();
    markGpuParametricInFlight('m1', 1, gen, mGen); // replacement drain takes replay blob
    markGpuParametricInFlight('m1', -1, gen, mGen); // replacement drain finishes first
    noteGpuParametricDrained('m1', [103], []);
    assert.equal(hasFailedGpuParametricEntities('m1'), true, 'reconciliation deferred while old drain holds in-flight count');
    let drainedEvents = 0;
    const off = subscribeGpuParametricBlobs((e) => { if (e.kind === 'drained' && e.modelId === 'm1') drainedEvents++; });
    try {
      markGpuParametricInFlight('m1', -1, gen, mGen); // old drain settles last -> model becomes idle
    } finally {
      off();
    }
    assert.equal(hasFailedGpuParametricEntities('m1'), false, 'final in-flight release reconciles restored entity #103');
    assert.equal(drainedEvents, 1, 'final in-flight release emits drained for observers');

    // 2) Aligned federated model ('same-crs') routes IFGP records to CPU fallback rather than adopting unaligned GPU geometry (PRRT_kwDOQ3UF-87CVGvS).
    discardGpuParametricBlobs();
    const alignedModel = { ...fixtureModel('fedAligned', { idOffset: 200 }), federationAlignmentStatus: 'same-crs' as const };
    useViewerStore.setState(fixtureModels(alignedModel));
    const alignedBlob = new ArrayBuffer(12 + 124 + 40);
    const adv = new DataView(alignedBlob);
    adv.setUint32(0, 0x5047_4649, true); adv.setUint32(4, 1, true); adv.setUint32(8, 1, true);
    adv.setUint32(12, 0, true); adv.setUint32(12 + 4, 15, true);
    adv.setFloat32(12 + 8, 1, true); adv.setFloat32(12 + 12, 1, true); adv.setFloat32(12 + 16, 1, true); adv.setFloat32(12 + 20, 1, true);
    adv.setFloat64(12 + 24, 1, true); adv.setFloat64(12 + 64, 1, true); adv.setFloat64(12 + 104, 1, true);
    adv.setUint32(12 + 120, 40, true); adv.setUint32(12 + 124, 0, true);
    adv.setFloat32(12 + 128, 2, true); adv.setFloat32(12 + 132, 1, true); adv.setFloat32(12 + 136, 1, true);
    enqueueGpuParametricBlobs('fedAligned', [alignedBlob], gpuParametricGeneration());
    let gpuDispatched = 0;
    const fakeAlignedDev = { limits: { maxStorageBufferBindingSize: 128 * 1024 * 1024 } };
    const alignedParams: MutableRefObject<GpuParametricDrainParams> = {
      current: {
        rendererRef: {
          current: {
            getGPUDevice: () => fakeAlignedDev,
            getPipeline: () => ({}),
            isGpuTessellationEnabled: () => true,
            getGpuTessellator: () => Promise.resolve({ dispatchParametricExtrusions: () => { gpuDispatched++; throw new Error('must not GPU-dispatch aligned model'); } }),
            getScene: () => ({ getBounds: () => null }),
            requestRender: () => {},
          } as unknown as Renderer,
        },
        isInitialized: true, gpuRecoveryEpoch: 0,
        modelIdToIndex: new Map([['fedAligned', 0]]), modelIdToOffset: new Map([['fedAligned', 200]]),
        cameraFittedRef: { current: false }, cameraSnapshotRef: { current: null },
        geometryBoundsRef: { current: { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } } },
        lastFitPolicyKindRef: { current: null },
      },
    };
    const disposeAligned = subscribeGpuParametricDrain(alignedParams, { current: null });
    t.after(() => disposeAligned());
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(gpuDispatched, 0, 'aligned federated model must not adopt unaligned GPU geometry');
    assert.equal(getGpuParametricFailedEntityIds('fedAligned')?.has(215), true, 'aligned federated model entity #215 routes to CPU fallback');
    disposeAligned();

    // 3) Fallback waits for RTC frame (not just ifcDataStore) while streaming, and serializes/coalesces overlapping fallback requests (PRRT_kwDOQ3UF-87CVGvE, PRRT_kwDOQ3UF-87CVGut).
    discardGpuParametricBlobs();
    const minIfc = [
      'ISO-10303-21;',
      'HEADER;',
      'FILE_SCHEMA((\'IFC4\'));',
      'ENDSEC;',
      'DATA;',
      '#1=IFCPROJECT(\'0YvctVUKr0kugbFTf53O9L\',$,\'P\',$,$,$,$,$,$);',
      '#2=IFCWALL(\'1YvctVUKr0kugbFTf53O9L\',$,\'W1\',$,$,$,$,$,$);',
      '#3=IFCWALL(\'2YvctVUKr0kugbFTf53O9L\',$,\'W2\',$,$,$,$,$,$);',
      'ENDSEC;',
      'END-ISO-10303-21;',
    ].join('\n');
    const parsedStore = await new IfcParser().parseColumnar(new TextEncoder().encode(minIfc).buffer as ArrayBuffer, { disableWorkerScan: true });
    const makeFrameGeom = (withRtc: boolean): GeometryResult => ({
      meshes: [], totalTriangles: 0, totalVertices: 0,
      coordinateInfo: {
        originShift: { x: 0, y: 0, z: 0 },
        originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
        shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
        hasLargeCoordinates: false,
        ...(withRtc ? { wasmRtcFrame: { x: 0, y: 0, z: 0, needsShift: false } } : {}),
      },
    } as unknown as GeometryResult);
    const noFrameModel = { ...fixtureModel('mFrame'), ifcDataStore: parsedStore, geometryResult: makeFrameGeom(false) };
    useViewerStore.setState({ ...useViewerStore.getState(), ...fixtureModels(noFrameModel), loading: true });
    const remeshedBatches: number[][] = [];
    setRemeshClientFactory(async () => ({
      alive: true, dispose: () => {}, setConfig: () => {},
      styleWire: async () => ({ styleIds: new Uint32Array(), styleColors: new Uint8Array(), materialElementIds: new Uint32Array(), materialColorCounts: new Uint32Array(), materialColors: new Uint8Array() }),
      remesh: async (req) => {
        const ids = Array.from(req.targets);
        remeshedBatches.push(ids);
        return {
          meshes: ids.map((expressId) => ({
            expressId,
            positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
            normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
            indices: new Uint32Array([0, 1, 2]),
            color: [0.8, 0.8, 0.8, 1] as [number, number, number, number],
          })),
          csgFailures: 0, ms: { prepass: 0, produce: 0 },
        };
      },
    }));
    const fGen = gpuParametricGeneration();
    const fmGen = gpuParametricModelGeneration('mFrame');
    noteGpuParametricFailed('mFrame', [1, 2]);
    triggerCpuFallbackRemesh('mFrame', [1, 2], fGen, fmGen, [1, 2]);
    noteGpuParametricFailed('mFrame', [2, 3]);
    triggerCpuFallbackRemesh('mFrame', [2, 3], fGen, fmGen, [2, 3]);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(remeshedBatches.length, 0, 'fallback waits while RTC frame is missing during active load');
    assert.equal(hasPendingGpuParametricBlobs('mFrame'), true, 'coalesced fallback stays in-flight with count 1');
    // Supply the RTC frame while loading is still true: serialized fallback wakes and remeshes coalesced [1, 2, 3] in one shot.
    const framedModel = { ...fixtureModel('mFrame'), ifcDataStore: parsedStore, geometryResult: makeFrameGeom(true) };
    useViewerStore.setState({ ...useViewerStore.getState(), ...fixtureModels(framedModel), loading: true });
    await new Promise((r) => setTimeout(r, 80));
    assert.deepEqual(remeshedBatches, [[1, 2, 3]], 'overlapping fallback requests coalesce into one serialized remesh once RTC frame arrives');
    assert.equal(hasFailedGpuParametricEntities('mFrame'), false, 'all coalesced entities clear failed status once CPU remesh produces meshes');
    assert.equal(hasPendingGpuParametricBlobs('mFrame'), false, 'serialized fallback settles cleanly');
  });
});
