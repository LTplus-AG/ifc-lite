/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import { it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { GeometryProcessor, type MeshData, type CoordinateInfo, type StreamingGeometryEvent } from '@ifc-lite/geometry';
import { useViewerStore } from '@/store';
import { isGeometryLoadStreaming } from '@/lib/pick-gating';
import { startFastPath } from '@/lib/fast-path/startFastPath.js';
import { loadTracer } from '@/lib/perf/loadTrace';
import { deferred } from '@/test/race.js';
import { advance, settle, waitFor } from '@/test/render.js';
import { buildShardBytes } from '@/test/instanced-shard-fixture.js';
import { subscribeInstancedShards } from '@/store/instancedShardQueue';
import { resetGpuParametricForPrimaryLoad } from '@/store/gpuParametricQueue';
import { getOpfsFastReopen, registerOpfsFastReopen } from './opfsReopenBridge.js';
import { hook, skip, blankFile } from '@/test/blank-ifc-loader-harness.js';

// Loader scheduling invariant, not kernel parity: real parser/loader/store,
// with an explicit batch stream so the paused state can be observed mid-load.
const bounds = { min: { x: 10, y: 0, z: 0 }, max: { x: 11, y: 1, z: 1 } };
const coordinateInfo: CoordinateInfo = { originalBounds: bounds, shiftedBounds: bounds, originShift: { x: 0, y: 0, z: 0 }, hasLargeCoordinates: false };
const mesh: MeshData = { expressId: 31, positions: Float32Array.of(10,0,0,11,0,0,10,1,0), normals: new Float32Array(9), indices: Uint32Array.of(0,1,2), color: [0.6,0.6,0.6,1] };

/** Records the next load's first-geometry milestones, shard enqueues and flat appends. */
async function observeLoad() {
  const milestones: string[] = [], calls: string[] = [], startLoad = loadTracer.startLoad.bind(loadTracer);
  mock.method(loadTracer, 'startLoad', (...args: Parameters<typeof startLoad>) => {
    const trace = startLoad(...args), milestone = trace.milestone.bind(trace);
    mock.method(trace, 'milestone', (...mark: Parameters<typeof milestone>) => {
      if (mark[0] === 'geometry.firstAppend' || mark[0] === 'geometry.firstVisible') milestones.push(mark[0]);
      return milestone(...mark);
    });
    return trace;
  });
  const append = useViewerStore.getState().appendGeometryBatch;
  const offShards = subscribeInstancedShards(event => { if (event.kind === 'enqueued') calls.push('shards'); });
  // Publish forwarding observers through Zustand so the mounted hook gets
  // the new callbacks; directly mutating an old state object would not.
  await act(async () => useViewerStore.setState({
    appendGeometryBatch: (...args: Parameters<typeof append>) => { calls.push(`append:${args[1].length}`);return append(...args); },
  }));
  await settle();
  const restore = async () => { offShards(); await act(async () => useViewerStore.setState({ appendGeometryBatch: append })); };
  return { milestones, calls, restore };
}
it('publishes buffered meshes during a worker pause while picking waits for the complete model', { skip }, async () => {
  assert.ok(hook);
  const paused = deferred(), resume = deferred();
  mock.method(GeometryProcessor.prototype, 'processAdaptive', async function* (): AsyncGenerator<StreamingGeometryEvent> {
    yield { type: 'start', totalEstimate: 50 };
    yield { type: 'batch', meshes: [mesh], coordinateInfo, totalSoFar: 1 };
    yield { type: 'batch', meshes: [{ ...mesh, expressId: 32 }], coordinateInfo, totalSoFar: 2 };
    yield { type: 'progress', phase: 'workers' };
    paused.resolve();
    await resume.promise;
    yield { type: 'complete', coordinateInfo, totalMeshes: 2 };
  });
  const ids = () => useViewerStore.getState().geometryResult?.meshes.map(m => m.expressId);
  const pending = hook.loadFile(blankFile('METRE'), { kind: 'primary' });
  try {
    await waitFor(paused.settled, 'worker is waiting for completion');
    await waitFor(() => ids()?.length === 2, 'the second batch must not wait for completion', 2_000);
    const streaming = useViewerStore.getState();
    assert.deepEqual(ids(), [31, 32]);
    assert.match(streaming.progress?.phase ?? '', /Partial model.*2 meshes/);
    assert.equal(isGeometryLoadStreaming(streaming), true);
  } finally {
    resume.resolve();
    await act(async () => pending);
  }
  assert.deepEqual(ids(), [31, 32], 'completion must not append the same batch twice');
  assert.equal(isGeometryLoadStreaming(useViewerStore.getState()), false);
});

for (const flat of [false, true]) {
  it(`#7955 ${flat ? 'mixed flat/shard keeps one ordered flat append' : 'exact shard-only batch preserves main milestone and append sequence'}`, { skip }, async () => {
    assert.ok(hook);
    let release!: () => void, releaseFlat!: () => void, delivered = false, flatDelivered = false;
    const flatHeld = new Promise<void>(resolve => { releaseFlat = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    mock.method(GeometryProcessor.prototype, 'processAdaptive', async function* (): AsyncGenerator<StreamingGeometryEvent> {
      yield { type: 'start', totalEstimate: 1 };
      yield { type: 'batch', meshes: flat ? [mesh] : [], instancedShards: [buildShardBytes(31)], coordinateInfo, totalSoFar: 1 };
      delivered = true;await held;
      if (!flat) {
        yield { type: 'batch', meshes: [mesh], coordinateInfo, totalSoFar: 2 };
        flatDelivered = true;await flatHeld;
      }
      yield { type: 'complete', coordinateInfo, totalMeshes: flat ? 1 : 2 };
    });
    const { milestones, calls, restore } = await observeLoad();
    const id = crypto.randomUUID(), pending = hook.loadFile(blankFile('METRE'), { kind: 'primary', modelId: id });
    try {
      await waitFor(() => delivered, 'loader consumed the batch and is waiting for completion');
      const result = useViewerStore.getState().models.get(id)?.geometryResult;
      assert.deepEqual(calls, flat ? ['shards', 'append:1'] : ['shards']);
      if (flat) {
        assert.deepEqual(result?.coordinateInfo.shiftedBounds, bounds);
        assert.equal(result?.meshes.length, 1);
      } else {
        await advance(120); // pass the existing flat render throttle and any queued paint
        assert.equal(milestones.length, 0, 'main records no first geometry milestone for a shard-only batch');
        release();
        await waitFor(() => flatDelivered, 'subsequent flat batch consumed');
        await waitFor(() => milestones.includes('geometry.firstVisible'), 'first flat geometry paint');
        assert.deepEqual(calls, ['shards', 'append:1']);
        assert.deepEqual(milestones, ['geometry.firstAppend', 'geometry.firstVisible']);
      }
      assert.equal(useViewerStore.getState().geometryStreamingActive, true);
    } finally {
      release();releaseFlat();await act(async () => pending);
      await restore();
    }
    assert.equal(useViewerStore.getState().models.get(id)?.loadState, 'complete');
  });
}

// #11390: an all-instanced exact load under the plan recorded no first frame until its stream ended.
it('#11390 exact shard-only first batch under the global instance plan publishes a first frame, once', { skip }, async () => {
  assert.ok(hook);
  let release!: () => void, delivered = false;
  const held = new Promise<void>(resolve => { release = resolve; });
  mock.method(GeometryProcessor.prototype, 'processAdaptive', async function* (this: GeometryProcessor): AsyncGenerator<StreamingGeometryEvent> {
    yield { type: 'start', totalEstimate: 1 };
    this.onGlobalInstancingDecision?.(true); // the pool armed the plan (prepass columns)
    yield { type: 'batch', meshes: [], instancedShards: [buildShardBytes(31)], coordinateInfo, totalSoFar: 1 };
    yield { type: 'batch', meshes: [], instancedShards: [buildShardBytes(32)], coordinateInfo, totalSoFar: 2 };
    delivered = true; await held;
    yield { type: 'batch', meshes: [mesh], coordinateInfo, totalSoFar: 3 };
    yield { type: 'complete', coordinateInfo, totalMeshes: 3 };
  });
  const { milestones, calls, restore } = await observeLoad();
  const id = crypto.randomUUID(), pending = hook.loadFile(blankFile('METRE'), { kind: 'primary', modelId: id });
  try {
    await waitFor(() => delivered, 'loader consumed the shard-only batches');
    await waitFor(() => milestones.includes('geometry.firstVisible'), 'first frame from the first shard-only batch');
    assert.deepEqual(calls, ['shards', 'append:0', 'shards'], 'only the first shard-only batch publishes; later ones keep the flat throttle');
    assert.deepEqual(milestones, ['geometry.firstAppend', 'geometry.firstVisible']);
    assert.deepEqual(useViewerStore.getState().models.get(id)?.geometryResult?.coordinateInfo.shiftedBounds, bounds);
  } finally {
    release(); await act(async () => pending);
    await restore();
  }
  assert.ok(calls.includes('append:1'), 'the flat mesh still appends');
  assert.equal(useViewerStore.getState().models.get(id)?.loadState, 'complete');
});

for (const armed of [false, true]) {
  it(`#12962 a shard-only batch ${armed ? 'replaces the scout under the global plan' : 'keeps the scout until a flat batch can replace it'}`, { skip }, async (t) => {
    assert.ok(hook);
    const preview = { ...mesh, expressId: 17 };
    const workerDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
    const restoreWorker = () => {
      if (workerDescriptor) Object.defineProperty(globalThis, 'Worker', workerDescriptor);
      else Reflect.deleteProperty(globalThis, 'Worker');
    };
    t.after(restoreWorker);
    // Boot installs the scout before checking for a Worker. Leave the spare runtime off.
    Object.defineProperty(globalThis, 'Worker', { configurable: true, value: undefined });
    startFastPath();
    class ScoutWorker {
      onmessage: ((event: { data: unknown }) => void) | null = null;
      constructor(url: string | URL) {
        restoreWorker();
        // The revert oracle runs this test without the scout. Let its parser
        // fall back to the main thread instead of giving it a scout transport.
        if (!String(url).endsWith('/geometry.worker.ts')) throw new Error('Only the scout has a worker in this test');
      }
      postMessage(message: { type: string }) {
        if (message.type === 'prefix-scout') queueMicrotask(() => this.onmessage?.({
          data: { type: 'scout-result', meshes: [preview], coordinateInfo,
            meta: { unitScale: 1, prefixBytes: 1024, scannedEntities: 10 }, elapsedMs: 1 },
        }));
      }
      terminate() {}
    }
    Object.defineProperty(globalThis, 'Worker', { configurable: true, value: ScoutWorker });

    const allowShards = deferred(), delivered = deferred(), allowFlat = deferred();
    mock.method(GeometryProcessor.prototype, 'processAdaptive', async function* (this: GeometryProcessor): AsyncGenerator<StreamingGeometryEvent> {
      yield { type: 'start', totalEstimate: 2 };
      this.onGlobalInstancingDecision?.(armed);
      await allowShards.promise;
      yield { type: 'batch', meshes: [], instancedShards: [buildShardBytes(32)], coordinateInfo, totalSoFar: 1 };
      delivered.resolve();
      await allowFlat.promise;
      yield { type: 'batch', meshes: [mesh], coordinateInfo, totalSoFar: 2 };
      yield { type: 'complete', coordinateInfo, totalMeshes: 2 };
    });
    const ids = () => useViewerStore.getState().geometryResult?.meshes.map(m => m.expressId);
    const id = crypto.randomUUID();
    const pending = hook.loadFile(blankFile('METRE'), { kind: 'primary', modelId: id });
    try {
      await waitFor(() => ids()?.[0] === preview.expressId, 'the scout publishes its preview');
      allowShards.resolve();
      await waitFor(delivered.settled, 'the loader handles the shard-only batch');
      assert.deepEqual(ids(), armed ? [] : [preview.expressId]);
    } finally {
      allowShards.resolve();
      allowFlat.resolve();
      await act(async () => pending);
    }
    assert.deepEqual(ids(), [mesh.expressId], 'the authoritative flat batch replaces the scout');
    assert.equal(useViewerStore.getState().models.get(id)?.loadState, 'complete');
  });
}

it('#12980 does not start an OPFS write when a mixed geometry load emits IFGP (#13182)', { skip }, async t => {
  const priorHandler = getOpfsFastReopen();
  const priorStorage = Object.getOwnPropertyDescriptor(navigator, 'storage');
  const priorWorker = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  t.after(() => {
    registerOpfsFastReopen(priorHandler);
    if (priorStorage) Object.defineProperty(navigator, 'storage', priorStorage);
    else Reflect.deleteProperty(navigator, 'storage');
    if (priorWorker) Object.defineProperty(globalThis, 'Worker', priorWorker);
    else Reflect.deleteProperty(globalThis, 'Worker');
    resetGpuParametricForPrimaryLoad(null);
  });
  Object.defineProperty(navigator, 'storage', { configurable: true, value: { getDirectory() {} } });
  class SourceIdentityWorker {
    onmessage: ((event: { data: undefined }) => void) | null = null;
    constructor(url: URL) {
      if (!String(url).endsWith('/source-identity.worker.ts')) throw new Error('Only the identity worker is available in this test');
    }
    postMessage() { queueMicrotask(() => this.onmessage?.({ data: undefined })); }
    terminate() { this.onmessage = null; }
  }
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: SourceIdentityWorker });
  registerOpfsFastReopen(async () => 'miss');

  let gpuParametricBlobs: ArrayBuffer[] | undefined;
  mock.method(GeometryProcessor.prototype, 'processAdaptive', async function* (): AsyncGenerator<StreamingGeometryEvent> {
    yield { type: 'start', totalEstimate: 1 };
    yield { type: 'batch', meshes: [mesh], gpuParametricBlobs, coordinateInfo, totalSoFar: 1 };
    yield { type: 'complete', coordinateInfo, totalMeshes: 1 };
  });

  const source = await blankFile('METRE').text();
  for (const gpu of [false, true]) {
    gpuParametricBlobs = gpu ? [new ArrayBuffer(8)] : undefined;
    // The fixture clears OPFS's minimum size while remaining below the IndexedDB tier.
    const file = new File([source, ' '.repeat(4096)], gpu ? 'mixed.ifc' : 'flat.ifc');
    const id = crypto.randomUUID();
    let writing = false;
    const off = useViewerStore.subscribe(state => {
      if (state.models.get(id)?.cacheState === 'writing') writing = true;
    });
    try {
      await act(async () => hook?.loadFile(file, { kind: 'primary', modelId: id }));
      await waitFor(() => useViewerStore.getState().models.get(id)?.loadState === 'complete', 'model completes');
      assert.equal(writing, !gpu, 'only complete flat geometry may start the OPFS write');
    } finally {
      off();
    }
  }
});
