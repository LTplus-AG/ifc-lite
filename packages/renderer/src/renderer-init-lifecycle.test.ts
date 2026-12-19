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
    type InitDeviceLike,
    type InitPipelineLike,
    type RendererInitOnceHost,
    type RendererReadinessHost,
} from './renderer-init-lifecycle.js';
import { DEFAULT_OVERLAY_THEME } from './overlay-theme.js';
import { RasterResolve } from './raster-resolve.js';

type PinCanvas = { width: number; height: number };
type PinHost = RendererInitOnceHost<PinCanvas, GPUDevice, InitDeviceLike<PinCanvas, GPUDevice>, InitPipelineLike, { destroy(): void }>;

describe('renderer-init-lifecycle', () => {
    it('scheduleRendererInit revokes readiness synchronously and serializes concurrent calls across rejections', async () => {
        const events: string[] = [];
        let releaseFirst!: () => void;
        let ready = true;
        let destroyed = true;

        const host = {
            initGeneration: 0,
            initChain: Promise.resolve(),
            get ready() { return ready; },
            set ready(r: boolean) { ready = r; events.push(`ready:${r}`); },
            get destroyed() { return destroyed; },
            set destroyed(d: boolean) { destroyed = d; events.push(`destroyed:${d}`); },
            scene: { setQuantizedBatches: (e: boolean) => { events.push(`quantized:${e}`); } },
            observeCanvasCssSize: () => { events.push('observe'); },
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

    /** A host whose every step succeeds, recording what the options and guards decide. */
    function makePinHost(overrides: Partial<PinHost> = {}) {
        const events: string[] = [];
        const canvas = { width: 300, height: 150 };
        const sizes: Array<[number, number]> = [];
        const device = {
            onDeviceLost: () => {},
            init: async () => { events.push('device.init'); },
            destroy: () => { events.push('device.destroy'); },
            getMaxTextureDimension: () => 512,
            getFormat: (): GPUTextureFormat => 'bgra8unorm',
            getDevice: () => ({}) as GPUDevice,
        };
        const host: PinHost = {
            canvas,
            setInitStartedGeneration: () => {},
            getInitGeneration: () => 1,
            getPipeline: () => null,
            setPipeline: () => {},
            getParkedPipeline: () => null,
            teardown: () => {},
            setDeviceLost: (lost) => { events.push(`deviceLost:${lost}`); },
            getDevice: () => device,
            handleDeviceLost: () => {},
            isRasterHdr: () => false,
            loadRasterRuntime: async () => { throw new Error('unexpected hdr'); },
            preloadGpuCodecRuntime: async () => { events.push('preloadCodec'); },
            getMaxPixelRatio: () => 1,
            measureDrawingBuffer: () => null,
            setPixelRatio: () => {},
            getRasterResolveOptions: () => ({ toneMapping: 'none', exposure: 1 }),
            setRasterResolve: () => {},
            getOverlayTheme: () => DEFAULT_OVERLAY_THEME,
            resetPicker: () => {},
            getDepthProbe: () => null,
            setDepthProbe: () => {},
            createPipeline: (_device, width, height) => {
                events.push('createPipeline');
                sizes.push([width, height]);
                return { selectionColorUniform: { update: () => {} }, getSampleCount: () => 4 };
            },
            createDepthProbe: () => ({ destroy: () => {} }),
            overlays: { init: () => {} },
            referenceImages: { init: () => {} },
            getDeviationComputer: () => null,
            camera: { setAspect: () => {} },
            pickingManager: { setPickerFactory: () => {}, setPointPickProvider: () => {} },
            ensurePicker: () => null,
            getPointCloudRenderer: () => null,
            raycastEngine: { setPointCloudProvider: () => {} },
            markReady: (generation) => { events.push(`markReady:${generation}`); },
            ...overrides,
        };
        return { host, events, canvas, sizes };
    }

    it('clearDeviceLost:false keeps the loss latched while recovery rebuilds', async () => {
        const kept = makePinHost();
        await runRendererInitOnce(kept.host, 1, { clearDeviceLost: false });
        assert.deepEqual(kept.events, ['preloadCodec', 'device.init', 'createPipeline', 'markReady:1']);

        const cleared = makePinHost();
        await runRendererInitOnce(cleared.host, 1);
        assert.equal(cleared.events[0], 'deviceLost:false');
    });

    it('publishReady:false builds the stack but leaves publication to the caller', async () => {
        const { host, events } = makePinHost();
        await runRendererInitOnce(host, 1, { publishReady: false });
        assert.deepEqual(events, ['deviceLost:false', 'preloadCodec', 'device.init', 'createPipeline']);
    });

    it('a generation superseded while the HDR runtime loads never touches the device', async () => {
        let generation = 1;
        const { host, events } = makePinHost({
            getInitGeneration: () => generation,
            isRasterHdr: () => true,
            loadRasterRuntime: async () => {
                generation = 2;
                return { RasterResolve };
            },
        });
        await runRendererInitOnce(host, 1);
        assert.deepEqual(events, ['deviceLost:false']);
    });

    it('clamps both axes to the max texture dimension, measured or not', async () => {
        const measured = makePinHost({ measureDrawingBuffer: () => ({ width: 4096, height: 2048, pixelRatio: 2 }) });
        await runRendererInitOnce(measured.host, 1);
        assert.deepEqual(measured.sizes, [[512, 512]]);
        assert.deepEqual(measured.canvas, { width: 512, height: 512 });

        const unmeasured = makePinHost();
        unmeasured.canvas.width = 4096;
        await runRendererInitOnce(unmeasured.host, 1);
        assert.deepEqual(unmeasured.sizes, [[512, 150]]);
        assert.deepEqual(unmeasured.canvas, { width: 512, height: 150 });
    });

    it('never sizes the first pipeline below one pixel', async () => {
        const unlaid = makePinHost();
        unlaid.canvas.width = 0;
        unlaid.canvas.height = 0;
        await runRendererInitOnce(unlaid.host, 1);
        assert.deepEqual(unlaid.sizes, [[1, 1]]);
        assert.deepEqual(unlaid.canvas, { width: 1, height: 1 });
    });

    it('an HDR renderer draws its scene in rgba16float and resolves it to the canvas format', async () => {
        for (const hdr of [true, false]) {
            const formats: string[] = [];
            const resolves: unknown[] = [];
            class FakeResolve {
                constructor(_device: GPUDevice, format: GPUTextureFormat) { formats.push(`resolve:${format}`); }
            }
            const { host } = makePinHost({
                isRasterHdr: () => hdr,
                loadRasterRuntime: async () => ({ RasterResolve: FakeResolve as unknown as typeof RasterResolve }),
                setRasterResolve: (resolve) => { resolves.push(resolve); },
                createPipeline: (_device, _width, _height, format) => {
                    formats.push(`pipeline:${format}`);
                    return { selectionColorUniform: { update: () => {} }, getSampleCount: () => 4 };
                },
                overlays: { init: (_device, format, samples) => { formats.push(`overlays:${format}:${samples}`); } },
                referenceImages: { init: (_device, format, samples) => { formats.push(`referenceImages:${format}:${samples}`); } },
            });
            await runRendererInitOnce(host, 1);
            const scene = hdr ? 'rgba16float' : 'bgra8unorm';
            assert.deepEqual(formats, [
                `pipeline:${scene}`, ...(hdr ? ['resolve:bgra8unorm'] : []), `overlays:${scene}:4`, `referenceImages:${scene}:4`,
            ]);
            assert.equal(resolves.length, 1);
            assert.equal(resolves[0] instanceof FakeResolve, hdr);
        }
    });

    it('reports a loss from the device it is initialising as coming from the device promise', async () => {
        const reported: unknown[][] = [];
        let lose!: (info: DeviceLostInfo) => void;
        const { host } = makePinHost({ handleDeviceLost: (...args) => { reported.push(args); } });
        host.getDevice().onDeviceLost = (listener) => { lose = listener; };
        await runRendererInitOnce(host, 1);
        const info: DeviceLostInfo = { message: 'reset', reason: 'unknown' };
        lose(info);
        assert.deepEqual(reported, [[info, { fromDevicePromise: true }]]);
    });

    it('awaitRendererReady, markRendererReady, and rejectRendererReadyWaiters enforce precedence and generation fencing', async () => {
        const host: RendererReadinessHost = {
            initGeneration: 1,
            deviceLost: false,
            deviceLostGeneration: null,
            ready: false,
            destroyed: false,
            readyWaiters: [],
        };

        const p1 = awaitRendererReady(host);
        assert.equal(host.readyWaiters.length, 1);

        // Stale generation must not publish readiness or flush waiters.
        markRendererReady(host, 0);
        assert.equal(host.ready, false);
        assert.equal(host.readyWaiters.length, 1);

        // Matching generation publishes readiness and flushes waiters.
        markRendererReady(host, 1);
        assert.equal(host.ready, true);
        assert.equal(host.readyWaiters.length, 0);
        await p1;
        await awaitRendererReady(host);

        // Device loss on the current generation beats ready=true.
        host.deviceLost = true;
        host.deviceLostGeneration = 1;
        await assert.rejects(awaitRendererReady(host), (err: Error) => err.name === 'RendererDeviceLostError');

        // Destroyed rejects when not ready and not lost.
        host.deviceLost = false;
        host.ready = false;
        host.destroyed = true;
        await assert.rejects(awaitRendererReady(host), (err: Error) => err.name === 'RendererDestroyedError');

        // Parked waiters reject and clear on rejectRendererReadyWaiters.
        host.destroyed = false;
        const p2 = awaitRendererReady(host);
        rejectRendererReadyWaiters(host, new Error('aborted'));
        assert.equal(host.readyWaiters.length, 0);
        await assert.rejects(p2, /aborted/);
    });

    it('subscribeRendererDeviceLost does not replay a loss that a later init() recovered from', () => {
        const listeners = new Set<(info: DeviceLostInfo) => void>();
        const received: DeviceLostInfo[] = [];
        const listener = (info: DeviceLostInfo) => { received.push(info); };
        // init() clears the flag but keeps the last loss on record.
        subscribeRendererDeviceLost({ deviceLostListeners: listeners, deviceLost: false, deviceLostInfo: { message: 'old', reason: 'unknown' } }, listener);
        assert.deepEqual(received, []);
        assert.deepEqual([...listeners], [listener], 'it still hears about the next loss');
    });

    it('subscribeRendererDeviceLost replays latched loss, isolates throwing listeners, and unsubscribes', () => {
        const listeners = new Set<(info: DeviceLostInfo) => void>();
        const info: DeviceLostInfo = { message: 'reset', reason: 'unknown' };
        const received: DeviceLostInfo[] = [];

        const host = {
            deviceLostListeners: listeners,
            deviceLost: true,
            deviceLostInfo: info,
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
