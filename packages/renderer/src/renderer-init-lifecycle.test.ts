/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    awaitRendererReady,
    markRendererReady,
    rejectRendererReadyWaiters,
    runRendererInitOnce,
    scheduleRendererInit,
    subscribeRendererDeviceLost,
    type DeviceLostInfo,
    type ReadyWaiter,
    type RendererInitOnceHost,
    type RendererReadinessHost,
} from './renderer-init-lifecycle.js';
import { DEFAULT_OVERLAY_THEME } from './overlay-theme.js';

describe('renderer-init-lifecycle', () => {
    it('scheduleRendererInit revokes readiness synchronously and serializes concurrent calls across rejections', async () => {
        const events: string[] = [];
        let generation = 0;
        let ready = true;
        let destroyed = true;
        let quantized = true;
        let initChain = Promise.resolve();
        let releaseFirst!: () => void;

        const host = {
            bumpInitGeneration: () => ++generation,
            setReady: (r: boolean) => { ready = r; events.push(`ready:${r}`); },
            setQuantizedBatches: (e: boolean) => { quantized = e; events.push(`quantized:${e}`); },
            setDestroyed: (d: boolean) => { destroyed = d; events.push(`destroyed:${d}`); },
            observeCanvasCssSize: () => { events.push('observe'); },
            getInitChain: () => initChain,
            setInitChain: (c: Promise<void>) => { initChain = c; },
            initOnce: async (gen: number) => {
                events.push(`initOnce:start:${gen}`);
                if (gen === 1) {
                    await new Promise<void>((resolve) => { releaseFirst = resolve; });
                    events.push('initOnce:throw:1');
                    throw new Error('first init failed');
                }
                events.push(`initOnce:done:${gen}`);
            },
        };

        const first = scheduleRendererInit(host);
        assert.equal(ready, false);
        assert.equal(destroyed, false);
        assert.equal(quantized, false);
        assert.deepEqual(events, ['ready:false', 'quantized:false', 'destroyed:false', 'observe']);

        const second = scheduleRendererInit(host);
        await Promise.resolve();
        assert.equal(events.includes('initOnce:start:1'), true);
        assert.equal(events.includes('initOnce:start:2'), false, 'second init must wait for first to settle');

        releaseFirst();
        await assert.rejects(first, /first init failed/);
        await second;
        assert.deepEqual(events.slice(-3), ['initOnce:throw:1', 'initOnce:start:2', 'initOnce:done:2']);
    });

    it('runRendererInitOnce aborts and destroys device when superseded mid-init (#2465), and wires stack on active generation', async () => {
        const events: string[] = [];
        let initGeneration = 1;
        let deviceLost = true;
        let pipeline: { selectionColorUniform: { update(c: readonly [number, number, number, number]): void }; getSampleCount(): number } | null = null;
        let depthProbe: { destroy(): void } | null = { destroy: () => events.push('oldDepthProbe.destroy') };
        let pixelRatio = 0;
        let aspect = 0;
        const lostCallbacks: Array<(info: DeviceLostInfo) => void> = [];
        const canvas = { width: 300, height: 300 };
        const gpuDevice = { id: 'gpu' };

        const makeDevice = (tag: string, onInit?: () => void) => ({
            onDeviceLost: (cb: (info: DeviceLostInfo) => void) => {
                lostCallbacks.push(cb);
                events.push(`${tag}.onDeviceLost`);
            },
            init: async () => {
                events.push(`${tag}.init`);
                onInit?.();
            },
            destroy: () => { events.push(`${tag}.destroy`); },
            getMaxTextureDimension: () => 2048,
            getFormat: (): GPUTextureFormat => 'bgra8unorm',
            getDevice: () => gpuDevice,
        });

        // Case 1: generation superseded while awaiting device.init() -> destroy device, create no pipeline.
        let currentDevice = makeDevice('dev1', () => { initGeneration = 2; });
        const makeHost = (): RendererInitOnceHost<typeof canvas, typeof gpuDevice, typeof currentDevice, NonNullable<typeof pipeline>, { destroy(): void }> => ({
            canvas,
            setInitStartedGeneration: (g) => { events.push(`started:${g}`); },
            getInitGeneration: () => initGeneration,
            getPipeline: () => pipeline,
            setPipeline: (p) => { pipeline = p; },
            getParkedPipeline: () => null,
            teardown: () => { events.push('teardown'); },
            setDeviceLost: (l) => { deviceLost = l; },
            getDevice: () => currentDevice,
            handleDeviceLost: (info) => { events.push(`handleDeviceLost:${info.reason}`); },
            isRasterHdr: () => false,
            loadRasterRuntime: async () => { throw new Error('unexpected hdr'); },
            preloadGpuCodecRuntime: async () => { events.push('preloadCodec'); },
            getMaxPixelRatio: () => 2,
            measureDrawingBuffer: () => ({ width: 800, height: 400, pixelRatio: 2 }),
            setPixelRatio: (r) => { pixelRatio = r; },
            getRasterResolveOptions: () => ({ toneMapping: 'none', exposure: 1 }),
            setRasterResolve: () => {},
            getOverlayTheme: () => DEFAULT_OVERLAY_THEME,
            resetPicker: () => { events.push('resetPicker'); },
            getDepthProbe: () => depthProbe,
            setDepthProbe: (p) => { depthProbe = p; },
            createPipeline: () => {
                events.push('createPipeline');
                return {
                    selectionColorUniform: { update: () => events.push('selectionColor.update') },
                    getSampleCount: () => 4,
                };
            },
            createDepthProbe: () => ({ destroy: () => events.push('newDepthProbe.destroy') }),
            overlays: { init: () => events.push('overlays.init') },
            referenceImages: { init: () => events.push('referenceImages.init') },
            getDeviationComputer: () => ({ init: () => events.push('deviation.init') }),
            camera: { setAspect: (a) => { aspect = a; } },
            pickingManager: {
                setPickerFactory: () => events.push('setPickerFactory'),
                setPointPickProvider: () => events.push('setPointPickProvider'),
            },
            ensurePicker: () => null,
            getPointCloudRenderer: () => null,
            raycastEngine: { setPointCloudProvider: () => events.push('setPointCloudProvider') },
            markReady: (g) => { events.push(`markReady:${g}`); },
        });

        await runRendererInitOnce(makeHost(), 1);
        assert.equal(deviceLost, false);
        assert.equal(pipeline, null, 'aborted generation must not allocate pipeline');
        assert.deepEqual(events, ['started:1', 'dev1.onDeviceLost', 'preloadCodec', 'dev1.init', 'dev1.destroy']);

        // Delayed loss callback from replaced wrapper must be ignored.
        const staleLossCb = lostCallbacks[0];
        assert.ok(staleLossCb, 'onDeviceLost callback must be registered during initOnce');
        currentDevice = makeDevice('dev2');
        staleLossCb({ message: 'old', reason: 'stale' });
        assert.equal(events.includes('handleDeviceLost:stale'), false);

        // Case 2: active generation completes full GPU stack setup and publishes readiness.
        events.length = 0;
        await runRendererInitOnce(makeHost(), 2);
        assert.equal(pixelRatio, 2);
        assert.equal(canvas.width, 800);
        assert.equal(canvas.height, 400);
        assert.equal(aspect, 2);
        assert.notEqual(pipeline, null);
        assert.deepEqual(events, [
            'started:2',
            'dev2.onDeviceLost',
            'preloadCodec',
            'dev2.init',
            'createPipeline',
            'selectionColor.update',
            'resetPicker',
            'oldDepthProbe.destroy',
            'overlays.init',
            'referenceImages.init',
            'deviation.init',
            'setPickerFactory',
            'setPointPickProvider',
            'setPointCloudProvider',
            'markReady:2',
        ]);
    });

    it('awaitRendererReady, markRendererReady, and rejectRendererReadyWaiters enforce precedence and generation fencing', async () => {
        let initGeneration = 1;
        let deviceLost = false;
        let deviceLostGeneration: number | null = null;
        let ready = false;
        let destroyed = false;
        let waiters: ReadyWaiter[] = [];

        const host: RendererReadinessHost = {
            getInitGeneration: () => initGeneration,
            isDeviceLost: () => deviceLost,
            getDeviceLostGeneration: () => deviceLostGeneration,
            isReady: () => ready,
            setReady: (r) => { ready = r; },
            isDestroyed: () => destroyed,
            getReadyWaiters: () => waiters,
            setReadyWaiters: (w) => { waiters = w; },
        };

        const p1 = awaitRendererReady(host);
        assert.equal(waiters.length, 1);

        // Stale generation must not publish readiness or flush waiters.
        markRendererReady(host, 0);
        assert.equal(ready, false);
        assert.equal(waiters.length, 1);

        // Matching generation publishes readiness and flushes waiters.
        markRendererReady(host, 1);
        assert.equal(ready, true);
        assert.equal(waiters.length, 0);
        await p1;
        await awaitRendererReady(host);

        // Device loss on the current generation beats ready=true.
        deviceLost = true;
        deviceLostGeneration = 1;
        await assert.rejects(awaitRendererReady(host), (err: Error) => err.name === 'RendererDeviceLostError');

        // Destroyed rejects when not ready and not lost.
        deviceLost = false;
        ready = false;
        destroyed = true;
        await assert.rejects(awaitRendererReady(host), (err: Error) => err.name === 'RendererDestroyedError');

        // Parked waiters reject and clear on rejectRendererReadyWaiters.
        destroyed = false;
        const p2 = awaitRendererReady(host);
        rejectRendererReadyWaiters(host, new Error('aborted'));
        assert.equal(waiters.length, 0);
        await assert.rejects(p2, /aborted/);
    });

    it('subscribeRendererDeviceLost replays latched loss, isolates throwing listeners, and unsubscribes', () => {
        const listeners = new Set<(info: DeviceLostInfo) => void>();
        const info: DeviceLostInfo = { message: 'reset', reason: 'unknown' };
        const received: DeviceLostInfo[] = [];

        const host = {
            deviceLostListeners: listeners,
            isDeviceLost: () => true,
            getDeviceLostInfo: () => info,
        };

        const unsub = subscribeRendererDeviceLost(host, (i) => { received.push(i); });
        assert.deepEqual(received, [{ message: 'reset', reason: 'unknown' }]);
        assert.equal(listeners.size, 1);
        unsub();
        assert.equal(listeners.size, 0);

        const origError = console.error;
        let errorLogged = 0;
        console.error = () => { errorLogged++; };
        try {
            const unsubThrowing = subscribeRendererDeviceLost(host, () => { throw new Error('listener boom'); });
            assert.equal(errorLogged, 1);
            assert.equal(listeners.size, 1);
            unsubThrowing();
            assert.equal(listeners.size, 0);
        } finally {
            console.error = origError;
        }
    });
});
