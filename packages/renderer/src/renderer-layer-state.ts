/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The state of a `Renderer`: its constructor and every field, in initialisation order.
 * First of the layers `Renderer` is built from (#13378); each extends the one before.
 * No layer above this one has a field: this constructor runs before theirs would be set.
 *
 * A member another layer uses is `protected` and carries the internal tag, which keeps it out of
 * the published declarations (`stripInternal`). Never write that tag in this header: the compiler
 * reads a header as the first import's comment and would drop that import from the declarations.
 */

import type { RendererPickingHost } from './renderer-live-hdr-and-picking.js';
import { PickClipRevision } from './pick-clip-revision.js';
import { PickSourceRevision } from './pick-source-revision.js';
import { RendererGpuTessellation } from './renderer-gpu-tessellation.js';
import { createReferenceImageManager } from './reference-image-host.js';
import { CanvasCssSize, MAX_DRAWING_BUFFER_PIXEL_RATIO, type DrawingBufferHost } from './renderer-viewport.js';
import { DEFAULT_OVERLAY_THEME, type OverlayTheme } from './overlay-theme.js';
import { GaussianSplatLayer } from './gaussian/gaussian-splat-layer.js';
import { WebGPUDevice } from './device.js';
import type { RenderPipeline } from './pipeline.js';
import { Camera } from './camera.js';
import { Scene } from './scene.js';
import type { Picker } from './picker.js';
import type { FrameDepthProbe } from './frame-depth-probe.js';
import type { MeshData } from '@ifc-lite/geometry';
import type { PickOptions, PickResult, ClipBox, ExtraClipPlane } from './types.js';
import type { RendererFramePassesHost } from './renderer-frame-setup.js';
import type { RendererFrameVisibilityHost } from './renderer-frame-visibility.js';
import { VisualEnhancementResolver } from './visual-enhancement.js';
import type { SectionFrameInput } from './section-plane-frames.js';
import { MESH_FLAGS_BYTE_OFFSET, MESH_UNIFORM_FLOATS, MESH_UNIFORM_OFFSET } from './mesh-rte-uniforms.js';
import { RendererOverlays } from './renderer-overlays.js';
import type { Intersection } from './raycaster.js';
import type { SnapTarget, SnapOptions } from './snap-detector.js';
import { PickingManager } from './picking-manager.js';
import { RaycastEngine } from './raycast-engine.js';
import { RendererFrameFailures } from './renderer-frame-failures.js';
import type { PostPassChain } from './post-pass-chain.js';
import { HoverMeshCache } from './hover-mesh-cache.js';
import { HoverBatches } from './batch-highlight.js';
import { SelectionHighlight, SelectionSnapshot } from './selection-highlight.js';
import { InteractionEffectsGovernor } from './interaction-effects-governor.js';
import { LastingVisibility, VisibilityEpochTracker } from './visibility-epoch.js';
import { ModelBoundsTracker, type ModelBoundsBox } from './model-bounds-tracker.js';
import { FullDetailBatches } from './full-detail-batches.js';
import { EntityLayers } from './entity-layers.js';
import type { FrameStats } from './render-stats.js';
import type { SkyPass } from './sky-pass.js';
import type { ShadowPass } from './shadow-pass.js';
import type { RendererMainPassHost } from './renderer-main-pass.js';
import type { RendererFramePostHost } from './renderer-frame-post.js';
import { BatchVisibilityCache } from './batch-visibility.js';
import { FrameEntityVisibility } from './entity-visibility-table.js';
import { type XRayAlpha, XRayEpochTracker } from './xray-alpha.js';
import type { PointCloudRenderer, PointCloudRenderOptions } from './pointcloud/point-cloud-renderer.js';
import type { RasterResolve, RasterResolveOptions } from './raster-resolve.js';
import { pointCloudSupport } from './point-cloud-support.js';
import type { PointCloudStreamHost } from './pointcloud/point-cloud-stream-lifecycle.js';
import type { DeviationComputer, DeviationComputeContext } from './deviation/deviation-computer.js';
import type { DeviceLostInfo, ReadyWaiter, RendererLifecycleHost } from './renderer-init-lifecycle.js';
import type { GpuUploadOutcome } from './gpu-upload-guard.js';
import type { DeviceRecoveryOmission, DeviceRecoveryResult } from './device-recovery.js';
import type { ReleasedSceneRebuild } from './released-scene-recovery.js';
import { RendererDrawStream } from './draw-stream-frame.js';
import type { ExternalTileLayer } from './external-tile-layer.js';

export abstract class RendererState {
    // Implemented by the layers above.
    /* @internal */ protected abstract createRecoveryHost(): RendererLifecycleHost;
    /* @internal */ protected abstract createPointCloudStreamHost(): PointCloudStreamHost;
    abstract isDeviceLost(): boolean;
    /* @internal */ protected abstract reportUploadLoss(error: unknown, options?: { silent?: boolean }): void;
    /* @internal */ protected abstract computeMeshBounds(): ModelBoundsBox | null;
    abstract getModelBounds(): { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } } | null;
    abstract createMeshFromData(meshData: MeshData): GpuUploadOutcome<void>;
    abstract setLiveRendering(enabled: boolean, onExit?: () => void): Promise<boolean>;
    /* @internal */ protected abstract createFrameVisibilityHost(): RendererFrameVisibilityHost;
    /* @internal */ protected abstract createFramePassesHost(): RendererFramePassesHost;
    /* @internal */ protected abstract createFrameEncodeHost(): DrawingBufferHost & RendererMainPassHost & RendererFramePostHost;
    /* @internal */ protected abstract createPickingHost(): RendererPickingHost;
    abstract pick(x: number, y: number, options?: PickOptions): Promise<PickResult | null>;
    abstract raycastScene(x: number, y: number, options?: PickOptions & { snapOptions?: Partial<SnapOptions> }): { intersection: Intersection; snap?: SnapTarget } | null;
    abstract requestRender(): void;
    abstract getCamera(): Camera;
    abstract isReady(): boolean;
    abstract getGPUDevice(): GPUDevice | null;
    abstract getCanvas(): HTMLCanvasElement;

    /* @internal */ protected device: WebGPUDevice;
    /* @internal */ protected pipeline: RenderPipeline | null = null;
    /* @internal */ protected camera: Camera;
    /* @internal */ protected scene: Scene;
    /* @internal */ protected picker: Picker | null = null;
    /* @internal */ protected pickerReady = false;
    /* @internal */ protected depthProbe: FrameDepthProbe | null = null; // #8769: the last frame's depth under a point
    /* @internal */ protected canvas: HTMLCanvasElement;
    /* @internal */ protected readonly canvasCssSize: CanvasCssSize; // frame-loop layout reads (renderer-viewport.ts)
    // The overlay theme (#5484), kept so a pre-init `setOverlayTheme` call
    // (and a later re-init) still lands — `init()` re-applies it to `pipeline`.
    /* @internal */ protected overlayTheme: OverlayTheme = DEFAULT_OVERLAY_THEME;
    /**
     * Section-plane gizmo, 2D section drawing/cap, and the standalone 3D line
     * + symbolic annotation overlays (issue #2425). Created here rather than in
     * `init()` so a pre-init `setOverlayTheme` still lands — the GPU
     * objects inside stay null until `init()` calls `overlays.init()`.
     */
    /* @internal */ protected readonly overlays = new RendererOverlays({
        getModelBounds: () => this.getModelBounds(),
        expandModelBoundsWithFlatVertices: (positions, stride) =>
            this.modelBoundsTracker.expandWithFlatVertices(positions, stride),
        expandModelBoundsWithAnchoredLineVertices: (positions, origin, stride) =>
            this.modelBoundsTracker.expandWithAnchoredVertices(positions, origin, stride),
        syncCameraSceneBounds: () => { const next = this.modelBoundsTracker.resolveOverlayCameraBounds(this.camera.getSceneBounds()); if (next) this.camera.setSceneBounds(next, { preservePerspectivePick: true }); },
        requestRender: () => this.requestRender(),
    });
    /* @internal */ protected readonly referenceImages = createReferenceImageManager(this, () => {
        if (this.parkedPipeline) void this.setLiveRendering(false);
    });
    getReferenceImages(): import('./reference-image-types.js').ReferenceImages { return this.referenceImages; }
    // Ambient occlusion, separation lines and eye-dome lighting (post-pass-chain.ts),
    // created on the first rendered frame.
    /* @internal */ protected postPasses: PostPassChain | null = null;
    /* @internal */ protected rasterResolve: RasterResolve | null = null;
    /* @internal */ protected rasterResolveOptions: RasterResolveOptions = {};
    /* @internal */ protected readonly rasterHdr: boolean;
    /* @internal */ protected parkedPipeline: RenderPipeline | null = null;
    /* @internal */ protected liveTicket = 0;
    /* @internal */ protected liveExit?: () => void;

    /* @internal */ protected notifyLiveExit(): void {
        const callback = this.liveExit;
        this.liveExit = undefined;
        try { callback?.(); }
        catch (error) { console.warn('[Renderer] Live exit handler failed', error); }
    }
    /** GPU copies of the hovered entity for the hover outline (#5390); see hover-mesh-cache.ts. */
    /* @internal */ protected readonly hoverMeshes = new HoverMeshCache();
    /* @internal */ protected readonly hoverBatches = new HoverBatches();
    /* @internal */ protected readonly fullDetail = new FullDetailBatches(); // highlighted entities' batches: never LOD1 or HLOD, so the highlight ties with them
    /* @internal */ protected readonly entityLayers = new EntityLayers(); // opacities of batches without CPU pieces (#14772)
    /* @internal */ protected readonly warnedHighlightUploads = new Set<string>();
    /** Device px per CSS px in the drawing buffer; CSS-px sizes scale by it (#5383). */
    /* @internal */ protected pixelRatio = 1;
    /* @internal */ protected maxPixelRatio = MAX_DRAWING_BUFFER_PIXEL_RATIO;
    /* @internal */ protected readonly interactionEffects = new InteractionEffectsGovernor();
    // Procedural sky background — created lazily on the first frame that
    // enables it (most sessions never do).
    /* @internal */ protected skyPass: SkyPass | null = null;
    // Sun shadow-map depth pre-pass (#2670, Phase 2) — created lazily on the
    // first frame that enables `RenderOptions.sunShadows`. Off by default.
    /* @internal */ protected shadowPass: ShadowPass | null = null;
    // Whether the shadow map was wired into the environment bind group last
    // frame — lets a toggle-off write `enabled = 0` and drop the depth view
    // exactly once instead of every frame.
    /* @internal */ protected shadowsWired = false;
    /* @internal */ protected shadowScratch = new Float32Array(24); // lightViewProj(16) + params(4) + params2(4)
    /* @internal */ protected edlOptions: { enabled: boolean; strength: number; radiusPx: number; highQuality: boolean } = {
        enabled: false,
        strength: 1,
        radiusPx: 1,
        highQuality: true,
    };
    /* @internal */ protected pointCloudRenderer: PointCloudRenderer | null = null;
    /* @internal */ protected pendingPointCloudOptions: import('./pointcloud/point-cloud-renderer.js').PointCloudRenderOptions | null = null;
    /* @internal */ protected pointCloudStreamEpoch = 0;
    /* @internal */ protected pointCloudStreamEpochs = new Map<number, number>(); // handle id → epoch; cleanup rebuilds `{ id }`, cleared per epoch
    /* @internal */ protected pointCloudNextHandleId = 1; // watermark carried across teardown() so a replacement never reissues an id
    /** Set true at the end of the LATEST `init()`; gates `whenReady()` and
     * `isReady()`. Revoked synchronously by `init()` and by `destroy()`, and
     * overridden (not cleared) by a device loss — see `deviceLost`, which the
     * two readiness methods consult alongside this flag because the loss can
     * land in the middle of the init that is about to set it.
     */
    /* @internal */ protected ready = false;
    /* @internal */ protected readyWaiters: ReadyWaiter[] = [];

    /**
     * Set by the public `destroy()`, cleared synchronously by `init()`. It is
     * the difference between "not ready YET" and "never going to be ready":
     * `whenReady()` parks for the first and rejects for the second.
     *
     * Without it a caller parked across the teardown waits forever, because
     * nothing after `destroy()` will ever reach `markReady()` — the host's
     * remount builds a NEW Renderer rather than re-initialising this one. The
     * internal `teardown()` deliberately does NOT set it: the teardown
     * `initOnce()` runs on the previous init's objects is part of an init that
     * IS going to publish readiness, and its waiters must survive to be flushed.
     */
    /* @internal */ protected destroyed = false;

    /**
     * The tail of the GPU lifecycle queue. `init()` and `recoverDevice()` chain
     * onto this rather than running immediately, so overlapping calls cannot
     * both mutate the shared device/pipeline fields while one is awaiting its
     * adapter. Always settled fulfilled — a rejected operation is swallowed
     * HERE (never for its caller) so one failure cannot deadlock later work.
     */
    /* @internal */ protected initChain: Promise<void> = Promise.resolve();

    /**
     * Incremented synchronously by every `init()` / `recoverDevice()` call and
     * by every public `destroy()`. It stamps the lifecycle event an in-flight
     * operation belongs to: stale work must neither allocate nor publish
     * readiness.
     *
     * Both bumps are load-bearing, for the same reason. Because the queue above
     * defers the body, an init can finish while a later one is still waiting its
     * turn; that later call is about to tear down everything the earlier one
     * built, so the earlier one must not publish readiness. And a host that calls
     * `destroy()` while an init is parked on `await device.init(...)` gets the
     * same hazard from the other direction: without the bump that init resumes,
     * allocates a full replacement GPU stack nothing references, and re-publishes
     * `ready` against a renderer that has already been torn down (#2465).
     *
     * The teardown `initOnce()` runs as part of its OWN re-init deliberately does
     * NOT bump it — see `destroy()` vs `teardown()`. Bumping there would make
     * every re-init invalidate itself, and nothing would ever become ready again.
     */
    /* @internal */ protected initGeneration = 0;

    /**
     * Set once the GPU device is lost for a non-intentional reason (driver
     * reset / VRAM exhaustion — see `WebGPUDevice`). Every GPU resource is then
     * dead, so `render()` becomes a no-op (it would only spew validation errors)
     * and the renderer stops reporting itself ready (`isReady()` goes false,
     * `whenReady()` rejects) until the host re-initialises it. Consumers learn
     * of this via `onDeviceLost` and typically respond by reloading the model.
     *
     * Two signals set it: the async `device.lost` promise (Chromium), and a
     * frame throwing a `DOMException` out of `render()` (Safari 26.5, which
     * reports the loss synchronously — issue #2229). Whichever arrives first
     * latches. A frame throwing anything else does NOT latch (see
     * `isDeviceLossThrow`) — that class is host memory pressure on a live
     * device, and it must cost one frame, not the session.
     */
    /* @internal */ protected deviceLost = false;
    /**
     * The lifecycle generation the latched loss belongs to (see
     * `initGeneration`); null until the first loss, and never cleared
     * afterwards. It is only ever read next to `deviceLost`, which is what
     * makes a stale stamp harmless — and that pairing is required, not
     * cosmetic: a loss that latched between `init()` bumping the generation and
     * its queued body running is stamped with the CURRENT generation, and only
     * the flag that body clears says the renderer has moved on.
     *
     * `whenReady()` rejects only while this still equals the CURRENT generation,
     * which is what re-arms the wait the instant a host calls `init()` — before
     * the queued body has had a chance to clear `deviceLost` itself. Without
     * that, `renderer.init(); await renderer.whenReady();` — the recovery shape
     * `init()` already revokes readiness synchronously for — would reject inside
     * the microtask window on a renderer that is being brought back up.
     *
     * Scoping it here rather than clearing `deviceLost` in `init()` keeps the
     * flag meaning exactly one thing everywhere else: `render()`, the pick path
     * and `getGPUDevice()` must stay shut for the OLD device across that same
     * window, and clearing early would let frames run against dead GPU objects
     * (and, on Safari, re-latch and re-notify the loss they already reported).
     */
    /* @internal */ protected deviceLostGeneration: number | null = null;
    /** Retained so a listener registered AFTER the loss still learns of it. */
    /* @internal */ protected deviceLostInfo: DeviceLostInfo | null = null;
    /* @internal */ protected deviceLostListeners = new Set<(info: DeviceLostInfo) => void>();
    /* @internal */ protected deviceLossSequence = 0;
    /* @internal */ protected readonly recovery = {
        inFlight: null as Promise<DeviceRecoveryResult> | null, lostReferenceImages: false, quantizedBatchesRequested: false, omissions: new Set<DeviceRecoveryOmission>(), pointCloudOptions: null as PointCloudRenderOptions | null, replacementLostInfo: null as { message: string; reason: string } | null, releasedRebuild: null as ReleasedSceneRebuild | null, initStartedGeneration: 0,
    };
    /** BIM ↔ scan deviation: owns the compute pipeline + its BVH cache. Null under `@ifc-lite/renderer/core`. */
    /* @internal */ protected deviationComputer: DeviationComputer | null = pointCloudSupport()?.createDeviationComputer() ?? null;
    /* @internal */ protected readonly gaussianLayer = new GaussianSplatLayer({ lifetime: () => ({ ready: this.isReady(), lost: this.deviceLost, disposed: this.destroyed, generation: this.initGeneration }), // #8564
        rasterHdr: () => this.rasterHdr || !!this.parkedPipeline, device: () => this.getGPUDevice(), adapter: () => this.device.getAdapter(), modelTranslation: (i) => this.scene.getModelTranslation(i), requestRender: () => this.requestRender(),
        extentChanged: (b) => this.camera.setDepthOnlyBounds(b && { min: { x: b.min[0], y: b.min[1], z: b.min[2] }, max: { x: b.max[0], y: b.max[1], z: b.max[2] } }) }); // depth range only; never model/fit bounds
    /* @internal */ protected readonly visualEnhancementResolver = new VisualEnhancementResolver();

    // Model bounds for fitToView, section planes, camera. The value itself
    // lives in ModelBoundsTracker (issue #2425) so the four writers — point
    // cloud upload, mesh load, overlay upload, and the public setModelBounds —
    // share one owner instead of a private field. Camera notification stays at
    // the call sites: they do not all push under the same policy.
    private readonly trackedBounds = new ModelBoundsTracker({
        meshBounds: () => this.computeMeshBounds(),
        pointCloudBounds: () => this.pointCloudRenderer?.getBounds() ?? null,
    });
    private boundsEpoch = 0;
    /* @internal */ protected get modelBoundsTracker(): ModelBoundsTracker {
        // Refresh once on first use after a full clear when no extent-defining overlay survived.
        if (this.boundsEpoch !== this.scene.clearEpoch) {
            if (!this.overlays.hasExtentOverlays()) this.trackedBounds.recompute();
            this.boundsEpoch = this.scene.clearEpoch;
        }
        return this.trackedBounds;
    }

    /** Read-only view of the tracked scene AABB (live reference, not a copy). */
    /* @internal */ protected get modelBounds(): ModelBoundsBox | null {
        return this.modelBoundsTracker.get();
    }

    // Composition: delegate to extracted managers
    /* @internal */ protected pickingManager: PickingManager;
    /* @internal */ protected raycastEngine: RaycastEngine;

    /* @internal */ protected readonly frameFailures = new RendererFrameFailures();
    // An encode failure returns normally from renderFrame. Keep the retry streak
    // intact in that case, just as for an outer frame failure (#2417).
    /* @internal */ protected frameContainedThrow = false;

    // Diagnostic counters for mobile debugging
    /* @internal */ protected _renderCallCount: number = 0;
    /* @internal */ protected _renderSkipCount: number = 0;
    /** Snapshot of the last completed render() — see getFrameStats(). */
    /* @internal */ protected _lastFrameStats: FrameStats | null = null;
    /** Flat-batch draw stream (draw-stream.ts): takes the plain opaque batches once the batch set settles. */
    /* @internal */ protected readonly drawStream = new RendererDrawStream();
    /* @internal */ protected externalTileLayer: ExternalTileLayer | null = null;
    // Dirty flag: set by requestRender(), consumed by the animation loop.
    // Centralises all render scheduling — callers never call render() directly.
    /* @internal */ protected _renderRequested: boolean = false;

    // ─── Visibility-change bookkeeping (per-frame perf + leak fixes) ─────────
    // Hide/isolate changes are detected by CONTENT (snapshot compare in the
    // tracker), so callers may either mutate the same Set in place or pass a
    // fresh Set per frame — see the RenderOptions.hiddenIds contract.
    // `_visibilityVersion` drives the per-batch visibility cache;
    // `_partialBatchEpoch` additionally folds colour-override and X-Ray changes
    // so the partial sub-batch cache fast path stays correct.
    /* @internal */ protected readonly _visibilityEpochs = new VisibilityEpochTracker();
    /* @internal */ protected readonly _markerVisibility = new LastingVisibility(); // corner markers ignore capture frames (#12126)
    /* @internal */ protected readonly _xrayEpochs = new XRayEpochTracker();
    /* @internal */ protected _visibilityVersion: number = 0;
    /* @internal */ protected _partialBatchEpoch: number = 0;
    /* @internal */ protected _xrayAlpha: XRayAlpha | null = null;
    /* @internal */ protected _xrayAlphaEpoch: number = -1;
    /* @internal */ protected _lastColorOverrideGen: number = -1;
    /* @internal */ protected _xrayVersion: number = 0;
    /* @internal */ protected _lastHadPartialSources: boolean = false;
    // Per-batch hide/isolate class for the current visibility epoch, shared by
    // the colour and shadow passes (batch-visibility.ts, #10264 S2).
    /* @internal */ protected readonly _batchVisibility = new BatchVisibilityCache();
    // This frame's write into the shared GPU visibility table; false when the
    // table cannot hold the sets, so partly hidden batches stay undrawn.
    /* @internal */ protected readonly _frameVisibility = new FrameEntityVisibility();
    /* @internal */ protected _gpuVisibility = false;
    // The selection and its highlight meshes, kept across frames so a frame of an
    // unchanged selection does no work per selected entity (#9835).
    /* @internal */ protected readonly _selection = new SelectionSnapshot();
    /* @internal */ protected readonly _selectionHighlight = new SelectionHighlight();

    // One-shot log guard — prints Y-up clip bounds on first section-enable so
    // users can confirm the slider is operating on the intended range.
    /* @internal */ protected _loggedSectionBounds: boolean = false;

    // One 336-byte buffer serves all frame batches/meshes (84 floats including RTE lanes).
    /* @internal */ protected readonly uniformScratch = new Float32Array(MESH_UNIFORM_FLOATS);
    /* @internal */ protected readonly uniformScratchU32 = new Uint32Array(this.uniformScratch.buffer, MESH_FLAGS_BYTE_OFFSET, 4);
    // overrideParams: full entity anchor for clipping, plus colour-override mode (#6076).
    /* @internal */ protected readonly uniformOverrideU32 = new Uint32Array(this.uniformScratch.buffer, MESH_UNIFORM_OFFSET.overrideParams * 4, 4);

    // What the last render() actually clipped, so the GPU picker can mirror it and section/crop-clipped
    // geometry stays unpickable, not just invisible. Updated every render; read by pick()/pickRect(). null = nothing clipped that frame.
    /* @internal */ protected _activePickSection: { normal: [number, number, number]; distance: number; flipped: boolean } | null = null;
    /* @internal */ protected _activePickClipBox: ClipBox | null = null;
    /* @internal */ protected _sectionExcludedIds: ReadonlySet<number> = new Set();
    /** Snapshot of the extra planes the last frame clipped against (#7545), mirrored by the pickers. */
    /* @internal */ protected _activePickExtraPlanes: ExtraClipPlane[] | null = null;
    /* @internal */ protected readonly _pickClipRevision = new PickClipRevision(); // see getPickClipRevision()
    /* @internal */ protected readonly pickSources = new PickSourceRevision(); // point clouds and source curves in getPickGeometryRevision() (#9029, #9030)
    /* @internal */ protected _sectionFrameInput: SectionFrameInput | null = null;
    /* @internal */ protected readonly gpuTessellation: RendererGpuTessellation;
    /* @internal */ protected readonly _recoveryHost: RendererLifecycleHost;
    /* @internal */ protected readonly _pointCloudStreamHost: PointCloudStreamHost;
    constructor(canvas: HTMLCanvasElement, { rasterHdr = false, gpuTessellation = false }: { rasterHdr?: boolean; gpuTessellation?: boolean } = {}) {
        this.rasterHdr = rasterHdr; this.gpuTessellation = new RendererGpuTessellation(gpuTessellation);
        this.canvas = canvas; this.canvasCssSize = new CanvasCssSize(canvas);
        this.device = new WebGPUDevice(); this.camera = new Camera();
        this.scene = new Scene(() => this.requestRender(), (withInstanced) => this.picker?.canPickLanes(withInstanced) === true, (error) => this.reportUploadLoss(error));
        this.pickingManager = new PickingManager(this.camera, this.scene, null, this.canvas, (meshData: MeshData) => this.createMeshFromData(meshData));
        this.pickingManager.setAnnotationPickProvider((x, y, width, height, options, clip) => this.parkedPipeline ? null : this.overlays.annotationPicker.pick(this.camera, x, y, width, height, options, clip));
        this.pickingManager.setPickSourceRevision(() => this.pickSources.identityRevision());
        this.raycastEngine = new RaycastEngine(this.camera, this.scene, this.canvas);
        this.raycastEngine.viewStampExtra = () => String(this._pickClipRevision.revision); // a section change exposes other surfaces
        this._recoveryHost = this.createRecoveryHost();
        this._pointCloudStreamHost = this.createPointCloudStreamHost();
    }

    /* @internal */ protected readonly deviationContext = (): DeviationComputeContext => ({ device: this.device, scene: this.scene, pointCloudRenderer: this.pointCloudRenderer, requestRender: () => this.requestRender() });

    /** The frame hosts, built once. Every field is read through `owner`: the constructor assigns some of them later, and recovery replaces the device. */
    /* @internal */ protected readonly _frameVisibilityHost: RendererFrameVisibilityHost = this.createFrameVisibilityHost();
    /* @internal */ protected readonly _framePassesHost: RendererFramePassesHost = this.createFramePassesHost();
    /* @internal */ protected readonly _frameEncodeHost: DrawingBufferHost & RendererMainPassHost & RendererFramePostHost = this.createFrameEncodeHost();

    /** Built once; every field reads the live Renderer, because recovery replaces the device and the layer can change mid-pick. */
    /* @internal */ protected readonly _pickingHost: RendererPickingHost = this.createPickingHost();
}
