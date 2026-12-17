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
import { rendererDestroyedError, rendererDeviceLostError } from './device-recovery.js';

export interface ReadyWaiter {
    resolve: () => void;
    reject: (error: Error) => void;
}

export interface DeviceLostInfo {
    message: string;
    reason: string;
}

export interface RendererInitScheduleHost {
    readonly bumpInitGeneration: () => number;
    readonly setReady: (ready: boolean) => void;
    readonly setQuantizedBatches: (enabled: boolean) => void;
    readonly setDestroyed: (destroyed: boolean) => void;
    readonly observeCanvasCssSize: () => void;
    readonly getInitChain: () => Promise<void>;
    readonly setInitChain: (chain: Promise<void>) => void;
    readonly initOnce: (generation: number) => Promise<void>;
}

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

export interface RendererReadinessHost {
    readonly getInitGeneration: () => number;
    readonly isDeviceLost: () => boolean;
    readonly getDeviceLostGeneration: () => number | null;
    readonly isReady: () => boolean;
    readonly setReady: (ready: boolean) => void;
    readonly isDestroyed: () => boolean;
    readonly getReadyWaiters: () => ReadyWaiter[];
    readonly setReadyWaiters: (waiters: ReadyWaiter[]) => void;
}

export interface RendererDeviceLostSubscriptionHost {
    readonly deviceLostListeners: Set<(info: DeviceLostInfo) => void>;
    readonly isDeviceLost: () => boolean;
    readonly getDeviceLostInfo: () => DeviceLostInfo | null;
}

/**
 * Serialise `Renderer.init()` calls while revoking readiness synchronously
 * before queueing `initOnce(generation)` onto `initChain`.
 */
export function scheduleRendererInit(host: RendererInitScheduleHost): Promise<void> {
    const generation = host.bumpInitGeneration();
    host.setReady(false);
    host.setQuantizedBatches(false); // #7655: admission belongs to the retired GPU lifetime.
    host.setDestroyed(false);
    host.observeCanvasCssSize();
    const run = host.getInitChain().then(() => host.initOnce(generation), () => host.initOnce(generation));
    host.setInitChain(run.then(() => undefined, () => undefined));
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
    if (host.getPipeline() !== null) {
        host.teardown();
    }
    if (options.clearDeviceLost !== false) host.setDeviceLost(false);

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

    if (generation !== host.getInitGeneration()) {
        host.getDevice().destroy();
        return;
    }

    const device = host.getDevice();
    const maxDim = device.getMaxTextureDimension();
    const measured = host.measureDrawingBuffer(host.canvas, maxDim, host.getMaxPixelRatio());
    host.setPixelRatio(measured?.pixelRatio ?? 1);
    const width = Math.max(1, Math.min(measured?.width ?? host.canvas.width, maxDim));
    const height = Math.max(1, Math.min(measured?.height ?? host.canvas.height, maxDim));

    if (!host.canvas.width || !host.canvas.height || host.canvas.width !== width || host.canvas.height !== height) {
        host.canvas.width = width;
        host.canvas.height = height;
    }

    const canvasFormat = device.getFormat();
    const sceneFormat: GPUTextureFormat = resolveModule ? 'rgba16float' : canvasFormat;
    const pipeline = host.createPipeline(device, width, height, sceneFormat);
    host.setPipeline(pipeline);
    host.setRasterResolve(resolveModule ? new resolveModule.RasterResolve(device.getDevice(), canvasFormat, host.getRasterResolveOptions()) : null);
    pipeline.selectionColorUniform.update(host.getOverlayTheme().selection);
    host.resetPicker();
    host.getDepthProbe()?.destroy();
    host.setDepthProbe(host.createDepthProbe(device.getDevice(), pipeline));
    host.overlays.init(device.getDevice(), sceneFormat, pipeline.getSampleCount());
    host.referenceImages.init(device.getDevice(), sceneFormat, pipeline.getSampleCount());
    host.getDeviationComputer()?.init(device.getDevice());
    host.camera.setAspect(width / height);
    host.pickingManager.setPickerFactory(() => host.ensurePicker());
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

/** Promise that resolves once `init()` publishes readiness, or rejects on loss/destroy. */
export function awaitRendererReady(host: RendererReadinessHost): Promise<void> {
    if (host.isDeviceLost() && host.getDeviceLostGeneration() === host.getInitGeneration()) {
        return Promise.reject(rendererDeviceLostError());
    }
    if (host.isReady()) return Promise.resolve();
    if (host.isDestroyed()) return Promise.reject(rendererDestroyedError());
    return new Promise<void>((resolve, reject) => {
        host.getReadyWaiters().push({ resolve, reject });
    });
}

/** Publish readiness for `generation` and flush parked waiters. */
export function markRendererReady(host: Pick<RendererReadinessHost, 'getInitGeneration' | 'setReady' | 'getReadyWaiters' | 'setReadyWaiters'>, generation: number): void {
    if (generation !== host.getInitGeneration()) return;
    host.setReady(true);
    const waiters = host.getReadyWaiters();
    host.setReadyWaiters([]);
    for (const w of waiters) w.resolve();
}

/** Reject and clear all parked `whenReady()` waiters. */
export function rejectRendererReadyWaiters(host: Pick<RendererReadinessHost, 'getReadyWaiters' | 'setReadyWaiters'>, error: Error): void {
    const waiters = host.getReadyWaiters();
    host.setReadyWaiters([]);
    for (const w of waiters) w.reject(error);
}

/** Subscribe to `onDeviceLost`, replaying an already-latched loss safely. */
export function subscribeRendererDeviceLost(
    host: RendererDeviceLostSubscriptionHost,
    listener: (info: DeviceLostInfo) => void,
): () => void {
    host.deviceLostListeners.add(listener);
    const info = host.getDeviceLostInfo();
    if (host.isDeviceLost() && info !== null) {
        try {
            listener(info);
        } catch (e) {
            console.error('[Renderer] onDeviceLost listener threw:', e);
        }
    }
    return () => host.deviceLostListeners.delete(listener);
}
