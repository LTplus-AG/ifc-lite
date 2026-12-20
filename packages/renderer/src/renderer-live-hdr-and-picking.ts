/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The two `Renderer` paths that run beside the frame loop: temporary HDR live
 * rendering on an SDR viewport (warm up, swap and restore the raster pipeline)
 * and GPU picking (point, rectangle, surface probe, active clip).
 *
 * `Renderer` passes its state in through host objects, so tests can drive both
 * paths without a GPU.
 */

import type { WebGPUDevice } from './device.js';
import { RenderPipeline } from './pipeline.js';
import { FrameDepthProbe } from './frame-depth-probe.js';
import type { Camera } from './camera.js';
import type { OverlayTheme } from './overlay-theme.js';
import type { RasterResolve, RasterResolveOptions } from './raster-resolve.js';
import type { ExternalTileLayer } from './external-tile-layer.js';
import type { ClipBox, ExtraClipPlane, PickClipState, PickOptions, PickResult } from './types.js';

export interface LiveDeviceLike<TGpuDevice = GPUDevice> {
    getDevice(): TGpuDevice;
    getFormat(): GPUTextureFormat;
}

export interface LivePipelineLike {
    resize(width: number, height: number): void;
    destroy(): void;
    ensureQuantizedPipelines(): Promise<boolean>;
    readonly selectionColorUniform: { update(color: readonly [number, number, number, number]): void };
    updateShadowUniform(data: Float32Array): void;
    setShadowDepthView(view: GPUTextureView | null): void;
}

export interface LiveRasterResolveLike {
    setOptions(options: RasterResolveOptions): void;
    destroy(): void;
}

export interface RendererLiveRenderingHost<
    TGpuDevice = GPUDevice,
    TDevice extends LiveDeviceLike<TGpuDevice> = LiveDeviceLike<TGpuDevice>,
    TPipeline extends LivePipelineLike = RenderPipeline,
    TResolve extends LiveRasterResolveLike = RasterResolve,
    TDepthProbe extends { destroy(): void } = FrameDepthProbe,
> {
    readonly canvas: { readonly width: number; readonly height: number };
    readonly bumpLiveTicket: () => number;
    readonly getLiveTicket: () => number;
    readonly isRasterHdr: () => boolean;
    readonly isReady: () => boolean;
    readonly getPipeline: () => TPipeline | null;
    readonly setPipeline: (pipeline: TPipeline) => void;
    readonly getParkedPipeline: () => TPipeline | null;
    readonly setParkedPipeline: (pipeline: TPipeline | null) => void;
    readonly getRasterResolve: () => TResolve | null;
    readonly setRasterResolve: (resolve: TResolve | null) => void;
    readonly getRasterResolveOptions: () => RasterResolveOptions;
    readonly setLiveExit: (onExit: (() => void) | undefined) => void;
    readonly notifyLiveExit: () => void;
    readonly getExternalTileLayer: () => unknown | null;
    readonly getGaussianBounds: () => unknown | null;
    readonly getPointCloudPointCount: () => number;
    readonly hasReferenceImages: () => boolean;
    readonly getDevice: () => TDevice;
    readonly loadRasterRuntime: () => Promise<{ RasterResolve: new (device: TGpuDevice, format: GPUTextureFormat, options: RasterResolveOptions) => TResolve }>;
    readonly createLivePipeline: (device: TDevice) => TPipeline;
    readonly activateRasterPipeline: (next: TPipeline) => void;
    readonly getOverlayTheme: () => OverlayTheme;
    readonly drawStream: { destroy(): void };
    readonly getSkyPass: () => { destroy(): void } | null;
    readonly clearSkyPass: () => void;
    readonly isShadowsWired: () => boolean;
    readonly setShadowsWired: (wired: boolean) => void;
    readonly shadowScratch: Float32Array;
    readonly getShadowPass: () => { destroy(): void } | null;
    readonly clearShadowPass: () => void;
    readonly getPostPasses: () => { destroy(): void } | null;
    readonly clearPostPasses: () => void;
    readonly getDepthProbe: () => TDepthProbe | null;
    readonly setDepthProbe: (probe: TDepthProbe) => void;
    readonly createDepthProbe: (device: TGpuDevice, pipeline: TPipeline) => TDepthProbe;
    readonly requestRender: () => void;
}

export interface RendererPickingHost<
    TCanvas = HTMLCanvasElement,
    TGpuDevice = GPUDevice,
    TCamera = Camera,
    TLayer = ExternalTileLayer,
    TPrePass = unknown,
> {
    readonly pickPathAlive: () => boolean;
    readonly activePickClip: () => PickClipState;
    readonly getExternalTileLayer: () => TLayer | null;
    readonly device: { getDevice(): TGpuDevice };
    readonly canvas: TCanvas;
    readonly camera: TCamera;
    readonly pickingManager: {
        pick(x: number, y: number, options?: PickOptions, clip?: PickClipState): Promise<PickResult | null>;
        pickRect(x0: number, y0: number, x1: number, y1: number, options?: PickOptions, clip?: PickClipState, prePass?: TPrePass): Promise<Set<number>>;
    };
    readonly pickWithExternalTileLayer: (
        layer: TLayer,
        device: TGpuDevice,
        canvas: TCanvas,
        camera: TCamera,
        x: number,
        y: number,
        clip: PickClipState,
        options: PickOptions | undefined,
        fallback: () => Promise<PickResult | null>,
        isCurrentLayer: () => boolean,
    ) => Promise<PickResult | null>;
    readonly pickRectWithExternalTileLayer: (
        layer: TLayer,
        device: TGpuDevice,
        canvas: TCanvas,
        camera: TCamera,
        x0: number,
        y0: number,
        x1: number,
        y1: number,
        clip: PickClipState,
        options: PickOptions | undefined,
        runBase: (prePass?: TPrePass) => Promise<Set<number>>,
        isCurrentLayer: () => boolean,
    ) => Promise<Set<number>>;
    readonly getDepthProbe: () => { probe(x: number, y: number, cssSize: { width: number; height: number }): Promise<{ x: number; y: number; z: number } | null> } | null;
    readonly readCanvasCssSize: () => { width: number; height: number };
}

/** Update raster-resolve options and request a redraw when an active resolve pass exists. */
export function applyRendererRasterResolveOptions(
    targetOptions: RasterResolveOptions,
    getRasterResolve: () => Pick<LiveRasterResolveLike, 'setOptions'> | null,
    options: RasterResolveOptions,
    requestRender: () => void,
): void {
    for (const key of ['temporalAA', 'reflections'] as const) {
        if (options[key] !== undefined) targetOptions[key] = options[key];
    }
    if (options.toneMapping !== undefined) targetOptions.toneMapping = options.toneMapping;
    if (options.exposureEv !== undefined) targetOptions.exposureEv = options.exposureEv;
    getRasterResolve()?.setOptions(options);
    if (getRasterResolve()) requestRender();
}

/** Toggle temporary HDR live rendering on an SDR viewport while keeping scene and SDR overlays alive. */
export async function setRendererLiveRendering<
    TGpuDevice = GPUDevice,
    TDevice extends LiveDeviceLike<TGpuDevice> = LiveDeviceLike<TGpuDevice>,
    TPipeline extends LivePipelineLike = RenderPipeline,
    TResolve extends LiveRasterResolveLike = RasterResolve,
    TDepthProbe extends { destroy(): void } = FrameDepthProbe,
>(
    host: RendererLiveRenderingHost<TGpuDevice, TDevice, TPipeline, TResolve, TDepthProbe>,
    enabled: boolean,
    onExit?: () => void,
): Promise<boolean> {
    const ticket = host.bumpLiveTicket();
    if (host.isRasterHdr() || !host.isReady() || !host.getPipeline()) return false;
    if (!enabled) {
        const parked = host.getParkedPipeline();
        if (parked) {
            const live = host.getPipeline();
            host.activateRasterPipeline(parked);
            host.setParkedPipeline(null);
            live?.destroy();
            host.getRasterResolve()?.destroy();
            host.setRasterResolve(null);
            host.notifyLiveExit();
        }
        return true;
    }
    if (host.getParkedPipeline()) {
        if (onExit) host.setLiveExit(onExit);
        return true;
    }
    const original = host.getPipeline();
    if (!original) return false;
    const valid = () => ticket === host.getLiveTicket()
        && host.isReady()
        && original === host.getPipeline()
        && !host.getExternalTileLayer()
        && !host.getGaussianBounds()
        && host.getPointCloudPointCount() === 0
        && !host.hasReferenceImages();
    if (!valid()) return false;
    const { RasterResolve } = await host.loadRasterRuntime();
    if (!valid()) return false;
    const live = host.createLivePipeline(host.getDevice());
    try {
        // A quantized batch may be uploaded while either pipeline is parked.
        if (!await live.ensureQuantizedPipelines() || !valid()) return false;
        if (!await original.ensureQuantizedPipelines() || !valid()) return false;
        const device = host.getDevice();
        const resolve = new RasterResolve(device.getDevice(), device.getFormat(), host.getRasterResolveOptions());
        host.setParkedPipeline(original);
        host.setRasterResolve(resolve);
        host.activateRasterPipeline(live);
        original.resize(1, 1);
        host.setLiveExit(onExit);
        return true;
    } finally {
        if (host.getPipeline() !== live) live.destroy();
    }
}

/** Swap the active raster pipeline, resetting dependent passes and depth probe. */
export function activateRendererRasterPipeline<
    TGpuDevice = GPUDevice,
    TDevice extends LiveDeviceLike<TGpuDevice> = LiveDeviceLike<TGpuDevice>,
    TPipeline extends LivePipelineLike = RenderPipeline,
    TResolve extends LiveRasterResolveLike = RasterResolve,
    TDepthProbe extends { destroy(): void } = FrameDepthProbe,
>(
    host: Pick<
        RendererLiveRenderingHost<TGpuDevice, TDevice, TPipeline, TResolve, TDepthProbe>,
        | 'canvas'
        | 'getOverlayTheme'
        | 'drawStream'
        | 'getSkyPass'
        | 'clearSkyPass'
        | 'isShadowsWired'
        | 'setShadowsWired'
        | 'getPipeline'
        | 'setPipeline'
        | 'shadowScratch'
        | 'getShadowPass'
        | 'clearShadowPass'
        | 'getPostPasses'
        | 'clearPostPasses'
        | 'getDepthProbe'
        | 'setDepthProbe'
        | 'createDepthProbe'
        | 'getDevice'
        | 'requestRender'
    >,
    next: TPipeline,
): void {
    next.resize(host.canvas.width || 1, host.canvas.height || 1);
    next.selectionColorUniform.update(host.getOverlayTheme().selection);
    host.drawStream.destroy();
    host.getSkyPass()?.destroy();
    host.clearSkyPass();
    if (host.isShadowsWired()) {
        const prevPipeline = host.getPipeline();
        if (prevPipeline) {
            host.shadowScratch[17] = 0;
            prevPipeline.updateShadowUniform(host.shadowScratch);
            prevPipeline.setShadowDepthView(null);
            host.setShadowsWired(false);
        }
    }
    host.getShadowPass()?.destroy();
    host.clearShadowPass();
    host.getPostPasses()?.destroy();
    host.clearPostPasses();
    host.getDepthProbe()?.destroy();
    host.setDepthProbe(host.createDepthProbe(host.getDevice().getDevice(), next));
    host.setPipeline(next);
    host.requestRender();
}

/** Default live pipeline + depth-probe factories used by `Renderer`. */
export const createDefaultLivePipeline = (device: WebGPUDevice): RenderPipeline =>
    new RenderPipeline(device, 1, 1, 'rgba16float');

export const createDefaultPickingDepthProbe = (device: GPUDevice, pipeline: RenderPipeline): FrameDepthProbe =>
    FrameDepthProbe.forPipeline(device, pipeline);

/** GPU pick at CSS pixel coordinates, degrading to null when the device is gone (#1901). */
export async function pickRendererAt<TCanvas, TGpuDevice, TCamera, TLayer, TPrePass>(
    host: RendererPickingHost<TCanvas, TGpuDevice, TCamera, TLayer, TPrePass>,
    x: number,
    y: number,
    options?: PickOptions,
): Promise<PickResult | null> {
    if (!host.pickPathAlive()) return null;
    const layer = host.getExternalTileLayer();
    if (layer) {
        return host.pickWithExternalTileLayer(
            layer,
            host.device.getDevice(),
            host.canvas,
            host.camera,
            x,
            y,
            host.activePickClip(),
            options,
            () => host.pickingManager.pick(x, y, options, host.activePickClip()),
            () => host.getExternalTileLayer() === layer,
        );
    }
    return host.pickingManager.pick(x, y, options, host.activePickClip());
}

/** Probe nearest opaque depth-buffer surface under a CSS-px point (#8769). */
export async function probeRendererSurface<TCanvas, TGpuDevice, TCamera, TLayer, TPrePass>(
    host: Pick<RendererPickingHost<TCanvas, TGpuDevice, TCamera, TLayer, TPrePass>, 'pickPathAlive' | 'getDepthProbe' | 'readCanvasCssSize'>,
    x: number,
    y: number,
): Promise<{ x: number; y: number; z: number } | null> {
    if (!host.pickPathAlive()) return null;
    const probe = host.getDepthProbe();
    return probe ? probe.probe(x, y, host.readCanvasCssSize()) : null;
}

/** GPU rectangle pick, degrading to an empty set when the device is gone (#1901). */
export async function pickRendererRect<TCanvas, TGpuDevice, TCamera, TLayer, TPrePass>(
    host: RendererPickingHost<TCanvas, TGpuDevice, TCamera, TLayer, TPrePass>,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    options?: PickOptions,
): Promise<Set<number>> {
    if (!host.pickPathAlive()) return new Set();
    const layer = host.getExternalTileLayer();
    if (layer) {
        return host.pickRectWithExternalTileLayer(
            layer,
            host.device.getDevice(),
            host.canvas,
            host.camera,
            x0,
            y0,
            x1,
            y1,
            host.activePickClip(),
            options,
            (prePass) => host.pickingManager.pickRect(x0, y0, x1, y1, options, host.activePickClip(), prePass),
            () => host.getExternalTileLayer() === layer,
        );
    }
    return host.pickingManager.pickRect(x0, y0, x1, y1, options, host.activePickClip());
}

/** Whether any clipping state from the last rendered frame is active. */
export function hasRendererActiveClipping(
    sectionPlane: PickClipState['sectionPlane'] | null,
    extraPlanes: readonly ExtraClipPlane[] | null,
    clipBox: ClipBox | null,
): boolean {
    return sectionPlane !== null || extraPlanes !== null || clipBox !== null;
}
