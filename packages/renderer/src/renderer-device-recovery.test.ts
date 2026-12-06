/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, mock } from 'node:test';
import assert from 'node:assert';
import { Renderer } from './index.js';
import { diffCounters, perfCounters } from '@ifc-lite/load-trace';
import type { DeviceRecoveryFailureReason } from './device-recovery.js';
import { PointCloudRenderer } from './pointcloud/point-cloud-renderer.js';

// WebGPU enum global referenced by PointRenderPipeline's bind-group-layout
// entry (not defined in node) — same polyfill as deviation-computer.test.ts
// and point-cloud-placement.test.ts.
(globalThis as Record<string, unknown>).GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };

// #9543: an existing exhaustive consumer must not need another reason case.
function legacyFailure(reason: DeviceRecoveryFailureReason): string {
  switch (reason) {
    case 'renderer-destroyed': return 'destroyed';
    case 'not-lost': case 'cpu-geometry-released': case 'scene-not-settled':
    case 'unsupported-authored-meshes': case 'cold-restore-failed':
    case 'device-init-failed': case 'scene-restore-failed': return 'other';
    default: { const exhaustive: never = reason; throw new Error(String(exhaustive)); }
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function canvas(): HTMLCanvasElement {
  return { width: 64, height: 64, getBoundingClientRect: () => ({ width: 64, height: 64 }) } as unknown as HTMLCanvasElement;
}

function lostRenderer() {
  const renderer = new Renderer(canvas());
  renderer['deviceLost'] = true;
  renderer['deviceLostGeneration'] = renderer['initGeneration'];
  renderer['scene']['discardGpuResourcesForRecovery'] = () => {};
  renderer['scene']['restoreGpuResourcesAfterRecovery'] = () => {};
  renderer['refreshPlacementBounds'] = () => {};
  renderer['teardown'] = () => { renderer['ready'] = false; renderer['pipeline'] = null; };
  renderer['initOnce'] = async () => {
    renderer['pipeline'] = {} as never;
    const device = renderer['device'] as unknown as { device: GPUDevice; context: GPUCanvasContext };
    device.device = {} as GPUDevice;
    device.context = {} as GPUCanvasContext;
  };
  return renderer;
}

describe('Renderer.recoverDevice (#4885)', () => {
  it('invalidates an in-flight point-cloud stream across GPU teardown', () => {
    const renderer = new Renderer(canvas());
    const handle = { id: 41 };
    let oldAppends = 0, replacementAppends = 0, replacementRemovals = 0;
    renderer['pointCloudRenderer'] = {
      beginAsset: () => handle,
      appendChunk: () => { oldAppends++; },
      clear: () => {},
    } as never;
    const issued = renderer.beginPointCloudStream({ expressId: 7 });
    renderer['teardown'](false);
    renderer['pointCloudRenderer'] = {
      appendChunk: () => { replacementAppends++; },
      removeAsset: () => { replacementRemovals++; },
    } as never;

    assert.throws(
      () => renderer.appendPointCloudChunk(issued, {} as never),
      { name: 'RendererDeviceLostError' },
      'a worker callback from the old stream must reject instead of targeting the replacement',
    );
    renderer.removePointCloudAsset(issued);
    assert.strictEqual(oldAppends, 0);
    assert.strictEqual(replacementAppends, 0);
    assert.strictEqual(replacementRemovals, 0, 'stale cleanup must not remove a replacement asset with the same id');
  });

  /**
   * A minimal stand-in for the real `PointCloudRenderer`, tracking just
   * enough state (an id counter seeded from `startId`, and the ids it has
   * handed out) to exercise `Renderer.teardown()`'s watermark hand-off.
   */
  function fakePointCloudRenderer(startId: number, removed: number[]) {
    let nextId = startId;
    return {
      beginAsset: () => ({ id: nextId++ }),
      removeAsset: (handle: { id: number }) => { removed.push(handle.id); },
      clear: () => {},
      handleIds: { current: () => nextId },
    } as never;
  }

  it('does not delete a replacement asset that would have reused the id of a torn-down stream', () => {
    const renderer = new Renderer(canvas());
    const removed: number[] = [];
    renderer['pointCloudRenderer'] = fakePointCloudRenderer(1, removed);
    renderer['refreshPlacementBounds'] = () => {};
    const staleHandle = renderer.beginPointCloudStream({ expressId: 7 });
    renderer['teardown'](false);
    // `teardown()` reads the outgoing instance's watermark into
    // `pointCloudNextHandleId`; the real replacement `PointCloudRenderer`
    // constructor receives it as `startHandleId` so ids are never reissued
    // across a teardown — without that, a fresh instance restarts its own
    // `nextHandleId` at 1 and collides with the torn-down stream's handle.
    renderer['pointCloudRenderer'] = fakePointCloudRenderer(renderer['pointCloudNextHandleId'], removed);
    const liveHandle = renderer.beginPointCloudStream({ expressId: 9 });
    assert.notStrictEqual(liveHandle.id, staleHandle.id, 'the watermark hand-off must prevent id reuse across a teardown');

    // The original stream's worker errors late and cleans up with its stale closure handle.
    renderer.removePointCloudAsset(staleHandle);
    assert.deepStrictEqual(removed, [], 'a stale-epoch removal must not touch the live replacement asset');

    renderer.removePointCloudAsset(liveHandle);
    assert.deepStrictEqual(removed, [liveHandle.id], 'removing the live handle in its own epoch must still work');
  });

  /**
   * A GPUDevice stand-in exposing only the four methods `PointRenderPipeline`
   * touches during construction, each a no-op returning a bare object —
   * enough to construct the real `PointCloudRenderer` without a GPU.
   */
  function fakeGpuDevice(): GPUDevice {
    return {
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: () => ({}),
      createRenderPipeline: () => ({}),
    } as unknown as GPUDevice;
  }

  it('constructs with startHandleId continuing the watermark instead of restarting at 1 (#4885 review)', () => {
    // Every other test in this file stubs `initOnce` wholesale, so none of
    // them ever run the literal `new PointCloudRenderer(...)` call inside
    // `Renderer['initOnce']()` that passes `this.pointCloudNextHandleId` as
    // `startHandleId` — a mutation of that positional argument goes
    // undetected by this suite. This test does not call `initOnce` either
    // (it needs a real WebGPU/DOM environment this suite doesn't have); it
    // instead constructs a real `PointCloudRenderer` directly with a fake
    // device, to verify the constructor→`PointCloudHandleIds` wiring that
    // `initOnce`'s call depends on.
    const pointCloudRenderer = new PointCloudRenderer(
      fakeGpuDevice(),
      'bgra8unorm',
      'depth24plus-stencil8',
      1,
      42,
    );
    assert.strictEqual(
      pointCloudRenderer.handleIds.current(),
      42,
      'a fresh instance seeded with the watermark must not restart its counter at 1',
    );
    // `handleIds.allocate()` is what `addAsset`/`beginAsset` call internally
    // to mint a handle id; calling it directly here (rather than routing
    // through `beginAsset`, which would also need buffer/bind-group device
    // stubs unrelated to the wiring under test) still exercises the same
    // counter that the constructor's `startHandleId` argument seeds.
    const firstId = pointCloudRenderer.handleIds.allocate();
    assert.strictEqual(firstId, 42, 'the first allocated handle must continue from the watermark, not restart at 1');
    assert.strictEqual(pointCloudRenderer.handleIds.current(), 43, 'the counter must advance past the watermark');
  });

  it('removes a live point-cloud asset through a rebuilt { id } handle (#4885 review)', () => {
    const renderer = new Renderer(canvas());
    let removed: number[] = [];
    renderer['pointCloudRenderer'] = {
      beginAsset: () => ({ id: 41 }),
      removeAsset: (handle: { id: number }) => { removed.push(handle.id); },
      clear: () => {},
    } as never;
    renderer['refreshPlacementBounds'] = () => {};
    const issued = renderer.beginPointCloudStream({ expressId: 7 });
    // usePointCloudLifecycle keeps only the numeric id and rebuilds the handle for cleanup.
    renderer.removePointCloudAsset({ id: issued.id });
    assert.deepStrictEqual(removed, [41], 'a structurally equal handle must reach the GPU asset');
    removed = [];
    renderer.removePointCloudAsset({ id: issued.id });
    assert.deepStrictEqual(removed, [], 'a second cleanup of the same id is a no-op');
  });

  it('ignores a duplicate loss report from the dead device while recovery is in flight (#4885 review)', async () => {
    const renderer = lostRenderer();
    const sequence = renderer['deviceLossSequence'];
    renderer['initOnce'] = async () => {
      renderer['pipeline'] = {} as never;
      const device = renderer['device'] as unknown as { device: GPUDevice; context: GPUCanvasContext };
      device.device = {} as GPUDevice; device.context = {} as GPUCanvasContext;
      // A guarded upload issued against the OLD device rejects late.
      renderer['reportUploadLoss'](new Error('late rejection from the lost device'));
    };
    assert.deepStrictEqual(await renderer.recoverDevice(), { ok: true, omissions: [] });
    assert.strictEqual(renderer['deviceLossSequence'], sequence, 'a duplicate report must not advance the loss sequence');
    assert.strictEqual(renderer.isDeviceLost(), false);
  });

  it('rejects a healthy renderer without touching its scene', async () => {
    const renderer = new Renderer(canvas());
    const discard = mock.method(renderer['scene'], 'discardGpuResourcesForRecovery');
    assert.deepStrictEqual(await renderer.recoverDevice(), { ok: false, reason: 'not-lost' });
    assert.strictEqual(discard.mock.calls.length, 0);
  });

  it('coalesces callers and publishes readiness only after scene restore', async () => {
    const renderer = lostRenderer(), gate = deferred<void>();
    const camera = renderer.getCamera();
    camera.setPosition(10, 20, 30);
    camera.setProjectionMode('orthographic');
    renderer['_activePickSection'] = { normal: [0, 1, 0], distance: 4, flipped: true };
    let restoreFinished = false;
    renderer['scene']['restoreGpuResourcesAfterRecovery'] = () => { restoreFinished = true; };
    renderer['initOnce'] = async () => {
      const device = renderer['device'] as unknown as { device: GPUDevice; context: GPUCanvasContext };
      device.device = {} as GPUDevice;
      device.context = {} as GPUCanvasContext;
      renderer['pipeline'] = {} as never;
      await gate.promise;
    };

    const first = renderer.recoverDevice(), second = renderer.recoverDevice();
    assert.strictEqual(first, second, 'concurrent recovery calls must share one replacement attempt');
    assert.strictEqual(renderer.isReady(), false);
    gate.resolve();
    const result = await first;

    assert.deepStrictEqual(result, { ok: true, omissions: [] });
    assert.strictEqual(restoreFinished, true);
    assert.strictEqual(renderer.isReady(), true);
    assert.strictEqual(renderer.isDeviceLost(), false);
    assert.strictEqual(renderer.getCamera(), camera, 'recovery must not replace the camera');
    assert.deepStrictEqual(camera.getPosition(), { x: 10, y: 20, z: 30 });
    assert.strictEqual(camera.getProjectionMode(), 'orthographic');
    assert.deepStrictEqual(renderer['_activePickSection'], { normal: [0, 1, 0], distance: 4, flipped: true });
  });

  it('reports transient GPU-only content as explicit omissions', async () => {
    const renderer = lostRenderer();
    renderer['recovery'].lostReferenceImages = true;
    renderer['pointCloudRenderer'] = {
      hasAssets: () => true,
      getOptions: () => ({}),
      setOptions: () => {},
    } as never;
    renderer['overlays']['recoveryOmissions'] = () => ['line-overlays', 'symbolic-overlays'];
    assert.deepStrictEqual(await renderer.recoverDevice(), {
      ok: true,
      omissions: ['line-overlays', 'symbolic-overlays', 'reference-images', 'point-clouds'],
    });
  });

  it('replays point-cloud presentation options onto the replacement renderer (#4885)', async () => {
    const renderer = lostRenderer();
    const options = {
      colorMode: 'deviation' as const,
      fixedColor: [0.1, 0.2, 0.3, 0.4] as [number, number, number, number],
      pointSize: 9,
      sizeMode: 'fixed-px' as const,
      worldRadius: 0.125,
      roundShape: false,
      classMask: new Uint32Array([0x0000ffff, 0, 1, 2, 3, 4, 5, 6]),
      previewStride: 8,
      deviationRange: { centerOffset: -0.02, halfRange: 0.25 },
    };
    renderer['pointCloudRenderer'] = {
      hasAssets: () => true,
      getOptions: () => options,
      setOptions: () => {},
    } as never;
    let replacementOptions: typeof options | undefined;
    renderer['initOnce'] = async () => {
      renderer['pipeline'] = {} as never;
      const device = renderer['device'] as unknown as { device: GPUDevice; context: GPUCanvasContext };
      device.device = {} as GPUDevice;
      device.context = {} as GPUCanvasContext;
      renderer['pointCloudRenderer'] = {
        hasAssets: () => false,
        getOptions: () => options,
        setOptions: (next: typeof options) => { replacementOptions = next; },
      } as never;
    };

    assert.deepStrictEqual(await renderer.recoverDevice(), { ok: true, omissions: ['point-clouds'] });
    assert.deepStrictEqual(replacementOptions, options);
  });

  it('replays point-cloud options when only the retried replacement succeeds (#4885)', async () => {
    const renderer = lostRenderer();
    const options = { colorMode: 'height' as const, pointSize: 7, previewStride: 3 };
    renderer['pointCloudRenderer'] = {
      hasAssets: () => true,
      getOptions: () => options,
      setOptions: () => {},
    } as never;
    // The first attempt fails after teardown(false) already dropped the old point-cloud renderer.
    renderer['teardown'] = () => { renderer['ready'] = false; renderer['pipeline'] = null; renderer['pointCloudRenderer'] = null; };
    renderer['initOnce'] = async () => { throw new Error('first replacement failed'); };
    const error = mock.method(console, 'error', () => undefined);
    let replacementOptions: typeof options | undefined;
    try {
      assert.strictEqual((await renderer.recoverDevice()).ok, false);
      assert.strictEqual(renderer['pointCloudRenderer'], null);
      renderer['initOnce'] = async () => {
        renderer['pipeline'] = {} as never;
        Object.assign(renderer['device'], { device: {}, context: {} });
        renderer['pointCloudRenderer'] = {
          hasAssets: () => false,
          getOptions: () => ({}),
          setOptions: (next: typeof options) => { replacementOptions = next; },
        } as never;
      };
      assert.deepStrictEqual(await renderer.recoverDevice(), { ok: true, omissions: ['point-clouds'] });
      assert.deepStrictEqual(replacementOptions, options);
      assert.strictEqual(renderer['recovery'].pointCloudOptions, null, 'snapshot is released once recovery succeeds');
    } finally {
      error.mock.restore();
    }
  });

  it('merges setPointCloudOptions updates made between failed and retried recovery attempts', async () => {
    const renderer = lostRenderer();
    renderer['pointCloudRenderer'] = {
      hasAssets: () => true,
      getOptions: () => ({ colorMode: 'rgb' as const, pointSize: 7, previewStride: 3 }),
      setOptions: () => {},
    } as never;
    renderer['teardown'] = () => { renderer['ready'] = false; renderer['pipeline'] = null; renderer['pointCloudRenderer'] = null; };
    renderer['initOnce'] = async () => { throw new Error('first replacement failed'); };
    const error = mock.method(console, 'error', () => undefined);
    let replacementOptions: Record<string, unknown> | undefined;
    try {
      assert.strictEqual((await renderer.recoverDevice()).ok, false);
      renderer.setPointCloudOptions({ colorMode: 'height', pointSize: undefined });
      renderer['initOnce'] = async () => {
        renderer['pipeline'] = {} as never;
        Object.assign(renderer['device'], { device: {}, context: {} });
        renderer['pointCloudRenderer'] = {
          hasAssets: () => false,
          getOptions: () => ({}),
          setOptions: (next: Record<string, unknown>) => { replacementOptions = next; },
        } as never;
      };
      assert.deepStrictEqual(await renderer.recoverDevice(), { ok: true, omissions: ['point-clouds'] });
      assert.strictEqual(replacementOptions?.colorMode, 'height');
      assert.strictEqual(replacementOptions?.pointSize, 7);
      assert.strictEqual(replacementOptions?.previewStride, 3);
    } finally {
      error.mock.restore();
    }
  });

  it('replays setPointCloudOptions updates made while replacement initOnce is pending', async () => {
    const renderer = lostRenderer();
    renderer['pointCloudRenderer'] = {
      hasAssets: () => true,
      getOptions: () => ({ colorMode: 'rgb' as const, pointSize: 5 }),
      setOptions: () => {},
    } as never;
    renderer['teardown'] = () => { renderer['ready'] = false; renderer['pipeline'] = null; renderer['pointCloudRenderer'] = null; };
    let replacementOptions: Record<string, unknown> | undefined;
    renderer['initOnce'] = async () => {
      renderer.setPointCloudOptions({ colorMode: 'classification', pointSize: 9 });
      renderer['pipeline'] = {} as never;
      Object.assign(renderer['device'], { device: {}, context: {} });
      renderer['pointCloudRenderer'] = {
        hasAssets: () => false,
        getOptions: () => ({}),
        setOptions: (next: Record<string, unknown>) => { replacementOptions = next; },
      } as never;
    };
    assert.deepStrictEqual(await renderer.recoverDevice(), { ok: true, omissions: ['point-clouds'] });
    assert.strictEqual(replacementOptions?.colorMode, 'classification');
    assert.strictEqual(replacementOptions?.pointSize, 9);
  });

  it('preserves omissions when a failed replacement is retried (#4885)', async () => {
    const renderer = lostRenderer();
    let assetsPresent = true;
    renderer['pointCloudRenderer'] = {
      hasAssets: () => assetsPresent,
      getOptions: () => ({}),
      setOptions: () => {},
    } as never;
    renderer['initOnce'] = async () => { assetsPresent = false; throw new Error('first replacement failed'); };
    const error = mock.method(console, 'error', () => undefined);
    try {
      assert.strictEqual((await renderer.recoverDevice()).ok, false);
      renderer['initOnce'] = async () => {
        renderer['pipeline'] = {} as never;
        const device = renderer['device'] as unknown as { device: GPUDevice; context: GPUCanvasContext };
        device.device = {} as GPUDevice; device.context = {} as GPUCanvasContext;
      };
      assert.deepStrictEqual(await renderer.recoverDevice(), { ok: true, omissions: ['point-clouds'] });
    } finally {
      error.mock.restore();
    }
  });

  it('recomputes bounds after omitted GPU-only layers are destroyed and before readiness', async () => {
    const renderer = lostRenderer();
    const order: string[] = [];
    renderer['scene']['restoreGpuResourcesAfterRecovery'] = () => { order.push('restore'); };
    renderer['refreshPlacementBounds'] = () => { order.push('bounds'); };
    renderer['markReady'] = () => { order.push('ready'); renderer['ready'] = true; };

    assert.strictEqual((await renderer.recoverDevice()).ok, true);
    assert.deepStrictEqual(order, ['restore', 'bounds', 'ready']);
  });

  it('re-probes quantized pipelines before rebuilding quantized scene buffers', async () => {
    const renderer = lostRenderer();
    let probes = 0, sceneEnabled: boolean | undefined;
    renderer['recovery'].quantizedBatchesRequested = true;
    renderer['initOnce'] = async () => {
      const device = renderer['device'] as unknown as { device: GPUDevice; context: GPUCanvasContext };
      device.device = {} as GPUDevice;
      device.context = {} as GPUCanvasContext;
      renderer['pipeline'] = { ensureQuantizedPipelines: async () => { probes++; return true; } } as never;
    };
    renderer['scene']['setQuantizedBatches'] = (enabled) => { sceneEnabled = enabled; };
    assert.strictEqual((await renderer.recoverDevice()).ok, true);
    assert.strictEqual(probes, 1);
    assert.strictEqual(sceneEnabled, true);
  });

  it('fences authored-owner staging while quantized recovery yields (#4885)', async () => {
    const renderer = lostRenderer();
    const compiling = deferred<void>(), started = deferred<void>();
    renderer['recovery'].quantizedBatchesRequested = true;
    renderer['initOnce'] = async () => {
      const device = renderer['device'] as unknown as { device: GPUDevice; context: GPUCanvasContext };
      device.device = {} as GPUDevice;
      device.context = {} as GPUCanvasContext;
      renderer['pipeline'] = {
        ensureQuantizedPipelines: async () => {
          started.resolve();
          await compiling.promise;
          return true;
        },
      } as never;
    };

    const recovery = renderer.recoverDevice();
    await started.promise;
    assert.throws(
      () => renderer.prepareAuthoredOwner([]),
      { name: 'RendererDeviceLostError' },
      'replacement-device resources must stay private until recovery publishes readiness',
    );
    compiling.resolve();
    assert.deepStrictEqual(await recovery, { ok: true, omissions: [] });
  });

  it('stays lost after replacement-device failure and can be retried', async () => {
    const renderer = lostRenderer();
    renderer['initOnce'] = async () => { throw new Error('adapter unavailable'); };
    const error = mock.method(console, 'error', () => undefined);
    try {
      const failed = await renderer.recoverDevice();
      assert.strictEqual(failed.ok, false);
      if (!failed.ok) assert.strictEqual(failed.reason, 'device-init-failed');
      assert.strictEqual(renderer.isDeviceLost(), true);
      await assert.rejects(renderer.whenReady(), { name: 'RendererDeviceLostError' });

      renderer['initOnce'] = async () => {
        const device = renderer['device'] as unknown as { device: GPUDevice; context: GPUCanvasContext };
        device.device = {} as GPUDevice;
        device.context = {} as GPUCanvasContext;
        renderer['pipeline'] = {} as never;
      };
      assert.deepStrictEqual(await renderer.recoverDevice(), { ok: true, omissions: [] });
    } finally {
      error.mock.restore();
    }
  });

  it('does not publish success when the replacement device is lost during initialization', async () => {
    const renderer = lostRenderer();
    renderer['initOnce'] = async () => {
      renderer['pipeline'] = {} as never;
      renderer['handleDeviceLost']({ message: 'replacement lost', reason: 'unknown' }, { fromDevicePromise: true });
    };
    const error = mock.method(console, 'error', () => undefined);
    try {
      const result = await renderer.recoverDevice();
      assert.strictEqual(result.ok, false);
      if (!result.ok) assert.strictEqual(result.reason, 'device-init-failed');
      assert.strictEqual(renderer.isDeviceLost(), true);
      assert.strictEqual(renderer.isReady(), false);
    } finally {
      error.mock.restore();
    }
  });

  it('reports the replacement device\'s own loss text, not the previous attempt\'s', async () => {
    const renderer = lostRenderer();
    const lostDuringInit = (message: string) => async () => {
      renderer['pipeline'] = {} as never;
      renderer['handleDeviceLost']({ message, reason: 'unknown' }, { fromDevicePromise: true });
    };
    const error = mock.method(console, 'error', () => undefined);
    try {
      renderer['initOnce'] = lostDuringInit('first replacement text');
      await renderer.recoverDevice();
      renderer['initOnce'] = lostDuringInit('second replacement text');
      const result = await renderer.recoverDevice();
      assert.strictEqual(result.ok, false);
      if (!result.ok) {
        assert.strictEqual(
          (result.error as Error).message,
          'Replacement GPU device was lost during initialization (unknown): second replacement text',
        );
      }

      // An attempt whose replacement was not lost must not inherit the earlier text.
      renderer['initOnce'] = async () => { throw new Error('Failed to get GPU adapter'); };
      const adapterless = await renderer.recoverDevice();
      assert.strictEqual(adapterless.ok, false);
      if (!adapterless.ok) assert.strictEqual((adapterless.error as Error).message, 'Failed to get GPU adapter');
      assert.strictEqual(renderer['recovery'].replacementLostInfo, null);
    } finally {
      error.mock.restore();
    }
  });

  it('revalidates scene blockers after replacement initialization', async () => {
    const renderer = lostRenderer();
    renderer['initOnce'] = async () => {
      const device = renderer['device'] as unknown as { device: GPUDevice; context: GPUCanvasContext };
      device.device = {} as GPUDevice;
      device.context = {} as GPUCanvasContext;
      renderer['pipeline'] = {} as never;
      renderer['scene']['meshes'].push({ hydrated: false } as never);
    };

    assert.deepStrictEqual(await renderer.recoverDevice(), {
      ok: false,
      reason: 'unsupported-authored-meshes',
    });
    assert.strictEqual(renderer.isDeviceLost(), true);
    assert.strictEqual(renderer.isReady(), false);
  });

  it('observes a replacement loss queued during synchronous scene restore', async () => {
    const renderer = lostRenderer();
    renderer['scene']['restoreGpuResourcesAfterRecovery'] = () => {
      queueMicrotask(() => renderer['handleDeviceLost']({
        message: 'replacement lost during restore',
        reason: 'unknown',
      }, { fromDevicePromise: true }));
    };
    const error = mock.method(console, 'error', () => undefined);
    const warn = mock.method(console, 'warn', () => undefined);
    try {
      const result = await renderer.recoverDevice();
      assert.strictEqual(result.ok, false);
      if (!result.ok) assert.strictEqual(result.reason, 'scene-restore-failed');
      assert.strictEqual(renderer.isDeviceLost(), true);
      assert.strictEqual(renderer.isReady(), false);
    } finally {
      error.mock.restore();
      warn.mock.restore();
    }
  });

  it('invalidates a recovery completion when destroy wins the race', async () => {
    const renderer = lostRenderer(), gate = deferred<void>();
    renderer['initOnce'] = async () => { await gate.promise; };
    const recovery = renderer.recoverDevice();
    await Promise.resolve();
    renderer.destroy();
    gate.resolve();
    assert.deepStrictEqual(await recovery, { ok: false, reason: 'renderer-destroyed' });
    assert.strictEqual(renderer.isReady(), false);
  });

  it('serializes a newer public init behind recovery so it owns the final GPU stack', async () => {
    perfCounters.enable(); const before = perfCounters.read();
    const renderer = lostRenderer(), gate = deferred<void>(), started = deferred<void>();
    const replacementPipeline = { owner: 'newer-init' };
    let calls = 0, preservedScene = true, publicInitSawClearedScene = false;
    renderer['teardown'] = (clearScene = true) => {
      renderer['ready'] = false;
      renderer['pipeline'] = null;
      if (clearScene) preservedScene = false;
    };
    renderer['initOnce'] = async (generation) => {
      calls++;
      if (calls === 1) {
        started.resolve();
        await gate.promise;
        return;
      }
      publicInitSawClearedScene = !preservedScene;
      const device = renderer['device'] as unknown as { device: GPUDevice; context: GPUCanvasContext };
      device.device = {} as GPUDevice;
      device.context = {} as GPUCanvasContext;
      renderer['pipeline'] = replacementPipeline as never;
      renderer['deviceLost'] = false;
      renderer['markReady'](generation);
    };

    const recovery = renderer.recoverDevice();
    await started.promise;
    const initialization = renderer.init();
    await Promise.resolve();
    assert.strictEqual(calls, 1, 'init must wait for recovery to release lifecycle ownership');

    gate.resolve();
    const outcome = await recovery;
    assert.deepStrictEqual(outcome, { ok: false, reason: 'renderer-destroyed', superseded: true });
    if (!outcome.ok) assert.strictEqual(legacyFailure(outcome.reason), 'destroyed');
    assert.strictEqual(diffCounters(perfCounters.read(), before)['gpu.recovery.outcome.superseded'], 1);
    await initialization;
    assert.strictEqual(renderer['pipeline'], replacementPipeline);
    assert.strictEqual(renderer.isReady(), true);
    assert.strictEqual(publicInitSawClearedScene, true,
      'the superseded recovery cannot strand its preserved CPU buckets in the ordinary init');
  });
});
