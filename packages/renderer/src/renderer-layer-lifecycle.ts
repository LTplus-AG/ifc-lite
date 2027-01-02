/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Init, readiness, device loss and recovery of a `Renderer`, on top of `RendererHosts`.
 */

import { measureDrawingBuffer } from './renderer-viewport.js';
import { releaseRendererGpuTiming } from './renderer-frame-timing.js';
import { Picker } from './picker.js';
import type { RenderDegradationInfo } from './render-degradation.js';
import { cancelRendererColorFrame } from './renderer-color-readback.js';
import { getRendererGPUDevice, isRendererReady } from './renderer-overlays-and-readiness.js';
import { loadRasterRuntime } from './raster-runtime.js';
import { preloadGpuCodecRuntime } from './gpu-codec-loader.js';
import {
    awaitRendererReady, createDefaultDepthProbe, createDefaultRenderPipeline, markRendererReady, rejectRendererReadyWaiters,
    runRendererInitOnce, scheduleRendererInit, subscribeRendererDeviceLost, type DeviceLostInfo,
} from './renderer-init-lifecycle.js';
import { describeGpuUploadError, isDeviceLossThrow } from './gpu-upload-guard.js';
import { cancelDeferredQuantizedProbe, deferRendererQuantizedBatches, enableRendererQuantizedBatches } from './quantized-lifecycle.js';
import { recoverRendererDevice, rendererDeviceLostError, type DeviceRecoveryResult, type RendererRecoveryHost } from './device-recovery.js';
import type { ReleasedSceneRebuild } from './released-scene-recovery.js';
import { RendererHosts } from './renderer-layer-hosts.js';

export abstract class RendererLifecycle extends RendererHosts {
    isGpuTessellationEnabled(): boolean { return this.gpuTessellation.isEnabled(); }
    setGpuTessellationEnabled(enabled: boolean): void { this.gpuTessellation.setEnabled(enabled); }
    getGpuTessellator(): Promise<import('./gpu-tessellation/gpu-tessellator.js').GpuTessellator | null> { return this.gpuTessellation.get(() => this.isReady(), () => this.initGeneration, () => this.device.getDevice()); }

    /**
     * Initialize renderer.
     *
     * Safe to call on an already-initialised instance: the previous GPU objects
     * are released first. The comment below advertises a `destroy()` + `init()`
     * re-init flow, and the obvious device-loss auto-recovery is to call
     * `init()` on the live instance — which, without this, silently orphaned
     * two render pipelines, the picker, the post passes, the point-cloud and
     * deviation pipelines and the overlay layer's glyph atlas, per
     * recovery (#2448). Making the method self-safe is cheaper than trusting
     * every future caller to remember.
     *
     * Concurrent calls are SERIALISED, not coalesced: the second waits for the
     * first to settle and then runs in full. Without that, `pipeline` — which
     * only ever marks a COMPLETED init — is still null while the first call is
     * awaiting `device.init()`, so both calls sail past the guard above and both
     * allocate a full set of GPU objects, orphaning the first. Queueing turns
     * the concurrent case into the sequential one the guard already handles,
     * rather than adding a second, differently-shaped rule.
     */
    async init(): Promise<void> {
        return scheduleRendererInit(this._recoveryHost);
    }

    /* @internal */ protected initOnce(
        generation: number,
        options: { clearDeviceLost?: boolean; publishReady?: boolean } = {},
    ): Promise<void> {
        return runRendererInitOnce({
            canvas: this.canvas,
            setInitStartedGeneration: (g) => { this.recovery.initStartedGeneration = g; },
            getInitGeneration: () => this.initGeneration,
            getPipeline: () => this.pipeline, setPipeline: (p) => { this.pipeline = p; },
            getParkedPipeline: () => this.parkedPipeline,
            teardown: () => this.teardown(),
            setDeviceLost: (l) => { this.deviceLost = l; },
            getDevice: () => this.device,
            handleDeviceLost: (info, opts) => this.handleDeviceLost(info, opts),
            isRasterHdr: () => this.rasterHdr,
            loadRasterRuntime, preloadGpuCodecRuntime, measureDrawingBuffer,
            getMaxPixelRatio: () => this.maxPixelRatio,
            setPixelRatio: (r) => { this.pixelRatio = r; },
            getRasterResolveOptions: () => this.rasterResolveOptions,
            setRasterResolve: (r) => { this.rasterResolve = r; },
            getOverlayTheme: () => this.overlayTheme,
            resetPicker: () => { this.picker = null; this.pickerReady = true; },
            getDepthProbe: () => this.depthProbe, setDepthProbe: (p) => { this.depthProbe = p; },
            createPipeline: createDefaultRenderPipeline, createDepthProbe: createDefaultDepthProbe,
            overlays: this.overlays, referenceImages: this.referenceImages,
            getDeviationComputer: () => this.deviationComputer,
            camera: this.camera, pickingManager: this.pickingManager,
            ensurePicker: () => this.ensurePicker(),
            getPointCloudRenderer: () => this.pointCloudRenderer,
            raycastEngine: this.raycastEngine,
            markReady: (g) => this.markReady(g),
        }, generation, options);
    }

    /**
     * Resolves once `init()` has finished and the GPU device + point-cloud
     * renderer are usable. Callers that may run before init completes — e.g.
     * dropping a point cloud immediately after the viewport mounts, before
     * the async WebGPU init resolves — should `await renderer.whenReady()`
     * before `beginPointCloudStream`, which otherwise throws
     * "Renderer not initialized".
     *
     * REJECTS (with an `Error` whose `name` is `RendererDestroyedError`) if
     * `destroy()` runs while the caller is waiting, or if it already ran and no
     * `init()` has been started since. It never resolves against a destroyed
     * renderer — that is what this method exists to prevent — so the only
     * alternative would be a promise that never settles, which suspends the
     * caller's async frame permanently and takes everything the frame captured
     * with it. The viewer reaches that state on an ordinary path: `Viewport`
     * builds a NEW `Renderer` per mount and destroys the old one in its effect
     * cleanup, so a `destroy()` there is FINAL for the instance a consumer
     * captured — a point-cloud drop that straddles a layout swap or a
     * StrictMode remount would otherwise hang mid-load, with no error, forever.
     * Callers should handle the rejection as "the target went away", not as a
     * load failure.
     *
     * It also REJECTS (`RendererDeviceLostError`) while the GPU device is lost.
     * The device is what this method promises, and a lost one cannot serve the
     * call the caller is waiting to make — `getGPUDevice()` returns null, so
     * `beginPointCloudStream` throws "Renderer not initialized" the moment the
     * wait resolves. The third outcome is the one `destroy()` already ruled out:
     * parking a waiter that only a host-initiated `init()` could ever settle,
     * and that the viewer's usual response to a loss (drop this renderer, build
     * a new one) guarantees will never come. Unlike the destroyed case this is
     * NOT final — a later `init()` on the same instance re-arms the wait
     * synchronously, so "retry after re-init" is a contract callers can act on,
     * which is why the two rejections carry different names.
     */
    whenReady(): Promise<void> {
        return awaitRendererReady(this._recoveryHost);
    }

    /* @internal */ protected markReady(generation: number): void {
        markRendererReady(this._recoveryHost, generation);
    }

    /* @internal */ protected rejectReadyWaiters(error: Error): void {
        rejectRendererReadyWaiters(this._recoveryHost, error);
    }

    /**
     * Subscribe to GPU device loss outside owned teardown (including browser
     * destruction, driver reset or VRAM exhaustion). Fired at most once per
     * device. After it fires, `render()` is a no-op and the renderer reports
     * itself un-ready (`isReady()` false, `whenReady()` rejecting with
     * `RendererDeviceLostError`) until it is re-initialised, so the typical
     * response is to dispose this renderer and reload the model. Returns an
     * unsubscribe function.
     *
     * Camera and model state live on the CPU (JS) and survive device loss, so a
     * reload restores the model at its current orientation — the loss is a GPU
     * event, not a data loss.
     */
    onDeviceLost(listener: (info: DeviceLostInfo) => void): () => void {
        return subscribeRendererDeviceLost(this._recoveryHost, listener);
    }

    /**
     * Subscribe to the renderer having degraded frame after frame without
     * recovering (issue #2417). Distinct from `onDeviceLost`: the device is
     * still alive by every signal available, which is exactly why `render()`
     * refuses to latch on these throws — but the user is looking at a viewport
     * that has stopped updating, and until this callback existed nothing said
     * so. Fired at most once per renderer, once `PERSISTENT_DEGRADATION_FRAMES`
     * frames have degraded CONSECUTIVELY — any frame that completes resets the
     * run, so a session that failed occasionally and recovered every time never
     * reports. Returns an unsubscribe function.
     *
     * No replay for a late subscriber, unlike `onDeviceLost` — a loss can latch
     * during `init()`, before any subscriber can exist, but a degraded frame
     * cannot: `renderFrame()` returns early while `pipeline` is null, so the
     * count only moves once the host is driving frames, which is strictly after
     * `init()` resolved and the host subscribed.
     */
    onPersistentRenderDegradation(listener: (info: RenderDegradationInfo) => void): () => void {
        return this.frameFailures.subscribe(listener);
    }

    /** True once the GPU device has been lost for a non-intentional reason. */
    isDeviceLost(): boolean {
        return this.deviceLost;
    }

    recoverDevice(): Promise<DeviceRecoveryResult> {
        return recoverRendererDevice(this._recoveryHost);
    }
    setReleasedSceneRebuild(rebuild: ReleasedSceneRebuild | null): void { this.recovery.releasedRebuild = rebuild; } // lets recoverDevice rebuild a released scene (#10264); null refuses it again

    /**
     * `onLossDetected` for every `runGuardedGpuUpload` call of `RendererContent` (#4885):
     * a synchronous Safari-style `DOMException` (issue #2229) caught OUTSIDE
     * `render()` never otherwise reaches `handleDeviceLost` — only the async
     * `device.lost` promise and `render()`'s own catch do — so without this,
     * `isDeviceLost()` would keep answering false and every later upload on
     * this path would keep failing against the same dead device.
     */
    /* @internal */ protected reportUploadLoss(error: unknown, options?: { silent?: boolean }): void {
        this.handleDeviceLost({
            message: describeGpuUploadError(error) || 'GPU upload failed',
            reason: 'gpu-upload-exception',
        }, options);
    }

    private handleDeviceLost(info: DeviceLostInfo, options: { fromDevicePromise?: boolean; silent?: boolean } = {}): void {
        // Latched: only the current device's `device.lost` signal is a replacement loss; anything else is a duplicate report.
        if (this.deviceLost) { if (options.fromDevicePromise) { this.deviceLossSequence++; this.recovery.replacementLostInfo = info; } return; }
        this.deviceLossSequence++;
        this.deviceLost = true; this.gpuTessellation.reset();
        cancelRendererColorFrame(this); cancelDeferredQuantizedProbe(this.recoveryHost());
        releaseRendererGpuTiming(this);
        this.recovery.lostReferenceImages = this.referenceImages.hasImages();
        this.referenceImages.destroy();
        this.deviceLostGeneration = this.initGeneration;
        this.deviceLostInfo = info;
        if (!options.silent) console.warn('[Renderer] GPU device lost — halting rendering until re-init:', info.message);
        // Readiness describes dead GPU objects: `isReady()` reports the loss
        // and `whenReady()` waiters fail rather than awaiting the init
        // this loss may have landed in the middle of. Done BEFORE the listeners
        // run, so a listener that recovers by calling `init()` synchronously
        // finds the waiters already settled and re-arms the wait for the next
        // caller rather than racing the flush.
        this.rejectReadyWaiters(rendererDeviceLostError());
        for (const listener of this.deviceLostListeners) {
            try {
                listener(info);
            } catch (e) {
                console.error('[Renderer] onDeviceLost listener threw:', e);
            }
        }
    }

    /**
     * Contain a throw that escaped part of a frame, and decide what it meant.
     *
     * ONE body for both of `render()`'s catches (issue #2417). They used to
     * differ in the only way that matters: the outer one discriminated on
     * `isDeviceLossThrow`, the encode-region one did not, so a device that died
     * after `getCurrentTexture()` succeeded degraded quietly forever — no latch,
     * no toast, no `onDeviceLost`. Sharing the body is what stops the two
     * halves of one policy drifting apart again.
     *
     * Callers keep only what is genuinely theirs: the outer catch counts the
     * frame as a skip, the encode catch balances the validation error scope
     * first. `origin` distinguishes them in logs and in the degradation report.
     */
    /* @internal */ protected containFrameThrow(error: unknown, origin: 'frame' | 'encode'): void {
        // Recorded for BOTH branches, before either is chosen: the caller in
        // the encode region is about to return normally either way, and
        // `render()` must not mistake that for a frame that succeeded.
        this.frameContainedThrow = true;
        const message = this.frameFailures.record(error);

        if (isDeviceLossThrow(error)) {
            // Reached at most once per device: the `deviceLost` early return in
            // render() short-circuits every later frame. Logged with the
            // original error to keep the stack.
            console.error(
                `[Renderer] Frame threw a DOMException (${origin}) — treating as device loss:`,
                error,
            );
            this.handleDeviceLost({
                message,
                reason: origin === 'encode' ? 'render-encode-exception' : 'render-exception',
            });
            return;
        }

        // A host allocation can fail on a healthy GPU. Reconfigure the context
        // on retry and leave the session available for later frames.
        this.device.invalidateContext();
        this.frameFailures.degraded(message, origin, this);
        if (this.frameFailures.shouldWarn()) {
            console.warn(
                `[Renderer] Frame threw in ${origin} (device assumed alive; context will be reconfigured):`,
                error,
            );
        }
    }

    /** Prepare the lazy GPU picker before committing a GPU-only scene snapshot. */
    async prepareDirectSnapshotPicking(withInstanced: boolean): Promise<boolean> {
        try {
            const picker = this.ensurePicker();
            return picker !== null && await picker.waitLanesReady(withInstanced) && picker === this.picker;
        } catch (error) {
            console.warn('[Renderer] GPU snapshot picking unavailable:', error);
            return false;
        }
    }

    private ensurePicker(): Picker | null {
        if (!this.picker && this.pickerReady && this.device.isInitialized()) {
            this.picker = new Picker(this.device, Math.max(1, this.canvas.width), Math.max(1, this.canvas.height));
            this.picker.setInstancePoolProvider(() => this.scene.getGpuInstancePool());
        }
        return this.picker;
    }

    /**
     * Probe the quantized pipeline variants and, when all exist, enable
     * 12-byte quantized batch vertices (issue #1682 phase 6). Returns
     * whether quantization is active — on failure (e.g. a fragile backend
     * rejecting pipeline creation) batches stay on the f32 path.
     */
    /* @internal */ protected recoveryHost(): RendererRecoveryHost { return this._recoveryHost; }
    async enableQuantizedBatches(options?: { deferUntilFirstFrame?: boolean }): Promise<boolean> {
        return options?.deferUntilFirstFrame ? deferRendererQuantizedBatches(this.recoveryHost()) : enableRendererQuantizedBatches(this.recoveryHost());
    }
    /**
     * Check if renderer is fully initialized and ready to use.
     *
     * `ready` is part of the test, not decoration: between `init()` being called
     * and its queued body running, the device and pipeline still belong to the
     * PREVIOUS init and are about to be destroyed, so the other two conditions
     * alone would report a renderer that is on its way out as usable.
     *
     * So is the device-loss check. A lost device is never torn down —
     * `WebGPUDevice.destroy()` is the only thing that nulls the handle and an
     * involuntary loss (driver reset / VRAM exhaustion / GPU-process crash)
     * never calls it — so `isInitialized()` stays true, the pipeline stays
     * non-null, and `ready` stays set from the init that completed before the
     * loss. All three conditions therefore still hold while `render()` is a
     * no-op and `getGPUDevice()` returns null: the renderer would report itself
     * usable through this third door alone. Unlike the two revocations above
     * this one needs no generation scoping — an `init()` clears `ready`
     * synchronously, so a latch left standing until the queued body clears it
     * cannot make this method spuriously false in the meantime.
     */
    isReady(): boolean { return isRendererReady({ device: this.device, isReadyFlag: () => this.ready, isDeviceLost: () => this.deviceLost, getPipeline: () => this.pipeline }); }

    /**
     * Get the GPU device (returns null if not initialized, or if the device
     * has been lost).
     *
     * The device-lost check is load-bearing, not defensive tidiness. A lost
     * device is NOT torn down: `WebGPUDevice.destroy()` is the only thing that
     * nulls the handle and it is never called for an involuntary loss (TDR /
     * GPU-process crash / driver reset), so `isInitialized()` stays true and
     * this used to keep handing out a zombie `GPUDevice`. Every caller then
     * called `createBuffer()` on it, which throws — bypassing both `render()`'s
     * own deviceLost guard and the `onDeviceLost` listeners entirely.
     *
     * Returning null instead routes into the `if (!device) return` check that
     * every call site already has, so a lost device degrades to "stop
     * uploading" rather than an uncaught throw.
     *
     * DELIBERATELY NOT NARROWED, unlike `getScene()`: the one external
     * `GPUDevice` member measured is `queue`; every other call site
     * hands the device back to a `SceneContents` method. See `isDeviceLost()` /
     * `onDeviceLost()` for the recovery contract.
     */
    getGPUDevice(): GPUDevice | null { return getRendererGPUDevice({ device: this.device, isDeviceLost: () => this.deviceLost }); }
}
