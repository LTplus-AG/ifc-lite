/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { LineVertices } from './section-2d-line-buffer.js';
/**
 * The `Renderer` and the surface both package entries publish. The root entry
 * (`index.ts`) adds point-cloud rendering and scan deviation on top;
 * `core.ts` (`@ifc-lite/renderer/core`) publishes this module alone, so a
 * mesh-only consumer's bundle never contains the point-cloud pipelines.
 * Keep point-cloud VALUE imports out of this module: the two collaborators
 * the Renderer constructs are reached through `point-cloud-support.ts`.
 */

export * from './renderer-exports.js';
import { deferOpaqueVisibilityFrame } from './opaque-visibility-pass.js';
import type { AppearancePreview } from './appearance-preview.js';
import { resizeRendererViewport, syncDrawingBuffer } from './renderer-viewport.js';
import { flushMeshUniforms } from './mesh-uniform-arena.js';
import type { OverlayTheme } from './overlay-theme.js';
import type { GaussianSplatApi } from './gaussian/gaussian-splat-layer.js';
import {
    applyRendererOverlayTheme,
    prepareRendererAuthoredOwner,
    prepareRendererTexturedOwner,
    replaceRendererExternalTileLayer,
    teardownRendererResources,
} from './renderer-lifecycle-helpers.js';
import { configureRendererGpuTiming, readRendererGpuTiming, releaseRendererGpuTiming, submitRendererGpuTiming } from './renderer-frame-timing.js';
import type { AdapterInfoSnapshot } from './device.js';
import type { RenderPipeline } from './pipeline.js';
import type { Camera } from './camera.js';
import type { SceneContents } from './scene-contents.js';
import type { FrameDepthProbe } from './frame-depth-probe.js';
import { rteFrustum, sourceFrustumFromRte } from './rte-frustum.js';
import { addClipJitter } from './relative-to-eye.js';
import type { MeshData } from '@ifc-lite/geometry';
import type { RenderOptions, PickOptions, PickResult, PickClipState, BatchedMesh } from './types.js';
import { normalizeFrameClearColor, prepareRendererFramePasses, type PreparedRendererFramePassesInput } from './renderer-frame-setup.js';
import { prepareRendererFrameVisibility } from './renderer-frame-visibility.js';
import { resolveSectionPlaneFrames, type SectionFrameInput, type SectionPlaneFrame } from './section-plane-frames.js';
import type { CutPolygon2D, DrawingLine2D, LineOverlayChannel, LineOverlayOptions } from './section-2d-overlay.js';
import type { SymbolicFillInput, SymbolicTextInput } from './symbolic-overlay-pipelines.js';
import {
    activateRendererRasterPipeline, applyRendererRasterResolveOptions, createDefaultLivePipeline,
    createDefaultPickingDepthProbe, hasRendererActiveClipping, pickRendererAt, pickRendererRect,
    probeRendererSurface, setRendererLiveRendering,
} from './renderer-live-hdr-and-picking.js';
import type { Intersection } from './raycaster.js';
import type { SnapTarget, SnapOptions, EdgeLockInput, MagneticSnapResult } from './snap-detector.js';
import type { CpuGeometryVisitor } from './cpu-geometry-visit.js';
import { renderTargetBytes, type RenderTargetBytes } from './render-target-bytes.js';
import type { FrameStats } from './render-stats.js';
import { emptyFrameDrawCounters, encodeGeometryPasses } from './renderer-geometry-pass.js';
import { drawMainPassOverlays, endMainPass, openMainPass } from './renderer-main-pass.js';
import { encodeFramePost, recordCaptureDiagnostics, resolveFrameOutline } from './renderer-frame-post.js';
import { shadowOccluderBatches } from './shadow-occluder-batches.js';
import { captureRendererScreenshot } from './renderer-screenshot.js';
import {
    beginRendererColorFrameCapture, cancelRendererColorFrame, discardRendererColorFrameReadback,
    encodeRendererColorFrameCapture, requestRendererColorFrame, retryRendererColorFrame, settleRendererColorFrameCapture,
    type RendererColorFrame, type RendererColorFrameCapture,
} from './renderer-color-readback.js';
import {
    captureRendererColorFrame, clearRendererSection2DExtraOverlays, clearRendererSection2DOverlay, destroyRenderer,
    getRendererSectionPlaneFrames, hasRendererSection2DOverlay, setRendererClashContactLines,
    setRendererClashIntersectionSolid, setRendererClashOverlapBox, setRendererGpuInstancing, setRendererLineOverlay,
    uploadRendererAnnotationFills3D, uploadRendererAnnotationTexts3D, uploadRendererSection2DOverlay,
} from './renderer-overlays-and-readiness.js';
import { loadRasterRuntime } from './raster-runtime.js';
import type { RasterResolve, RasterResolveOptions } from './raster-resolve.js';
export type { RasterResolveOptions, RasterToneMapping } from './raster-resolve.js';
export type { DeviationAssetStats } from './deviation/deviation-readback.js';
export type { DeviationAssetRange, DeviationAssetSummary, DeviationAsyncOptions, DeviationDistances, DeviationHistogram, DeviationHistogramRange, DeviationStatistics, DeviationStatisticsOptions, DeviationToleranceShare } from './deviation/deviation-statistics.js';
import { cancelDeferredQuantizedProbe, flushDeferredQuantizedProbe } from './quantized-lifecycle.js';
import { rendererDestroyedError } from './device-recovery.js';
import type { DrawStreamConfig } from './draw-stream-config.js';
import type { ExternalTileLayer } from './external-tile-layer.js';
import { RendererContent } from './renderer-layer-content.js';

/**
 * Main renderer class
 */
export class Renderer extends RendererContent {
    /** The batched occluders the sun shadow pass casts (shadow-occluder-batches.ts). */
    /* @internal */ protected shadowOccluderBatches(options: RenderOptions, device: GPUDevice): BatchedMesh[] {
        const visibility = (batch: BatchedMesh) => this._batchVisibility.classify(batch, this._visibilityVersion, options.hiddenIds, options.isolatedIds);
        return shadowOccluderBatches(this.scene, device, this.pipeline, visibility, this._gpuVisibility);
    }

    /**
     * Pop the frame's validation error scope, recording any captured validation
     * error into the device diagnostics (getDiagnostics().gpuErrors). The pop
     * itself REJECTS when the GPU device is lost while the scope is pending —
     * often the only evidence of the loss — so the rejection is logged
     * (throttled) and the context invalidated, never swallowed silently. Used
     * by every render() exit path that pushed a scope, so push/pop stay
     * balanced even on skipped or throwing frames.
     */
    private drainErrorScope(device: GPUDevice): void {
        device.popErrorScope().then((error) => {
            if (error) {
                const msg = error.message || String(error);
                console.error('[WebGPU] Validation error in render pass:', msg);
                this.device._lastUncapturedError = `VALIDATION: ${msg}`;
                this.device._uncapturedErrorCount++;
            }
        }).catch((error: unknown) => {
            // popErrorScope() rejects (e.g. "Instance dropped in popErrorScope")
            // when the GPU device is lost while the scope is still pending. This
            // escapes the surrounding synchronous try/catch and would otherwise
            // surface as an unhandled rejection. Treat it like any other device
            // loss: invalidate the context so it reconfigures next frame.
            this.device.invalidateContext();
            if (this.frameFailures.shouldWarn()) {
                console.warn('[WebGPU] popErrorScope rejected (device likely lost):', error);
            }
        });
    }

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
    /**
     * Statistics of the last COMPLETED render() call (draw calls issued,
     * batches drawn / frustum-culled / contribution-culled), or null before
     * the first frame. Pair with `getScene().getResidentGpuBytes()` for the
     * load-complete telemetry snapshot (issue #1682 observability).
     */
    getFrameStats(): FrameStats | null { return this._lastFrameStats; }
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

    /** Draw a frame through the shared submission path, preserving the void API. */
    render(options: RenderOptions = {}): void { this.renderWithResult(options); }

    /**
     * Draw one frame; true only when it submits without a contained synchronous failure (#6709).
     *
     * Never throws, so callers never need to guard this call to keep their
     * animation loop alive.
     *
     * What a throw MEANS depends on its type (`isDeviceLossThrow`), and since
     * issue #2417 that holds for the WHOLE frame — both this catch and the
     * encode region's own, which share `containFrameThrow`:
     *  - a `DOMException` is the device reporting its own death synchronously
     *    (Safari 26.5, issue #2229). It latches the same `deviceLost` state the
     *    async `device.lost` promise would: later frames become quiet skips and
     *    `onDeviceLost` listeners fire exactly once.
     *  - anything else (a `RangeError` from a buffer the host cannot allocate,
     *    say) costs only this frame: the swap-chain config is invalidated so
     *    the next frame reconfigures, a frame is re-requested within a bounded
     *    budget, the failure is counted in `getDiagnostics()`, and rendering
     *    carries on. Once enough such frames have degraded without recovering,
     *    `onPersistentRenderDegradation` fires once.
     *
     * Frame setup and encoding through `submit` share `containFrameThrow`
     * (#2417); the encode catch also balances the validation error scope.
     * Submission is synchronous, distinct from GPU completion/validation.
     */
    renderWithResult(options: RenderOptions = {}): boolean {
        this._renderCallCount++;
        // A lost device leaves every pipeline/buffer dead; rendering would only
        // emit a stream of validation errors. Stay quiet until re-init.
        if (this.deviceLost) {
            this._renderSkipCount++; cancelRendererColorFrame(this);
            return false;
        }
        try {
            this.frameContainedThrow = false;
            const submitted = this.renderFrame(options);
            // Only a frame that actually got through resets the run. A frame
            // the ENCODE catch contained returns here normally (that catch is
            // inside renderFrame), so "did not throw" is not the same question
            // as "did not fail" — see `frameContainedThrow`.
            if (!this.frameContainedThrow) this.frameFailures.completed();
            retryRendererColorFrame(this, () => this.requestRender());
            if (submitted && ((this.getFrameStats()?.drawCalls ?? 0) > 0 || this.scene.hasQueuedMeshes())) flushDeferredQuantizedProbe(this.recoveryHost());
            return submitted;
        } catch (error) {
            // Safari (26.5) reports device loss SYNCHRONOUSLY: a call against a
            // dead device throws `InvalidStateError` instead of — or long
            // before — resolving `device.lost` (issue #2229). Without this
            // catch the throw escapes render(), the caller's rAF loop never
            // re-arms, and the viewer freezes for good with nothing on screen
            // and nothing subscribed to onDeviceLost ever told.
            //
            // Deliberately NOT rethrown either way: the frame is already lost,
            // and the established contract is "degrade" (see `pickPathAlive()`
            // and the rAF loop's own upload/residency guards), not "take the
            // host down with us".
            this._renderSkipCount++;
            this.containFrameThrow(error, 'frame'); cancelRendererColorFrame(this);
            return false;
        }
    }

    /**
     * The frame body. Throws on a synchronously-dead GPU device;
     * `renderWithResult()` owns containment for both public render methods.
     */
    private renderFrame(options: RenderOptions): boolean {
        const frameStart = performance.now(); let textureWaitMs = 0; // FrameStats.cpuMs
        if (!this.device.isInitialized() || !this.pipeline) {
            this._renderSkipCount++;
            return false;
        }

        const drawingBuffer = syncDrawingBuffer(this._frameEncodeHost, options);
        if (!drawingBuffer) { this._renderSkipCount++; return false; }
        const { width, height } = drawingBuffer;

        const device = this.device.getDevice();
        const [jx, jy] = this.rasterResolve?.jitter() ?? [0, 0], clipX = 2 * jx / width, clipY = 2 * jy / height; // TAA jitter: pixels → clip
        const cameraViewProj = this.camera.getViewProjMatrix().m, viewProj = jx || jy ? addClipJitter(new Float32Array(cameraViewProj), clipX, clipY) : cameraViewProj;
        const cameraFrame = this.camera.getRelativeToEyeFrame(), relativeToEyeFrame = jx || jy ? cameraFrame.withRasterJitter(clipX, clipY) : cameraFrame;
        const depthSnapshot = this.depthProbe ? relativeToEyeFrame.snapshot() : null; // #8769: this frame's camera, for probeSurface
        // Culling must share the translation-free RTE frame used by every GPU
        // pass. `sourceFrustum` is the f64 plane equivalent for the immutable
        // source-space BVH; render-time boxes stay eye-relative below.
        const rteCullFrustum = rteFrustum(relativeToEyeFrame);
        const rteCullCamera = relativeToEyeFrame.getCameraWorld();
        const sourceCullFrustum = sourceFrustumFromRte(rteCullFrustum, rteCullCamera);
        // Frame stats (issue #1682): geometry draw calls + per-frame cull
        // outcomes, snapshotted into _lastFrameStats before queue.submit.
        const counters = emptyFrameDrawCounters();
        // Residency ages are measured in RENDERED frames (idle never ages out).
        this.scene.beginResidencyFrame();
        // Capture renders restore evicted batches SYNCHRONOUSLY so isolation
        // snapshots are complete in this very frame (see RenderOptions doc).
        if (options.restoreEvictedForCapture && this.pipeline) {
            this.scene.restoreAllEvicted(device, this.pipeline);
        }
        const frameVisibility = prepareRendererFrameVisibility(this._frameVisibilityHost, options, device, sourceCullFrustum);
        const {
            interacting, hasIsolatedFilter, hasVisibilityFiltering, selectedExpressIds, colorOverrideGen,
            partialEpochChanged, selectedMeshes, alphaForMesh, alphaForBatch, colorOverrides, xray,
        } = frameVisibility;

        // Push a validation error scope to capture the EXACT error (for mobile debugging)
        // Only do this for the first few renders to avoid performance overhead.
        // Tracked with a flag (not just captureGpuError) so EVERY exit path below
        // pops it exactly once — an unpopped scope silently swallows all later
        // validation errors and blinds getDiagnostics().gpuErrors.
        const captureGpuError = this._renderCallCount <= 5; const textureWaitStart = performance.now();
        let errorScopePushed = false;
        if (captureGpuError) {
            device.pushErrorScope('validation');
            errorScopePushed = true;
        }

        // Get current texture safely - may return null if context needs reconfiguration
        const currentTexture = this.device.getCurrentTexture(); textureWaitMs = performance.now() - textureWaitStart;
        if (!currentTexture) {
            // Balance the pushed scope before bailing so it doesn't leak into
            // the next frame; drainErrorScope logs a rejection (device loss)
            // instead of swallowing the evidence.
            if (errorScopePushed) {
                errorScopePushed = false;
                this.drainErrorScope(device);
            }
            return false; // Skip this frame, context will be reconfigured next frame
        }
        let colorCapture: RendererColorFrameCapture | null = null;
        let colorReadback: ReturnType<typeof encodeRendererColorFrameCapture> | null = null;
        try {
            const clearColor = normalizeFrameClearColor(options);
            colorCapture = beginRendererColorFrameCapture(this, currentTexture, this.canvas.width, this.canvas.height, this.device.getFormat());
            const frameInput: PreparedRendererFramePassesInput = {
                options, device, currentTexture, colorCapture, viewProj, relativeToEyeFrame,
                rteCullFrustum, rteCullCamera, visibility: frameVisibility,
            };
            const framePasses = prepareRendererFramePasses(this._framePassesHost, frameInput);
            const {
                deferPost, needsObjectIdPass, opaqueMeshes, transparentMeshes, sectionPlaneData, extraClipPlanes,
                outsideEyeEnvelope, encoder, frameTemplates, directTemplates, instancePool, shadowsThisFrame,
            } = framePasses;

            const opened = openMainPass(this._frameEncodeHost, frameInput, framePasses, clearColor, counters);
            const { main } = opened;

            const { selectedMeshesForMask, stream: frameStream } = encodeGeometryPasses({
                device, pipeline: this.pipeline, scene: this.scene, camera: this.camera, canvasHeight: this.canvas.height, pixelRatio: this.pixelRatio,
                options, main, counters, drawStream: this.drawStream, fullDetail: this.fullDetail, batchVisibility: this._batchVisibility,
                tpl: this.uniformScratch, tplFlags: this.uniformScratchU32, overrideU32: this.uniformOverrideU32,
                frustum: rteCullFrustum, rteCullCamera, viewProj, relativeToEyeFrame, sectionPlaneData, extraClipPlanes,
                shadowsThisFrame, needsObjectIdPass, deferPost, interacting, xray, alphaForMesh, alphaForBatch, colorOverrides, colorOverrideGen,
                hasVisibilityFiltering: hasVisibilityFiltering === true, hasIsolatedFilter, partialEpochChanged, partialBatchEpoch: this._partialBatchEpoch,
                visibilityVersion: this._visibilityVersion, gpuVisibility: this._gpuVisibility, selectedExpressIds, selectedMeshes,
                frameTemplates, directTemplates, instancePool, opaqueMeshes, transparentMeshes, outsideEyeEnvelope,
                requestRender: () => this.requestRender(),
            });

            const drewPoints = drawMainPassOverlays(this._frameEncodeHost, frameInput, framePasses, main);
            endMainPass(this._frameEncodeHost, frameInput, framePasses, opened, counters);

            const selectionOutline = resolveFrameOutline(this._frameEncodeHost, frameInput, framePasses, selectedMeshesForMask);
            encodeFramePost(this._frameEncodeHost, frameInput, framePasses, opened, selectionOutline, drewPoints, counters);

            recordCaptureDiagnostics(this._frameEncodeHost, frameInput, framePasses, opened);
            colorReadback = colorCapture && encodeRendererColorFrameCapture(device, encoder, colorCapture);
            flushMeshUniforms(device); // every batch uniform staged this frame, one write per arena page
            submitRendererGpuTiming(this, device, encoder); if (this.rasterResolve?.submitted()) this.requestRender();
            if (depthSnapshot) this.depthProbe?.frameSubmitted(depthSnapshot, this.canvasCssSize.read());
            if (main.glass) this.gaussianLayer.submitted();
            if (colorReadback && colorCapture) {
                settleRendererColorFrameCapture(this, colorCapture, colorReadback);
                colorCapture = null; colorReadback = null;
            }
            this._lastFrameStats = { ...counters, timestamp: performance.now(), cpuMs: performance.now() - frameStart - textureWaitMs, stream: frameStream };

            // GPU residency budget (issue #1682 phase 3a): evict least-recently
            // drawn bucket batches after submit — destruction of just-submitted
            // buffers is deferred past in-flight work by WebGPU.
            this.scene.enforceGpuBudget();

            // Pop validation error scope and capture the exact error
            if (errorScopePushed) {
                errorScopePushed = false;
                this.drainErrorScope(device);
            }
            return true;
        } catch (error) {
            releaseRendererGpuTiming(this);
            discardRendererColorFrameReadback(colorReadback);
            // Balance the validation scope if we threw before popping it above —
            // an unpopped scope would capture every later frame's errors silently.
            // drainErrorScope logs a pop rejection (device loss) rather than
            // swallowing it.
            if (errorScopePushed) {
                errorScopePushed = false;
                this.drainErrorScope(device);
            }
            // Same policy as the outer catch since issue #2417 — a `DOMException`
            // from here is a device that died mid-frame, after
            // `getCurrentTexture()` had already succeeded, and it must latch
            // rather than degrade forever in silence.
            //
            // Safe to discriminate here because the encode region has no
            // healthy-device `DOMException` source (swept for #2417): its
            // `queue.writeBuffer` calls all use the 3-argument form over whole
            // typed-array views — plus one 5-argument call in
            // `point-cloud-uniforms.ts` whose offset and size are compile-time
            // constants matching its scratch array — so the spec's
            // `OperationError` preconditions are unreachable (the partial-batch
            // upload's `createStaticGpuBuffer` also pads its whole-view payload
            // to the 4-byte multiple the spec demands, #5429); the one
            // `copyExternalImageToTexture` copies the glyph atlas's own
            // never-externally-drawn canvas at its full fixed size, so neither
            // `SecurityError` nor a zero-size `OperationError` can arise; and
            // every other WebGPU call in the region (`createView`,
            // `createCommandEncoder`, `beginRenderPass`, the pass setters and
            // draws, `finish`, `submit`, `createBindGroup`) reports failure as
            // an asynchronous `GPUValidationError` through the error scope, not
            // as a throw. The region's real healthy-device failure is
            // `getOrCreatePartialBatch`'s CPU-side geometry merge running out of
            // host memory, and that throws a `RangeError` — which is exactly why
            // the discriminator keys on the TYPE and not on "a frame threw".
            cancelRendererColorFrame(this);
            if (deferOpaqueVisibilityFrame(error, () => this.requestRender())) return false;
            this.containFrameThrow(error, 'encode'); return false;
        }
    }

    /**
     * Pick object at screen coordinates
     *
     * Note: x, y are CSS pixel coordinates relative to the canvas element.
     * These are scaled internally to match the actual canvas pixel dimensions.
     *
     * Resolves null once the device is gone — see `pickPathAlive()`.
     */
    pick(x: number, y: number, options?: PickOptions): Promise<PickResult | null> {
        return pickRendererAt(this._pickingHost, x, y, options);
    }

    /** The nearest opaque surface the last frame drew under a CSS-px point, or null; renders nothing (#8769, `FrameDepthProbe.probe`). */
    probeSurface(x: number, y: number): Promise<{ x: number; y: number; z: number } | null> {
        return probeRendererSurface(this._pickingHost, x, y);
    }

    /**
     * Whether the GPU pick path can still run — the same liveness contract
     * `render()` and `getGPUDevice()` apply, which the pick path used to skip.
     *
     * A pick is a full GPU round trip (render pass, `copyTextureToBuffer`,
     * `mapAsync` readback). Once the device is destroyed or lost, that readback
     * never completes: Chromium rejects the pending map with an AbortError
     * ("A valid external Instance reference no longer exists"). Nothing on the
     * pick path is in a position to handle it — the DOM click/contextmenu
     * handlers that reach here are `async` listeners whose promise nobody
     * awaits — so it escapes as an unhandled rejection, once per click, for as
     * long as the user keeps clicking a frozen viewport (#1901).
     *
     * Callers therefore degrade to "no hit" instead of throwing, matching how
     * `render()` degrades to "skip the frame". This is not a swallow: the GPU
     * call is never issued, so no error is being hidden. Consumers that want to
     * react to the loss subscribe to `onDeviceLost()`.
     */
    /* @internal */ protected pickPathAlive(): boolean {
        return !this.deviceLost && this.device.isInitialized();
    }

    /**
     * Section plane + clip box from the last render(), so the picker discards the
     * same fragments and clipped-away geometry can't be selected.
     */
    /* @internal */ protected activePickClip(): PickClipState {
        return { sectionExcludedIds: this._sectionExcludedIds, sectionPlane: this._activePickSection, extraPlanes: this._activePickExtraPlanes, clipBox: this._activePickClipBox };
    }

    /**
     * GPU-based rectangle pick. Drag-select returns the set of
     * `expressId`s touched by any pixel inside `[x0,y0]..[x1,y1]`
     * (CSS pixels, canvas-relative). Both meshes and point clouds
     * participate.
     *
     * See `PickingManager.pickRect` for the visibility-filter +
     * limitation notes.
     *
     * Resolves an empty set once the device is gone — see `pickPathAlive()`.
     */
    pickRect(
        x0: number,
        y0: number,
        x1: number,
        y1: number,
        options?: PickOptions,
    ): Promise<Set<number>> {
        return pickRendererRect(this._pickingHost, x0, y0, x1, y1, options);
    }

    /** Bumped when the clip that picks mirror from the last rendered frame changes (#8886). */
    getPickClipRevision(): number { return this._pickClipRevision.revision; }
    /** Bumped when what a pick can hit changes: an edit or its undo, a move, a stream (#8998), points (#9029), source curves (#9030). */
    getPickGeometryRevision(): number { return this.scene.getPickGeometryRevision() + this.pickSources.revision(); }
    /** Whether the last rendered frame clipped surfaces (section, terrain or box). */
    hasActiveClipping(): boolean {
        return hasRendererActiveClipping(this._activePickSection, this._activePickExtraPlanes, this._activePickClipBox);
    }

    /** Exact visible-surface raycast in CSS canvas coordinates. */
    raycastScene(
        x: number,
        y: number,
        options?: PickOptions & { snapOptions?: Partial<SnapOptions> }
    ): { intersection: Intersection; snap?: SnapTarget } | null {
        return this.raycastEngine.raycastScene(x, y, options, this.activePickClip());
    }

    /**
     * Released CPU geometry read back from local storage for the next raycast
     * and snap (#10264). `raycastScene` / `raycastSceneMagnetic` test these
     * pieces beside the resident ones, under the same visibility and section
     * clip. Pass `null` to clear. Place them in the current model frame first
     * (`getScene().placeAppearanceSource`); the caller keeps them alive.
     *
     * With `at`, the pieces answer only the ray through that canvas point under
     * the current view (`readbackRaycastCovers`): a neighbourhood is not the
     * whole scene, so another ray could pass an unfed front surface.
     */
    setReadbackRaycastMeshes(meshes: readonly MeshData[] | null, at?: { x: number; y: number }): void { this.raycastEngine.setReadbackMeshes(meshes, at); }

    /** Whether the readback pieces were prepared for the ray at (x, y) under the current view. */
    readbackRaycastCovers(x: number, y: number): boolean { return this.raycastEngine.readbackCovers(x, y); }
    /** The view readback coverage is stamped with: capture it before the pick, install only while it is unchanged. */
    readbackRaycastViewKey(): string { return this.raycastEngine.readbackViewKey(); }
    /** The snap markers (#11504) of the latest magnetic pick whose `screenCornerSnap` set `markers`: `get()` them, `subscribe` to changes. */
    get cornerMarkers() { return this.raycastEngine.cornerMarkers; }

    /**
     * Raycast with magnetic edge snapping: the "stick and slide along edges" experience.
     *
     * Note: x, y are CSS pixel coordinates relative to the canvas element.
     * These are scaled internally to match the actual canvas pixel dimensions.
     */
    raycastSceneMagnetic(
        x: number,
        y: number,
        currentEdgeLock: EdgeLockInput,
        options?: PickOptions & { snapOptions?: Partial<SnapOptions> }
    ): MagneticSnapResult & { intersection: Intersection | null } {
        return this.raycastEngine.raycastSceneMagnetic(x, y, currentEdgeLock, options, this.activePickClip());
    }

    /** Opt in the currently selected authored curves for exact magnetic picking. */
    setSourceSnapCurves(curves: readonly import('./source-curve-snap.js').SourceSnapCurve[]): void {
        this.raycastEngine.setSourceSnapCurves(curves); this.pickSources.noteCurves(curves);
    }

    /** Invalidate BVH cache (call when geometry changes). */
    invalidateBVHCache(): void { this.raycastEngine.invalidateBVHCache(); }

    /** True when the flat index is warm; ray-hit instance geometry may still materialize per ray. */
    isRaycastCacheWarm(): boolean { return this.raycastEngine.isCacheWarm(); }

    /**
     * Clear all caches (call when geometry changes)
     */
    clearCaches(): void {
        this.raycastEngine.clearCaches();
    }

    // ─── Dirty-flag render scheduling ────────────────────────────────────
    // The animation loop is THE render path.  Everything else (mouse, touch,
    // keyboard, streaming, visibility changes, theme changes) calls
    // requestRender() to set the dirty flag.  The loop drains scene queues,
    // resolves render options via refs, and issues a single render() call.

    /**
     * Request a render on the next animation frame.
     * Safe to call many times per frame — only one render will happen.
     */
    requestRender(): void {
        this._renderRequested = true;
    }

    /**
     * Check whether a render has been requested without clearing the flag.
     * Used by the animation loop to test the dirty flag before committing
     * to render (e.g. when throttling may skip the frame).
     */
    peekRenderRequest(): boolean {
        return this._renderRequested;
    }

    /**
     * Consume the render request flag.  Returns true (and resets the flag)
     * if a render was requested since the last call.  Used by the animation
     * loop to decide whether to render.
     */
    consumeRenderRequest(): boolean {
        if (!this._renderRequested) return false;
        this._renderRequested = false;
        return true;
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
    visitCpuGeometry(visit: CpuGeometryVisitor): void { this.scene.visitCpuGeometry(visit); this.raycastEngine.visitCpuGeometry(visit); }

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
     * Upload 2D section drawing data for 3D overlay rendering.
     *
     * Cardinal-axis call site: pass `axis` + `position` percentage and the
     * upload computes the plane offset along the cardinal axis using the
     * model bounds (or `sectionRange` override). 2D points are then lifted
     * to 3D via the cardinal-axis swap.
     *
     * Custom-plane call site (issue #243): pass `customPlane = { origin,
     * tangent, bitangent }`. The 2D points are lifted via the explicit
     * basis, exactly inverting the projection `SectionCutter` applied when
     * generating the polygons. Without this the cap silhouette lands off
     * the actual cutting plane (the bug PR #581 hid by suppressing the
     * cap entirely for non-cardinal planes).
     */
    uploadSection2DOverlay(
        polygons: CutPolygon2D[],
        lines: DrawingLine2D[],
        axis: 'down' | 'front' | 'side',
        position: number,  // 0-100 percentage
        sectionRange?: { min?: number; max?: number },  // Same storey-based range as section plane
        flipped: boolean = false,
        customPlane?: {
            origin:    [number, number, number];
            tangent:   [number, number, number];
            bitangent: [number, number, number];
        },
        planeId?: string,
    ): void {
        uploadRendererSection2DOverlay(this.overlays, polygons, lines, axis, position, sectionRange, flipped, customPlane, planeId);
    }

    /**
     * Clear the 2D section overlay: the primary plane's cap, or with `planeId`
     * the cap of that cutting plane beyond the first (#7545).
     */
    clearSection2DOverlay(planeId?: string): void { clearRendererSection2DOverlay(this.overlays, planeId); }

    /** Every section plane's world frame (#7545), for the UI's tags and handle: the last frame's bounds and rotation, and `planes` (the caller's newest) when given. */
    getSectionPlaneFrames(planes?: Pick<SectionFrameInput, 'primary' | 'extras'>): SectionPlaneFrame[] { return getRendererSectionPlaneFrames(this._sectionFrameInput, planes, resolveSectionPlaneFrames); }

    /** Clear the caps of every cutting plane beyond the first whose id is not in `keep` (#7545). */
    clearSection2DExtraOverlays(keep: readonly string[] = []): void { clearRendererSection2DExtraOverlays(this.overlays, keep); }

    /**
     * Set the one colour vocabulary every overlay draws in (#5484): the selection
     * highlight, the section-plane preview (one accent for every axis), every
     * overlay line channel (section-cut outline, IfcAnnotation, alignment,
     * IfcGrid, DXF / LandXML) and the clash pair / overlap tints. Call this on
     * theme change and once after `init()`; the underlying GPU uniforms are
     * written only here, never per frame. Supersedes `setOverlayLineColor`
     * (deleted — the app never called it with a themed colour). See
     * `OverlayTheme` for which fields want linear-light RGBA and which want
     * sRGB-direct RGBA. The matching label colour is per-text via
     * `SymbolicTextInput.color` on `uploadAnnotationTexts3D`.
     */
    setOverlayTheme(theme: OverlayTheme): void {
        const previous = this.overlayTheme;
        this.overlayTheme = theme;
        applyRendererOverlayTheme({
            previous, theme, getPipeline: () => this.pipeline, overlays: this.overlays, scene: this.scene,
            getGPUDevice: () => this.getGPUDevice(), requestRender: () => this.requestRender(),
        });
    }

    /**
     * Set one standalone 3D line overlay, or clear it by passing `null`.
     *
     * `vertices` is a flat world-space line-list — `[x1,y1,z1, x2,y2,z2, …]`,
     * one segment per six floats. The vertices are already lifted to world
     * space, so these overlays draw whether or not a section plane is active.
     * A trailing partial segment is dropped rather than rejecting the array.
     * An empty array clears too, but `null` skips building the pipelines.
     *
     * Every channel is an independent buffer with its own visibility, so
     * setting one leaves the other three untouched. All four share the colour
     * set by `Renderer.setOverlayTheme`'s `overlayLine` field; label colour is per-text via
     * `SymbolicTextInput.color` on `uploadAnnotationTexts3D`.
     *
     * The channels differ in exactly one way — whether they grow the scene
     * bounds. `annotation` (#653) and `alignment` DO: a file holding only them
     * has no IfcProduct meshes to frame, so Home / fit-to-view would have
     * nothing to aim at and the near/far range would clip the lines away.
     * `grid` (IfcGridAxis, #967) and `dxf` (the DXF reference layer, #2043) do
     * NOT: they are reference layers that routinely extend past the model
     * envelope, so growing the bounds would reframe the camera whenever one
     * was ticked on. The rule is "does this content DEFINE the model's
     * extent", NOT "is it behind a visibility toggle" — annotations sit behind
     * `ifcAnnotationsVisible` too.
     *
     * `options.sectionClipped` (#8767) clips this upload like the model: by the section plane, the
     * extra cutting planes and the clip box. Off by default, so a channel draws whole unless asked.
     */
    setLineOverlay(channel: LineOverlayChannel, vertices: LineVertices | null, options?: LineOverlayOptions): void { setRendererLineOverlay(this.overlays, channel, vertices, options); }

    /**
     * Show (or clear) the clash-overlap box: the wireframe AABB of a focused
     * clash, drawn in `color` so the overlap region reads as a distinct third
     * colour next to the two glowing clash elements (#1277). Omit `color` to
     * draw it in the overlay theme's `clashOverlap` and keep following it
     * across `setOverlayTheme` calls (#5490). Pass `null` to clear.
     * `min`/`max` are world-space corners (clash works in world frame).
     */
    setClashOverlapBox(box: { min: [number, number, number]; max: [number, number, number]; color?: [number, number, number, number] } | null): void { setRendererClashOverlapBox(this.overlays, box); }

    /**
     * Draw the focused clash's CONTACT geometry as 3D line segments — the real
     * shared-face polygon outlines / intersection lines, not the AABB box.
     * `vertices` is a flat line-list (x,y,z per endpoint, 2 endpoints per
     * segment) in world frame. Omit `color` to follow the overlay theme's
     * `clashOverlap`, as for `setClashOverlapBox`. Pass `null` to clear. Shares
     * the clash-box line buffer, so only one of this / setClashOverlapBox is
     * shown at a time.
     */
    setClashContactLines(lines: { vertices: LineVertices; color?: [number, number, number, number] } | null): void { setRendererClashContactLines(this.overlays, lines); }

    /**
     * Draw the focused clash's TRUE INTERSECTION VOLUME — the actual overlap
     * mesh from `clashIntersectionSolid` — as an opaque solid, so the clash
     * reads as a shape rather than a wireframe box or contact line (the
     * BIMcollab Zoom / Solibri presentation). Pass `null` to clear. Independent
     * of `setClashOverlapBox` / `setClashContactLines`: the caller decides
     * which one is current for a given clash (solid when the kernel resolved
     * one, box/lines as the fallback when it didn't). Omit `color` to follow
     * the overlay theme's `clashOverlap`, as for `setClashOverlapBox`.
     */
    setClashIntersectionSolid(solid: { positions: Float32Array | Float64Array; origin?: [number, number, number]; indices: Uint32Array; color?: [number, number, number, number] } | null): void { setRendererClashIntersectionSolid(this.overlays, solid); }

    /**
     * Upload filled IfcAnnotation regions for the symbolic overlay
     * (issue #653). Pass an empty array to clear.
     */
    uploadAnnotationFills3D(fills: readonly SymbolicFillInput[]): void { uploadRendererAnnotationFills3D(this.overlays, fills); }

    /**
     * Upload IfcAnnotation text labels for the symbolic overlay
     * (issue #653). Pass an empty array to clear.
     */
    uploadAnnotationTexts3D(texts: readonly SymbolicTextInput[]): void { uploadRendererAnnotationTexts3D(this.overlays, texts); }

    /**
     * Check if 2D section overlay has geometry to render
     */
    hasSection2DOverlay(): boolean { return hasRendererSection2DOverlay(this.overlays); }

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
            hoverMeshes: this.hoverMeshes, hoverBatches: this.hoverBatches,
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
