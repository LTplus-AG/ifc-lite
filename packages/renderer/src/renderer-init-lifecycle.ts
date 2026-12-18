/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure lifecycle helpers for `Renderer`'s serialised `init()` / `initOnce()`
 * flow, `whenReady()` waiter queue, and `onDeviceLost()` replay subscription.
 *
 * Keeps point-cloud VALUE imports out of `@ifc-lite/renderer/core`: point-cloud
 * and deviation types are imported as types only.
 */

import type { WebGPUDevice } from './device.js';
import { RenderPipeline } from './pipeline.js';
import { FrameDepthProbe } from './frame-depth-probe.js';
import type { Picker } from './picker.js';
import type { PointPickProvider } from './picking-manager.js';
import type { OverlayTheme } from './overlay-theme.js';
import type { RasterResolve, RasterResolveOptions } from './raster-resolve.js';
import type { PointCloudRenderer } from './pointcloud/point-cloud-renderer.js';
import { rendererDestroyedError, rendererDeviceLostError, type RendererRecoveryHost } from './device-recovery.js';

export interface ReadyWaiter {
    resolve: () => void;
    reject: (error: Error) => void;
}

export interface DeviceLostInfo {
    message: string;
    reason: string;
}

/**
 * What the readiness, scheduling and loss-subscription helpers read and write.
 * Extends the one live-accessor host `Renderer` already builds for device
 * recovery, so every lifecycle path shares the same state.
 */
export interface RendererLifecycleHost extends RendererRecoveryHost {
    readyWaiters: ReadyWaiter[];
    readonly deviceLostListeners: Set<(info: DeviceLostInfo) => void>;
    observeCanvasCssSize(): void;
}

export type RendererInitScheduleHost =
    Pick<RendererLifecycleHost, 'initGeneration' | 'ready' | 'destroyed' | 'initChain' | 'initOnce' | 'observeCanvasCssSize'>
    & { readonly scene: Pick<RendererRecoveryHost['scene'], 'setQuantizedBatches'> };

export type RendererReadinessHost =
    Pick<RendererLifecycleHost, 'initGeneration' | 'deviceLost' | 'deviceLostGeneration' | 'ready' | 'destroyed' | 'readyWaiters'>;

export type RendererDeviceLostSubscriptionHost = Pick<RendererLifecycleHost, 'deviceLostListeners' | 'deviceLost' | 'deviceLostInfo'>;

export interface InitDeviceLike<TCanvas, TGpuDevice> {
    onDeviceLost(cb: (info: DeviceLostInfo) => void): void;
    init(canvas: TCanvas): Promise<unknown>;
    destroy(): void;
    getMaxTextureDimension(): number;
    getFormat(): GPUTextureFormat;
    getDevice(): TGpuDevice;
}

export interface InitPipelineLike {
    readonly selectionColorUniform: { update(color: readonly [number, number, number, number]): void };
    getSampleCount(): number;
}

export interface RendererInitOnceHost<
    TCanvas extends { width: number; height: number } = HTMLCanvasElement,
    TGpuDevice = GPUDevice,
    TDevice extends InitDeviceLike<TCanvas, TGpuDevice> = InitDeviceLike<TCanvas, TGpuDevice>,
    TPipeline extends InitPipelineLike = RenderPipeline,
    TDepthProbe extends { destroy(): void } = FrameDepthProbe,
> {
    readonly canvas: TCanvas;
    readonly setInitStartedGeneration: (generation: number) => void;
    readonly getInitGeneration: () => number;
    readonly getPipeline: () => TPipeline | null;
    readonly setPipeline: (pipeline: TPipeline | null) => void;
    readonly getParkedPipeline: () => TPipeline | null;
    readonly teardown: () => void;
    readonly setDeviceLost: (lost: boolean) => void;
    readonly getDevice: () => TDevice;
    readonly handleDeviceLost: (info: DeviceLostInfo, opts: { fromDevicePromise: boolean }) => void;
    readonly isRasterHdr: () => boolean;
    readonly loadRasterRuntime: () => Promise<{ RasterResolve: new (device: TGpuDevice, format: GPUTextureFormat, options: RasterResolveOptions) => RasterResolve }>;
    readonly preloadGpuCodecRuntime: () => Promise<unknown>;
    readonly getMaxPixelRatio: () => number;
    readonly measureDrawingBuffer: (canvas: TCanvas, maxDim: number, maxPixelRatio: number) => { width: number; height: number; pixelRatio: number } | null;
    readonly setPixelRatio: (ratio: number) => void;
    readonly getRasterResolveOptions: () => RasterResolveOptions;
    readonly setRasterResolve: (resolve: RasterResolve | null) => void;
    readonly getOverlayTheme: () => OverlayTheme;
    readonly resetPicker: () => void;
    readonly getDepthProbe: () => TDepthProbe | null;
    readonly setDepthProbe: (probe: TDepthProbe) => void;
    readonly createPipeline: (device: TDevice, width: number, height: number, sceneFormat: GPUTextureFormat) => TPipeline;
    readonly createDepthProbe: (device: TGpuDevice, pipeline: TPipeline) => TDepthProbe;
    readonly overlays: { init(device: TGpuDevice, format: GPUTextureFormat, sampleCount: number): void };
    readonly referenceImages: { init(device: TGpuDevice, format: GPUTextureFormat, sampleCount: number): void };
    readonly getDeviationComputer: () => { init(device: TGpuDevice): void } | null;
    readonly camera: { setAspect(aspect: number): void };
    readonly pickingManager: {
        setPickerFactory(factory: () => Picker | null): void;
        setPointPickProvider(provider: PointPickProvider | null): void;
    };
    readonly ensurePicker: () => Picker | null;
    readonly getPointCloudRenderer: () => PointCloudRenderer | null;
    readonly raycastEngine: {
        setPointCloudProvider(provider: () => ReturnType<PointCloudRenderer['getRayQuerySources']>): void;
    };
    readonly markReady: (generation: number) => void;
}

/**
 * Serialise `Renderer.init()` calls while revoking readiness synchronously
 * before queueing `initOnce(generation)` onto `initChain`.
 */
export function scheduleRendererInit(host: RendererInitScheduleHost): Promise<void> {
    // Revoke readiness SYNCHRONOUSLY, before the body is queued. Everything
    // below runs in a later microtask (or, for a queued call, only after the
    // one ahead of it settles), so leaving `ready` set would let
    // `renderer.init(); await renderer.whenReady();` resolve immediately
    // against the GPU objects this init is about to destroy — the very
    // hazard the re-arm inside `initOnce()` exists to prevent. On a first
    // init there is nothing to invalidate and this is a no-op.
    const generation = ++host.initGeneration;
    host.ready = false;
    host.scene.setQuantizedBatches(false); // #7655: admission belongs to the retired GPU lifetime.
    // Re-arm `whenReady()`: this instance is being brought back up, so a
    // wait requested from here on is "not ready yet" again, not "destroyed".
    host.destroyed = false;
    host.observeCanvasCssSize();
    // A previous init that REJECTED must not block the next one, so the
    // stored link swallows the outcome. The caller still receives `run`, so
    // rejections continue to surface exactly as before.
    const run = host.initChain.then(() => host.initOnce(generation), () => host.initOnce(generation));
    host.initChain = run.then(() => undefined, () => undefined);
    return run;
}

/**
 * Execute one WebGPU initialisation attempt for `generation`, guarding against
 * superseded generations (#2465) and delayed device-loss callbacks from prior
 * device wrappers.
 */
export async function runRendererInitOnce<
    TCanvas extends { width: number; height: number } = HTMLCanvasElement,
    TGpuDevice = GPUDevice,
    TDevice extends InitDeviceLike<TCanvas, TGpuDevice> = InitDeviceLike<TCanvas, TGpuDevice>,
    TPipeline extends InitPipelineLike = RenderPipeline,
    TDepthProbe extends { destroy(): void } = FrameDepthProbe,
>(
    host: RendererInitOnceHost<TCanvas, TGpuDevice, TDevice, TPipeline, TDepthProbe>,
    generation: number,
    options: { clearDeviceLost?: boolean; publishReady?: boolean } = {},
): Promise<void> {
    host.setInitStartedGeneration(generation);
    // `pipeline` marks "a previous init() completed": it is
    // assigned unconditionally there and nulled by destroy().
    if (host.getPipeline() !== null) {
        // Release the previous GPU lifetime and revoke readiness without
        // invalidating this init's generation (as public destroy would).
        host.teardown();
    }
    // Clear the lost flag so a re-init (destroy()+init() on the same instance)
    // resumes rendering instead of staying a permanent no-op from an earlier loss.
    // This also releases `whenReady()`'s rejection for the one case the
    // generation stamp cannot: a loss that latched between `init()` bumping
    // the generation and this body running is stamped with the generation
    // that is clearing it. `deviceLostGeneration` deliberately keeps its
    // stale value — it is only ever read alongside this flag.
    if (options.clearDeviceLost !== false) host.setDeviceLost(false);

    // Subscribe before init so a loss during the first frames is not missed.
    const initializingDevice = host.getDevice();
    initializingDevice.onDeviceLost((info) => {
        // Ignore a delayed loss from a wrapper recovery already replaced.
        if (host.getDevice() !== initializingDevice) return;
        host.handleDeviceLost(info, { fromDevicePromise: true });
    });

    const resolveModule = host.isRasterHdr() ? await host.loadRasterRuntime() : null;
    if (resolveModule && generation !== host.getInitGeneration()) return;
    const codecPreload = host.preloadGpuCodecRuntime();
    await initializingDevice.init(host.canvas);
    await codecPreload;

    // A `destroy()` (or a newer `init()`) landed while we were parked on the
    // device. Everything below allocates a full GPU stack — two pipelines,
    // the picker, the point-cloud and deviation pipelines, the overlay
    // glyph atlas — and this aborted
    // path runs no second teardown, so all of it would be orphaned outright
    // (#2465). `markReady()`'s generation check is not enough on its own: it
    // withholds the readiness PUBLICATION, not the allocation. Release the
    // device we just brought up and stop here; a queued init will bring up
    // its own.
    if (generation !== host.getInitGeneration()) {
        host.getDevice().destroy();
        return;
    }

    const device = host.getDevice();
    // Size the buffer to the element's device pixels, the same sizing every
    // frame applies (#5383); an unlaid-out canvas keeps its attributes. Both
    // are clamped to the GPU's max 2D texture dimension so the initial
    // pipeline allocations can't overflow on tall/wide layouts.
    const maxDim = device.getMaxTextureDimension();
    const measured = host.measureDrawingBuffer(host.canvas, maxDim, host.getMaxPixelRatio());
    host.setPixelRatio(measured?.pixelRatio ?? 1);
    const width = Math.max(1, Math.min(measured?.width ?? host.canvas.width, maxDim));
    const height = Math.max(1, Math.min(measured?.height ?? host.canvas.height, maxDim));

    // Set pixel dimensions if not already set, or if we clamped them down
    if (!host.canvas.width || !host.canvas.height || host.canvas.width !== width || host.canvas.height !== height) {
        host.canvas.width = width;
        host.canvas.height = height;
    }

    const canvasFormat = device.getFormat();
    const sceneFormat: GPUTextureFormat = resolveModule ? 'rgba16float' : canvasFormat;
    const pipeline = host.createPipeline(device, width, height, sceneFormat);
    host.setPipeline(pipeline);
    host.setRasterResolve(resolveModule ? new resolveModule.RasterResolve(device.getDevice(), canvasFormat, host.getRasterResolveOptions()) : null);
    // Re-apply any theme set before this (re)creation, or set by a prior
    // init() before a device-loss re-init, so it isn't lost (#5484).
    pipeline.selectionColorUniform.update(host.getOverlayTheme().selection);
    host.resetPicker();
    host.getDepthProbe()?.destroy();
    host.setDepthProbe(host.createDepthProbe(device.getDevice(), pipeline));
    host.overlays.init(device.getDevice(), sceneFormat, pipeline.getSampleCount());
    host.referenceImages.init(device.getDevice(), sceneFormat, pipeline.getSampleCount());
    host.getDeviationComputer()?.init(device.getDevice());
    host.camera.setAspect(width / height);
    host.pickingManager.setPickerFactory(() => host.ensurePicker());
    // Provide a snapshot of pickable point nodes per pick. The
    // sizing must mirror the live splat shader so click hit-testing
    // matches what the user actually sees on screen.
    host.pickingManager.setPointPickProvider((filter) => {
        const pcr = host.getPointCloudRenderer();
        if (host.getParkedPipeline() || !pcr || !pcr.hasAssets()) return null;
        const opts = pcr.getOptions();
        const sizeMode: 0 | 1 | 2 = opts.sizeMode === 'fixed-px' ? 0 : opts.sizeMode === 'adaptive-world' ? 1 : 2;
        return {
            nodes: pcr.getPickNodes(filter),
            sizing: {
                sizeMode,
                worldRadius: opts.worldRadius,
                pointSizePx: opts.pointSize,
                clickTolerancePx: 2,
            },
        };
    });
    // Let the CPU raycast engine (measure tool / snap) query each
    // point-cloud asset's spatial index (#1860) — a separate concern
    // from the GPU click-pick provider above, since raycastScene* is
    // synchronous CPU code while pick() is an async GPU readback.
    host.raycastEngine.setPointCloudProvider(() => host.getParkedPipeline() ? [] : host.getPointCloudRenderer()?.getRayQuerySources() ?? []);

    if (options.publishReady !== false) host.markReady(generation);
}

/** Default pipeline + depth-probe factories used by `Renderer`. */
export const createDefaultRenderPipeline = (
    device: WebGPUDevice,
    width: number,
    height: number,
    sceneFormat: GPUTextureFormat,
): RenderPipeline => new RenderPipeline(device, width, height, sceneFormat);

export const createDefaultDepthProbe = (device: GPUDevice, pipeline: RenderPipeline): FrameDepthProbe =>
    FrameDepthProbe.forPipeline(device, pipeline);

/** Backs `Renderer.whenReady()`, which documents the settlement contract. */
export function awaitRendererReady(host: RendererReadinessHost): Promise<void> {
    // Checked before `ready`, which an init that completed after the loss
    // latched may well have published (`init()` subscribes to the device's
    // loss signal before awaiting it, so a loss DURING init leaves both
    // flags set). Readiness is about the device, and the device is gone.
    if (host.deviceLost && host.deviceLostGeneration === host.initGeneration) {
        return Promise.reject(rendererDeviceLostError());
    }
    if (host.ready) return Promise.resolve();
    if (host.destroyed) return Promise.reject(rendererDestroyedError());
    return new Promise<void>((resolve, reject) => { host.readyWaiters.push({ resolve, reject }); });
}

/** Publish readiness for `generation` and flush parked waiters. */
export function markRendererReady(host: Pick<RendererReadinessHost, 'initGeneration' | 'ready' | 'readyWaiters'>, generation: number): void {
    // A newer init() is already queued: it will tear all of this down before
    // building its own, so publishing readiness here would hand callers a
    // device with a demolition order on it.
    if (generation !== host.initGeneration) return;
    host.ready = true;
    const waiters = host.readyWaiters;
    host.readyWaiters = [];
    for (const w of waiters) w.resolve();
}

/**
 * Fail every parked `whenReady()` waiter with `error`. Called by `destroy()`
 * and by `handleDeviceLost()` — the two events after which nothing this
 * instance does on its own can make the wait true. NOT by `teardown()`,
 * whose waiters belong to the re-init running it and must survive to be
 * flushed by it.
 */
export function rejectRendererReadyWaiters(host: Pick<RendererReadinessHost, 'readyWaiters'>, error: Error): void {
    const waiters = host.readyWaiters;
    host.readyWaiters = [];
    for (const w of waiters) w.reject(error);
}

/** Backs `Renderer.onDeviceLost()`, which documents the subscription contract. */
export function subscribeRendererDeviceLost(
    host: RendererDeviceLostSubscriptionHost,
    listener: (info: DeviceLostInfo) => void,
): () => void {
    host.deviceLostListeners.add(listener);
    // Replay a loss that already happened. `init()` subscribes to the
    // device's own loss signal BEFORE awaiting `device.init()`, so a loss
    // during initialisation latches while `deviceLostListeners` is still
    // empty — and the viewer's subscriber cannot register any earlier,
    // because it needs init() to have resolved. Without this replay that
    // loss reaches nobody: the renderer correctly goes quiet and the user
    // sees a viewer that simply stopped, with no toast and no capture.
    if (host.deviceLost && host.deviceLostInfo !== null) {
        try {
            listener(host.deviceLostInfo);
        } catch (e) {
            console.error('[Renderer] onDeviceLost listener threw:', e);
        }
    }
    return () => host.deviceLostListeners.delete(listener);
}
