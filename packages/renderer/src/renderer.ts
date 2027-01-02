/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
/**
 * The `Renderer` and the surface both package entries publish. The root entry
 * (`index.ts`) adds point-cloud rendering and scan deviation on top;
 * `core.ts` (`@ifc-lite/renderer/core`) publishes this module alone, so a
 * mesh-only consumer's bundle never contains the point-cloud pipelines.
 * Keep point-cloud VALUE imports out of this module and of its base classes
 * (renderer-layer-*.ts): the two collaborators
 * the Renderer constructs are reached through `point-cloud-support.ts`.
 */

export * from './renderer-exports.js';
import type { AppearancePreview } from './appearance-preview.js';
import { resizeRendererViewport } from './renderer-viewport.js';
import type { GaussianSplatApi } from './gaussian/gaussian-splat-layer.js';
import {
    prepareRendererAuthoredOwner, prepareRendererTexturedOwner, replaceRendererExternalTileLayer, teardownRendererResources,
} from './renderer-lifecycle-helpers.js';
import { configureRendererGpuTiming, readRendererGpuTiming, releaseRendererGpuTiming } from './renderer-frame-timing.js';
import type { AdapterInfoSnapshot } from './device.js';
import type { RenderPipeline } from './pipeline.js';
import type { Camera } from './camera.js';
import type { SceneContents } from './scene-contents.js';
import type { FrameDepthProbe } from './frame-depth-probe.js';
import type { MeshData } from '@ifc-lite/geometry';
import {
    activateRendererRasterPipeline, applyRendererRasterResolveOptions, createDefaultLivePipeline,
    createDefaultPickingDepthProbe, setRendererLiveRendering,
} from './renderer-live-hdr-and-picking.js';
import type { CpuGeometryVisitor } from './cpu-geometry-visit.js';
import { renderTargetBytes, type RenderTargetBytes } from './render-target-bytes.js';
import { captureRendererScreenshot } from './renderer-screenshot.js';
import { cancelRendererColorFrame, requestRendererColorFrame, type RendererColorFrame } from './renderer-color-readback.js';
import { captureRendererColorFrame, destroyRenderer, setRendererGpuInstancing } from './renderer-overlays-and-readiness.js';
import { loadRasterRuntime } from './raster-runtime.js';
import type { RasterResolve, RasterResolveOptions } from './raster-resolve.js';
export type { RasterResolveOptions, RasterToneMapping } from './raster-resolve.js';
export type { DeviationAssetStats } from './deviation/deviation-readback.js';
export type { DeviationAssetRange, DeviationAssetSummary, DeviationAsyncOptions, DeviationDistances, DeviationHistogram, DeviationHistogramRange, DeviationStatistics, DeviationStatisticsOptions, DeviationToleranceShare } from './deviation/deviation-statistics.js';
import { cancelDeferredQuantizedProbe } from './quantized-lifecycle.js';
import { rendererDestroyedError } from './device-recovery.js';
import type { DrawStreamConfig } from './draw-stream-config.js';
import type { ExternalTileLayer } from './external-tile-layer.js';
import { disposeStrictCornerPicker, visitStrictCornerCpuGeometry } from './strict-corner-pick.js';
import { RendererOverlaySurface } from './renderer-layer-overlays.js';

/**
 * Main renderer class
 */
export class Renderer extends RendererOverlaySurface {
    /** Get diagnostic info for mobile debugging */
    getDiagnostics(): {
        calls: number; skips: number; errors: number; lastError: string;
        batches: number; meshes: number; contextOk: boolean;
        gpuErrors: number; lastGpuError: string;
        camPos: string; camTgt: string; bounds: string;
    } {
        const pos = this.camera.getPosition();
        const tgt = this.camera.getTarget();
        const b = this.modelBounds;
        return {
            calls: this._renderCallCount,
            skips: this._renderSkipCount,
            errors: this.frameFailures.count,
            lastError: this.frameFailures.lastError,
            batches: this.scene.getBatchedMeshes().length,
            meshes: this.scene.getMeshes().length,
            contextOk: this.device.isInitialized(),
            gpuErrors: this.device._uncapturedErrorCount,
            lastGpuError: this.device._lastUncapturedError ?? '',
            camPos: `${pos.x.toFixed(1)},${pos.y.toFixed(1)},${pos.z.toFixed(1)}`,
            camTgt: `${tgt.x.toFixed(1)},${tgt.y.toFixed(1)},${tgt.z.toFixed(1)}`,
            bounds: b ? `${b.min.x.toFixed(0)}..${b.max.x.toFixed(0)} ${b.min.y.toFixed(0)}..${b.max.y.toFixed(0)} ${b.min.z.toFixed(0)}..${b.max.z.toFixed(0)}` : 'none',
        };
    }

    setGpuFrameTiming(enabled: boolean): void { configureRendererGpuTiming(this, enabled); }
    getGpuFrameTiming() { return readRendererGpuTiming(this); }
    setRasterResolveOptions(options: RasterResolveOptions): void {
        applyRendererRasterResolveOptions(this.rasterResolveOptions, () => this.rasterResolve, options, () => this.requestRender());
    }
    /**
     * Temporarily render IFC in HDR on an SDR viewport. Keep the scene, device,
     * camera and SDR-only overlays alive. Last request wins during shader warmup.
     */
    setLiveRendering(enabled: boolean, onExit?: () => void): Promise<boolean> {
        return setRendererLiveRendering(this.liveRenderingHost(), enabled, onExit);
    }

    private liveRenderingHost() {
        return {
            canvas: this.canvas, drawStream: this.drawStream, shadowScratch: this.shadowScratch,
            bumpLiveTicket: () => ++this.liveTicket, getLiveTicket: () => this.liveTicket,
            isRasterHdr: () => this.rasterHdr, isReady: () => this.isReady(),
            getPipeline: () => this.pipeline, setPipeline: (p: RenderPipeline) => { this.pipeline = p; },
            getParkedPipeline: () => this.parkedPipeline, setParkedPipeline: (p: RenderPipeline | null) => { this.parkedPipeline = p; },
            getRasterResolve: () => this.rasterResolve, setRasterResolve: (r: RasterResolve | null) => { this.rasterResolve = r; },
            getRasterResolveOptions: () => this.rasterResolveOptions,
            setLiveExit: (fn: (() => void) | undefined) => { this.liveExit = fn; },
            notifyLiveExit: () => this.notifyLiveExit(),
            getExternalTileLayer: () => this.externalTileLayer,
            getGaussianBounds: () => this.gaussianLayer.getBounds(),
            getPointCloudPointCount: () => this.getPointCloudPointCount(),
            hasReferenceImages: () => this.referenceImages.hasImages(),
            getDevice: () => this.device, loadRasterRuntime,
            createLivePipeline: createDefaultLivePipeline,
            activateRasterPipeline: (next: RenderPipeline) => this.activateRasterPipeline(next),
            getOverlayTheme: () => this.overlayTheme,
            getSkyPass: () => this.skyPass, clearSkyPass: () => { this.skyPass = null; },
            isShadowsWired: () => this.shadowsWired, setShadowsWired: (w: boolean) => { this.shadowsWired = w; },
            getShadowPass: () => this.shadowPass, clearShadowPass: () => { this.shadowPass = null; },
            getPostPasses: () => this.postPasses, clearPostPasses: () => { this.postPasses = null; },
            getDepthProbe: () => this.depthProbe, setDepthProbe: (p: FrameDepthProbe) => { this.depthProbe = p; },
            createDepthProbe: createDefaultPickingDepthProbe,
            requestRender: () => this.requestRender(),
        };
    }

    private activateRasterPipeline(next: RenderPipeline): void {
        activateRendererRasterPipeline(this.liveRenderingHost(), next);
    }

    /** Screen-sized render targets currently allocated, by owner (render-target-bytes.ts). */
    getRenderTargetBytes(): RenderTargetBytes { return renderTargetBytes({ main: [...(this.pipeline?.renderTargets() ?? []), ...(this.rasterResolve?.renderTargets() ?? [])], picker: this.picker?.renderTargets(),
        post: this.postPasses?.renderTargets(), shadowResolution: this.shadowPass?.getResolution() ?? null }); }

    /**
     * Vendor/architecture identity of the GPU adapter, snapshotted during
     * `init()` (issue #2624 device-loss telemetry), or null when the runtime
     * does not expose `GPUAdapter.info`. Safe to call after a device loss:
     * the snapshot is plain strings copied at init, not a live GPU object.
     */
    getAdapterInfo(): AdapterInfoSnapshot | null {
        return this.device.getAdapterInfo();
    }

    /**
     * Resize canvas
     */
    resize(width: number, height: number): void {
        resizeRendererViewport(this.canvas, this.camera, width, height);
    }

    /** Cap the drawing buffer's device-pixel ratio, trading sharpness for fill on HiDPI screens; see computeDrawingBufferSize. */
    setMaxPixelRatio(ratio: number): void { this.maxPixelRatio = ratio; this.requestRender(); }

    /** Stage one new owner; borrowed mesh buffers must remain immutable until disposal. */
    prepareAuthoredOwner(parts: readonly MeshData[]) {
        return prepareRendererAuthoredOwner(this.ownerHost(), parts);
    }
    prepareTexturedOwner(mesh: MeshData) {
        return prepareRendererTexturedOwner((parts) => this.prepareAuthoredOwner(parts), mesh);
    }
    private ownerHost() {
        return {
            deviceLost: this.deviceLost, device: this.device, pipeline: this.pipeline, scene: this.scene,
            refreshPlacementBounds: () => this.refreshPlacementBounds(),
            invalidateBVHCache: () => this.invalidateBVHCache(),
            requestRender: () => this.requestRender(),
        };
    }

    getAppearancePreview(): AppearancePreview {
        if (!this.pipeline) throw new Error('Renderer must be initialized before previewing appearance');
        return this.scene.appearancePreview(this.device.getDevice(), this.pipeline);
    }

    getCamera(): Camera {
        return this.camera;
    }

    /** Diagnostic (#10264): every CPU geometry array the scene and the raycast index reference; views only. */
    visitCpuGeometry(visit: CpuGeometryVisitor): void { this.scene.visitCpuGeometry(visit); this.raycastEngine.visitCpuGeometry(visit); visitStrictCornerCpuGeometry(this, visit); }

    /**
     * Tune the flat-batch draw stream (`draw-stream.ts`), which always draws
     * the plain opaque batches once the batch set settles: render bundles,
     * shared geometry arenas and far-field HLOD proxies (the last two off by
     * default). Set before geometry streams in: the arena needs COPY_SRC on
     * batch buffers at upload. A changed config drops the current stream,
     * which rebuilds on the next settled frame.
     */
    setDrawStreamConfig(config: Readonly<DrawStreamConfig>): void { this.drawStream.configure(config); this.scene.setDrawStreamArena(config.arena); this.requestRender(); }
    setExternalTileLayer(layer: ExternalTileLayer | null): void {
        replaceRendererExternalTileLayer({
            getCurrent: () => this.externalTileLayer, setCurrent: (next) => { this.externalTileLayer = next; },
            getParkedPipeline: () => this.parkedPipeline, scene: this.scene,
            setLiveRendering: (enabled) => this.setLiveRendering(enabled),
            requestRender: () => this.requestRender(),
        }, layer);
    }
    getExternalTileLayer(): ExternalTileLayer | null { return this.externalTileLayer; }

    /**
     * GPU-driven instancing (`gpu-instance-pool.ts`): occurrence tables, a
     * compute cull and indirect draws instead of per-template CPU culls and
     * repacks. Off by default. Set before instanced shards stream in. An optional
     * minimum occurrence count delays engagement until the load reaches it.
     */
    setGpuInstancing(enabled: boolean, minOccurrences = 0): boolean {
        return setRendererGpuInstancing({ scene: this.scene, requestRender: () => this.requestRender() }, enabled, minOccurrences);
    }

    /** MEASURED external surface, not the 4400-line `Scene`: widening `SceneContents` is a published-API decision, not a detail — see `scene-contents.ts`. */
    getScene(): SceneContents & Required<Pick<SceneContents, 'iterateMeshData'>> { return this.scene; }

    /**
     * Get render pipeline (for batching). DELIBERATELY NOT NARROWED, unlike
     * `getScene()`: the measurement found ZERO external
     * `RenderPipeline` members — all 12 call sites pass the handle straight
     * back into a `SceneContents` upload method typed for the real class.
     */
    getPipeline(): RenderPipeline | null { return this.pipeline; }

    /** Report Gaussian qualification and the current renderer lifetime; this does not enable rendering. */
    getGaussianReadiness() { return this.gaussianLayer.readiness(); }
    get gaussianSplats(): GaussianSplatApi { return this.gaussianLayer; } // internal, unqualified adapter (#8564); readiness stays blocked

    captureScreenshot(): Promise<string | null> { return captureRendererScreenshot(this.device, this.canvas); }
    /** Capture the next submitted frame's bounded color pixels, not compositor state. */
    captureColorFrame(diagnostic = false): Promise<RendererColorFrame | null> { return captureRendererColorFrame(this, { device: this.device, isDestroyed: () => this.destroyed, isDeviceLost: () => this.deviceLost, requestRender: () => this.requestRender() }, diagnostic, requestRendererColorFrame); }

    /**
     * Destroy the renderer and release all GPU resources.
     *
     * Cleans up scene buffers, render pipeline textures, picking resources,
     * post-processing buffers, section-plane renderers, and snap caches.
     * After calling this method the renderer is no longer usable.
     * Safe to call multiple times (idempotent).
     *
     * An `init()` still in flight is invalidated too. It is parked on
     * `await device.init(...)`, and without the generation bump below it resumes
     * after this returns, allocates a complete replacement GPU stack that nothing
     * references, and re-publishes `ready` — resolving `whenReady()` waiters
     * against a renderer the host has already torn down (#2465). The bump is what
     * `initOnce()` re-checks after its await, and what makes `markReady()` refuse
     * the stale completion.
     *
     * This is why the teardown itself lives in `teardown()`: `initOnce()` runs it
     * on the PREVIOUS init's objects as part of its own re-init, and routing that
     * through here would have every init invalidate its own generation, leaving
     * `whenReady()` pending forever.
     *
     * Anyone parked in `whenReady()` is FAILED rather than left pending. Nothing
     * after this call can make the wait true — the invalidation above is exactly
     * what stops the in-flight init from publishing readiness, and a host that
     * remounts builds a new `Renderer` rather than re-initialising this one — so
     * leaving the promise unsettled suspends the caller's async frame for the
     * lifetime of the page. `apps/viewer`'s point-cloud drop is one of those
     * frames: it captured this instance before the teardown, and would stop
     * mid-load with the spinner still up and no error to report. See
     * `whenReady()` for the rejection contract.
     */
    destroy(): void {
        destroyRenderer({
            bumpInitGeneration: () => { this.initGeneration++; }, setDestroyed: (d) => { this.destroyed = d; },
            cancelColorFrame: () => cancelRendererColorFrame(this), disconnectCanvasCssSize: () => this.canvasCssSize.disconnect(),
            teardown: () => this.teardown(), rejectReadyWaiters: () => this.rejectReadyWaiters(rendererDestroyedError()),
        });
    }

    /**
     * Release every GPU object this renderer owns, WITHOUT invalidating an
     * in-flight init. Callers: the public `destroy()` (which invalidates first)
     * and `initOnce()`, tearing down the previous init before building its own.
     */
    /* @internal */ protected teardown(clearScene: boolean = true): void {
        this.ready = false; cancelRendererColorFrame(this);
        disposeStrictCornerPicker(this);
        if (clearScene) { this.scene.clear(); this._loggedSectionBounds = false; }
        teardownRendererResources({
            clearScene, isDestroyed: () => this.destroyed, scene: this.scene,
            selectionHighlight: this._selectionHighlight,
            bumpLiveTicket: () => { this.liveTicket++; },
            getParkedPipeline: () => this.parkedPipeline, clearParkedPipeline: () => { this.parkedPipeline = null; },
            getPipeline: () => this.pipeline, clearPipeline: () => { this.pipeline = null; },
            gpuTessellation: this.gpuTessellation,
            getPicker: () => this.picker, clearPicker: () => { this.picker = null; this.pickerReady = false; },
            pickingManager: this.pickingManager,
            getDepthProbe: () => this.depthProbe, clearDepthProbe: () => { this.depthProbe = null; },
            getPostPasses: () => this.postPasses, clearPostPasses: () => { this.postPasses = null; },
            getRasterResolve: () => this.rasterResolve, clearRasterResolve: () => { this.rasterResolve = null; },
            hoverMeshes: this.hoverMeshes, hoverBatches: this.hoverBatches, entityLayers: this.entityLayers,
            getSkyPass: () => this.skyPass, clearSkyPass: () => { this.skyPass = null; },
            getShadowPass: () => this.shadowPass, clearShadowPass: () => { this.shadowPass = null; },
            drawStream: this.drawStream,
            getExternalTileLayer: () => this.externalTileLayer, clearExternalTileLayer: () => { this.externalTileLayer = null; },
            overlays: this.overlays, referenceImages: this.referenceImages,
            getPointCloudNextHandleId: () => this.pointCloudNextHandleId,
            setPointCloudNextHandleId: (next) => { this.pointCloudNextHandleId = next; },
            bumpPointCloudStreamEpoch: () => { this.pointCloudStreamEpoch++; this.pointCloudStreamEpochs.clear(); },
            getPointCloudRenderer: () => this.pointCloudRenderer, clearPointCloudRenderer: () => { this.pointCloudRenderer = null; },
            pickSources: this.pickSources, getDeviationComputer: () => this.deviationComputer,
            gaussianLayer: this.gaussianLayer, raycastEngine: this.raycastEngine, device: this.device,
            releaseGpuTiming: () => releaseRendererGpuTiming(this),
            notifyLiveExit: () => this.notifyLiveExit(),
            cancelQuantizedProbe: () => cancelDeferredQuantizedProbe(this.recoveryHost()),
        });
    }

    /**
     * Get the canvas element
     */
    getCanvas(): HTMLCanvasElement {
        return this.canvas;
    }
}
