/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Frame scheduling, submission and containment of a `Renderer`, on top of `RendererContent`.
 * The steps a frame encodes live in the renderer-frame-*, renderer-main-pass and
 * renderer-geometry-pass modules.
 */

import { deferOpaqueVisibilityFrame } from './opaque-visibility-pass.js';
import { syncDrawingBuffer } from './renderer-viewport.js';
import { flushMeshUniforms } from './mesh-uniform-arena.js';
import { releaseRendererGpuTiming, submitRendererGpuTiming } from './renderer-frame-timing.js';
import { rteFrustum, sourceFrustumFromRte } from './rte-frustum.js';
import { addClipJitter } from './relative-to-eye.js';
import type { RenderOptions, PickClipState, BatchedMesh } from './types.js';
import { normalizeFrameClearColor, prepareRendererFramePasses, type PreparedRendererFramePassesInput } from './renderer-frame-setup.js';
import { prepareRendererFrameVisibility } from './renderer-frame-visibility.js';
import type { FrameStats } from './render-stats.js';
import { emptyFrameDrawCounters, encodeGeometryPasses } from './renderer-geometry-pass.js';
import { drawMainPassOverlays, endMainPass, openMainPass } from './renderer-main-pass.js';
import { encodeFramePost, recordCaptureDiagnostics, resolveFrameOutline } from './renderer-frame-post.js';
import { shadowOccluderBatches } from './shadow-occluder-batches.js';
import {
    beginRendererColorFrameCapture, cancelRendererColorFrame, discardRendererColorFrameReadback,
    encodeRendererColorFrameCapture, retryRendererColorFrame, settleRendererColorFrameCapture, type RendererColorFrameCapture,
} from './renderer-color-readback.js';
import { flushDeferredQuantizedProbe } from './quantized-lifecycle.js';
import { RendererContent } from './renderer-layer-content.js';
import { sectionExclusions } from './section-exclusions.js';

export abstract class RendererFrame extends RendererContent {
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
    /**
     * Statistics of the last COMPLETED render() call (draw calls issued,
     * batches drawn / frustum-culled / contribution-culled), or null before
     * the first frame. Pair with `getScene().getResidentGpuBytes()` for the
     * load-complete telemetry snapshot (issue #1682 observability).
     */
    getFrameStats(): FrameStats | null { return this._lastFrameStats; }

    /**
     * Null when the last frame could tell apart every entity it had to hide or
     * fade. Otherwise a table of entity ids was still growing on the GPU, and
     * the frame left partly hidden batches out or drew X-Rayed ones too faint:
     * settles true once a new frame can do better, false when none will (#14772).
     * A capture must not keep such a frame.
     */
    pendingFrameTables(): Promise<boolean> | null {
        if (this._gpuVisibility) return this.entityLayers.missing;
        return sectionExclusions(this.device.getDevice()).visibilityPending ?? Promise.resolve(false);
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
                options, main, counters, drawStream: this.drawStream, fullDetail: this.fullDetail, entityLayers: this.entityLayers, batchVisibility: this._batchVisibility,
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
            submitRendererGpuTiming(this, device, encoder); if (this.rasterResolve?.submitted(this.pendingFrameTables() === null)) this.requestRender();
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
     * Section plane + clip box from the last render(), so the picker discards the
     * same fragments and clipped-away geometry can't be selected.
     */
    /* @internal */ protected activePickClip(): PickClipState {
        return { sectionExcludedIds: this._sectionExcludedIds, sectionPlane: this._activePickSection, extraPlanes: this._activePickExtraPlanes, clipBox: this._activePickClipBox };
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
}
