/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Tests for `Renderer.loadGeometry(geometry, { replace?: boolean })` (#16138):
 * full model replacement parity with a fresh `Renderer`, camera pose invariance,
 * empty replacement, Phase-1 logical invalidation + Phase-2 guarded GPU frees,
 * cold-storage detach + budget preservation + deviation BVH release,
 * replace-only deviation abort (preserving `scene.clear()`), synchronous
 * finalize retirement vs real `clearFlatGeometryForRebuild`, and uncast
 * one-argument callback compatibility.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DecodedInstancedShard, MeshData } from '@ifc-lite/geometry';
import { Renderer } from './index.js';
import { DeviationComputer } from './deviation/deviation-computer.js';
import { collectLaneDraws } from './pick-lane-route.js';
import type { Picker } from './picker.js';
import type { RenderPipeline } from './pipeline.js';
import type { PointCloudRenderer } from './pointcloud/point-cloud-renderer.js';
import type { ColdGeometryProvider } from './residency.js';
import type { Scene } from './scene.js';
import type { SourceSnapCurve } from './source-curve-snap.js';
import type { PickResult } from './types.js';

(globalThis as Record<string, unknown>).GPUBufferUsage ??= {
  MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16,
  VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512,
};
(globalThis as Record<string, unknown>).GPUShaderStage ??= {
  VERTEX: 1, FRAGMENT: 2, COMPUTE: 4,
};

type V3 = [number, number, number];

function boxMesh(
  expressId: number,
  min: V3,
  max: V3,
  color: [number, number, number, number] = [0.7, 0.7, 0.7, 1],
  modelIndex = 0,
): MeshData {
  const positions = new Float32Array(24);
  for (let i = 0; i < 8; i++) {
    positions[i * 3] = i & 1 ? max[0] : min[0];
    positions[i * 3 + 1] = i & 2 ? max[1] : min[1];
    positions[i * 3 + 2] = i & 4 ? max[2] : min[2];
  }
  const indices = new Uint32Array([
    0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4,
    2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5,
  ]);
  return { expressId, modelIndex, positions, normals: new Float32Array(24), indices, color };
}

function instancedShard(entityId: number, x: number): DecodedInstancedShard {
  const mesh = boxMesh(entityId, [0, 0, 0], [1, 1, 1]);
  return {
    templates: [{ positions: mesh.positions, normals: mesh.normals, indices: mesh.indices, origin: [0, 0, 0] }],
    instances: [{
      templateIndex: 0,
      entityId,
      color: [0.3, 0.5, 0.7, 1],
      transform: new Float32Array([1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    }],
    carriesItemIds: false,
  };
}

function sampleCurve(globalId: number): SourceSnapCurve {
  return {
    identity: { modelId: 'old', expressId: globalId, solidId: 1, occurrenceIndex: 0, segmentIndex: 0, directrixId: 1, mappingPath: [] },
    globalId,
    kind: 'line',
    length: 10,
    pointAt: (t) => ({ x: t * 10, y: 0, z: 0 }),
  };
}

interface MockBuffer {
  readonly id: number;
  readonly size: number;
  readonly usage: number;
  destroyed: boolean;
  throwOnDestroy?: Error;
  destroy(): void;
}

function createHarness() {
  const canvas = {
    width: 256,
    height: 256,
    getBoundingClientRect: () => ({ width: 256, height: 256 }),
  } as unknown as HTMLCanvasElement;
  const renderer = new Renderer(canvas);
  let remainingBuffers: number | null = null;
  let onWorkDone: () => Promise<void> = () => Promise.resolve();
  let writeBufferHook: ((buffer: unknown, data: ArrayBufferView | ArrayBuffer) => void) | null = null;
  let nextBufferId = 1;
  const createdBuffers: MockBuffer[] = [];
  const bufferWrites: Array<{ buffer: unknown; byteLength: number }> = [];
  const device = {
    limits: { maxBufferSize: 1 << 28, maxStorageBufferBindingSize: 1 << 28, minUniformBufferOffsetAlignment: 256 },
    createBuffer: ({ size, usage }: GPUBufferDescriptor) => {
      if (remainingBuffers !== null) {
        if (remainingBuffers <= 0) throw new RangeError('Simulated GPU buffer refusal');
        remainingBuffers--;
      }
      const buf: MockBuffer = {
        id: nextBufferId++,
        size,
        usage,
        destroyed: false,
        destroy() {
          this.destroyed = true;
          if (this.throwOnDestroy) throw this.throwOnDestroy;
        },
      };
      createdBuffers.push(buf);
      return buf;
    },
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createShaderModule: () => ({}),
    createRenderPipeline: () => ({}),
    createComputePipeline: () => ({}),
    createCommandEncoder: () => ({
      beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} }),
      finish: () => ({}),
    }),
    createBindGroup: () => ({}),
    queue: {
      writeBuffer(buffer: unknown, _offset: number, data: ArrayBufferView | ArrayBuffer) {
        bufferWrites.push({ buffer, byteLength: data.byteLength });
        writeBufferHook?.(buffer, data);
      },
      submit() {},
      onSubmittedWorkDone: () => onWorkDone(),
    },
  } as unknown as GPUDevice;
  const pipeline = {
    getUniformBufferSize: () => 256,
    getBindGroupLayout: () => ({}),
    setEntityColorTableBuffer() {},
  } as unknown as RenderPipeline;

  const internal = renderer as unknown as {
    device: { isInitialized(): boolean; getDevice(): GPUDevice };
    pipeline: RenderPipeline | null;
    scene: Scene;
    deviceLost: boolean;
    ready: boolean;
    deviationComputer: DeviationComputer | null;
    pointCloudRenderer: PointCloudRenderer | null;
    pendingPointCloudOptions: { colorMode?: string } | null;
    pickingManager: { setPicker(picker: Picker | null): void };
    _selection: { update(ids: Set<number>, item: unknown, rev: number): boolean };
    _visibilityEpochs: { update(h: Set<number> | null, i: Set<number> | null): number; getVersion(): number };
    _loggedSectionBounds: boolean;
    recovery: { releasedRebuild: unknown };
  };
  internal.device = { isInitialized: () => true, getDevice: () => device };
  internal.pipeline = pipeline;
  internal.ready = true;

  return {
    renderer,
    scene: internal.scene,
    device,
    pipeline,
    internal,
    createdBuffers,
    bufferWrites,
    failCreateBufferAfter: (count: number | null) => { remainingBuffers = count; },
    setWorkDone: (fn: () => Promise<void>) => { onWorkDone = fn; },
    setWriteBufferHook: (fn: ((buffer: unknown, data: ArrayBufferView | ArrayBuffer) => void) | null) => {
      writeBufferHook = fn;
    },
  };
}

function attachFakePointClouds(
  internal: ReturnType<typeof createHarness>['internal'],
  chunkCount = 1,
) {
  let colorMode = 'deviation';
  const chunks = Array.from({ length: chunkCount }, (_, i) => ({
    vertexBuffer: { id: `v${i}` } as unknown as GPUBuffer,
    deviationBuffer: { id: `d${i}` } as unknown as GPUBuffer,
    pointCount: 4,
  }));
  const node = {
    assetId: 'scan-1',
    expressId: 9001,
    chunks,
    bounds: { min: [-1, -1, -1] as V3, max: [1, 1, 1] as V3 },
  };
  internal.pointCloudRenderer = {
    getInternalNodes: () => [node],
    getNodeCount: () => 1,
    getPointCount: () => chunkCount * 4,
    getBounds: () => ({ min: { x: -1, y: -1, z: -1 }, max: { x: 1, y: 1, z: 1 } }),
    getOptions: () => ({ colorMode }),
    setOptions: (opts: { colorMode?: string }) => { if (opts.colorMode) colorMode = opts.colorMode; },
  } as unknown as PointCloudRenderer;
  const computer = new DeviationComputer();
  computer.init(internal.device.getDevice());
  internal.deviationComputer = computer;
  return { chunks, getColorMode: () => colorMode, computer };
}

describe('Renderer.loadGeometry({ replace }) (#16138)', () => {
  it('matches a fresh renderer while keeping the camera pose immediately before and after', () => {
    const replaced = createHarness();
    const fresh = createHarness();
    const modelA = [boxMesh(101, [0, 0, 0], [2, 2, 2])];
    const modelB = [boxMesh(202, [10, 0, 0], [14, 3, 2])];

    replaced.renderer.loadGeometry(modelA);
    replaced.scene.addInstancedShard(replaced.device, instancedShard(303, 5), 0);
    replaced.renderer.setReadbackRaycastMeshes(modelA, { x: 10, y: 10 });
    replaced.renderer.setSourceSnapCurves([sampleCurve(101)]);
    replaced.internal._selection.update(new Set([101]), null, 1);
    replaced.internal._visibilityEpochs.update(new Set([101]), null);
    replaced.internal._loggedSectionBounds = true;
    replaced.internal.recovery.releasedRebuild = async () => true;
    replaced.renderer.getCamera().setOrbitAnchorBounds({ min: { x: 0, y: 0, z: 0 }, max: { x: 2, y: 2, z: 2 } });

    // Position the camera right before replacing, then compare immediately after.
    replaced.renderer.getCamera().setPosition(20, 15, 30);
    replaced.renderer.getCamera().setTarget(5, 2, 1);
    const camPosBefore = { ...replaced.renderer.getCamera().getPosition() };
    const camTgtBefore = { ...replaced.renderer.getCamera().getTarget() };

    const outcome = replaced.renderer.loadGeometry(modelB, { replace: true });
    assert.deepEqual(outcome, { ok: true, value: undefined });

    assert.deepEqual(replaced.renderer.getCamera().getPosition(), camPosBefore);
    assert.deepEqual(replaced.renderer.getCamera().getTarget(), camTgtBefore);
    assert.equal(replaced.renderer.getCamera().getOrbitAnchorBounds(), null);

    fresh.renderer.loadGeometry(modelB);
    assert.deepEqual(replaced.scene.getAllMeshDataExpressIds(), fresh.scene.getAllMeshDataExpressIds());
    assert.deepEqual(replaced.renderer.getModelBounds(), fresh.renderer.getModelBounds());
    assert.equal(replaced.scene.getInstancedEntityIds().length, 0);
    assert.equal(replaced.renderer.readbackRaycastCovers(10, 10), false);
    assert.equal(replaced.internal._visibilityEpochs.getVersion(), 0);
    assert.equal(replaced.internal._loggedSectionBounds, false);
    assert.equal(replaced.internal.recovery.releasedRebuild, null);
  });

  it('clears the scene and bounds on empty replace without moving the camera', () => {
    const h = createHarness();
    h.renderer.loadGeometry([boxMesh(1, [0, 0, 0], [5, 5, 5])]);
    h.renderer.getCamera().setPosition(8, 9, 10);
    const before = { ...h.renderer.getCamera().getPosition() };

    const outcome = h.renderer.loadGeometry([], { replace: true });
    assert.deepEqual(outcome, { ok: true, value: undefined });
    assert.deepEqual(h.scene.getAllMeshDataExpressIds(), []);
    assert.equal(h.renderer.getModelBounds(), null);
    assert.deepEqual(h.renderer.getCamera().getPosition(), before);
  });

  it('respects device-lost pre-check and rolls back partial mid-upload failures', () => {
    const h = createHarness();
    h.renderer.loadGeometry([boxMesh(1, [0, 0, 0], [1, 1, 1])]);

    h.internal.deviceLost = true;
    assert.deepEqual(h.renderer.loadGeometry([boxMesh(2, [5, 5, 5], [6, 6, 6])], { replace: true }), {
      ok: false, reason: 'device-lost',
    });
    assert.deepEqual(h.scene.getAllMeshDataExpressIds(), [1]);

    h.internal.deviceLost = false;
    h.failCreateBufferAfter(1);
    const failed = h.renderer.loadGeometry([
      boxMesh(2, [0, 0, 0], [1, 1, 1], [1, 0, 0, 1]),
      boxMesh(3, [2, 0, 0], [3, 1, 1], [0, 1, 0, 1]),
    ], { replace: true });
    assert.equal(failed.ok, false);
    if (!failed.ok && failed.reason === 'error') {
      assert.equal(failed.deviceLostAtTime, false);
    }
    assert.deepEqual(h.scene.getAllMeshDataExpressIds(), []);
    assert.equal(h.scene.getBatchedMeshes().length, 0);
  });

  it('invalidates logically first and guards every GPU free on empty and full replace (Point 8)', async () => {
    for (const nextMeshes of [[], [boxMesh(77, [5, 0, 0], [6, 1, 1])]]) {
      const h = createHarness();
      h.renderer.loadGeometry([boxMesh(11, [0, 0, 0], [2, 2, 2])]);
      const { chunks } = attachFakePointClouds(h.internal, 2);
      await h.renderer.computeDeviations();

      // Make the first batch's buffer destroy AND the first scan chunk's deviation write throw.
      const batchBuf = h.createdBuffers.find((b) => !b.destroyed);
      assert.ok(batchBuf);
      batchBuf.throwOnDestroy = new Error('Simulated destroy throw');
      const zeroedChunks: unknown[] = [];
      h.setWriteBufferHook((buffer) => {
        zeroedChunks.push(buffer);
        if (buffer === chunks[0]!.deviationBuffer) throw new Error('Simulated writeBuffer throw');
      });

      const revBefore = h.renderer.getPickGeometryRevision();
      const outcome = h.renderer.loadGeometry(nextMeshes, { replace: true });

      // Promised GpuUploadOutcome, never an uncaught throw halfway.
      assert.equal(outcome.ok, false);
      if (!outcome.ok) assert.equal(outcome.reason, 'error');

      // Logical state is completely invalidated before GPU frees.
      assert.deepEqual(h.scene.getAllMeshDataExpressIds(), []);
      assert.equal(h.scene.getBatchedMeshes().length, 0);
      assert.ok(h.renderer.getPickGeometryRevision() > revBefore);
      await assert.rejects(() => h.renderer.readDeviationAssetStats(), /No completed deviation/);

      // A failure on chunk 0 did not stop chunk 1 from being zeroed.
      assert.ok(zeroedChunks.includes(chunks[0]!.deviationBuffer));
      assert.ok(zeroedChunks.includes(chunks[1]!.deviationBuffer));
    }
  });

  it('detaches cold provider + ignores stale in-flight restore while keeping budgets, and frees deviation BVH GPU buffers (Point 9)', async () => {
    const h = createHarness();
    h.scene.setGpuResidencyBudget(64 * 1024 * 1024);
    h.scene.setHostResidencyBudget(128 * 1024 * 1024);

    let resolveRestore!: (meshes: MeshData[]) => void;
    const provider: ColdGeometryProvider = {
      loadMeshesInBounds: () => new Promise<MeshData[]>((r) => { resolveRestore = r; }),
    };
    h.scene.setColdGeometryProvider(provider);
    // Wait a microtask for lazy scene-cold-residency import to resolve.
    await new Promise((r) => setTimeout(r, 10));

    h.renderer.loadGeometry([boxMesh(10, [0, 0, 0], [2, 2, 2])]);
    const { getColorMode, computer } = attachFakePointClouds(h.internal, 1);
    const buffersBeforeBvh = h.createdBuffers.length;
    await h.renderer.computeDeviations();
    const bvhBuffers = h.createdBuffers.slice(buffersBeforeBvh).filter(
      (b) => (b.usage & GPUBufferUsage.STORAGE) !== 0,
    );
    assert.equal(bvhBuffers.length, 2, 'deviation uploads BVH nodes + triangle storage buffers');

    // Simulate a cold bucket with an in-flight restore before replacing.
    const bucketKey = Array.from(h.scene.buckets.keys())[0]!;
    const bucket = h.scene.buckets.get(bucketKey)!;
    bucket.meshData = [];
    if (bucket.batchedMesh) bucket.batchedMesh.gpuResident = false;
    h.scene.coldBuckets.add(bucketKey);
    h.scene.residencyRestoreQueue.add(bucketKey);
    h.scene.processResidencyRestores(h.device, h.pipeline);
    assert.equal((h.scene as unknown as { coldRestoresInFlight: Map<string, unknown> }).coldRestoresInFlight.size, 1);

    const outcome = h.renderer.loadGeometry([], { replace: true });
    assert.deepEqual(outcome, { ok: true, value: undefined });

    // Budgets stay; cold provider and in-flight map are detached.
    assert.equal(h.scene.getGpuResidencyBudget(), 64 * 1024 * 1024);
    assert.equal((h.scene as unknown as { hostBudgetBytes: number | null }).hostBudgetBytes, 128 * 1024 * 1024);
    assert.equal((h.scene as unknown as { coldProvider: unknown }).coldProvider, null);
    assert.equal((h.scene as unknown as { coldRestoresInFlight: Map<string, unknown> }).coldRestoresInFlight.size, 0);

    // Old model's deviation BVH + triangle GPU buffers are destroyed; scan stays; colorMode resets.
    for (const buf of bvhBuffers) assert.equal(buf.destroyed, true);
    assert.equal(h.renderer.getPointCloudAssetCount(), 1);
    assert.equal(getColorMode(), 'rgb');
    assert.equal((computer as unknown as { pipeline: { hasBvh(): boolean } }).pipeline.hasBvh(), false);

    // Late resolution of the detached cold restore does not resurrect old geometry.
    resolveRestore([boxMesh(10, [0, 0, 0], [2, 2, 2])]);
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(h.scene.getAllMeshDataExpressIds(), []);
  });

  it('aborts an in-flight deviation only on replace, leaving scene.clear() behavior unchanged (Point 10)', async () => {
    // 1. scene.clear() during pending deviation resolves normally (main behavior).
    const hClear = createHarness();
    hClear.renderer.loadGeometry([boxMesh(1, [0, 0, 0], [2, 2, 2])]);
    attachFakePointClouds(hClear.internal, 1);
    let finishClearRun!: () => void;
    hClear.setWorkDone(() => new Promise<void>((r) => { finishClearRun = r; }));

    const pendingClear = hClear.renderer.computeDeviations();
    hClear.scene.clear();
    finishClearRun();
    const clearResult = await pendingClear;
    assert.ok(clearResult.bvhTriangles > 0);

    // 2. Explicit replace: true aborts the in-flight deviation with AbortError.
    const hReplace = createHarness();
    hReplace.renderer.loadGeometry([boxMesh(1, [0, 0, 0], [2, 2, 2])]);
    attachFakePointClouds(hReplace.internal, 1);
    let finishReplaceRun!: () => void;
    hReplace.setWorkDone(() => new Promise<void>((r) => { finishReplaceRun = r; }));

    const pendingReplace = hReplace.renderer.computeDeviations();
    hReplace.renderer.loadGeometry([boxMesh(2, [5, 0, 0], [7, 2, 2])], { replace: true });
    finishReplaceRun();
    await assert.rejects(
      () => pendingReplace,
      (err: unknown) => err instanceof Error && err.name === 'AbortError',
    );
    await assert.rejects(() => hReplace.renderer.readDeviationAssetStats(), /No completed deviation/);
  });

  it('retires an in-flight finalize immediately on replace while real clearFlatGeometryForRebuild preserves main behavior', async () => {
    // 1. Replace ends finalize synchronously so a 501-entity model's first pick uses lanes immediately.
    const h = createHarness();
    h.renderer.addMeshes([
      boxMesh(1, [0, 0, 0], [1, 1, 1], [1, 0, 0, 1]),
      boxMesh(2, [2, 0, 0], [3, 1, 1], [0, 1, 0, 1]),
    ], true);
    const oldFinalize = h.scene.finalizeStreamingAsync(h.device, h.pipeline, 0);
    assert.equal(h.scene.isFinalizeInProgress(), true);

    const manyMeshes = Array.from({ length: 501 }, (_, i) => boxMesh(1000 + i, [i * 2, 0, 0], [i * 2 + 1, 1, 1]));
    h.renderer.loadGeometry(manyMeshes, { replace: true });
    assert.equal(h.scene.isFinalizeInProgress(), false);

    // First pick after replace uses the lane path immediately (not deferred by stale finalizeInProgress).
    const lanes = collectLaneDraws(h.scene, { origin: { x: 0.5, y: 0.5, z: 5 }, direction: { x: 0, y: 0, z: -1 } });
    assert.ok(lanes !== null && lanes.length > 0);
    await oldFinalize;
    assert.equal(h.scene.getAllMeshDataExpressIds().length, 501);

    // 2. Non-replace rebuild via real clearFlatGeometryForRebuild keeps in-flight finalize running as on main.
    const hRebuild = createHarness();
    const m1 = boxMesh(10, [0, 0, 0], [1, 1, 1], [1, 0, 0, 1]);
    const m2 = boxMesh(11, [2, 0, 0], [3, 1, 1], [0, 1, 0, 1]);
    hRebuild.renderer.addMeshes([m1, m2], true);
    const rebuildFinalize = hRebuild.scene.finalizeStreamingAsync(hRebuild.device, hRebuild.pipeline, 0);
    assert.equal(hRebuild.scene.isFinalizeInProgress(), true);

    hRebuild.scene.clearFlatGeometryForRebuild([m1], new Set([0]));
    assert.equal(hRebuild.scene.isFinalizeInProgress(), true);
    await rebuildFinalize;
    assert.equal(hRebuild.scene.isFinalizeInProgress(), false);
  });

  it('keeps the one-argument overload usable as batches.map(renderer.loadGeometry, renderer) without a cast', () => {
    const h = createHarness();
    const batches: MeshData[][] = [
      [boxMesh(1, [0, 0, 0], [1, 1, 1])],
      [boxMesh(2, [3, 0, 0], [4, 1, 1])],
    ];
    const outcomes = batches.map(h.renderer.loadGeometry, h.renderer);
    assert.equal(outcomes.length, 2);
    assert.deepEqual(outcomes, [{ ok: true, value: undefined }, { ok: true, value: undefined }]);
    assert.deepEqual(h.scene.getAllMeshDataExpressIds().sort((a, b) => a - b), [1, 2]);
  });

  it('invalidates an in-flight pick when replaced', async () => {
    const h = createHarness();
    h.renderer.loadGeometry([boxMesh(10, [0, 0, 0], [2, 2, 2])]);
    let resolvePick!: (result: PickResult | null) => void;
    h.internal.pickingManager.setPicker({
      pick: () => new Promise<PickResult | null>((r) => { resolvePick = r; }),
      canPickLanes: () => false,
      resize() {},
      destroy() {},
    } as unknown as Picker);

    const pendingPick = h.renderer.pick(128, 128);
    await Promise.resolve();
    h.renderer.loadGeometry([boxMesh(20, [5, 0, 0], [7, 2, 2])], { replace: true });
    resolvePick({ expressId: 10, modelIndex: 0 });
    assert.equal(await pendingPick, null);
  });
});
