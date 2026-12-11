/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { LineVertices } from './section-2d-line-buffer.js';
import { bindSectionExclusions, emptyBindGroup, sectionExclusions } from './section-exclusions.js';
import { PickClipRevision } from './pick-clip-revision.js';
import { PickSourceRevision } from './pick-source-revision.js';
import { RendererGpuTessellation } from './renderer-gpu-tessellation.js';
/**
 * The `Renderer` and the surface both package entries publish. The root entry
 * (`index.ts`) adds point-cloud rendering and scan deviation on top;
 * `core.ts` (`@ifc-lite/renderer/core`) publishes this module alone, so a
 * mesh-only consumer's bundle never contains the point-cloud pipelines.
 * Keep point-cloud VALUE imports out of this module: the two collaborators
 * the Renderer constructs are reached through `point-cloud-support.ts`.
 */

export { WebGPUDevice, ADAPTER_REQUEST_TIMEOUT_MS, prewarmAdapterWithTimeout, requestAdapterWithTimeout } from './device.js';
export type { AdapterInfoSnapshot } from './device.js';
export { RenderPipeline } from './pipeline.js';
export { Camera } from './camera.js';
// The MEASURED surface `getScene()` publishes — see its docs.
export type { SceneContents, SceneInstancedPiece } from './scene-contents.js';
export { decodeSceneSnapshot, sceneSnapshotPolicyCompatible, type CompactSnapshotSource, type SceneCaptureCallback, type SceneCaptureDrop, type SceneSnapshot, type SceneSnapshotCompactPage } from './scene-snapshot.js'; export { encodeSceneSnapshot, encodeSceneSnapshotInSlices } from './scene-snapshot-encode.js';
export { reorderSnapshotPieces } from './scene-snapshot-batches.js';
export { appearanceSourceTriangle, expandAppearanceCorners, equivalentAppearanceGeometry } from './appearance-uvs.js';
export { sameCompanionParts } from './appearance-companions.js';
export { invertAppearancePartition, validateAppearancePartition, type AppearancePreview, type AppearanceOwner, type AppearanceToken, type AppearanceChange, type AppearancePartition, type AppearancePartitionPart } from './appearance-preview.js';
import { deferOpaqueVisibilityFrame, setFrameLeadCommands } from './opaque-visibility-pass.js';
import type { AppearancePreview } from './appearance-preview.js';
import { createReferenceImageManager } from './reference-image-host.js';
export type { ReferenceImages, ReferenceImageInput, ReferenceImageHit, ReferenceCorners } from './reference-image-types.js';
import { CanvasCssSize, MAX_DRAWING_BUFFER_PIXEL_RATIO, measureDrawingBuffer, resizeRendererViewport } from './renderer-viewport.js';
import { flushMeshUniforms, stageMeshUniforms } from './mesh-uniform-arena.js';
export type { ProjectionMode } from './camera-state.js';
export type { InteractionMode } from './camera-controls.js';
export { pickFitPolicy } from './camera-fit-policy.js';
export type { FitPolicy, FitPolicyKind, Bounds3, PickFitPolicyOptions } from './camera-fit-policy.js';
// `Scene` is NOT exported: an exported class republishes every method `SceneContents` above just froze.
export { Picker } from './picker.js';
export { MathUtils } from './math.js';
// The orthonormal camera basis `MathUtils.lookAt` renders through, exposed so
// that a consumer which has to reconstruct the on-screen frame outside the
// renderer derives it from the same substitution the picture used, instead of
// recomputing `cross(forward, up)` and inventing its own answer for a
// degenerate `up` (#2467 made this call inside the package; the Cesium overlay
// is the same situation from outside it).
export { viewBasis } from './math.js';
export { SectionPlaneRenderer } from './section-plane.js';
// `Section2DOverlayRenderer` is NOT exported: `Renderer.setLineOverlay` and the section cap drive it from inside. Its types below stay published.

// IfcAnnotation overlay pipelines (3D world-space). Self-contained — caller
// passes a GPUDevice + presentation format and invokes `.render(pass, viewProj)`
// from inside an RGBA-blended pass. See packages/renderer/src/symbolic-overlay-pipelines.ts.
export {
  SymbolicFillPipeline,
  SymbolicTextPipeline,
  type SymbolicFillInput,
  type SymbolicTextInput,
} from './symbolic-overlay-pipelines.js';
export { SymbolicTextAtlas } from './symbolic-text-atlas.js';

// Section cap styling (hatch pattern ids + default colours). The cap itself
// is now rendered by Section2DOverlayRenderer's fill pass; this module just
// holds the styling primitives shared with the store and UI.
export * from './renderer-exports.js';
export * from './types.js';
export type { OverlayTheme, Rgba as OverlayThemeRgba } from './overlay-theme.js';
export { DEFAULT_OVERLAY_THEME } from './overlay-theme.js';
import { DEFAULT_OVERLAY_THEME, type OverlayTheme } from './overlay-theme.js';
export type { Ray, Vec3, Intersection } from './raycaster.js';
export type { SnapTarget, SnapOptions, EdgeLockInput, MagneticSnapResult } from './snap-detector.js';
export type { ScreenCornerSnapOptions, ScreenCornerCandidate } from './snap-screen-corners.js';
export type { ScreenCornerMarkers } from './screen-corner-markers.js';
export type { SourceCurveIdentity, SourceSnapCurve } from './source-curve-snap.js';

// Extracted manager classes. `PickingManager` is NOT exported: its constructor
// takes the now-internal `Scene`, so nobody outside could build one anyway.
export type { PointPickProvider } from './picking-manager.js';
export { resolveContributionThresholdPx, projectedAabbRadiusPx } from './contribution-cull.js';
export type { ContributionCullOptions, CullCameraState } from './contribution-cull.js';
export { chunkCellKey, bucketBaseKeyFor, DEFAULT_CHUNK_CELL_SIZE } from './chunk-grid.js';
export type { SpatialChunkingConfig, ChunkAnchorSource } from './chunk-grid.js';
export { resolveDrawStreamConfig, DEFAULT_DRAW_STREAM_CONFIG, DRAW_STREAM_CONFIG_KEYS, type DrawStreamConfig, type DrawStreamOverrides } from './draw-stream-config.js';
export { selectEvictions, MIN_EVICTION_AGE_FRAMES } from './residency.js';
export type { ResidencyShell, ColdGeometryProvider } from './residency.js';
export { simplifyIndicesByClustering, lodCellSizeForBounds, LOD_MIN_TRIANGLES, LOD_CELL_FRACTION } from './lod-simplify.js';
export { quantizeInterleaved, octEncode, octDecode, QUANT_STEP, MAX_QUANT_EXTENT, QUANT_BYTES_PER_VERTEX } from './quantize.js';
export type { QuantizedVertexData } from './quantize.js';
export { sumResidentGpuBytes } from './render-stats.js'; export type { RendererColorFrame } from './renderer-color-readback.js';

// The hide/isolate rule and its change detection, shared with consumers that
// render the model outside this package's pipeline (the Cesium world view,
// #2578) and so must reach the same verdict the viewport does.
export { isEntityVisible } from './entity-visibility.js';
// Alpha constants the Cesium world view must match, since it renders the model
// through its own glTF pipeline rather than this one (#2591).
export { DEFAULT_GHOST_ALPHA, OPAQUE_ALPHA_CUTOFF } from './overlay-routing.js';
export { DEFAULT_MIN_CAST_ALPHA } from './shadow-occluders.js';
export { VisibilityEpochTracker } from './visibility-epoch.js';
export type { FrameStats, ResidentGpuBytes } from './render-stats.js'; export type { RenderTargetBytes } from './render-target-bytes.js'; // GPU timing is opt-in (#6975).
export { decideTimingMode, passDurationsMs, frameTotalMs, aggregateFrameTimings } from './frame-timing.js';
export type { TimingMode, TimingModeRequest, PassTimingSample, FrameTimingReport } from './frame-timing.js';
export { computeDurationStats, nsToMs, isNegativeDelta } from './frame-timing-stats.js';
export type { DurationStats } from './frame-timing-stats.js';
export { GpuFrameTimingRecorder, hasTimestampQueryFeature } from './frame-timing-gpu.js';
export { createCpuFrameTicker } from './frame-timing-cpu.js';
export type { CpuFrameTicker } from './frame-timing-cpu.js';
export { RaycastEngine } from './raycast-engine.js';
export type { RenderDegradationInfo } from './render-degradation.js';
export { PointPicker, decodePickSample } from './point-picker.js';
export type { PointPickNode, DecodedPickSample } from './point-picker.js';
export type { PointPickSizing } from './picker.js';

// Point cloud rendering (Phase 0: IFCx inline; Phase 1+: streaming LAS/LAZ).
// The `PointCloudRenderer` / `PointRenderPipeline` classes are exported by the
// root entry only (index.ts); the types stay here for the Renderer's methods.
export * from './gaussian/gaussian-public.js';
import { GaussianSplatLayer, type GaussianSplatApi } from './gaussian/gaussian-splat-layer.js';
import { unionBounds } from './gaussian/gaussian-frame.js';
export type {
    PointCloudAssetHandle,
    PointCloudRenderOptions,
    PointColorMode,
    PointSizeMode,
    ResolvedSectionPlane as PointResolvedSectionPlane,
} from './pointcloud/point-cloud-renderer.js';
export type {
    PointCloudChunkInput,
    PointCloudNode,
    PointCloudNodeMeta,
} from './pointcloud/point-cloud-node.js';
export type { GpuUploadOutcome } from './gpu-upload-guard.js';
export type { DeviceRecoveryFailureReason, DeviceRecoveryOmission, DeviceRecoveryResult } from './device-recovery.js';
import { modelPlacementBounds, sceneMeshBounds } from './model-placement-bounds.js';
import { configureRendererGpuTiming, readRendererGpuTiming, releaseRendererGpuTiming, beginRendererGpuTiming, renderPassTimestampWrites, submitRendererGpuTiming } from './renderer-frame-timing.js';
import { WebGPUDevice, type AdapterInfoSnapshot } from './device.js';
import { RenderPipeline } from './pipeline.js';
import { ensureMeshUniform } from './mesh-uniform-resources.js';
import { Camera } from './camera.js';
import { Scene, type InstancedTemplateGPU } from './scene.js';
import { remapOverrideColors } from './scene-derived-batches.js';
import type { SceneContents } from './scene-contents.js';
import { Picker } from './picker.js';
import { FrameDepthProbe } from './frame-depth-probe.js';
import { reportableItemId } from './pick-resolve.js';
import { viewBasis } from './math.js';
import type { Vec3 as Vec3Type } from './types.js';
import { isRteAabbVisible, rteFrustum, sourceFrustumFromRte } from './rte-frustum.js';
import type { MeshData } from '@ifc-lite/geometry';
import type {
    RenderOptions,
    PickOptions,
    PickResult,
    PickClipState,
    ClipBox,
    ExtraClipPlane,
    Mesh,
    BatchedMesh,
} from './types.js';
import { VisualEnhancementResolver, livePostEffects } from './visual-enhancement.js';
import { packClipBox } from './clip-box.js';
import { resolveSectionPlaneFrames, type SectionFrameInput, type SectionPlaneFrame } from './section-plane-frames.js';
import {
    MESH_FLAGS_BYTE_OFFSET,
    MESH_FLAG_RTE_DRAWABLE,
    MESH_UNIFORM_FLOATS,
    MESH_UNIFORM_OFFSET,
    packRteCameraOrigin,
    packRteFragmentSpace,
    packSectionPlaneLanes,
} from './mesh-rte-uniforms.js';
import { packMeshMaterial } from './mesh-material.js';
import type { CutPolygon2D, DrawingLine2D, LineOverlayChannel, LineOverlayOptions } from './section-2d-overlay.js';
import type { SymbolicFillInput, SymbolicTextInput } from './symbolic-overlay-pipelines.js';
import { RendererOverlays } from './renderer-overlays.js';
import { resolveSectionPlaneFrame } from './render-section-plane.js';
import type { Intersection } from './raycaster.js';
import type { SnapTarget, SnapOptions, EdgeLockInput, MagneticSnapResult } from './snap-detector.js';
import { PickingManager } from './picking-manager.js';
import { RaycastEngine } from './raycast-engine.js';
import type { CpuGeometryVisitor } from './cpu-geometry-visit.js';
import { RenderDegradationMonitor, type RenderDegradationInfo } from './render-degradation.js';
import { PostPassChain } from './post-pass-chain.js';
import { buildSelectionOutlineFrame, hoverSources } from './selection-outline-frame.js';
import { HoverMeshCache } from './hover-mesh-cache.js';
import { HoverBatches, indexedBatchesHolding } from './batch-highlight.js';
import { drawSelectionHighlights } from './selection-highlight-draw.js';
import { addMergedSelectionMeshes } from './selection-hydration.js';
import { recordSelectionSource } from './selection-hydration-order.js';
import { SelectionHighlight, SelectionSnapshot } from './selection-highlight.js';
import { InteractionEffectsGovernor } from './interaction-effects-governor.js';
import { resolveOpaqueDrawMode } from './opaque-draw-variants.js'; import { sortOpaqueFrontToBack } from './opaque-draw-order.js'; import { renderTargetBytes, type RenderTargetBytes } from './render-target-bytes.js';
import { LastingVisibility, VisibilityEpochTracker } from './visibility-epoch.js';
import { isEntityVisible } from './entity-visibility.js';
import { ModelBoundsTracker, type ModelBoundsBox } from './model-bounds-tracker.js';
import { resolveContributionThresholdPx, projectedAabbRadiusPx, projectedInstancedRadiusPx, type CullCameraState } from './contribution-cull.js';
import { drawBatchIndices, partDraw, PartDraw, type LodPart } from './lod-parts.js';
import { FullDetailBatches, fullDetailParts } from './full-detail-batches.js';
import type { FrameStats } from './render-stats.js';
import { SkyPass } from './sky-pass.js';
import { rasterSceneShader } from './shaders/color-transfer.wgsl.js';
import { skyShaderSource } from './shaders/sky.wgsl.js';
import { resolveEnvironment } from './environment.js';
import { ShadowPass, resolveShadowMapResolution } from './shadow-pass.js';
import { fitSunLightMatrix, cameraFrustumFocusCorners, resolveShadowNormalBiasMetres, shadowReceiverDepthBias, shadowTexelWorld } from './shadow-light-matrix.js';
import { collectShadowOccluders } from './shadow-occluders.js';
import { drawInstanceRuns, uploadInstancedRteDeltas, type InstanceRun } from './instanced-rte.js';
import { INSTANCED_RTE_DELTA_SLOT } from './instanced-vertex-layout.js';
import { POOL_VIEW_SHADOW, type GpuInstancePool } from './gpu-instance-pool.js';
import { poolCullParams } from './gpu-instance-cull.js';
import { shadowOccluderBatches } from './shadow-occluder-batches.js';
import { batchForWholeDraw, pushSplit } from './residency.js';
import { BatchVisibilityCache, batchEntities, canFilterOnGpu } from './batch-visibility.js';
import { FrameEntityVisibility, MESH_FLAG_ENTITY_VISIBILITY } from './entity-visibility-table.js';
import { captureRendererScreenshot } from './renderer-screenshot.js';
import { traceRendererColorFrameEncoder, beginRendererColorFrameCapture, cancelRendererColorFrame, discardRendererColorFrameReadback, encodeRendererColorFrameCapture, requestRendererColorFrame, retryRendererColorFrame, settleRendererColorFrameCapture, type RendererColorFrame, type RendererColorFrameCapture } from './renderer-color-readback.js';
import { shouldRouteMeshTransparent, shouldRouteBatchTransparent, DEFAULT_GHOST_ALPHA } from './overlay-routing.js';
import { batchEntityIdAnchor, batchHasColorOverride, packOverrideParams } from './entity-color-table.js';
import { XRayAlpha, XRayEpochTracker, type AlphaBatchLike } from './xray-alpha.js';
import { PartialBatchRequests } from './partial-batch-requests.js';
import { uploadIndividualMesh, type IndividualMeshFrame } from './individual-mesh-upload.js';
import type { PointCloudRenderer, PointCloudAssetHandle, PointCloudRenderOptions } from './pointcloud/point-cloud-renderer.js';
import type { RasterResolve, RasterResolveOptions } from './raster-resolve.js';
export type { RasterResolveOptions, RasterToneMapping } from './raster-resolve.js';
import { createLazyDeviationComputer, createLazyPointCloudRenderer, mergePendingPointCloudOptions, pointCloudSupport, pointCloudsUnavailableError } from './point-cloud-support.js';
import { preloadGpuCodecRuntime } from './gpu-codec-loader.js';
import { appendPointCloudChunk as appendPointCloudChunkImpl, beginPointCloudStream as beginPointCloudStreamImpl, endPointCloudStream as endPointCloudStreamImpl, removePointCloudAsset as removePointCloudAssetImpl, removePointCloudChunk as removePointCloudChunkImpl, type PointCloudStreamHost } from './pointcloud/point-cloud-stream-lifecycle.js';
import type { PointCloudAsset } from '@ifc-lite/geometry';
import type { DeviationComputer, DeviationComputeContext, DeviationComputeOptions, DeviationComputeResult } from './deviation/deviation-computer.js';
export type { DeviationAssetStats } from './deviation/deviation-readback.js';
import type { DeviationAssetStats } from './deviation/deviation-readback.js';
import type { DeviationDistances } from './deviation/deviation-statistics.js';
export type { DeviationAssetRange, DeviationAssetSummary, DeviationAsyncOptions, DeviationDistances, DeviationHistogram, DeviationHistogramRange, DeviationStatistics, DeviationStatisticsOptions, DeviationToleranceShare } from './deviation/deviation-statistics.js';
import { runGuardedGpuUpload, isDeviceLossThrow, type GpuUploadOutcome } from './gpu-upload-guard.js';
import { cancelDeferredQuantizedProbe, deferRendererQuantizedBatches, enableRendererQuantizedBatches, flushDeferredQuantizedProbe } from './quantized-lifecycle.js';
import { recoverRendererDevice, rendererDestroyedError, rendererDeviceLostError, type DeviceRecoveryOmission, type DeviceRecoveryResult, type RendererRecoveryHost } from './device-recovery.js';
import type { ReleasedSceneRebuild } from './released-scene-recovery.js';
import type { StreamFrameStats } from './draw-stream.js';
import { RendererDrawStream } from './draw-stream-frame.js';
import type { DrawStreamConfig } from './draw-stream-config.js';
import { computeNativeTransparentSplitDepth, encodeExternalTileLayer, pickRectWithExternalTileLayer, pickWithExternalTileLayer, spliceExternalOpaqueBeforeTransparent, type ExternalTileLayer } from './external-tile-layer.js';

/**
 * Main renderer class
 */
export class Renderer {
    private device: WebGPUDevice;
    private pipeline: RenderPipeline | null = null;
    private camera: Camera;
    private scene: Scene;
    private picker: Picker | null = null; private pickerReady = false;
    private depthProbe: FrameDepthProbe | null = null; // #8769: the last frame's depth under a point
    private canvas: HTMLCanvasElement; private readonly canvasCssSize: CanvasCssSize; // frame-loop layout reads (renderer-viewport.ts)
    // The overlay theme (#5484), kept so a pre-init `setOverlayTheme` call
    // (and a later re-init) still lands — `init()` re-applies it to `pipeline`.
    private overlayTheme: OverlayTheme = DEFAULT_OVERLAY_THEME;
    /**
     * Section-plane gizmo, 2D section drawing/cap, and the standalone 3D line
     * + symbolic annotation overlays (issue #2425). Created here rather than in
     * `init()` so a pre-init `setOverlayTheme` still lands — the GPU
     * objects inside stay null until `init()` calls `overlays.init()`.
     */
    private readonly overlays = new RendererOverlays({
        getModelBounds: () => this.getModelBounds(),
        expandModelBoundsWithFlatVertices: (positions, stride) =>
            this.modelBoundsTracker.expandWithFlatVertices(positions, stride),
        expandModelBoundsWithAnchoredLineVertices: (positions, origin, stride) =>
            this.modelBoundsTracker.expandWithAnchoredVertices(positions, origin, stride),
        syncCameraSceneBounds: () => { const next = this.modelBoundsTracker.resolveOverlayCameraBounds(this.camera.getSceneBounds()); if (next) this.camera.setSceneBounds(next, { preservePerspectivePick: true }); },
        requestRender: () => this.requestRender(),
    });
    private readonly referenceImages = createReferenceImageManager(this);
    getReferenceImages(): import('./reference-image-types.js').ReferenceImages { return this.referenceImages; }
    // Ambient occlusion, separation lines and eye-dome lighting (post-pass-chain.ts),
    // created on the first rendered frame.
    private postPasses: PostPassChain | null = null;
    private rasterResolve: RasterResolve | null = null;
    private rasterResolveOptions: RasterResolveOptions = {};
    private readonly rasterHdr: boolean;
    /** GPU copies of the hovered entity for the hover outline (#5390); see hover-mesh-cache.ts. */
    private readonly hoverMeshes = new HoverMeshCache();
    private readonly hoverBatches = new HoverBatches();
    private readonly fullDetail = new FullDetailBatches(); // highlighted entities' batches: never LOD1 or HLOD, so the highlight ties with them
    private readonly warnedHighlightUploads = new Set<string>();
    /** Device px per CSS px in the drawing buffer; CSS-px sizes scale by it (#5383). */
    private pixelRatio = 1;
    private maxPixelRatio = MAX_DRAWING_BUFFER_PIXEL_RATIO;
    private readonly interactionEffects = new InteractionEffectsGovernor();
    // Procedural sky background — created lazily on the first frame that
    // enables it (most sessions never do).
    private skyPass: SkyPass | null = null;
    // Sun shadow-map depth pre-pass (#2670, Phase 2) — created lazily on the
    // first frame that enables `RenderOptions.sunShadows`. Off by default.
    private shadowPass: ShadowPass | null = null;
    // Whether the shadow map was wired into the environment bind group last
    // frame — lets a toggle-off write `enabled = 0` and drop the depth view
    // exactly once instead of every frame.
    private shadowsWired = false;
    private shadowScratch = new Float32Array(24); // lightViewProj(16) + params(4) + params2(4)
    private edlOptions: { enabled: boolean; strength: number; radiusPx: number; highQuality: boolean } = {
        enabled: false,
        strength: 1,
        radiusPx: 1,
        highQuality: true,
    };
    private pointCloudRenderer: PointCloudRenderer | null = null; private pendingPointCloudOptions: import('./pointcloud/point-cloud-renderer.js').PointCloudRenderOptions | null = null;
    private pointCloudStreamEpoch = 0;
    private pointCloudStreamEpochs = new Map<number, number>(); // handle id → epoch; cleanup rebuilds `{ id }`, cleared per epoch
    private pointCloudNextHandleId = 1; // watermark carried across teardown() so a replacement never reissues an id
    /** Set true at the end of the LATEST `init()`; gates `whenReady()` and
     * `isReady()`. Revoked synchronously by `init()` and by `destroy()`, and
     * overridden (not cleared) by a device loss — see `deviceLost`, which the
     * two readiness methods consult alongside this flag because the loss can
     * land in the middle of the init that is about to set it.
     */
    private ready = false;
    private readyWaiters: Array<{ resolve: () => void; reject: (reason: Error) => void }> = [];

    /**
     * Set by the public `destroy()`, cleared synchronously by `init()`. It is
     * the difference between "not ready YET" and "never going to be ready":
     * `whenReady()` parks for the first and rejects for the second.
     *
     * Without it a caller parked across the teardown waits forever, because
     * nothing after `destroy()` will ever reach `markReady()` — the host's
     * remount builds a NEW Renderer rather than re-initialising this one. The
     * private `teardown()` deliberately does NOT set it: the teardown
     * `initOnce()` runs on the previous init's objects is part of an init that
     * IS going to publish readiness, and its waiters must survive to be flushed.
     */
    private destroyed = false;

    /**
     * The tail of the GPU lifecycle queue. `init()` and `recoverDevice()` chain
     * onto this rather than running immediately, so overlapping calls cannot
     * both mutate the shared device/pipeline fields while one is awaiting its
     * adapter. Always settled fulfilled — a rejected operation is swallowed
     * HERE (never for its caller) so one failure cannot deadlock later work.
     */
    private initChain: Promise<void> = Promise.resolve();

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
    private initGeneration = 0;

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
    private deviceLost = false;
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
    private deviceLostGeneration: number | null = null;
    /** Retained so a listener registered AFTER the loss still learns of it. */
    private deviceLostInfo: { message: string; reason: string } | null = null;
    private deviceLostListeners = new Set<(info: { message: string; reason: string }) => void>();
    private deviceLossSequence = 0;
    private readonly recovery = {
        inFlight: null as Promise<DeviceRecoveryResult> | null, lostReferenceImages: false, quantizedBatchesRequested: false, omissions: new Set<DeviceRecoveryOmission>(), pointCloudOptions: null as PointCloudRenderOptions | null, replacementLostInfo: null as { message: string; reason: string } | null, releasedRebuild: null as ReleasedSceneRebuild | null, initStartedGeneration: 0,
    };
    /** BIM ↔ scan deviation: owns the compute pipeline + its BVH cache. Null under `@ifc-lite/renderer/core`. */
    private deviationComputer: DeviationComputer | null = pointCloudSupport()?.createDeviationComputer() ?? null;
    private readonly gaussianLayer = new GaussianSplatLayer({ lifetime: () => ({ ready: this.isReady(), lost: this.deviceLost, disposed: this.destroyed, generation: this.initGeneration }), // #8564
        rasterHdr: () => this.rasterHdr, device: () => this.getGPUDevice(), adapter: () => this.device.getAdapter(), modelTranslation: (i) => this.scene.getModelTranslation(i), requestRender: () => this.requestRender(),
        extentChanged: (b) => this.camera.setDepthOnlyBounds(b && { min: { x: b.min[0], y: b.min[1], z: b.min[2] }, max: { x: b.max[0], y: b.max[1], z: b.max[2] } }) }); // depth range only; never model/fit bounds
    private readonly visualEnhancementResolver = new VisualEnhancementResolver();

    // Model bounds for fitToView, section planes, camera. The value itself
    // lives in ModelBoundsTracker (issue #2425) so the four writers — point
    // cloud upload, mesh load, overlay upload, and the public setModelBounds —
    // share one owner instead of a private field. Camera notification stays at
    // the call sites: they do not all push under the same policy.
    private readonly modelBoundsTracker = new ModelBoundsTracker({
        meshBounds: () => this.computeMeshBounds(),
        pointCloudBounds: () => this.pointCloudRenderer?.getBounds() ?? null,
    });

    /** Read-only view of the tracked scene AABB (live reference, not a copy). */
    private get modelBounds(): ModelBoundsBox | null {
        return this.modelBoundsTracker.get();
    }

    // Composition: delegate to extracted managers
    private pickingManager: PickingManager;
    private raycastEngine: RaycastEngine;

    // Error rate limiting (log at most once per second). -Infinity, not 0:
    // performance.now() is below 1000 during the first second of page life, so
    // a 0 start would silently suppress the FIRST render/device-loss error —
    // exactly the evidence worth keeping.
    private lastRenderErrorTime: number = -Infinity;
    private readonly RENDER_ERROR_THROTTLE_MS = 1000;
    /**
     * Consecutive frames that threw a non-device error and were degraded.
     * Reset by any frame that completes. Gates the self-retry in `render()`'s
     * catch — see there for why it is a retry budget and not a latch — and,
     * since #2417, the persistent-degradation report as well. Both readings
     * depend on the reset: this is the length of the CURRENT unbroken run of
     * failures, never a session total (`_renderErrorCount` is that, and using
     * it for either purpose would count failures the viewport recovered from).
     */
    private consecutiveDegradedFrames = 0;
    /**
     * How many consecutive degraded frames may re-request themselves. Three is
     * a blink at 60 Hz — enough for a transient host-memory spike to clear
     * without the user touching anything, far too few to matter as wasted work
     * if it does not. Beyond it the viewport goes quiet rather than spinning,
     * and the next interaction/stream/animation drives it as normal.
     */
    private readonly MAX_DEGRADED_SELF_RETRIES = 3;
    /**
     * Decides when degrading has stopped being transient (issue #2417). The
     * non-latching branch is correct per occurrence and blind in aggregate: a
     * failure that never clears leaves a wedged viewport that looks, from
     * outside, exactly like one that recovered. Fires once per session.
     */
    private readonly renderDegradation = new RenderDegradationMonitor();
    private persistentDegradationListeners = new Set<(info: RenderDegradationInfo) => void>();
    /**
     * Set by `containFrameThrow` for the frame currently in flight, cleared by
     * `render()` before each one.
     *
     * Needed because the encode region's catch is INSIDE `renderFrame()`, and
     * it swallows its throw: a frame that failed there returns to `render()`
     * perfectly normally, so "did not throw" is not the same question as "did
     * not fail". Without this flag `render()` reads it as a completed frame and
     * resets `consecutiveDegradedFrames` on the very next line — which makes
     * `++count <= MAX_DEGRADED_SELF_RETRIES` true on EVERY encode failure, so
     * the retry budget never exhausts and a persistently failing encode path
     * re-requests one throwing frame per rAF forever. It also caps the run
     * length at 1, so no persistent-degradation report could ever fire for the
     * region this PR exists to cover.
     */
    private frameContainedThrow = false;

    // Diagnostic counters for mobile debugging
    private _renderCallCount: number = 0;
    private _renderSkipCount: number = 0;
    /** Snapshot of the last completed render() — see getFrameStats(). */
    private _lastFrameStats: FrameStats | null = null;
    /** Flat-batch draw stream (draw-stream.ts): takes the plain opaque batches once the batch set settles. */
    private readonly drawStream = new RendererDrawStream(); private externalTileLayer: ExternalTileLayer | null = null;
    private _renderErrorCount: number = 0;
    private _lastRenderError: string = '';
    // Dirty flag: set by requestRender(), consumed by the animation loop.
    // Centralises all render scheduling — callers never call render() directly.
    private _renderRequested: boolean = false;

    // ─── Visibility-change bookkeeping (per-frame perf + leak fixes) ─────────
    // Hide/isolate changes are detected by CONTENT (snapshot compare in the
    // tracker), so callers may either mutate the same Set in place or pass a
    // fresh Set per frame — see the RenderOptions.hiddenIds contract.
    // `_visibilityVersion` drives the per-batch visibility cache;
    // `_partialBatchEpoch` additionally folds colour-override and X-Ray changes
    // so the partial sub-batch cache fast path stays correct.
    private readonly _visibilityEpochs = new VisibilityEpochTracker(); private readonly _markerVisibility = new LastingVisibility(); // corner markers ignore capture frames (#12126)
    private readonly _xrayEpochs = new XRayEpochTracker();
    private _visibilityVersion: number = 0;
    private _partialBatchEpoch: number = 0;
    private _xrayAlpha: XRayAlpha | null = null;
    private _xrayAlphaEpoch: number = -1;
    private _lastColorOverrideGen: number = -1;
    private _xrayVersion: number = 0;
    private _lastHadPartialSources: boolean = false;
    // Per-batch hide/isolate class for the current visibility epoch, shared by
    // the colour and shadow passes (batch-visibility.ts, #10264 S2).
    private readonly _batchVisibility = new BatchVisibilityCache();
    // This frame's write into the shared GPU visibility table; false when the
    // table cannot hold the sets, so partly hidden batches stay undrawn.
    private readonly _frameVisibility = new FrameEntityVisibility();
    private _gpuVisibility = false;
    // The selection and its highlight meshes, kept across frames so a frame of an
    // unchanged selection does no work per selected entity (#9835).
    private readonly _selection = new SelectionSnapshot();
    private readonly _selectionHighlight = new SelectionHighlight();

    // One-shot log guard — prints Y-up clip bounds on first section-enable so
    // users can confirm the slider is operating on the intended range.
    private _loggedSectionBounds: boolean = false;

    // One 336-byte buffer serves all frame batches/meshes (84 floats including RTE lanes).
    private readonly uniformScratch = new Float32Array(MESH_UNIFORM_FLOATS);
    private readonly uniformScratchU32 = new Uint32Array(this.uniformScratch.buffer, MESH_FLAGS_BYTE_OFFSET, 4);
    // overrideParams: full entity anchor for clipping, plus colour-override mode (#6076).
    private readonly uniformOverrideU32 = new Uint32Array(this.uniformScratch.buffer, MESH_UNIFORM_OFFSET.overrideParams * 4, 4);

    // What the last render() actually clipped, so the GPU picker can mirror it and section/crop-clipped
    // geometry stays unpickable, not just invisible. Updated every render; read by pick()/pickRect(). null = nothing clipped that frame.
    private _activePickSection: { normal: [number, number, number]; distance: number; flipped: boolean } | null = null;
    private _activePickClipBox: ClipBox | null = null;
    private _sectionExcludedIds: ReadonlySet<number> = new Set();
    /** Snapshot of the extra planes the last frame clipped against (#7545), mirrored by the pickers. */
    private _activePickExtraPlanes: ExtraClipPlane[] | null = null;
    private readonly _pickClipRevision = new PickClipRevision(); // see getPickClipRevision()
    private readonly pickSources = new PickSourceRevision(); // point clouds and source curves in getPickGeometryRevision() (#9029, #9030)
    private _sectionFrameInput: SectionFrameInput | null = null;
    private readonly gpuTessellation: RendererGpuTessellation;
    constructor(canvas: HTMLCanvasElement, { rasterHdr = false, gpuTessellation = false }: { rasterHdr?: boolean; gpuTessellation?: boolean } = {}) {
        this.rasterHdr = rasterHdr; this.gpuTessellation = new RendererGpuTessellation(gpuTessellation);
        this.canvas = canvas; this.canvasCssSize = new CanvasCssSize(canvas);
        this.device = new WebGPUDevice(); this.camera = new Camera();
        this.scene = new Scene(() => this.requestRender(), (withInstanced) => this.picker?.canPickLanes(withInstanced) === true);
        this.pickingManager = new PickingManager(this.camera, this.scene, null, this.canvas, (meshData: MeshData) => this.createMeshFromData(meshData));
        this.pickingManager.setAnnotationPickProvider((x, y, width, height, options, clip) => this.overlays.annotationPicker.pick(this.camera, x, y, width, height, options, clip));
        this.raycastEngine = new RaycastEngine(this.camera, this.scene, this.canvas);
        this.raycastEngine.viewStampExtra = () => String(this._pickClipRevision.revision); // a section change exposes other surfaces
    }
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
        // Revoke readiness SYNCHRONOUSLY, before the body is queued. Everything
        // below runs in a later microtask (or, for a queued call, only after the
        // one ahead of it settles), so leaving `ready` set would let
        // `renderer.init(); await renderer.whenReady();` resolve immediately
        // against the GPU objects this init is about to destroy — the very
        // hazard the re-arm inside `initOnce()` exists to prevent. On a first
        // init there is nothing to invalidate and this is a no-op.
        const generation = ++this.initGeneration;
        this.ready = false;
        this.scene.setQuantizedBatches(false); // #7655: admission belongs to the retired GPU lifetime.
        // Re-arm `whenReady()`: this instance is being brought back up, so a
        // wait requested from here on is "not ready yet" again, not "destroyed".
        this.destroyed = false;
        this.canvasCssSize.observe();
        // A previous init that REJECTED must not block the next one, so the
        // stored link swallows the outcome. The caller still receives `run`, so
        // rejections continue to surface exactly as before.
        const run = this.initChain.then(() => this.initOnce(generation), () => this.initOnce(generation));
        this.initChain = run.then(() => undefined, () => undefined);
        return run;
    }

    private async initOnce(
        generation: number,
        options: { clearDeviceLost?: boolean; publishReady?: boolean } = {},
    ): Promise<void> {
        this.recovery.initStartedGeneration = generation; // `pipeline` marks "a previous init() completed": it is
        // assigned unconditionally there and nulled by destroy().
        if (this.pipeline !== null) {
            // Release the previous GPU lifetime and revoke readiness without
            // invalidating this init's generation (as public destroy would).
            this.teardown();
        }
        // Clear the lost flag so a re-init (destroy()+init() on the same instance)
        // resumes rendering instead of staying a permanent no-op from an earlier loss.
        // This also releases `whenReady()`'s rejection for the one case the
        // generation stamp cannot: a loss that latched between `init()` bumping
        // the generation and this body running is stamped with the generation
        // that is clearing it. `deviceLostGeneration` deliberately keeps its
        // stale value — it is only ever read alongside this flag.
        if (options.clearDeviceLost !== false) this.deviceLost = false;
        // Subscribe before init so a loss during the first frames is not missed.
        const initializingDevice = this.device;
        initializingDevice.onDeviceLost((info) => {
            // Ignore a delayed loss from a wrapper recovery already replaced.
            if (this.device !== initializingDevice) return;
            this.handleDeviceLost(info, { fromDevicePromise: true });
        });
        const resolveModule = this.rasterHdr ? await import('./raster-resolve.js') : null;
        if (resolveModule && generation !== this.initGeneration) return;
        const codecPreload = preloadGpuCodecRuntime();
        await initializingDevice.init(this.canvas);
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
        if (generation !== this.initGeneration) {
            this.device.destroy();
            return;
        }

        // Size the buffer to the element's device pixels, the same sizing every
        // frame applies (#5383); an unlaid-out canvas keeps its attributes. Both
        // are clamped to the GPU's max 2D texture dimension so the initial
        // pipeline allocations can't overflow on tall/wide layouts.
        const maxDim = this.device.getMaxTextureDimension();
        const measured = measureDrawingBuffer(this.canvas, maxDim, this.maxPixelRatio);
        this.pixelRatio = measured?.pixelRatio ?? 1;
        const width = Math.max(1, Math.min(measured?.width ?? this.canvas.width, maxDim));
        const height = Math.max(1, Math.min(measured?.height ?? this.canvas.height, maxDim));

        // Set pixel dimensions if not already set, or if we clamped them down
        if (!this.canvas.width || !this.canvas.height || this.canvas.width !== width || this.canvas.height !== height) {
            this.canvas.width = width;
            this.canvas.height = height;
        }

        const canvasFormat = this.device.getFormat();
        const sceneFormat = resolveModule ? 'rgba16float' : canvasFormat;
        this.pipeline = new RenderPipeline(this.device, width, height, sceneFormat);
        this.rasterResolve = resolveModule ? new resolveModule.RasterResolve(this.device.getDevice(), canvasFormat, this.rasterResolveOptions) : null;
        // Re-apply any theme set before this (re)creation, or set by a prior
        // init() before a device-loss re-init, so it isn't lost (#5484).
        this.pipeline.selectionColorUniform.update(this.overlayTheme.selection);
        this.picker = null; this.pickerReady = true;
        this.depthProbe?.destroy(); this.depthProbe = FrameDepthProbe.forPipeline(this.device.getDevice(), this.pipeline);
        this.overlays.init(this.device.getDevice(), sceneFormat, this.pipeline.getSampleCount());
        this.referenceImages.init(this.device.getDevice(), sceneFormat, this.pipeline.getSampleCount());
        this.deviationComputer?.init(this.device.getDevice());
        this.camera.setAspect(width / height);
        this.pickingManager.setPickerFactory(() => this.ensurePicker());
        // Provide a snapshot of pickable point nodes per pick. The
        // sizing must mirror the live splat shader so click hit-testing
        // matches what the user actually sees on screen.
        this.pickingManager.setPointPickProvider((filter) => {
            const pcr = this.pointCloudRenderer;
            if (!pcr || !pcr.hasAssets()) return null;
            const opts = pcr.getOptions();
            const sizeMode = opts.sizeMode === 'fixed-px' ? 0 : opts.sizeMode === 'adaptive-world' ? 1 : 2;
            return {
                nodes: pcr.getPickNodes(filter),
                sizing: {
                    sizeMode: sizeMode as 0 | 1 | 2,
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
        this.raycastEngine.setPointCloudProvider(() => this.pointCloudRenderer?.getRayQuerySources() ?? []);

        if (options.publishReady !== false) this.markReady(generation);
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
        // Checked before `ready`, which an init that completed after the loss
        // latched may well have published (`init()` subscribes to the device's
        // loss signal before awaiting it, so a loss DURING init leaves both
        // flags set). Readiness is about the device, and the device is gone.
        if (this.deviceLost && this.deviceLostGeneration === this.initGeneration) {
            return Promise.reject(rendererDeviceLostError());
        }
        if (this.ready) return Promise.resolve();
        if (this.destroyed) return Promise.reject(rendererDestroyedError());
        return new Promise<void>((resolve, reject) => { this.readyWaiters.push({ resolve, reject }); });
    }

    private markReady(generation: number): void {
        // A newer init() is already queued: it will tear all of this down before
        // building its own, so publishing readiness here would hand callers a
        // device with a demolition order on it.
        if (generation !== this.initGeneration) return;
        this.ready = true;
        const waiters = this.readyWaiters;
        this.readyWaiters = [];
        for (const w of waiters) w.resolve();
    }

    /**
     * Fail every parked `whenReady()` waiter with `error`. Called by `destroy()`
     * and by `handleDeviceLost()` — the two events after which nothing this
     * instance does on its own can make the wait true. NOT by `teardown()`,
     * whose waiters belong to the re-init running it and must survive to be
     * flushed by it.
     */
    private rejectReadyWaiters(error: Error): void {
        const waiters = this.readyWaiters;
        this.readyWaiters = [];
        for (const w of waiters) w.reject(error);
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
    onDeviceLost(listener: (info: { message: string; reason: string }) => void): () => void {
        this.deviceLostListeners.add(listener);
        // Replay a loss that already happened. `init()` subscribes to the
        // device's own loss signal BEFORE awaiting `device.init()`, so a loss
        // during initialisation latches while `deviceLostListeners` is still
        // empty — and the viewer's subscriber cannot register any earlier,
        // because it needs init() to have resolved. Without this replay that
        // loss reaches nobody: the renderer correctly goes quiet and the user
        // sees a viewer that simply stopped, with no toast and no capture.
        if (this.deviceLost && this.deviceLostInfo !== null) {
            try {
                listener(this.deviceLostInfo);
            } catch (e) {
                console.error('[Renderer] onDeviceLost listener threw:', e);
            }
        }
        return () => this.deviceLostListeners.delete(listener);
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
        this.persistentDegradationListeners.add(listener);
        return () => this.persistentDegradationListeners.delete(listener);
    }

    /** True once the GPU device has been lost for a non-intentional reason. */
    isDeviceLost(): boolean {
        return this.deviceLost;
    }

    recoverDevice(): Promise<DeviceRecoveryResult> {
        return recoverRendererDevice(this as unknown as RendererRecoveryHost);
    }
    setReleasedSceneRebuild(rebuild: ReleasedSceneRebuild | null): void { this.recovery.releasedRebuild = rebuild; } // lets recoverDevice rebuild a released scene (#10264); null refuses it again

    /**
     * `onLossDetected` for every `runGuardedGpuUpload` call below (#4885):
     * a synchronous Safari-style `DOMException` (issue #2229) caught OUTSIDE
     * `render()` never otherwise reaches `handleDeviceLost` — only the async
     * `device.lost` promise and `render()`'s own catch do — so without this,
     * `isDeviceLost()` would keep answering false and every later upload on
     * this path would keep failing against the same dead device.
     */
    private reportUploadLoss(error: unknown): void {
        this.handleDeviceLost({
            message: error instanceof Error ? error.message : String(error),
            reason: 'gpu-upload-exception',
        });
    }

    private handleDeviceLost(info: { message: string; reason: string }, options: { fromDevicePromise?: boolean } = {}): void {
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
        console.warn('[Renderer] GPU device lost — halting rendering until re-init:', info.message);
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
    private containFrameThrow(error: unknown, origin: 'frame' | 'encode'): void {
        // Recorded for BOTH branches, before either is chosen: the caller in
        // the encode region is about to return normally either way, and
        // `render()` must not mistake that for a frame that succeeded.
        this.frameContainedThrow = true;
        this._renderErrorCount++;
        const message = error instanceof Error ? error.message : String(error);
        this._lastRenderError = message;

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

        // Not a device signal — cost this FRAME, never the session. Both
        // regions really do have such a source on a HEALTHY device: the outer
        // one runs `scene.restoreAllEvicted()` for capture frames, the encode
        // one builds visibility sub-batches through
        // `scene.getOrCreatePartialBatch()`, and both merge geometry into
        // fresh typed arrays, whose allocation throws a plain `RangeError`
        // ("Array buffer allocation failed") under host memory pressure.
        // (Before #5429 the GPU upload itself added a second source, the
        // mapped-at-creation `createBuffer` RangeError; uploads now go through
        // `createStaticGpuBuffer`, which cannot raise it.) Latching there
        // would kill the viewport for a failure whose blast radius should be one frame, and
        // would raise a false "graphics device was lost" toast plus false
        // `device_lost` telemetry on top.
        //
        // Invalidate the swap-chain configuration so the next frame
        // reconfigures.
        this.device.invalidateContext();
        // ...and ask for that next frame. The host loop CONSUMES the dirty flag
        // before calling render(), so a frame that fails has already spent its
        // request: on an idle viewer (no animation, no streaming, no
        // interaction) nothing would re-dirty it and the failed frame would be
        // the last one drawn until the user happened to touch something.
        // "Degrade and continue" has to mean the next frame actually comes, or
        // it is only "degrade and hope".
        //
        // Bounded, and reset by any successful frame, so a persistently failing
        // path cannot self-perpetuate one throwing frame per rAF forever. NOTE
        // this is a RETRY budget, not a latch threshold: exhausting it stops us
        // re-requesting, leaving the app's own dirty signals (interaction,
        // streaming, animation) to drive — it never disables the renderer.
        // Worst case is a stale viewport that any interaction revives, not a
        // dead session.
        if (++this.consecutiveDegradedFrames <= this.MAX_DEGRADED_SELF_RETRIES) {
            this.requestRender();
        }
        // Per-frame degradation is the right call and an aggregate blind spot:
        // report the session once it is clear the failure is not clearing.
        this.notePersistentDegradation(message, origin);

        const now = performance.now();
        if (now - this.lastRenderErrorTime > this.RENDER_ERROR_THROTTLE_MS) {
            this.lastRenderErrorTime = now;
            console.warn(
                `[Renderer] Frame threw in ${origin} (device assumed alive; context will be reconfigured):`,
                error,
            );
        }
    }

    /**
     * Fan out the once-per-session "this viewport is not recovering" report.
     * The renderer files no telemetry itself (it is host-agnostic and must stay
     * PostHog-free); the host subscribes and routes it through whatever it
     * already uses for device loss.
     */
    private notePersistentDegradation(detail: string, origin: 'frame' | 'encode'): void {
        // `consecutiveDegradedFrames`, NOT `_renderErrorCount`. The latter is a
        // renderer-LIFETIME total that no successful frame ever resets, so it
        // would turn the threshold into "the 16th failure ever" — reached by a
        // long healthy session that hit four isolated spikes an hour apart and
        // recovered from every one of them. The signal is meant to mean "this
        // viewport has stopped", and only an unbroken run means that. The
        // reset lives in `render()`, on the path where a frame completes.
        const info = this.renderDegradation.note(this.consecutiveDegradedFrames, detail, origin);
        if (!info) return;
        console.warn(
            `[Renderer] ${info.consecutiveDegradedFrames} consecutive frames degraded without one completing — the viewport is not updating.`,
        );
        for (const listener of this.persistentDegradationListeners) {
            try {
                listener(info);
            } catch (e) {
                console.error('[Renderer] onPersistentRenderDegradation listener threw:', e);
            }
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

    private ensurePointCloudRenderer(): PointCloudRenderer {
        return (this.pointCloudRenderer ??= createLazyPointCloudRenderer(this.device, this.pipeline, this.rasterResolve ? 'rgba16float' : null, this.deviceLost, this.pointCloudNextHandleId, this.pendingPointCloudOptions));
    }
    /** Replace the embedded clouds with single-chunk inline IFCx `assets` (`pcd::base64`, `points::array`, `points::base64`); streamed scans stay. */
    setPointClouds(assets: ReadonlyArray<PointCloudAsset>): void {
        const points = this.ensurePointCloudRenderer();
        for (const asset of assets) points.setModelTranslation(asset.modelIndex ?? 0, this.scene.getModelTranslation(asset.modelIndex ?? 0));
        if (!this.pickSources.setEmbeddedClouds(points, assets)) return;
        this.refreshPlacementBounds();
    }

    /** Append additional point clouds without clearing existing ones. */
    addPointClouds(assets: ReadonlyArray<PointCloudAsset>): void {
        const points = this.ensurePointCloudRenderer();
        this.pickSources.noteEmbeddedChanged(); // first, so an upload that throws partway still counts
        for (const asset of assets) points.setModelTranslation(asset.modelIndex ?? 0, this.scene.getModelTranslation(asset.modelIndex ?? 0));
        points.addAssets(assets);
        this.modelBoundsTracker.expandForPointClouds();
        this.camera.setSceneBounds(this.modelBounds);
        this.requestRender();
    }

    /** Total number of point cloud assets currently uploaded. */
    getPointCloudAssetCount(): number {
        return this.pointCloudRenderer?.getNodeCount() ?? 0;
    }

    /** Total number of points across all point cloud assets. */
    getPointCloudPointCount(): number {
        return this.pointCloudRenderer?.getPointCount() ?? 0;
    }

    /** Drop all point cloud GPU resources. */
    clearPointClouds(): void {
        this.pointCloudRenderer?.clear(); this.pickSources.noteEmbeddedChanged([]);
        this.refreshPlacementBounds();
    }

    /**
     * Streaming entry: open an empty asset that will receive chunks via
     * `appendPointCloudChunk`. Call `endPointCloudStream` when no more
     * chunks will arrive (currently a no-op but kept for symmetry).
     */
    beginPointCloudStream(meta: { expressId: number; ifcType?: string; modelIndex?: number }): PointCloudAssetHandle {
        if (!pointCloudSupport()) throw pointCloudsUnavailableError();
        this.ensurePointCloudRenderer();
        return beginPointCloudStreamImpl(this as unknown as PointCloudStreamHost, meta);
    }

    /** `key` makes the chunk removable on its own via `removePointCloudChunk` (one COPC node, #6869). */
    appendPointCloudChunk(handle: PointCloudAssetHandle, chunk: import('./pointcloud/point-cloud-node.js').PointCloudChunkInput, key?: string): void {
        appendPointCloudChunkImpl(this as unknown as PointCloudStreamHost, handle, chunk, key);
    }

    /** Free the chunks appended under `key`; returns the points removed (0 for a stale handle). */
    removePointCloudChunk(handle: PointCloudAssetHandle, key: string): number {
        return removePointCloudChunkImpl(this as unknown as PointCloudStreamHost, handle, key);
    }

    endPointCloudStream(handle: PointCloudAssetHandle): void {
        endPointCloudStreamImpl(this as unknown as PointCloudStreamHost, handle);
    }

    removePointCloudAsset(handle: PointCloudAssetHandle): void {
        removePointCloudAssetImpl(this as unknown as PointCloudStreamHost, handle);
    }

    /**
     * Bind a streamed point cloud to its federation identity after upload:
     * the post-offset globalId picking and deviation readback report, and,
     * when given, the model index they attribute the asset to (#6887). Takes
     * effect on the next render — no GPU buffer rewrite needed.
     */
    relabelPointCloudAsset(handle: import('./pointcloud/point-cloud-renderer.js').PointCloudAssetHandle, newExpressId: number, modelIndex?: number): void {
        this.pointCloudRenderer?.relabelAsset(handle, newExpressId, modelIndex); this.pickSources.notePointClouds();
        this.requestRender();
    }

    /** Bounds across flat draw batches. */
    private computeMeshBounds() {
        return sceneMeshBounds(this.scene);
    }

    /** Apply rendering options (color mode, fixed override, point size). */
    setPointCloudOptions(opts: import('./pointcloud/point-cloud-renderer.js').PointCloudRenderOptions): void {
        this.pendingPointCloudOptions = mergePendingPointCloudOptions(this.pendingPointCloudOptions, opts);
        if (this.recovery.pointCloudOptions) this.recovery.pointCloudOptions = mergePendingPointCloudOptions(this.recovery.pointCloudOptions, opts);
        if (this.pointCloudRenderer) this.pickSources.setPointCloudOptions(this.pointCloudRenderer, opts);
        this.requestRender();
    }

    getModelPlacementBounds(modelIndex: number, pointCloudHandle?: { id: number }, translation?: readonly [number, number, number]) {
        return modelPlacementBounds(this.scene, this.pointCloudRenderer, modelIndex, pointCloudHandle, translation);
    }

    /** Absolute workspace translation in renderer Y-up metres (#4226). */
    setModelTranslation(modelIndex: number, translation: readonly [number, number, number]): void {
        this.pointCloudRenderer?.validateModelTranslation(modelIndex, translation);
        const moved = this.scene.setModelTranslation(modelIndex, translation);
        this.pointCloudRenderer?.setModelTranslation(modelIndex, translation);
        this.gaussianLayer.setModelTranslation(modelIndex);
        if (!moved) return; // the viewer re-sends unchanged placements; skip bounds refresh and RTE invalidation (#12878)
        this.raycastEngine.modelMoved(modelIndex);
        this.refreshPlacementBounds();
    }

    /** Absolute workspace yaw about the render-frame pivot; GPU-instanced only (#4890). Skips invalidation on a no-op (#4890 review). */
    setModelRotation(modelIndex: number, angle: number, pivot: readonly [number, number, number]): boolean {
        const changed = this.scene.setModelRotation(modelIndex, angle, pivot);
        if (!changed) return false;
        this.clearCaches();
        this.refreshPlacementBounds();
        return true;
    }

    /** Streamed clouds are addressed by durable asset handle. */
    setPointCloudTranslation(handle: { id: number }, translation: readonly [number, number, number]): void {
        const points = this.pointCloudRenderer; if (!points || !this.pickSources.placePointCloud(points, handle, () => points.setAssetTranslation(handle, translation))) return; // the pick caches hold meshes only (#12125)
        this.refreshPlacementBounds();
    }

    /** Toggle one resident streamed scan without releasing its GPU buffers. */
    setPointCloudVisibility(handle: { id: number }, visible: boolean): void {
        if (!this.pointCloudRenderer?.setAssetVisible(handle, visible)) return;
        this.pickSources.notePointClouds();
        this.clearCaches();
        this.refreshPlacementBounds();
    }

    private refreshPlacementBounds(): void {
        this.modelBoundsTracker.recompute();
        this.camera.setSceneBounds(this.modelBounds);
        this.requestRender();
    }

    getPointCloudTransform(handle: { id: number }): Float32Array | undefined {
        return this.pointCloudRenderer?.getAssetTransform(handle);
    }
    /** Exact float64 placement copy for CPU math; the f32 transform rounds map-grid origins (#6894). */
    getPointCloudPlacement(handle: { id: number }): Float64Array | undefined {
        return this.pointCloudRenderer?.getAssetPlacement(handle);
    }

    /**
     * Set/clear a streamed cloud's column-major model matrix (16 floats) for
     * IfcMapConversion alignment (#1804). Applied on the next frame's uniform
     * write without rewriting vertex buffers.
     */
    setPointCloudTransform(
        handle: import('./pointcloud/point-cloud-renderer.js').PointCloudAssetHandle,
        matrix: Float32Array | Float64Array | null,
    ): void {
        const points = this.pointCloudRenderer; if (!points || !this.pickSources.placePointCloud(points, handle, () => points.setAssetTransform(handle, matrix))) return;
        this.refreshPlacementBounds();
    }

    /**
     * Compute BIM ↔ scan deviation for every loaded point cloud asset.
     *
     * Delegates to the `DeviationComputer` collaborator, which owns the
     * compute pipeline and the BVH-reuse fingerprint; see
     * `deviation/deviation-computer.ts` for the full contract.
     */
    async computeDeviations(opts: DeviationComputeOptions = {}): Promise<DeviationComputeResult> {
        const computer = this.requireDeviationComputer();
        if (!this.pointCloudRenderer && !this.deviceLost && this.pipeline && this.device.isInitialized()) this.ensurePointCloudRenderer();
        return computer.compute(opts, this.deviationContext());
    }

    /** Read per-scan-asset signed-distance statistics after a completed run. */
    async readDeviationAssetStats(): Promise<DeviationAssetStats[]> {
        return this.requireDeviationComputer().readAssetStats(this.deviationContext());
    }

    /** Read every computed point's signed distance (4 B/point) for summary statistics (#6872). */
    async readDeviationDistances(): Promise<DeviationDistances> {
        return this.requireDeviationComputer().readDistances(this.deviationContext());
    }

    private requireDeviationComputer(): DeviationComputer {
        return (this.deviationComputer ??= createLazyDeviationComputer(this.device, this.pipeline, this.deviceLost));
    }

    private readonly deviationContext = (): DeviationComputeContext => ({ device: this.device, scene: this.scene, pointCloudRenderer: this.pointCloudRenderer, requestRender: () => this.requestRender() });

    /**
     * Toggle Eye-Dome Lighting and tune its strength.
     *
     * EDL adds depth perception to point clouds (and meshes) via screen-
     * space depth gradient — silhouette pixels get a soft black halo.
     * Cheap: ~9 texture taps per pixel. Only runs when point clouds are
     * loaded.
     */
    setEdlOptions(opts: { enabled?: boolean; strength?: number; radiusPx?: number; highQuality?: boolean }): void {
        if (opts.enabled !== undefined) this.edlOptions.enabled = opts.enabled;
        if (opts.strength !== undefined) this.edlOptions.strength = Math.max(0, Math.min(3, opts.strength));
        if (opts.radiusPx !== undefined) this.edlOptions.radiusPx = Math.max(1, Math.min(4, opts.radiusPx));
        if (opts.highQuality !== undefined) this.edlOptions.highQuality = opts.highQuality;
        this.requestRender();
    }

    /**
     * Load geometry from GeometryResult or MeshData array
     * This is the main entry point for loading IFC geometry into the renderer
     *
     * @param geometry - Either a GeometryResult from geometry.process() or an array of MeshData
     */
    loadGeometry(geometry: import('@ifc-lite/geometry').GeometryResult | import('@ifc-lite/geometry').MeshData[]): GpuUploadOutcome<void> {
        if (this.isDeviceLost()) return { ok: false, reason: 'device-lost' }; // #4885: zombie device stays "initialized"
        if (!this.device.isInitialized() || !this.pipeline) throw new Error('Renderer not initialized. Call init() first.');

        const meshes = Array.isArray(geometry) ? geometry : geometry.meshes;

        if (meshes.length === 0) {
            console.warn('[Renderer] loadGeometry called with empty mesh array');
            return { ok: true, value: undefined };
        }

        const pipeline = this.pipeline;
        return runGuardedGpuUpload(() => this.isDeviceLost(), () => {
            // Use batched rendering for optimal performance
            const device = this.device.getDevice();
            this.scene.appendToBatches(meshes, device, pipeline, false);

            // Calculate and store model bounds for fitToView
            this.modelBoundsTracker.updateFromMeshes(meshes, (index) => this.scene.getModelTranslation(index));

            console.log(`[Renderer] Loaded ${meshes.length} meshes`);

            // Update camera scene bounds for tight orthographic near/far planes
            this.camera.setSceneBounds(this.modelBounds);
        }, (error) => this.reportUploadLoss(error));
    }

    /**
     * Add multiple meshes to the scene (convenience method for streaming)
     *
     * @param meshes - Array of MeshData to add
     * @param isStreaming - If true, throttles batch rebuilding for better streaming performance
     */
    addMeshes(meshes: import('@ifc-lite/geometry').MeshData[], isStreaming: boolean = false): GpuUploadOutcome<void> {
        if (this.isDeviceLost()) return { ok: false, reason: 'device-lost' };
        if (!this.device.isInitialized() || !this.pipeline) {
            throw new Error('Renderer not initialized. Call init() first.');
        }

        if (meshes.length === 0) return { ok: true, value: undefined };

        const pipeline = this.pipeline;
        return runGuardedGpuUpload(() => this.isDeviceLost(), () => {
            const device = this.device.getDevice();
            this.scene.appendToBatches(meshes, device, pipeline, isStreaming);
            this.modelBoundsTracker.updateFromMeshes(meshes, (index) => this.scene.getModelTranslation(index));
            this.camera.setSceneBounds(this.modelBounds);
        }, (error) => this.reportUploadLoss(error));
    }

    /**
     * Fit camera to view all loaded geometry
     */
    fitToView(): void {
        if (!this.modelBounds) {
            console.warn('[Renderer] fitToView called but no geometry loaded');
            return;
        }

        const { min, max } = this.modelBounds;

        // Calculate center and size
        const center = {
            x: (min.x + max.x) / 2,
            y: (min.y + max.y) / 2,
            z: (min.z + max.z) / 2
        };

        const size = Math.max(
            max.x - min.x,
            max.y - min.y,
            max.z - min.z
        );

        // Position camera to see entire model
        const distance = size * 1.5;
        this.camera.setPosition(
            center.x + distance * 0.5,
            center.y + distance * 0.5,
            center.z + distance
        );
        this.camera.setTarget(center.x, center.y, center.z);
    }

    /**
     * Add mesh to scene with per-mesh GPU resources for unique colors
     */
    addMesh(mesh: Mesh): GpuUploadOutcome<void> {
        if (!this.pipeline) return { ok: true, value: undefined };
        const pipeline = this.pipeline;
        const outcome: GpuUploadOutcome<void> = (!mesh.uniformBuffer && !this.isDeviceLost() && this.device.isInitialized())
            ? runGuardedGpuUpload(() => this.isDeviceLost(), () => ensureMeshUniform(this.device.getDevice(), pipeline, mesh), (error) => this.reportUploadLoss(error))
            : { ok: true, value: undefined };

        this.scene.addMesh(mesh);
        return outcome;
    }

    /**
     * Ensure all meshes have GPU resources (call after adding meshes if pipeline wasn't ready)
     */
    ensureMeshResources(): GpuUploadOutcome<void> {
        if (!this.pipeline || !this.device.isInitialized()) return { ok: true, value: undefined };
        const pipeline = this.pipeline;
        return runGuardedGpuUpload(() => this.isDeviceLost(), () => {
            const device = this.device.getDevice();
            for (const mesh of this.scene.getMeshes()) ensureMeshUniform(device, pipeline, mesh);
        }, (error) => this.reportUploadLoss(error));
    }

    getModelBounds(): { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } } | null {
        return this.modelBounds;
    }

    /** Bounds used by the raster and photoreal section sliders. */
    getSectionRangeBounds(options: RenderOptions): ReturnType<typeof resolveSectionPlaneFrame>['bounds'] {
        return this.resolveSectionFrame(options).bounds;
    }
    private resolveSectionFrame(options: RenderOptions, logSectionBounds = false) {
        const meshes = options.sectionPlane || options.extraSectionPlanes?.length
            ? this.scene.getMeshes().filter((mesh) => isEntityVisible(mesh.expressId, options.hiddenIds, options.isolatedIds)) : [];
        return resolveSectionPlaneFrame({ options, batchedMeshes: this.scene.getBatchedMeshes(), meshes,
            pointCloudBounds: this.sectionOverlayBounds(), logSectionBounds, spendLogLatch: () => { this._loggedSectionBounds = true; } });
    }
    private sectionOverlayBounds() {
        return unionBounds([this.pointCloudRenderer?.getBounds(), this.gaussianLayer.getBounds(), this.externalTileLayer?.getBounds?.()].flatMap((bounds) => bounds ? [bounds] : []));
    }
    setModelBounds(bounds: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } }): void {
        this.modelBoundsTracker.set(bounds);
    }

    /** The batched occluders the sun shadow pass casts (shadow-occluder-batches.ts). */
    private shadowOccluderBatches(options: RenderOptions, device: GPUDevice): BatchedMesh[] {
        const visibility = (batch: BatchedMesh) => this._batchVisibility.classify(batch, this._visibilityVersion, options.hiddenIds, options.isolatedIds);
        return shadowOccluderBatches(this.scene, device, this.pipeline, visibility, this._gpuVisibility);
    }

    /** Guarded entry point (#4885) for the unguarded body below. */
    createMeshFromData(meshData: MeshData): GpuUploadOutcome<void> {
        return runGuardedGpuUpload(
            () => this.isDeviceLost(),
            () => this.createMeshFromDataUnguarded(meshData),
            (error) => this.reportUploadLoss(error),
        );
    }

    /** The source batch's frame for an individual copy of `meshData` (see individual-mesh-upload.ts). */
    private individualMeshFrame(meshData: MeshData): IndividualMeshFrame {
        return this.scene.getIndividualMeshFrame(meshData);
    }

    /**
     * Create a GPU Mesh from MeshData (lazy creation for selection highlighting)
     * This is called on-demand when a mesh is selected, avoiding 2x buffer creation during streaming
     */
    private createMeshFromDataUnguarded(meshData: MeshData): void {
        if (!this.device.isInitialized()) return;

        const { vertexBuffer, indexBuffer, indexCount, transform, rteOrigin } = uploadIndividualMesh(
            this.device.getDevice(), meshData, this.individualMeshFrame(meshData));

        // Keep the source frame and identity: borrowed pieces do not occupy
        // the owned list's ordinals when hydration history is reconstructed.
        const mesh: Mesh = {
            expressId: meshData.expressId,
            modelIndex: meshData.modelIndex,  // Preserve modelIndex for multi-model selection
            // Source item, so a pick can report it (#2985) — via the shared rule,
            // so this and the CPU raycaster cannot answer one click two ways.
            // In-tree callers pre-split merged pieces (Scene.getMeshDataPieces
            // drops the field incidentally); this is public, so it owns the rule.
            geometryItemId: reportableItemId(meshData, meshData.expressId),
            vertexBuffer,
            indexBuffer,
            indexCount,
            transform,
            rteOrigin,
            color: meshData.color,
            ...(meshData.material ? { finish: meshData.material } : {}), // #5582
            hydrated: true,
        };
        recordSelectionSource(this.scene, mesh, meshData);
        this.scene.addMesh(mesh);
    }

    /** Guarded like createMeshFromData: one merged highlight per colour and frame (#9192). */
    private createMergedMeshes(pieces: readonly MeshData[], merged: NonNullable<Mesh['mergedSelection']>): boolean {
        return this.guardedHighlightUpload('merged selection highlight', () => { addMergedSelectionMeshes(this.scene, this.device.getDevice(), pieces, merged, (m) => this.individualMeshFrame(m)); return true; }) === true;
    }

    /** A highlight upload that fails leaves nothing behind and is retried next frame; it warns once per kind (#9192). */
    private guardedHighlightUpload<T>(kind: string, run: () => T): T | undefined {
        const outcome = runGuardedGpuUpload(() => this.isDeviceLost(), run, (error) => this.reportUploadLoss(error));
        if (outcome.ok) return outcome.value;
        if (outcome.reason === 'error' && !this.warnedHighlightUploads.has(kind)) {
            this.warnedHighlightUploads.add(kind);
            console.warn(`[Renderer] ${kind} upload failed; it is skipped and retried on a later frame:`, outcome.error);
        }
        return undefined;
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
            const now = performance.now();
            if (now - this.lastRenderErrorTime > this.RENDER_ERROR_THROTTLE_MS) {
                this.lastRenderErrorTime = now;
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
            errors: this._renderErrorCount,
            lastError: this._lastRenderError,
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
        for (const key of ['temporalAA', 'reflections'] as const) if (options[key] !== undefined) this.rasterResolveOptions[key] = options[key];
        if (options.toneMapping !== undefined) this.rasterResolveOptions.toneMapping = options.toneMapping;
        if (options.exposureEv !== undefined) this.rasterResolveOptions.exposureEv = options.exposureEv;
        this.rasterResolve?.setOptions(options);
        if (this.rasterResolve) this.requestRender();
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
     * Probe the quantized pipeline variants and, when all exist, enable
     * 12-byte quantized batch vertices (issue #1682 phase 6). Returns
     * whether quantization is active — on failure (e.g. a fragile backend
     * rejecting pipeline creation) batches stay on the f32 path.
     */
    private recoveryHost(): RendererRecoveryHost { return this as unknown as RendererRecoveryHost; }
    async enableQuantizedBatches(options?: { deferUntilFirstFrame?: boolean }): Promise<boolean> {
        return options?.deferUntilFirstFrame ? deferRendererQuantizedBatches(this.recoveryHost()) : enableRendererQuantizedBatches(this.recoveryHost());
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
            if (!this.frameContainedThrow) this.consecutiveDegradedFrames = 0;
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
        let frameStream: StreamFrameStats | undefined; // FrameStats.stream
        if (!this.device.isInitialized() || !this.pipeline) {
            this._renderSkipCount++;
            return false;
        }

        // Drawing buffer = the element's device-pixel size (capped ratio, clamped
        // to the GPU's max texture dimension); see computeDrawingBufferSize (#5383).
        const measured = measureDrawingBuffer(this.canvas, this.device.getMaxTextureDimension(), this.maxPixelRatio, options.maxPixelRatio, this.canvasCssSize.read(options.isInteracting !== true));
        // Skip rendering while the canvas is collapsed or too small.
        if (!measured || measured.height < 10) { this._renderSkipCount++; return false; }
        const { width, height } = measured;
        this.pixelRatio = measured.pixelRatio;

        // Update canvas pixel dimensions if needed
        const dimensionsChanged = this.canvas.width !== width || this.canvas.height !== height;
        if (dimensionsChanged) {
            this.canvas.width = width;
            this.canvas.height = height;
            this.camera.setAspect(width / height);
            // Force reconfigure when dimensions change
            this.device.configureContext();
            // Also resize the depth texture immediately
            this.pipeline.resize(width, height);
        }

        // Skip rendering if canvas is invalid
        if (this.canvas.width === 0 || this.canvas.height === 0) { this._renderSkipCount++; return false; }

        // Ensure context is valid before rendering (handles HMR, focus changes, etc.)
        if (!this.device.ensureContext()) {
            this._renderSkipCount++;
            return false; // Skip this frame, context will be ready next frame
        }

        const device = this.device.getDevice();
        const [jx, jy] = this.rasterResolve?.jitter() ?? [0, 0];
        const cameraViewProj = this.camera.getViewProjMatrix().m, viewProj = jx || jy ? new Float32Array(cameraViewProj) : cameraViewProj;
        const cameraFrame = this.camera.getRelativeToEyeFrame(), relativeToEyeFrame = jx || jy ? cameraFrame.withRasterJitter(2 * jx / width, 2 * jy / height) : cameraFrame;
        if (jx || jy) for (let i = 0; i < 16; i += 4) { viewProj[i] += 2 * jx / width * viewProj[i + 3]; viewProj[i + 1] += 2 * jy / height * viewProj[i + 3]; }
        const depthSnapshot = this.depthProbe ? relativeToEyeFrame.snapshot() : null; // #8769: this frame's camera, for probeSurface
        // Culling must share the translation-free RTE frame used by every GPU
        // pass. `sourceFrustum` is the f64 plane equivalent for the immutable
        // source-space BVH; render-time boxes stay eye-relative below.
        const rteCullFrustum = rteFrustum(relativeToEyeFrame);
        const rteCullCamera = relativeToEyeFrame.getCameraWorld();
        const sourceCullFrustum = sourceFrustumFromRte(rteCullFrustum, rteCullCamera);
        // Frame stats (issue #1682): geometry draw calls + per-frame cull
        // outcomes, snapshotted into _lastFrameStats before queue.submit.
        let frameDrawCalls = 0;
        let frameBatchesDrawn = 0;
        let frameBatchesFrustumCulled = 0;
        let frameBatchesContributionCulled = 0;
        let frameBatchesNotResident = 0;
        let frameBatchesAtLod1 = 0, frameBatchesFullDetail = 0;
        let frameInstancedDrawn = 0;
        let frameInstancedFrustumCulled = 0;
        let frameInstancedContributionCulled = 0;
        // Residency ages are measured in RENDERED frames (idle never ages out).
        this.scene.beginResidencyFrame();
        // Capture renders restore evicted batches SYNCHRONOUSLY so isolation
        // snapshots are complete in this very frame (see RenderOptions doc).
        if (options.restoreEvictedForCapture && this.pipeline) {
            this.scene.restoreAllEvicted(device, this.pipeline);
        }
        const visualEnhancement = this.visualEnhancementResolver.resolve(options.visualEnhancement);
        // Post effects during interaction (orbit/pan/zoom) are governed
        // adaptively: they stay on while the interactive frame cadence holds
        // (the pass costs well under a ms on discrete/Apple GPUs at CSS
        // resolution) and degrade to the legacy effects-off behaviour only
        // on machines that measurably miss frames — integrated GPUs at large
        // canvases. See InteractionEffectsGovernor.
        const interacting = options.isInteracting === true;
        // Frames rendered while geometry is still streaming in carry upload
        // jank unrelated to steady-state cost — exclude them from the
        // governor's verdict so early navigation can't degrade a session.
        const timingUnstable = options.isStreaming === true || this.scene.hasQueuedMeshes();
        const governorEffectsLive = this.interactionEffects.frame(
            interacting,
            performance.now(),
            timingUnstable,
            options.interactionFrameIntervalMs ?? 0,
        );

        const hasHiddenFilter = options.hiddenIds && options.hiddenIds.size > 0;
        const hasIsolatedFilter = options.isolatedIds !== null && options.isolatedIds !== undefined;
        const hasVisibilityFiltering = hasHiddenFilter || hasIsolatedFilter;

        // Build the selected-id set once per frame so the X-Ray override paths
        // can keep highlighted entities at full alpha without per-site checks.
        // Built BEFORE the epoch bookkeeping below, which consumes it: selection
        // decides which entities are exempt from fading, so it is an input to the
        // X-Ray split and must reach the sub-batch cache epoch.
        const selectedId = options.selectedId;
        const selectedIds = options.selectedIds;
        const selectedModelIndex = options.selectedModelIndex;
        const selectedExpressIds = this._selection.update(selectedId, selectedIds, options.isInteracting === true);
        const itemFilterExpressId = (options.selectedItemId !== undefined && selectedId !== undefined && selectedId !== null) ? selectedId : undefined; const itemFilterItemId = itemFilterExpressId !== undefined ? options.selectedItemId : undefined; // #4382

        // ─── Visibility / override epoch bookkeeping ────────────────────────
        // The tracker compares hide/isolate CONTENT against a snapshot, so both
        // in-place mutation of the caller's Set and a fresh identical Set per
        // frame behave correctly (see RenderOptions.hiddenIds). Bumping
        // `_visibilityVersion` invalidates the per-batch visibility cache.
        //
        // The partial sub-batch epoch must carry EVERYTHING that decides a
        // sub-batch's membership — hide/isolate, colour-override promotion, and
        // the X-Ray split incl. selection (#4129) — because
        // `getOrCreatePartialBatch`'s fast path returns the cached clone without
        // ever inspecting the id set it was handed. A missing input therefore
        // shows up as a stale subset on screen, not as an extra rebuild.
        const newVisibilityVersion = this._visibilityEpochs.update(options.hiddenIds, options.isolatedIds);
        const visibilityChanged = newVisibilityVersion !== this._visibilityVersion;
        this._visibilityVersion = newVisibilityVersion; if (this._markerVisibility.changed(newVisibilityVersion, options.hiddenIds, options.isolatedIds, options.restoreEvictedForCapture === true)) this.raycastEngine.cornerMarkers.set(null); // hide, isolate, model, class and storey all resolve here; a resting pointer runs no pick to retire them (#12126)
        const colorOverrideGen = this.scene.getColorOverrideGeneration();
        const xrayVersion = this._xrayEpochs.update(options, selectedExpressIds, this._selection.getVersion());
        const partialEpochChanged =
            visibilityChanged || colorOverrideGen !== this._lastColorOverrideGen || xrayVersion !== this._xrayVersion;
        if (partialEpochChanged) {
            this._lastColorOverrideGen = colorOverrideGen;
            this._xrayVersion = xrayVersion;
            this._partialBatchEpoch++;
        }

        // Every source of partial sub-batches is off (all-visible AND no X-Ray)
        // — release the clones wholesale, or ~model-sized VRAM stays pinned till
        // the next model reload (see `partial-batch-cache.ts`). Slots orphaned
        // WHILE X-Ray is still on are the narrower `retireUnusedAlphaSlots` case.
        const xrayActive = (options.transparencyOverrides?.size ?? 0) > 0 || options.ghostExceptIds != null;
        const hasPartialSources = hasVisibilityFiltering || xrayActive;
        if (this._lastHadPartialSources && !hasPartialSources) {
            this.scene.dropAllPartialCaches(true); // keeps evicted parents' last subsets: they may stand in (#9227)
        }
        this._lastHadPartialSources = hasPartialSources;

        // Resolve before snapshotting meshes: retire old copies and borrow only live textured buffers.
        const selectedMeshes = this._selectionHighlight.resolve(this.scene, {
            selected: selectedExpressIds, selectionVersion: this._selection.getVersion(),
            hiddenIds: options.hiddenIds, isolatedIds: options.isolatedIds, visibilityVersion: newVisibilityVersion,
            modelIndex: selectedModelIndex, itemFilterExpressId, itemFilterItemId, pool: this.scene.getBatchedMeshes().length > 0 || this.scene.getTexturedMeshes().length > 0,
        }, (piece) => this.createMeshFromData(piece).ok, (pieces, merged) => this.createMergedMeshes(pieces, merged),
            { device, pipeline: this.pipeline, get table() { return sectionExclusions(device); }, onTableReady: () => this.requestRender(), onPipelineReady: () => this.requestRender() });

        let meshes = this.scene.getMeshes();

        // Mirror hide/isolate onto the instanced occurrences (the flat path filters
        // its mesh list by hiddenIds/isolatedIds below; the instanced pass can't, so
        // it carries a per-instance hidden flag the shader discards on). Diffed → a
        // no-op when visibility is unchanged.
        this.scene.setInstancedVisibility(options.hiddenIds, options.isolatedIds);

        // X-Ray *context* mode (`ghostExceptIds`) feeds the same machinery, so it
        // routes through the transparent pipeline with no extra call sites — and
        // avoids building a Map over every element just to fade "the rest".
        const ghostAlpha = options.ghostAlpha ?? DEFAULT_GHOST_ALPHA;
        // X-Ray reaches the instanced pass too (#2606). Without this, ghosting
        // stopped at the flat geometry: on a model whose facade is instanced,
        // the user asked to fade the building and got a solid facade standing
        // in front of a ghosted interior.
        this.scene.setInstancedGhosting(options.ghostExceptIds ?? null, selectedExpressIds, ghostAlpha, options.transparencyOverrides);
        if (this._xrayAlpha === null || this._xrayAlphaEpoch !== this._partialBatchEpoch) {
            this._xrayAlpha = new XRayAlpha(options, selectedExpressIds);
            this._xrayAlphaEpoch = this._partialBatchEpoch;
        }
        const xray = this._xrayAlpha;
        const alphaForMesh = (expressId: number, fallback: number): number => xray.forEntity(expressId, fallback);
        const alphaForBatch = (batch: AlphaBatchLike, fallback: number): number => xray.forBatch(batch, fallback);

        // Lens / Pset color overrides: when an entity has an override, force
        // its base draw through the opaque pipeline (unless the user faded it,
        // #13179), where the colour table paints it (#6076), or an entity whose default
        // pipeline is transparent (IfcSpace, IfcOpeningElement, glass, …)
        // would never show it. See issue #677. Pure routing decision lives in
        // overlay-routing.ts and is unit-tested there.
        const colorOverrides = this.scene.getColorOverrides();

        // Ensure all existing meshes have GPU resources
        this.ensureMeshResources();


        // Frustum culling (if enabled and spatial index available)
        if (options.enableFrustumCulling && options.spatialIndex) {
            try {
                const visibleIds = new Set(options.spatialIndex.queryFrustum(sourceCullFrustum));
                meshes = meshes.filter(mesh => visibleIds.has(mesh.expressId));
            } catch (error) {
                // Fallback: render all meshes if frustum culling fails
                console.warn('Frustum culling failed:', error);
            }
        }

        // Visibility filtering. Shares `isEntityVisible` with the instanced pass
        // and with the Cesium world view, which renders through its own glTF
        // pipeline and so cannot inherit this filter for free (#2578).
        if ((options.hiddenIds && options.hiddenIds.size > 0) || options.isolatedIds != null) {
            meshes = meshes.filter(mesh => isEntityVisible(mesh.expressId, options.hiddenIds, options.isolatedIds));
        }

        // Resize depth texture if needed
        if (this.pipeline.needsResize(this.canvas.width, this.canvas.height)) {
            this.pipeline.resize(this.canvas.width, this.canvas.height);
        }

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
            const clearColor = options.clearColor
                ? (Array.isArray(options.clearColor)
                    ? { r: options.clearColor[0], g: options.clearColor[1], b: options.clearColor[2], a: options.clearColor[3] }
                    : options.clearColor)
                : { r: 0.1, g: 0.1, b: 0.1, a: 1 };

            colorCapture = beginRendererColorFrameCapture(this, currentTexture, this.canvas.width, this.canvas.height, this.device.getFormat());
            const deferPost = options.deferPostPasses === true && colorCapture === null;
            const effectsLive = governorEffectsLive && !deferPost;
            const needsObjectIdPass = livePostEffects(visualEnhancement, effectsLive).edges;
            const canvasView = currentTexture.createView();
            const sceneColorView = this.rasterResolve?.sceneView(this.canvas.width, this.canvas.height) ?? canvasView;
            const sceneFormat = this.rasterResolve ? 'rgba16float' : this.device.getFormat();
            const objectIdView = this.pipeline.getObjectIdTextureView();

            // Separate meshes into opaque and transparent
            const opaqueMeshes: typeof meshes = [];
            const transparentMeshes: typeof meshes = [];

            for (const mesh of meshes) {
                const alpha = alphaForMesh(mesh.expressId, mesh.color[3]);
                const transparency = mesh.material?.transparency ?? 0.0;
                const isTransparent = shouldRouteMeshTransparent(
                    alpha,
                    transparency,
                    mesh.expressId,
                    colorOverrides, xray.fades,
                );

                if (isTransparent) {
                    transparentMeshes.push(mesh);
                } else {
                    opaqueMeshes.push(mesh);
                }
            }

            // Sort transparent meshes back-to-front for proper blending
            if (transparentMeshes.length > 0) {
                transparentMeshes.sort((a, b) => {
                    return b.expressId - a.expressId; // Back to front (simplified)
                });
            }

            const allMeshes = [...opaqueMeshes, ...transparentMeshes];
            const sectionFrame = this.resolveSectionFrame(options, !this._loggedSectionBounds);
            const sectionPlaneData = sectionFrame.sectionPlaneData;
            const extraClipPlanes = sectionFrame.extraPlanes;
            const { bounds: frameBounds } = sectionFrame;
            this._sectionFrameInput = frameBounds && { primary: options.sectionPlane ?? null, extras: options.extraSectionPlanes ?? [], bounds: frameBounds, buildingRotation: options.buildingRotation };
            // Keep section bounds frame-local; Gaussian depth and model fitting are independent (#8564).
            // Snapshot the clip for picking so caller mutations cannot change what was rendered.
            this._activePickSection = sectionPlaneData?.enabled
                ? {
                    normal: [...sectionPlaneData.normal] as [number, number, number],
                    distance: sectionPlaneData.distance,
                    flipped: !!options.sectionPlane?.flipped,
                }
                : null;
            this._sectionExcludedIds = new Set(options.sectionExcludedIds);
            sectionExclusions(device).update(this._sectionExcludedIds);
            this._gpuVisibility = this._frameVisibility.write(sectionExclusions(device), this._visibilityVersion, options.hiddenIds, options.isolatedIds, () => this.requestRender());
            this._activePickExtraPlanes = extraClipPlanes.length > 0 ? extraClipPlanes.map((p) => ({ normal: [...p.normal] as [number, number, number], distance: p.distance, flipped: p.flipped })) : null;
            this._activePickClipBox = options.clipBox?.enabled
                ? {
                    enabled: true,
                    min: [...options.clipBox.min] as [number, number, number],
                    max: [...options.clipBox.max] as [number, number, number],
                }
                : null;
            if (this._pickClipRevision.note(this.activePickClip(), options.restoreEvictedForCapture === true)) this.raycastEngine.cornerMarkers.set(null); // a capture's clip lasts one frame (#9002); a cut exposes other surfaces

            // Meshes this camera's RTE frame cannot represent (#6128). Nothing
            // culls individual meshes before this point, so a far-off mesh (a
            // stray element, one hydrated for picking) must be skipped, not
            // allowed to fail every frame.
            const outsideEyeEnvelope = new Set<Mesh>();
            // Reuse pooled scratch buffer for per-mesh uniform writes
                const meshBuf = this.uniformScratch;
                const meshFlags = this.uniformScratchU32;
                for (const mesh of allMeshes) {
                    if (mesh.uniformBuffer) {
                        meshBuf.set(viewProj, 0);
                        relativeToEyeFrame.packUniforms(meshBuf, MESH_UNIFORM_OFFSET.rteViewProj);
                        packRteCameraOrigin(relativeToEyeFrame, meshBuf);
                        meshBuf.set(mesh.transform.m, 16);

                    // Check if mesh is selected (single or multi-selection)
                    // For multi-model support: also check modelIndex if provided
                    const expressIdMatch = mesh.expressId === selectedId;
                    const modelIndexMatch = selectedModelIndex === undefined || mesh.modelIndex === selectedModelIndex;
                    const isSelected = (selectedId !== undefined && selectedId !== null && expressIdMatch && modelIndexMatch)
                        || (selectedIds !== undefined && selectedIds.has(mesh.expressId));

                    meshBuf[32] = mesh.color[0];
                    meshBuf[33] = mesh.color[1];
                    meshBuf[34] = mesh.color[2];
                    // Selected meshes always keep their own alpha so highlights stay opaque
                    meshBuf[35] = isSelected ? mesh.color[3] : alphaForMesh(mesh.expressId, mesh.color[3]);
                    packMeshMaterial(meshBuf, mesh.color[3], mesh.finish ?? mesh.material);

                    // Section plane data (offset 40-43)
                    packSectionPlaneLanes(sectionPlaneData, meshBuf);

                    // Clip box (offset 48-55: min.xyz + pad, max.xyz + pad) → enable bit
                    const clipBit = packClipBox(options.clipBox, meshBuf, 48);

                    // Flags (offset 44-47 as u32)
                    // flags.y packs: bit 0 = sectionEnabled, bit 1 = flipped, bit 2 = clipBoxEnabled
                    meshFlags[0] = isSelected ? 1 : 0;
                    meshFlags[1] =
                        (sectionPlaneData?.enabled ? 1 : 0) |
                        (options.sectionPlane?.flipped ? 2 : 0) |
                        clipBit;
                    meshFlags[2] = 0; // unused since #5746 (was the derivative edge darkening)
                    meshFlags[3] = 0;

                    // Individual meshes retain their origin and share the RTE
                    // fragment contract with colour batches.
                    packRteFragmentSpace(relativeToEyeFrame, sectionPlaneData, options.clipBox, meshBuf, extraClipPlanes);
                    const meshOrigin = mesh.rteOrigin
                        ?? [mesh.transform.m[12], mesh.transform.m[13], mesh.transform.m[14]] as [number, number, number];
                    if (!relativeToEyeFrame.tryPackDrawableOrigin(meshOrigin, meshBuf, MESH_UNIFORM_OFFSET.drawableDelta)) {
                        outsideEyeEnvelope.add(mesh);
                        continue;
                    }
                    meshFlags[0] |= MESH_FLAG_RTE_DRAWABLE;

                    new Uint32Array(meshBuf.buffer)[MESH_UNIFORM_OFFSET.overrideParams] = mesh.expressId;
                    device.queue.writeBuffer(mesh.uniformBuffer, 0, meshBuf);
                }
            }

            // Now record draw commands
            const encoder = traceRendererColorFrameEncoder(colorCapture, device.createCommandEncoder());
            beginRendererGpuTiming(this, device, encoder);

            // GPU-driven instancing: upload state edits, then each view culls + compacts on the GPU before the passes that read it.
            const frameTemplates = this.scene.getInstancedTemplates();
            const instancePool: GpuInstancePool | null = frameTemplates.length > 0 ? this.scene.getGpuInstancePool() : null;
            const directTemplates = instancePool ? frameTemplates.filter((template) => template.poolGroup === undefined) : frameTemplates;
            if (instancePool) { this.scene.setGpuPoolHover(options.hoverOutline?.id ?? null, options.hoverOutline?.modelIndex); instancePool.flush(); }
            const colourCull = instancePool && poolCullParams(this.camera, rteCullCamera, rteCullFrustum.planes, resolveContributionThresholdPx(options.contributionCull, interacting), this.canvas.height / this.pixelRatio);
            const orthoPre = instancePool !== null && colourCull !== null && this.camera.getProjectionMode() === 'orthographic'; // its depth prepass is a separate, earlier command buffer
            if (orthoPre) { const pre = device.createCommandEncoder({ label: 'instance-cull' }); instancePool.cull(pre, colourCull); setFrameLeadCommands(encoder, pre.finish()); }

            // Sun shadow-map pass (#2670, Phase 2). Off unless the caller opts
            // in; when off the hot path pays only this check and (once) an
            // enabled=0 reset on toggle-off. Runs BEFORE the colour pass (its
            // own complete depth-only sub-pass on the same encoder); the colour
            // pass then samples the map via the environment bind group. Every
            // geometry path both casts (collectShadowOccluders) and receives
            // (the shared main-family shader), so no part of the model silently
            // stops shadowing.
            const shadowOpts = options.sunShadows;
            let shadowsThisFrame = false;
            if (shadowOpts?.enabled) {
                const bounds = this.getModelBounds();
                if (bounds) {
                    // `resolution === 0` (or unset) means Auto: pick from the
                    // device's texture limit. A manual value is clamped to that
                    // limit so a 4096 request can't fail createTexture on a
                    // 2048-max device (#2670 review).
                    const resolution = resolveShadowMapResolution(
                        shadowOpts.resolution,
                        device.limits.maxTextureDimension2D,
                    );
                    if (!this.shadowPass) {
                        this.shadowPass = new ShadowPass(device, resolution);
                    } else {
                        this.shadowPass.setResolution(resolution);
                    }
                    // Fit shadows in the same eye-relative frame as vertices.
                    const shadowEye = relativeToEyeFrame.getCameraWorld();
                    const sourceBoundsMin: [number, number, number] = [bounds.min.x, bounds.min.y, bounds.min.z];
                    const sourceBoundsMax: [number, number, number] = [bounds.max.x, bounds.max.y, bounds.max.z];
                    const boundsMin: [number, number, number] = [
                        bounds.min.x - shadowEye[0], bounds.min.y - shadowEye[1], bounds.min.z - shadowEye[2],
                    ];
                    const boundsMax: [number, number, number] = [
                        bounds.max.x - shadowEye[0], bounds.max.y - shadowEye[1], bounds.max.z - shadowEye[2],
                    ];
                    // Lateral shadow fit: the camera frustum clipped to the model
                    // (maintainer #1), so a small building on a large site keeps
                    // sharp shadows. The fit is quantized to power-of-two zoom
                    // levels and snapped to whole texels in a model-anchored
                    // light frame (shadow-light-matrix.ts), so orbiting keeps the
                    // same map — the same fit while moving and at rest, with no
                    // refit when an orbit ends. Depth always spans the whole
                    // model so up-sun occluders keep casting.
                    const camEye = this.camera.getPosition();
                    const camBasisFit = viewBasis(camEye, this.camera.getTarget(), this.camera.getUp());
                    const focusCorners: readonly Vec3Type[] | undefined = cameraFrustumFocusCorners({
                        eye: camEye,
                        forward: camBasisFit.forward,
                        right: camBasisFit.right,
                        up: camBasisFit.up,
                        fovY: this.camera.getFOV(),
                        aspect: this.canvas.height > 0 ? this.canvas.width / this.canvas.height : 1,
                        ortho: this.camera.getProjectionMode() === 'orthographic',
                        orthoHalfHeight: this.camera.getOrthoSize(),
                        lensShift: this.camera.getActiveLensShift(),
                        boundsMin: sourceBoundsMin,
                        boundsMax: sourceBoundsMax,
                    })?.map((corner) => ({
                        x: corner.x - shadowEye[0],
                        y: corner.y - shadowEye[1],
                        z: corner.z - shadowEye[2],
                    }));
                    const sun = resolveEnvironment(options.environment).sunDirection;
                    const fit = fitSunLightMatrix({ sunDirection: sun, boundsMin, boundsMax, focusCorners, resolution });
                    const occluders = collectShadowOccluders(
                        {
                            // Cast from the same visibility the colour pass draws: a
                            // fully-hidden batch is dropped and a partially-hidden one
                            // casts only its visible subset (the same cached partial
                            // sub-batch the colour pass renders), so an
                            // individually-hidden element in a shared batch stops
                            // casting instead of throwing a phantom shadow.
                            batches: this.shadowOccluderBatches(options, device),
                            instanced: directTemplates,
                            textured: this.scene.getTexturedMeshes(),
                            // Individual meshes cast too (Renderer.addMesh() /
                            // no-batch fallback); the collector skips hydrated
                            // selection copies so batched scenes don't double-cast.
                            meshes: this.scene.getMeshes(),
                        },
                        { hiddenIds: options.hiddenIds, isolatedIds: options.isolatedIds ?? undefined },
                    );
                    // Cast the same cut the colour pass draws: geometry a
                    // section plane / crop box removed from view must stop
                    // casting too, or the sliced-off roof keeps shadowing the
                    // floor it no longer covers. `sectionPlaneData` already
                    // folds in the terrain clip, so that is covered as well.
                    instancePool?.cull(encoder, { eye: shadowEye, planes: null, thresholdPx: 0 }, undefined, POOL_VIEW_SHADOW); // every live occurrence casts
                    this.shadowPass.render(encoder, fit.lightViewProj, occluders, {
                        sectionExcludedIds: this._sectionExcludedIds,
                        section: sectionPlaneData?.enabled
                            ? {
                                normal: sectionPlaneData.normal,
                                distance: sectionPlaneData.distance,
                                flipped: options.sectionPlane?.flipped === true,
                            }
                            : null,
                        box: options.clipBox?.enabled
                            ? { min: options.clipBox.min, max: options.clipBox.max }
                            : null,
                        extraPlanes: extraClipPlanes,
                    }, { cameraWorld: shadowEye, instancePool });

                    // Shadow uniform: light matrix + sampling params. The kernel
                    // width follows the sun's angular size (physical, ~0.53°
                    // like Blender's Sun lamp). Bias scales with the kernel: a
                    // wider penumbra samples farther, so the normal offset must
                    // grow with it or the kernel edge self-shadows (the hardware
                    // slope bias in ShadowPass handles the grazing-angle case).
                    const texelWorld = shadowTexelWorld(fit, resolution);
                    const sunAngleDeg = shadowOpts.sunAngleDeg ?? 0.53;
                    const pcfRadius = Math.min(Math.max(sunAngleDeg * 3.0, 0.75), 8.0);
                    const normalBias = resolveShadowNormalBiasMetres(texelWorld, pcfRadius);
                    const s = this.shadowScratch;
                    s.set(fit.lightViewProj.m, 0);
                    s[16] = 1 / resolution;  // texelSize
                    s[17] = 1;               // enabled
                    s[18] = normalBias;
                    s[19] = pcfRadius;
                    s[20] = shadowReceiverDepthBias(texelWorld, fit.depthRange); // per slope × kernel, reverse-Z clip units
                    s[21] = fit.texelCentre[0]; s[22] = fit.texelCentre[1]; s[23] = 0; // seeds the PCF rotation per model-anchored texel
                    this.pipeline.updateShadowUniform(s);
                    this.pipeline.setShadowDepthView(this.shadowPass.getDepthTextureView());
                    this.shadowsWired = true;
                    shadowsThisFrame = true;
                }
            }
            if (!shadowsThisFrame && (this.shadowsWired || this.shadowPass)) {
                // Toggle-off: disable sampling, release the depth view, and free
                // the shadow pass itself so its depth texture (16.8 MB at 2048,
                // 67 MB at 4096) is returned to the driver for the rest of the
                // session instead of lingering unused. Re-enabling reconstructs
                // it lazily on the next shadowed frame (see the `!this.shadowPass`
                // guard above). The `|| this.shadowPass` arm also covers a pass
                // that was allocated but never wired — an occluder-prep throw
                // between `new ShadowPass` and `shadowsWired = true` would
                // otherwise leak its texture until Renderer.destroy() (Greptile
                // #3053). The uniform-unwire below is a no-op when never wired.
                // #2670 review.
                this.shadowScratch[17] = 0;
                this.pipeline.updateShadowUniform(this.shadowScratch);
                this.pipeline.setShadowDepthView(null);
                this.shadowsWired = false;
                this.shadowPass?.destroy();
                this.shadowPass = null;
            }

            // Set up MSAA rendering if enabled
            const msaaView = this.pipeline.getMultisampleTextureView();
            const useMSAA = msaaView !== null && this.pipeline.getSampleCount() > 1;

            const splatFrame = this.gaussianLayer.frameReady(); // #8564: the Gaussian pass after this one loads colour and resolves MSAA
            const glass = splatFrame ? this.gaussianLayer.glassRecorder(this.pipeline.visibility) : null; // holds transparent IFC for the nearest-glass split
            if (instancePool && colourCull && (!orthoPre || shadowsThisFrame)) instancePool.cull(encoder, colourCull, renderPassTimestampWrites(encoder, 'instance-cull')); // (again, after the shadow view)
            const resolvesScene = useMSAA && !splatFrame && !this.externalTileLayer;
            const colorAttachments: GPURenderPassColorAttachment[] = [
                { view: useMSAA ? msaaView : sceneColorView, resolveTarget: resolvesScene ? sceneColorView : undefined, loadOp: 'clear', clearValue: this.rasterResolve?.clearColor(clearColor) ?? clearColor, storeOp: resolvesScene ? 'discard' : 'store' },
                { view: objectIdView, loadOp: 'clear', clearValue: { r: 0, g: 0, b: 0, a: 0 }, storeOp: needsObjectIdPass ? 'store' : 'discard' },
            ];

            let pass = this.pipeline.visibility.begin(encoder, {
                timestampWrites: renderPassTimestampWrites(encoder, 'main'),
                colorAttachments,
                depthStencilAttachment: {
                    view: this.pipeline.getDepthTextureView(),
                    depthClearValue: 0.0,  // Reverse-Z: clear to 0.0 (far plane)
                    depthLoadOp: 'clear',
                    depthStoreOp: 'store',
                    // No pipeline tests or writes stencil since the 2D-polygon cap
                    // replaced the parity cap; never store it (saves the write-back).
                    stencilClearValue: 0,
                    stencilLoadOp: 'clear',
                    stencilStoreOp: 'discard',
                },
            }, this.camera.getProjectionMode() === 'orthographic', this.canvas.width, this.canvas.height);

            // Global lighting environment: write the uniform once per frame.
            // The group(1) bind is deferred until AFTER the sky pass below —
            // the sky pipeline has an incompatible layout (its own group(0),
            // no group(1)), so drawing the sky invalidates a group(1) binding
            // on conformant WebGPU implementations (see the rebind after the
            // sky block).
            const environment = resolveEnvironment(options.environment);
            this.pipeline.updateEnvironment(options.environment);

            // Procedural sky background — replaces the flat clear colour.
            // Drawn before any geometry at the reverse-Z far plane with depth
            // writes off, so it never occludes anything and transparent
            // surfaces blend over it. (The viewer keeps this disabled while
            // the Cesium overlay composites underneath a transparent clear.)
            if (environment.skyEnabled) {
                if (!this.skyPass) {
                    this.skyPass = new SkyPass(device, {
                        colorFormat: sceneFormat,
                        objectIdFormat: 'rgba8unorm',
                        depthFormat: this.pipeline.getDepthFormat(),
                        sampleCount: this.pipeline.getSampleCount(),
                    }, rasterSceneShader(skyShaderSource, sceneFormat));
                }
                // The sky shader rebuilds a per-pixel view ray from this
                // basis, so it must be the basis the frame's view matrix was
                // built from — `viewBasis`, not a local re-derivation
                // (#2489). The copy that used to live here guarded its two
                // divisors with `|| 1` and neither numerator, so a non-finite
                // camera coordinate made every axis NaN and the sky drew as a
                // flat undefined colour over the whole viewport; and for a
                // plan pose (`up` parallel to the view direction) it returned
                // zero-length axes, which is the same picture. Reading the
                // shared basis also keeps the horizon in the sky aligned with
                // the horizon in the geometry for free.
                const camBasis = viewBasis(this.camera.getPosition(), this.camera.getTarget(), this.camera.getUp());
                this.skyPass.draw(pass, {
                    forward: [camBasis.forward.x, camBasis.forward.y, camBasis.forward.z],
                    right: [camBasis.right.x, camBasis.right.y, camBasis.right.z],
                    up: [camBasis.up.x, camBasis.up.y, camBasis.up.z],
                    fovY: this.camera.getFOV(),
                    aspect: this.canvas.height > 0 ? this.canvas.width / this.canvas.height : 1,
                    lensShift: this.camera.getActiveLensShift(),
                }, environment);
            }

            // Redundant setPipeline calls are skipped: every draw site below binds through bindPipeline.
            let boundPipeline = this.pipeline.getPipeline();
            pass.setPipeline(boundPipeline);
            const bindPipeline = (next: GPURenderPipeline): void => { if (next !== boundPipeline) { pass.setPipeline(next); boundPipeline = next; } };
            // #8564: a splat frame holds every draw from its first transparent one to the pass end for the nearest-glass split, in order.
            let mainPass = pass, held = false, extOpaqueDone = false, extSplitNdcZ: number | undefined;
            const holdGlass = (transparent: boolean, splitDepth?: number): void => { if (this.externalTileLayer?.supportsStageSplit && transparent && !extOpaqueDone) { extOpaqueDone = true; extSplitNdcZ = splitDepth; const r = spliceExternalOpaqueBeforeTransparent(pass, this.externalTileLayer, device, encoder, useMSAA ? msaaView : sceneColorView, colorAttachments, boundPipeline, this.pipeline!, sceneFormat, this.canvas, this.camera, relativeToEyeFrame, this.activePickClip(), options, splitDepth); pass = mainPass = r.pass; frameDrawCalls += r.drawCalls; } if (held || !glass) return; held = true; mainPass = pass; if (glass.begin(transparent)) { pass = glass.pass; pass.setPipeline(boundPipeline); } };

            // Bind the global lighting environment at group(1) AFTER any sky
            // draw. The sky pipeline's layout (its own group(0), no group(1))
            // is incompatible with the main layout, so drawing the sky
            // invalidates the group(1) binding on strict WebGPU
            // implementations. The flat batch loops below re-set only group(0)
            // per batch (the instanced passes re-bind group(1) themselves), so
            // without this rebind every non-'default' lighting preset — the
            // only presets that enable the sky — blanked the model on those
            // drivers. Binding while the main pipeline is current keeps it
            // valid for every main-family draw that follows.
            this.pipeline.setEntityColorTableBuffer(this.scene.getEntityColorTable().getBuffer());
            pass.setBindGroup(1, this.pipeline.getEnvironmentBindGroup());
            bindSectionExclusions(pass, device, 2);

            // Selected meshes drawn this frame, for the selection-mask pass
            // (#5390) after `pass.end()` below. Populated inside the batched
            // branch, where the highlight draw itself happens; empty in the
            // no-batches fallback, which does not draw selection either.
            let selectedMeshesForMask: readonly Mesh[] = [];

            // Check if we have batched meshes (preferred for performance)
            const allBatchedMeshes = this.scene.getBatchedMeshes();

            // PERFORMANCE FIX: Always use batch rendering when we have batches
            // Apply visibility filtering at the BATCH level instead of creating individual meshes
            // This keeps draw calls at ~50-200 instead of 60K+
            // #961: also enter this block when there are textured meshes but no
            // colour batches (e.g. a model that is only a textured type-geometry
            // boiler) — the textured sub-pass lives inside this block.
            if (allBatchedMeshes.length > 0 || this.scene.getTexturedMeshes().length > 0 || this.scene.getInstancedTemplates().length > 0) {
                // Frustum culling for batched meshes - skip entire batches outside the camera view
                // This is the primary performance optimization for large models (200K+ meshes)
                const frustum = rteCullFrustum;

                // Contribution culling (issue #1682): skip batches whose world
                // AABB projects below a pixel threshold. Disabled unless the
                // caller opts in via options.contributionCull; the threshold is
                // raised while interacting (quality matters least mid-gesture).
                const contribThresholdPx = resolveContributionThresholdPx(
                    options.contributionCull,
                    interacting,
                );
                // LOD1 (issue #1682 phase 5): batches projecting below this draw their simplified indices, except a highlighted entity's (full-detail-batches.ts).
                // Shares the cull camera; a batch below the CULL threshold is skipped, so a lod threshold at or below it never fires.
                // No LOD1 under sun shadows: the map holds full detail, and a simplified receiver sits off
                // that surface, so it self-shadows into ragged acne that flips as parts cross the LOD radius.
                const lodScreenPx = !shadowsThisFrame && options.lod && options.lod.screenPx > 0 ? options.lod.screenPx : 0;
                const lodBatches = new Set<number>();
                let cullCam: CullCameraState | null = null;
                if (contribThresholdPx > 0 || lodScreenPx > 0) {
                    const eye = this.camera.getPosition();
                    const tgt = this.camera.getTarget();
                    const dx = tgt.x - eye.x, dy = tgt.y - eye.y, dz = tgt.z - eye.z;
                    const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
                    cullCam = {
                        eye,
                        // Degenerate (eye == target) stays zero-length — the
                        // projection helper fails open (never culls) on it.
                        viewDir: len > 0 ? { x: dx / len, y: dy / len, z: dz / len } : { x: 0, y: 0, z: 0 },
                        mode: this.camera.getProjectionMode(),
                        fovYRadians: this.camera.getFOV(),
                        orthoHalfHeight: this.camera.getOrthoSize(),
                        viewportHeightPx: this.canvas.height / this.pixelRatio, // CSS px, like the thresholds
                    };
                }

                // Separate batches into opaque and transparent, filtering by visibility.
                // A partly hidden batch is drawn whole and the GPU discards its hidden
                // entities (#10264 S2): `filtered` maps each such draw to its visible
                // part, which decides its fade, ghosting and routing.
                const opaqueBatches: typeof allBatchedMeshes = [];
                const transparentBatches: typeof allBatchedMeshes = [];
                const filtered = new Map<BatchedMesh, AlphaBatchLike>();
                const drawnPart = (batch: BatchedMesh): AlphaBatchLike => filtered.get(batch) ?? batch;

                // Sub-batches only for colour, never for visibility: the override-
                // promotion split (#677) and the per-entity X-Ray alpha split (#4129),
                // see partial-batch-requests.ts.
                const partialRequests = new PartialBatchRequests(
                    colorOverrides,
                    xray,
                    (b) => this.scene.canPartitionBatch(b), xray.fades,
                );
                const partiallyVisibleBatches = partialRequests.items;
                const route = (b: BatchedMesh, part: AlphaBatchLike | null): void => {
                    if (part) filtered.set(b, part);
                    const drawn = part ?? b;
                    (shouldRouteBatchTransparent(alphaForBatch(drawn, b.color[3]), batchEntities(drawn), colorOverrides, xray.fades) ? transparentBatches : opaqueBatches).push(b);
                };

                // Discard-free / no-object-id twins when nothing clips (opaque-draw-variants.ts); clipBox.enabled = packClipBox's bit below.
                const opaqueMode = (instancedDiscards?: boolean) => resolveOpaqueDrawMode({ perspective: this.camera.getProjectionMode() !== 'orthographic',
                    clipping: sectionPlaneData?.enabled === true || options.clipBox?.enabled === true || extraClipPlanes.length > 0, edges: needsObjectIdPass, instancedDiscards });
                const flatMode = opaqueMode();
                // Draw stream: once engaged, plain opaque whole batches move to it; the rest stay in this loop.
                const loopBatches = this.drawStream.begin(device, this.pipeline, allBatchedMeshes, this.scene.getPickGeometryRevision(),
                    `${this._partialBatchEpoch}|${xray.active}|${options.emphasizeOverrides === true}|${hasVisibilityFiltering}`, this.scene.getSpatialChunking()?.cellSize ?? 0, {
                        visibility: (b) => (this.scene.isGpuTessellatedBatch(b) ? 'none' : hasVisibilityFiltering ? this._batchVisibility.classify(b, this._visibilityVersion, options.hiddenIds, options.isolatedIds) : 'all'),
                        alpha: (b) => alphaForBatch(b, b.color[3]), colorOverrides, colorOverrideGen, emphasize: options.emphasizeOverrides === true, xrayActive: xray.active,
                        forEachPiece: (visit) => this.scene.forEachFlatMeshData(visit), requestRender: () => this.requestRender(),
                    }, flatMode, !deferPost);
                const fullDetail = lodScreenPx > 0 || this.drawStream.engaged ? this.fullDetail.resolve(allBatchedMeshes, this.scene.getPickGeometryRevision(), selectedExpressIds, options.hoverOutline?.id ?? null, indexedBatchesHolding(this.scene)) : undefined; frameBatchesFullDetail = fullDetail?.size ?? 0;
                for (let batch of loopBatches) {
                    // Frustum culling: skip batches entirely outside the camera view
                    if (batch.bounds) {
                        if (!isRteAabbVisible(frustum, batch.bounds, rteCullCamera)) {
                            frameBatchesFrustumCulled++;
                            continue; // Entire batch is off-screen
                        }
                        if (cullCam && !batch.lodParts) { // a batch with parts decides per part as it draws (lod-parts.ts)
                            const px = projectedAabbRadiusPx(batch.bounds.min, batch.bounds.max, cullCam);
                            // Contribution cull: the whole batch projects below the
                            // pixel threshold — drawing it could change at most a
                            // (sub-)pixel. Selected entities still highlight: the
                            // selection pass draws per-mesh, independent of batches.
                            if (contribThresholdPx > 0 && px < contribThresholdPx) {
                                frameBatchesContributionCulled++;
                                continue;
                            }
                            // LOD1: small-but-visible batches draw the simplified
                            // index range over the same vertices.
                            if (lodScreenPx > 0 && px < lodScreenPx && batch.lod1IndexBuffer && !fullDetail?.has(batch)) {
                                lodBatches.add(batch.id);
                            }
                        }
                    }

                    // Skip a completely hidden batch; a partly hidden one keeps its visible part.
                    const vis = hasVisibilityFiltering ? this._batchVisibility.classify(batch, this._visibilityVersion, options.hiddenIds, options.isolatedIds) : 'all';
                    if (vis === 'none') continue;
                    const part = vis === 'all' ? null : vis;
                    const alpha = alphaForBatch(part ?? batch, batch.color[3]);
                    const nativelyTransparent = alpha < 0.99;

                    // Drawn as sub-batches: per X-Ray alpha (#4129), or promoted/remaining
                    // for a transparent batch with mixed overrides (#677). Decided before
                    // the residency step, since the subsets never read the parent's own
                    // GPU buffers (#9136).
                    const split = pushSplit(partialRequests, this.scene, batch, nativelyTransparent, part?.visibleIds ?? null);
                    if (split !== 'whole') { if (split === 'pieces') frameBatchesNotResident++; continue; }
                    // Never drawn with its hidden entities: without the GPU test it stays out.
                    if (part && !canFilterOnGpu(batch, this._gpuVisibility)) { frameBatchesNotResident++; continue; }

                    // Drawn from its OWN GPU buffers. An evicted batch (residency budget,
                    // #1682 phase 3a) is skipped for a frame while its rebuild is queued;
                    // an evicted parent past the rebuild cap draws last frame's subsets (#9227),
                    // under this frame's visibility test when it is partly hidden.
                    const whole = batchForWholeDraw(this.scene, batch, device, this.pipeline);
                    if (!whole) {
                        frameBatchesNotResident++;
                        for (const sub of this.scene.subsetStandIns(batch)) route(sub, part);
                        continue;
                    }
                    route(whole, part); // an evicted parent's rebuild when its subset was on screen (#9050)
                }

                // Retire the alpha-split slots this frame's classification did NOT
                // ask for (#4129 review): an X-Ray edit that makes a batch uniform
                // again, or that shrinks its group count, orphans slots the draw
                // loop below never revisits. Only on an epoch change — while the
                // state holds, the split shape is stable and nothing can be
                // orphaned, so the steady-state cost is zero.
                if (partialEpochChanged) {
                    this.scene.retireUnusedAlphaSlots(partialRequests.requestedKeys());
                }

                const tpl = this.uniformScratch;
                const tplFlags = this.uniformScratchU32;
                tpl.set(viewProj, 0);
                relativeToEyeFrame.packUniforms(tpl, MESH_UNIFORM_OFFSET.rteViewProj);
                packRteCameraOrigin(relativeToEyeFrame, tpl);
                // Identity model matrix (positions already in world space)
                tpl[16] = 1; tpl[17] = 0; tpl[18] = 0; tpl[19] = 0;
                tpl[20] = 0; tpl[21] = 1; tpl[22] = 0; tpl[23] = 0;
                tpl[24] = 0; tpl[25] = 0; tpl[26] = 1; tpl[27] = 0;
                tpl[28] = 0; tpl[29] = 0; tpl[30] = 0; tpl[31] = 1;
                // Colour + material row (tpl[32..39]) are patched per draw; the
                // instanced passes keep this opaque default.
                packMeshMaterial(tpl);
                packSectionPlaneLanes(sectionPlaneData, tpl);
                // Clip box (offset 48-55: min.xyz + pad, max.xyz + pad) → enable bit
                const tplClipBit = packClipBox(options.clipBox, tpl, 48);
                // flags layout (main shader):
                //   x = isSelected (0/1)
                //   y = section/clip bitfield:
                //       bit 0 = sectionEnabled, bit 1 = flipped, bit 2 = clipBoxEnabled
                //   z, w = unused, written as 0. They fed the in-shader derivative
                //          edge darkening, removed in #5746; edges come from the
                //          edge pass. The lanes stay so the struct layout is unchanged.
                tplFlags[0] = 0;
                tplFlags[1] =
                    (sectionPlaneData?.enabled ? 1 : 0) |
                    (options.sectionPlane?.flipped ? 2 : 0) |
                    tplClipBit;
                tplFlags[2] = 0;
                tplFlags[3] = 0;
                // Flat/quantized/textured batches enter WGSL in the single
                // camera-relative frame. Their fragment clip inputs must use
                // that same frame; mixing a local vertex with a 5,000 km f32
                // world plane loses centimetre cuts before the comparison.
                packRteFragmentSpace(relativeToEyeFrame, sectionPlaneData, options.clipBox, tpl, extraClipPlanes);

                // Helper function to render a batch — patches color into the shared template.
                // Opaque draws shade colour overrides from the entity colour table (#6076).
                const choosePart = (p: LodPart): PartDraw => (cullCam ? partDraw(p, projectedAabbRadiusPx(p.bounds.min, p.bounds.max, cullCam), contribThresholdPx, lodScreenPx) : PartDraw.Lod0);
                // A transparent draw holding a user-faded id paints every deliberate colour in it, keeping alpha (#13179).
                const renderBatch = (batch: typeof allBatchedMeshes[0], transparent: boolean) => {
                    if (!batch.bindGroup || !batch.uniformSlot) return;

                    // Patch the per-batch colour, and the material its AUTHORED
                    // alpha implies: an X-Ray fade is not glass (#5386).
                    tpl[32] = batch.color[0];
                    tpl[33] = batch.color[1];
                    tpl[34] = batch.color[2];
                    tpl[35] = alphaForBatch(drawnPart(batch), batch.color[3]);
                    packMeshMaterial(tpl, batch.color[3], batch.finish);

                    // Rebase batch-local vertices; translation lives in tpl[28..30].
                    const o = batch.origin;
                    tpl[28] = o ? o[0] : 0;
                    tpl[29] = o ? o[1] : 0;
                    tpl[30] = o ? o[2] : 0;
                    // The regular model matrix remains for absolute-space
                    // fragment work (section/shadow); vertex projection uses
                    // this f64-subtracted high/low origin instead.
                    if (!relativeToEyeFrame.tryPackDrawableOrigin(o ?? [0, 0, 0], tpl, MESH_UNIFORM_OFFSET.drawableDelta)) return;
                    tplFlags[0] = (tplFlags[0] | MESH_FLAG_RTE_DRAWABLE) & ~MESH_FLAG_ENTITY_VISIBILITY | (filtered.has(batch) ? MESH_FLAG_ENTITY_VISIBILITY : 0);

                    // Quantized dequantization params (issue #1682 phase 6);
                    // zeroed for f32 batches (their pipelines ignore them).
                    const qz = batch.quantized;
                    tpl[56] = qz ? qz.min[0] : 0;
                    tpl[57] = qz ? qz.min[1] : 0;
                    tpl[58] = qz ? qz.min[2] : 0;
                    tpl[59] = qz ? qz.step : 0;

                    const painted = batchHasColorOverride(batch, colorOverrides, colorOverrideGen)
                        && (!transparent || xray.holdsFade(drawnPart(batch)));
                    packOverrideParams(this.uniformOverrideU32, batchEntityIdAnchor(batch), painted, options.emphasizeOverrides === true, transparent);
                    this.uniformOverrideU32[0] = batchEntityIdAnchor(batch) ?? 0xFFFFFFFF;
                    stageMeshUniforms(batch.uniformSlot, tpl); // uploaded by flushMeshUniforms before submit
                    this.uniformOverrideU32.fill(0);

                    // Single draw call for entire batch! LOD1-selected batches
                    // bind their simplified index range over the same vertices.
                    const useLod1 = batch.lod1IndexBuffer && batch.lod1IndexCount && lodBatches.has(batch.id);
                    pass.setBindGroup(0, batch.bindGroup);
                    pass.setVertexBuffer(0, batch.vertexBuffer);
                    const drawn = drawBatchIndices(pass, batch, !!useLod1, fullDetail?.has(batch) ? fullDetailParts(choosePart) : choosePart); // draw calls * 2 + LOD1 bit (lod-parts.ts)
                    if (drawn & 1) frameBatchesAtLod1++;
                    frameDrawCalls += drawn >> 1;
                    if (drawn > 0) frameBatchesDrawn++; else if (batch.lodParts) frameBatchesContributionCulled++; // 0: every part culled (1: only an empty LOD1 range)
                };

                // Quantized batches (issue #1682 phase 6) draw through the quantized
                // variants; scene only quantizes once the probe verified they exist, so
                // the f32 fallback is type-safety (`flatMode`: see the draw stream above).
                const filteredMode = { ...flatMode, discardFree: false }; // the visibility test discards
                const pipeFor = (batch: typeof allBatchedMeshes[0], kind: 'opaque' | 'transparent'): GPURenderPipeline => {
                    if (kind === 'opaque') return this.pipeline!.opaquePipeline(batch.quantized ? 'quantized' : 'flat', filtered.has(batch) ? filteredMode : flatMode, !deferPost);
                    const ghost = xray.isGhostBatch(drawnPart(batch)) ? this.pipeline!.getGhostPipeline(!!batch.quantized, () => this.requestRender()) : null;
                    return ghost ?? (batch.quantized ? this.pipeline!.getQuantizedPipelineVariant('transparent') : null) ?? this.pipeline!.getTransparentPipeline();
                };

                // Render opaque batches with the opaque (double-sided) pipeline,
                // nearest first so early depth rejects the overdraw (opaque-draw-order.ts).
                // Material-layer slices are NOT backface-culled: since #1311 they are
                // open bands whose UNION is the wall's watertight skin, and IFC winding
                // is not reliably outward, so culling them punched holes (wall read hollow).
                sortOpaqueFrontToBack(opaqueBatches, this.camera.getPosition());
                for (const batch of opaqueBatches) {
                    bindPipeline(pipeFor(batch, 'opaque'));
                    renderBatch(batch, false);
                }
                if (this.drawStream.engaged) {
                    tplFlags[0] = (tplFlags[0] | MESH_FLAG_RTE_DRAWABLE) & ~MESH_FLAG_ENTITY_VISIBILITY;
                    this.uniformOverrideU32.fill(0);
                    const ortho = this.camera.getProjectionMode() === 'orthographic';
                    frameStream = this.drawStream.encode(tpl, relativeToEyeFrame, {
                        pass, mode: flatMode, allowBundles: !ortho, ortho: ortho && this.pipeline.visibility.getBinding() ? this.pipeline.visibility : undefined,
                        visible: (min, max) => isRteAabbVisible(frustum, { min, max }, rteCullCamera),
                        projectedPx: (min, max) => (cullCam ? projectedAabbRadiusPx(min, max, cullCam) : Infinity),
                        contribPx: contribThresholdPx, lodPx: lodScreenPx, noProxies: shadowsThisFrame, eye: this.camera.getPosition(), interacting, fullDetail,
                        projection: { ortho, orthoHalfHeight: this.camera.getOrthoSize(), fovYRadians: this.camera.getFOV(), viewportHeightPx: this.canvas.height / this.pixelRatio },
                    }, (b) => this.scene.recordBatchDrawn(b));
                    frameDrawCalls += frameStream.draws; frameBatchesDrawn += frameStream.draws;
                    // A bundle replay (and the stream's own binds) reset the pass state the code below assumes.
                    pass.setPipeline(boundPipeline); pass.setBindGroup(1, this.pipeline.getEnvironmentBindGroup()); bindSectionExclusions(pass, device, 2);
                }

                // GPU-instancing pass — repeated geometry collated by the producer
                // into one template + a per-occurrence instance buffer (mat4 +
                // entityId + rgba), drawn with the instanced pipeline as
                // drawIndexed(indexCount, instanceCount). INERT until the worker
                // feeds shards (getInstancedTemplates() empty ⇒ no draws ⇒ the flat
                // path is unchanged). The per-instance matrix already folds the
                // IFC Z-up→WebGL Y-up swap, so the uniform's model is unused here;
                // we reuse the frame's viewProj + section + flags from `tpl`.
                const instancedTemplates = directTemplates;
                // Cull templates ONCE per frame; the transparent instanced
                // sub-pass below reuses this list. Frustum: the union of the
                // occurrences' world AABBs off-screen ⇒ every occurrence is.
                // Contribution: the LARGEST occurrence projected at the union
                // box's nearest view depth is an upper bound for any single
                // occurrence — bolts-scattered-everywhere templates cull as
                // soon as no bolt can exceed the pixel threshold, even though
                // the union box itself is model-sized. Templates with a
                // selected occurrence are exempt so the highlight can't vanish.
                // CATIA-class models put ~97% of draw calls in this pass, so
                // this is where interactive frame cost lives (issue #1682).
                let visibleInstanced: InstancedTemplateGPU[] | readonly InstancedTemplateGPU[] =
                    instancedTemplates;
                if (instancedTemplates.length > 0) {
                    const kept: InstancedTemplateGPU[] = [];
                    for (const it of instancedTemplates) {
                        if (it.bounds) {
                            if (!isRteAabbVisible(frustum, it.bounds, rteCullCamera)) {
                                frameInstancedFrustumCulled++;
                                continue;
                            }
                            if (
                                contribThresholdPx > 0 &&
                                cullCam &&
                                it.selectedCount === 0 &&
                                projectedInstancedRadiusPx(it.bounds.min, it.bounds.max, it.maxOccRadius, cullCam) <
                                    contribThresholdPx
                            ) {
                                frameInstancedContributionCulled++;
                                continue;
                            }
                        }
                        kept.push(it);
                    }
                    visibleInstanced = kept;
                }
                // Per-template instance runs inside this frame's RTE envelope,
                // shared by the opaque and transparent instanced sub-passes.
                let visibleInstancedRuns: (readonly InstanceRun[])[] = [];
                if (instancePool) {
                    // Same uniforms, pipeline and shaders as below; the pool binds each
                    // draw group's compacted region and draws it indirect.
                    this.pipeline.writeRawUniforms(tpl, MESH_FLAG_RTE_DRAWABLE | 0x4);
                    bindPipeline(this.pipeline.opaquePipeline('instanced', opaqueMode(this.scene.instancedMayDiscard()), !deferPost));
                    pass.setBindGroup(0, this.pipeline.getBindGroup());
                    pass.setBindGroup(1, this.pipeline.getEnvironmentBindGroup());
                    bindSectionExclusions(pass, device, 2);
                    const draws = instancePool.draw(pass);
                    frameDrawCalls += draws;
                    frameInstancedDrawn += draws;
                }
                if (visibleInstanced.length > 0) {
                    visibleInstancedRuns = uploadInstancedRteDeltas(device, visibleInstanced, relativeToEyeFrame.getCameraWorld());
                    // Opaque instanced pass. flags.x bit 2 marks "instanced pass" so the
                    // shader routes per-instance opacity: opaque (or selected) occurrences
                    // draw here; translucent ones (lens/x-ray/compare overrides) are
                    // discarded and drawn in the transparent sub-pass below.
                    this.pipeline.writeRawUniforms(tpl, MESH_FLAG_RTE_DRAWABLE | 0x4);
                    bindPipeline(this.pipeline.opaquePipeline('instanced', opaqueMode(this.scene.instancedMayDiscard()), !deferPost));
                    pass.setBindGroup(0, this.pipeline.getBindGroup());
                    pass.setBindGroup(1, this.pipeline.getEnvironmentBindGroup());
                    bindSectionExclusions(pass, device, 2);
                    for (const [i, it] of visibleInstanced.entries()) {
                        pass.setVertexBuffer(0, it.vertexBuffer);
                        pass.setVertexBuffer(1, it.instanceBuffer);
                        pass.setVertexBuffer(INSTANCED_RTE_DELTA_SLOT, it.rteDeltas.buffer);
                        pass.setIndexBuffer(it.indexBuffer, 'uint32');
                        const runs = visibleInstancedRuns[i]!;
                        frameDrawCalls += drawInstanceRuns(pass, it.indexCount, runs);
                        if (runs.length > 0) frameInstancedDrawn++;
                    }
                    // The TRANSPARENT instanced sub-pass is drawn later, alongside the
                    // flat transparent batches, so it blends after ALL opaque geometry
                    // (incl. the textured sub-pass below) has written depth.
                }

                // #961: textured meshes — dedicated sub-pass right after opaque
                // batches (writes depth + object-id, so overlay/section/picking
                // all behave like normal opaque geometry). Each mesh has its own
                // vertex buffer (with a UV lane), texture, sampler and bindGroup.
                const texturedMeshes = this.scene.getTexturedMeshes();
                if (texturedMeshes.length > 0) {
                    bindPipeline(this.pipeline.getTexturedPipeline());
                    for (const tm of texturedMeshes) {
                        // Honour hide/isolate — textured meshes bypass the batch
                        // visibility filtering above, so apply it per-mesh here or
                        // hidden/isolated elements would stay visible and keep
                        // writing depth + object IDs.
                        if (hasVisibilityFiltering) {
                            if (options.hiddenIds?.has(tm.expressId)) continue;
                            if (hasIsolatedFilter && !options.isolatedIds!.has(tm.expressId)) continue;
                        }
                        // Per-entity transparency override (e.g. a Pset/lens alpha):
                        // a fully-transparent override hides the mesh. NOTE: the
                        // textured pipeline is opaque, so a *partial* alpha can't
                        // blend — textured surfaces render opaque (acceptable for
                        // the photo/pattern type-geometry these carry; a transparent
                        // textured pipeline would be needed for true blending).
                        const txAlpha = alphaForBatch(
                            { expressIds: [tm.expressId], color: tm.color },
                            tm.color[3],
                        );
                        if (txAlpha <= 0.01) continue;
                        // Lens / Pset colour override tints the sampled texel — the
                        // entity colour table is off for textured draws (#6076),
                        // so applying the override here is what recolours them.
                        const txOverride = colorOverrides?.get(tm.expressId);
                        // `world = origin + position`: the vertex buffer stores
                        // positions in this mesh's per-element local frame, so the
                        // model translation carries the world magnitude (#1973).
                        // Per mesh, which also overwrites the column renderBatch
                        // left set to the last opaque batch's origin. This used to
                        // be hoisted out of the loop and hard-zeroed — right only
                        // for the orphan type-geometry path (origin == 0), and it
                        // drew every textured occurrence collapsed toward the
                        // world origin.
                        tpl[28] = tm.origin[0]; tpl[29] = tm.origin[1]; tpl[30] = tm.origin[2];
                        if (!relativeToEyeFrame.tryPackDrawableOrigin(tm.origin, tpl, MESH_UNIFORM_OFFSET.drawableDelta)) continue;
                        tplFlags[0] = (tplFlags[0] | MESH_FLAG_RTE_DRAWABLE) & ~MESH_FLAG_ENTITY_VISIBILITY; // filtered on the CPU above
                        tpl[32] = txOverride ? txOverride[0] : tm.color[0];
                        tpl[33] = txOverride ? txOverride[1] : tm.color[1];
                        tpl[34] = txOverride ? txOverride[2] : tm.color[2];
                        tpl[35] = txAlpha;
                        // Same authored-alpha + material contract as the flat/batched
                        // paths (mesh-material.ts) — a call with neither argument
                        // silently gave every textured metal or translucent mesh the
                        // opaque dielectric default (#5623 review). The pipeline
                        // itself is still opaque/depth-write only (no blend state,
                        // see `txAlpha` above), so a translucent authored alpha still
                        // never actually blends here — only the glass/roughness
                        // CHOICE in the shader follows the same rule as everywhere
                        // else, for the same reason `tm.material` does.
                        packMeshMaterial(tpl, tm.color[3], tm.finish ?? tm.material);
                        this.uniformOverrideU32[0] = tm.expressId;
                        device.queue.writeBuffer(tm.uniformBuffer, 0, tpl);
                        pass.setBindGroup(0, tm.bindGroup);
                        pass.setVertexBuffer(0, tm.vertexBuffer);
                        pass.setIndexBuffer(tm.indexBuffer, 'uint32');
                        pass.drawIndexed(tm.indexCount);
                        frameDrawCalls++;
                    }
                }

                // The X-Ray and promotion sub-batches: cached subsets of a batch's
                // pieces, each drawn with one call.
                if (partiallyVisibleBatches.length > 0) {
                    // Transparent sub-batches are deferred to a second pass below:
                    // they write no depth, so an opaque sub-batch drawn after one
                    // paints straight over it. That is routine since #4129 — an
                    // X-Rayed batch emits a faded group AND a solid one.
                    const transparentSubBatches: typeof allBatchedMeshes = [];
                    for (const { sourceBatch, sourceBatchKey, colorKey, visibleIds, color } of partiallyVisibleBatches) {
                        // Get or create a cached sub-batch for this visibility state
                        const subBatch = this.scene.getOrCreatePartialBatch(
                            sourceBatchKey,
                            colorKey,
                            visibleIds,
                            device,
                            this.pipeline,
                            this._partialBatchEpoch
                        );

                        if (subBatch) {
                            this.scene.recordBatchSubsetDrawn(sourceBatch, true, sourceBatchKey); // keeps its pieces warm, not its own buffers (#9034, #9050)
                            // Use opaque or transparent pipeline based on resolved alpha
                            // (not the parent batch's color[3] — that ignores transparencyOverrides).
                            // Promote to opaque if any expressId in the sub-batch carries a
                            // lens/Pset colour override, so the colour table paints it (#6076).
                            const isTransparent = shouldRouteBatchTransparent(
                                alphaForBatch(subBatch, color[3]),
                                batchEntities(subBatch),
                                colorOverrides, xray.fades,
                            );
                            if (isTransparent) {
                                transparentSubBatches.push(subBatch);
                                continue;
                            }
                            // Opaque (incl. material-layer slices): double-sided.
                            // Layer slices are NOT culled — since #1311 they are
                            // open watertight-skin bands with unreliable winding,
                            // so culling punched holes (wall read hollow). See the
                            // full-batch path above.
                            bindPipeline(pipeFor(subBatch, 'opaque'));
                            renderBatch(subBatch, false); // one draw call for the whole subset
                        }
                    }
                    if (transparentSubBatches.length > 0) holdGlass(true, computeNativeTransparentSplitDepth(relativeToEyeFrame, transparentSubBatches, transparentBatches, transparentMeshes, this.scene.hasTransparentInstances() ? (instancePool ? frameTemplates : visibleInstanced) : []));
                    for (const subBatch of transparentSubBatches) {
                        bindPipeline(pipeFor(subBatch, 'transparent'));
                        renderBatch(subBatch, true);
                    }
                }

                // Filled, hatched 3D cut surfaces are now rendered by
                // Section2DOverlayRenderer using the exact polygons from
                // SectionCutter (triangle-plane intersection). The old
                // stencil-parity SectionCapRenderer is no longer in the
                // render loop — parity XOR on non-manifold IFC geometry
                // leaks stencil bits into empty sky, and no amount of
                // bounded quads or second-bit gating fixed that robustly.
                // See the 2D-overlay draw call further below in this same
                // render pass, which now emits the cap.

                // Prepare selected meshes once, then render them LAST so transparent batches
                // don't overwrite highlight color (glass otherwise appears unhighlighted).
                selectedMeshesForMask = selectedMeshes;

                // Transparent instanced sub-pass — drawn here (after ALL opaque incl. the
                // textured sub-pass) so ghosted/x-rayed instanced occurrences blend over
                // a complete depth buffer. Only runs when an override actually made some
                // occurrence translucent (otherwise zero cost). flags.x bit 3 flips the
                // shader's opacity routing so only translucent occurrences draw here.
                const instancedTransparentPipeline = this.pipeline.getInstancedTransparentPipeline();
                const instancedTransparent = (instancePool !== null || visibleInstanced.length > 0) && this.scene.hasTransparentInstances() && instancedTransparentPipeline !== null;
                holdGlass(transparentBatches.length + transparentMeshes.length > 0 || instancedTransparent, computeNativeTransparentSplitDepth(relativeToEyeFrame, transparentBatches, transparentMeshes, instancedTransparent ? (instancePool ? frameTemplates : visibleInstanced) : []));
                if (instancedTransparent) {
                    this.pipeline.writeRawUniforms(tpl, MESH_FLAG_RTE_DRAWABLE | 0x4 | 0x8);
                    bindPipeline(instancedTransparentPipeline);
                    pass.setBindGroup(0, this.pipeline.getBindGroup());
                    pass.setBindGroup(1, this.pipeline.getEnvironmentBindGroup());
                    bindSectionExclusions(pass, device, 2);
                    if (instancePool) frameDrawCalls += instancePool.draw(pass);
                    for (const [i, it] of visibleInstanced.entries()) {
                        pass.setVertexBuffer(0, it.vertexBuffer);
                        pass.setVertexBuffer(1, it.instanceBuffer);
                        pass.setVertexBuffer(INSTANCED_RTE_DELTA_SLOT, it.rteDeltas.buffer);
                        pass.setIndexBuffer(it.indexBuffer, 'uint32');
                        frameDrawCalls += drawInstanceRuns(pass, it.indexCount, visibleInstancedRuns[i]!);
                    }
                }

                // Render transparent BATCHED meshes with transparent pipeline (after opaque batches and selections)
                if (transparentBatches.length > 0) {
                    for (const batch of transparentBatches) {
                        bindPipeline(pipeFor(batch, 'transparent'));
                        renderBatch(batch, true);
                    }
                }

                // Render transparent individual meshes with transparent pipeline
                if (transparentMeshes.length > 0) {
                    bindPipeline(this.pipeline.getTransparentPipeline());
                    for (const mesh of transparentMeshes) {
                        if (!mesh.bindGroup || !mesh.uniformBuffer) {
                            continue;
                        }

                        tpl.set(viewProj, 0);
                        tpl.set(mesh.transform.m, 16);
                        tpl[32] = mesh.color[0]; tpl[33] = mesh.color[1];
                        tpl[34] = mesh.color[2]; tpl[35] = alphaForMesh(mesh.expressId, mesh.color[3]);
                        packMeshMaterial(tpl, mesh.color[3], mesh.finish ?? mesh.material);
                        packSectionPlaneLanes(sectionPlaneData, tpl);
                        tplFlags[0] = 0;
                        tplFlags[1] =
                            (sectionPlaneData?.enabled ? 1 : 0) |
                            (options.sectionPlane?.flipped ? 2 : 0) |
                            tplClipBit;
                        tplFlags[2] = 0;
                        tplFlags[3] = 0;
                        packRteFragmentSpace(relativeToEyeFrame, sectionPlaneData, options.clipBox, tpl, extraClipPlanes);
                        const transparentOrigin = mesh.rteOrigin ?? [mesh.transform.m[12], mesh.transform.m[13], mesh.transform.m[14]] as [number, number, number];
                        if (!relativeToEyeFrame.tryPackDrawableOrigin(transparentOrigin, tpl, MESH_UNIFORM_OFFSET.drawableDelta)) continue;
                        tplFlags[0] |= MESH_FLAG_RTE_DRAWABLE;

                        this.uniformOverrideU32[0] = mesh.expressId;
                        device.queue.writeBuffer(mesh.uniformBuffer, 0, tpl);

                        pass.setBindGroup(0, mesh.bindGroup);
                        pass.setVertexBuffer(0, mesh.vertexBuffer);
                        pass.setIndexBuffer(mesh.indexBuffer, 'uint32');
                        pass.drawIndexed(mesh.indexCount, 1, 0, 0, 0);
                        frameDrawCalls++;
                    }
                }

                // Render selected meshes with highlight LAST (on top of transparent geometry too)
                glass?.markGlassEnd();
                frameDrawCalls += drawSelectionHighlights(selectedMeshes, { pass, device, pipeline: this.pipeline, bindPipeline, tpl, tplFlags, overrideU32: this.uniformOverrideU32,
                    viewProj, section: sectionPlaneData, sectionFlipped: options.sectionPlane?.flipped === true, clipBit: tplClipBit, clipBox: options.clipBox, extraPlanes: extraClipPlanes,
                    relativeToEyeFrame, onBatchDrawn: (batch) => this.scene.recordBatchDrawn(batch) });
                this.uniformOverrideU32.fill(0);
            } else {
                // Fallback: render individual meshes (only when no batches exist)
                // Render opaque meshes with per-mesh bind groups
                for (const mesh of opaqueMeshes) {
                    if (outsideEyeEnvelope.has(mesh)) continue;
                    if (mesh.bindGroup) {
                        pass.setBindGroup(0, mesh.bindGroup);
                    } else {
                        pass.setBindGroup(0, this.pipeline.getBindGroup());
                    }
                    pass.setVertexBuffer(0, mesh.vertexBuffer);
                    pass.setIndexBuffer(mesh.indexBuffer, 'uint32');
                    pass.drawIndexed(mesh.indexCount, 1, 0, 0, 0);
                    frameDrawCalls++;
                }

                // Render transparent meshes with transparent pipeline (alpha blending)
                holdGlass(transparentMeshes.length > 0, computeNativeTransparentSplitDepth(relativeToEyeFrame, transparentMeshes));
                if (transparentMeshes.length > 0) {
                    pass.setPipeline(this.pipeline.getTransparentPipeline());
                    for (const mesh of transparentMeshes) {
                        if (outsideEyeEnvelope.has(mesh)) continue;
                        if (mesh.bindGroup) {
                            pass.setBindGroup(0, mesh.bindGroup);
                        } else {
                            pass.setBindGroup(0, this.pipeline.getBindGroup());
                        }
                        pass.setVertexBuffer(0, mesh.vertexBuffer);
                        pass.setIndexBuffer(mesh.indexBuffer, 'uint32');
                        pass.drawIndexed(mesh.indexCount, 1, 0, 0, 0);
                        frameDrawCalls++;
                    }
                }
            }

            glass?.markLater(); // points, reference images and overlays keep their place after transparent IFC
            // Draw point clouds (IFCx inline + streamed LAS/LAZ).
            // Shares the depth buffer + section plane state with the mesh pipeline so
            // points occlude triangles and vice versa. The splat shader needs the
            // viewport size to convert pixel sizes into clip-space offsets.
            let drewPoints = false;
            if (this.pointCloudRenderer && this.pointCloudRenderer.hasAssets()) {
                drewPoints = this.pointCloudRenderer.draw(pass, {
                    hiddenIds: options.hiddenIds, isolatedIds: options.isolatedIds,
                    viewProj: relativeToEyeFrame.getViewProjection().m,
                    relativeToEyeFrame,
                    sectionPlane: sectionPlaneData
                        ? { ...sectionPlaneData, flipped: options.sectionPlane?.flipped === true }
                        : null,
                    clipBox: options.clipBox,
                    extraPlanes: extraClipPlanes,
                    viewport: { width: this.canvas.width / this.pixelRatio, height: this.canvas.height / this.pixelRatio },
                });
            }

            // Section-plane gizmo, 2D section cap and every standalone 3D
            // overlay (annotation / alignment / grid / DXF / clash / symbolic
            // text). One draw call into the pass — see RendererOverlays.draw().
            this.referenceImages.draw(
                pass,
                viewProj,
                relativeToEyeFrame.getViewProjection().m,
                relativeToEyeFrame.getCameraWorld(),
            );
            this.overlays.draw(pass, {
                options,
                viewProj,
                modelBounds: this.getModelBounds(),
                camera: this.camera,
                canvasWidth: this.canvas.width / this.pixelRatio, // CSS px: glyph sizes are CSS px
                canvasHeight: this.canvas.height / this.pixelRatio, pixelRatio: this.pixelRatio,
                relativeToEyeFrame,
                rteViewProj: relativeToEyeFrame.getViewProjection().m,
                rteCamera: relativeToEyeFrame.getCameraWorld(),
                extraPlanes: extraClipPlanes,
                primaryPlane: sectionPlaneData && options.sectionPlane?.enabled ? { ...sectionPlaneData, flipped: options.sectionPlane.flipped === true } : null,
                clip: { sectionPlane: this._activePickSection, extraPlanes: this._activePickExtraPlanes, clipBox: this._activePickClipBox },
            });

            if (glass && pass !== mainPass) { pass = mainPass; glass.end(mainPass); }
            pass.end();
            if (this.externalTileLayer) frameDrawCalls += encodeExternalTileLayer(this.externalTileLayer, device, encoder, useMSAA ? msaaView : sceneColorView, useMSAA && !splatFrame ? sceneColorView : undefined, this.pipeline, sceneFormat, this.canvas, this.camera, relativeToEyeFrame, this.activePickClip(), options, extOpaqueDone ? 'transparent' : 'all', extOpaqueDone && this.externalTileLayer.supportsTransparentDepthSplit && extSplitNdcZ !== undefined ? { minNdcZ: extSplitNdcZ } : undefined).drawCalls;
            if (splatFrame) this.gaussianLayer.encode({ encoder, colorView: useMSAA ? msaaView : sceneColorView, resolveTarget: useMSAA ? sceneColorView : undefined, depthView: this.pipeline.getDepthTextureView(), depthFormat: this.pipeline.getDepthFormat(), colorFormat: sceneFormat, sampleCount: this.pipeline.getSampleCount(), width: this.canvas.width, height: this.canvas.height, frame: relativeToEyeFrame, clip: { sectionPlane: this._activePickSection, extraPlanes: this._activePickExtraPlanes, clipBox: this._activePickClipBox },
                recorder: glass, objectIdView, objectIdStore: needsObjectIdPass ? 'store' : 'discard', visibility: this.pipeline.visibility, initialBindGroups: [[1, this.pipeline.getEnvironmentBindGroup()], [2, emptyBindGroup(device)], [3, sectionExclusions(device).bindGroup]] });

            // Selection/hover outline input (#5390): built from the meshes the
            // highlight-draw loop above already prepared this frame.
            // A hidden / isolated-out entity is never outlined; the lookup is scoped to the hovered entity's own model.
            const hovered = options.hoverOutline;
            const hoverId = hovered && !options.hiddenIds?.has(hovered.id)
                && (!hasIsolatedFilter || options.isolatedIds!.has(hovered.id)) ? hovered.id : null;
            const hoverModel = hovered?.modelIndex;
            const { ownHover, needsBatches } = hoverSources(selectedMeshesForMask, hoverId, hoverModel);
            // From the colour batches when they hold all of it (#10264 S3), else copies of its pieces.
            const hoverBatches = needsBatches && hoverId != null ? this.hoverBatches.resolve(this.scene, hoverId, hoverModel, { device, pipeline: this.pipeline, onPipelineReady: () => this.requestRender() }) : null;
            for (const batch of hoverBatches ?? []) this.scene.recordBatchDrawn(batch);
            const hoverPieces = ownHover && hoverId != null && !hoverBatches
                ? this.guardedHighlightUpload('hover highlight', () => this.hoverMeshes.resolve(device, hoverId, hoverModel, () => this.scene.getMeshDataPieces(hoverId, hoverModel), (m) => this.individualMeshFrame(m), this.scene.getPickGeometryRevision())) ?? []
                : (this.hoverMeshes.release(), []);
            const selectionOutline = buildSelectionOutlineFrame({
                uniformBufferSize: this.pipeline.getUniformBufferSize(), viewProj, relativeToEyeFrame,
                section: sectionPlaneData, sectionFlipped: options.sectionPlane?.flipped, clipBox: options.clipBox, extraPlanes: extraClipPlanes,
                selectedMeshes: selectedMeshesForMask, hoverPieces, hoverBatches, hoveredId: hoverId, selectedModelIndex: hoverModel,
                instancedTemplates: this.scene.getInstancedTemplates(),
                instancedHovered: hoverId != null ? this.scene.getInstancedTemplatesOf(hoverId, hoverModel) : [],
                instancePool,
            });
            // Created lazily on the first non-empty frame (empty frames skip compiling AO/edge/outline pipelines).
            const postEdl = this.edlOptions.enabled && drewPoints ? this.edlOptions : null;
            const hasSelectionOutline = selectionOutline !== null && (selectionOutline.selected.length > 0 || selectionOutline.hovered.length > 0 || selectionOutline.instanced !== null);
            this.rasterResolve?.encode(encoder, canvasView, renderPassTimestampWrites(encoder, 'raster-resolve'), this.rasterResolve.encodeTemporal(encoder, relativeToEyeFrame, this.pipeline.getDepthOnlyTextureView(), this.pipeline.getSampleCount(), newVisibilityVersion, this.scene.getPickGeometryRevision(), colorOverrideGen, options, environment));
            if (this.postPasses || frameDrawCalls > 0 || drewPoints || hasSelectionOutline) {
                this.postPasses ??= new PostPassChain(this.device, this.pipeline.getSampleCount(), this.pipeline.getBindGroupLayout());
                this.postPasses.encode({
                    encoder, targetView: canvasView, width: this.canvas.width, height: this.canvas.height,
                    depthView: this.pipeline.getDepthOnlyTextureView(), maskDepthView: this.pipeline.getDepthTextureView(),
                    objectIdView, projection: this.camera.getProjMatrix(), enhancement: visualEnhancement, effectsLive,
                    pixelRatio: this.pixelRatio, edl: postEdl, selectionOutline, outlineTheme: this.overlayTheme,
                    geometricVisibility: this.pipeline.visibility.getBinding(), entityColorTable: this.scene.getEntityColorTable().getBuffer(),
                });
            }

            // Internal opt-in witness metadata: snapshot synchronously alongside the submitted copy.
            if (colorCapture?.pending.diagnostic) colorCapture.metadata = { ...colorCapture.metadata,
                rteEye: [...relativeToEyeFrame.getCameraWorld()], rteViewProjection: Array.from(relativeToEyeFrame.getViewProjection().m),
                worldViewProjection: Array.from(viewProj), sampleCount: this.pipeline.getSampleCount(), useMSAA,
                depthFormat: this.pipeline.getDepthFormat(), gaussianPass: splatFrame,
                viewport: [0, 0, this.canvas.width, this.canvas.height], scissor: 'see atomic pass command trace',
                attachments: { color: currentTexture.label, depth: 'pipeline depth', resolve: useMSAA, objectId: Boolean(objectIdView) },
                postpass: structuredClone({ visualEnhancement, effectsLive, edl: this.edlOptions }),
                gaussian: this.gaussianLayer.getStats(), drawInputs: this.gaussianLayer.captureDiagnostics(),
            };
            colorReadback = colorCapture && encodeRendererColorFrameCapture(device, encoder, colorCapture);
            flushMeshUniforms(device); // every batch uniform staged this frame, one write per arena page
            submitRendererGpuTiming(this, device, encoder); if (this.rasterResolve?.submitted()) this.requestRender();
            if (depthSnapshot) this.depthProbe?.frameSubmitted(depthSnapshot, this.canvasCssSize.read());
            if (glass) this.gaussianLayer.submitted();
            if (colorReadback && colorCapture) {
                settleRendererColorFrameCapture(this, colorCapture, colorReadback);
                colorCapture = null; colorReadback = null;
            }
            this._lastFrameStats = {
                drawCalls: frameDrawCalls,
                batchesDrawn: frameBatchesDrawn,
                batchesFrustumCulled: frameBatchesFrustumCulled,
                batchesContributionCulled: frameBatchesContributionCulled,
                batchesNotResident: frameBatchesNotResident,
                batchesAtLod1: frameBatchesAtLod1, batchesFullDetail: frameBatchesFullDetail,
                instancedDrawn: frameInstancedDrawn,
                instancedFrustumCulled: frameInstancedFrustumCulled,
                instancedContributionCulled: frameInstancedContributionCulled,
                timestamp: performance.now(), cpuMs: performance.now() - frameStart - textureWaitMs,
                stream: frameStream,
            };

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
    async pick(x: number, y: number, options?: PickOptions): Promise<PickResult | null> {
        if (!this.pickPathAlive()) return null;
        if (this.externalTileLayer) { const layer = this.externalTileLayer; return pickWithExternalTileLayer(layer, this.device.getDevice(), this.canvas, this.camera, x, y, this.activePickClip(), options, () => this.pickingManager.pick(x, y, options, this.activePickClip()), () => this.externalTileLayer === layer); }
        return this.pickingManager.pick(x, y, options, this.activePickClip());
    }

    /** The nearest opaque surface the last frame drew under a CSS-px point, or null; renders nothing (#8769, `FrameDepthProbe.probe`). */
    async probeSurface(x: number, y: number): Promise<{ x: number; y: number; z: number } | null> {
        return this.pickPathAlive() && this.depthProbe ? this.depthProbe.probe(x, y, this.canvasCssSize.read()) : null;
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
    private pickPathAlive(): boolean {
        return !this.deviceLost && this.device.isInitialized();
    }

    /**
     * Section plane + clip box from the last render(), so the picker discards the
     * same fragments and clipped-away geometry can't be selected.
     */
    private activePickClip(): PickClipState {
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
    async pickRect(
        x0: number,
        y0: number,
        x1: number,
        y1: number,
        options?: PickOptions,
    ): Promise<Set<number>> {
        if (!this.pickPathAlive()) return new Set();
        if (this.externalTileLayer) { const layer = this.externalTileLayer; return pickRectWithExternalTileLayer(layer, this.device.getDevice(), this.canvas, this.camera, x0, y0, x1, y1, this.activePickClip(), options, (prePass) => this.pickingManager.pickRect(x0, y0, x1, y1, options, this.activePickClip(), prePass), () => this.externalTileLayer === layer); }
        return this.pickingManager.pickRect(x0, y0, x1, y1, options, this.activePickClip());
    }

    /** Bumped when the clip that picks mirror from the last rendered frame changes (#8886). */
    getPickClipRevision(): number { return this._pickClipRevision.revision; }
    /** Bumped when what a pick can hit changes: an edit or its undo, a move, a stream (#8998), points (#9029), source curves (#9030). */
    getPickGeometryRevision(): number { return this.scene.getPickGeometryRevision() + this.pickSources.revision(); }
    /** Whether the last rendered frame clipped surfaces (section, terrain or box). */
    hasActiveClipping(): boolean {
        return this._activePickSection !== null || this._activePickExtraPlanes !== null || this._activePickClipBox !== null;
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
        if (this.deviceLost || !this.device.isInitialized() || !this.pipeline) throw this.deviceLost ? rendererDeviceLostError() : new Error('Renderer is not initialized.');
        const prepared = this.scene.prepareAuthoredOwner(parts, this.device.getDevice(), this.pipeline);
        return { commit: () => { prepared.commit(); this.refreshPlacementBounds(); this.invalidateBVHCache(); this.requestRender(); }, dispose: prepared.dispose };
    }
    prepareTexturedOwner(mesh: MeshData) { if (!mesh.uvs || !(mesh.texture || (mesh.textureRef && mesh.textureBitmap))) throw new Error('A new textured owner requires an image and UVs.'); return this.prepareAuthoredOwner([mesh]); }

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
    setExternalTileLayer(layer: ExternalTileLayer | null): void { if (this.externalTileLayer && this.externalTileLayer !== layer) this.externalTileLayer.destroy(); this.externalTileLayer = layer; this.scene.setExternalGpuBytesProvider(layer ? () => layer.getResidentGpuBytes() : null); this.requestRender(); }
    getExternalTileLayer(): ExternalTileLayer | null { return this.externalTileLayer; }

    /**
     * GPU-driven instancing (`gpu-instance-pool.ts`): occurrence tables, a
     * compute cull and indirect draws instead of per-template CPU culls and
     * repacks. Off by default. Set before instanced shards stream in. An optional
     * minimum occurrence count delays engagement until the load reaches it.
     */
    setGpuInstancing(enabled: boolean, minOccurrences = 0): boolean {
        this.requestRender();
        return this.scene.setGpuInstancing(enabled, minOccurrences); // false: refused while instanced geometry exists
    }

    /** MEASURED external surface, not the 4400-line `Scene`: widening `SceneContents` is a published-API decision, not a detail — see `scene-contents.ts`. */
    getScene(): SceneContents & Required<Pick<SceneContents, 'iterateMeshData'>> {
        return this.scene;
    }

    // ─── Overlay facade ──────────────────────────────────────────────────
    // The section-plane gizmo, the 2D section drawing/cap and the symbolic
    // annotation overlays live in `RendererOverlays` (issue #2425). These
    // methods are the published surface; the bodies moved with the state.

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
        this.overlays.uploadSection2DOverlay(polygons, lines, axis, position, sectionRange, flipped, customPlane, planeId);
    }

    /**
     * Clear the 2D section overlay: the primary plane's cap, or with `planeId`
     * the cap of that cutting plane beyond the first (#7545).
     */
    clearSection2DOverlay(planeId?: string): void {
        this.overlays.clearSection2DOverlay(planeId);
    }

    /** Every section plane's world frame (#7545), for the UI's tags and handle: the last frame's bounds and rotation, and `planes` (the caller's newest) when given. */
    getSectionPlaneFrames(planes?: Pick<SectionFrameInput, 'primary' | 'extras'>): SectionPlaneFrame[] { const i = this._sectionFrameInput; return i ? resolveSectionPlaneFrames(planes ? { ...i, ...planes } : i) : []; }

    /** Clear the caps of every cutting plane beyond the first whose id is not in `keep` (#7545). */
    clearSection2DExtraOverlays(keep: readonly string[] = []): void {
        this.overlays.clearSection2DExtraOverlays(keep);
    }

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
        this.pipeline?.selectionColorUniform.update(theme.selection);
        this.overlays.setTheme(theme);
        // Clash-pair tints already uploaded to the entity colour table must
        // follow a theme change as the other clash overlays do (#5490).
        const installed = this.scene.getColorOverrides();
        const repainted = installed && remapOverrideColors(installed, [[previous.clashA, theme.clashA], [previous.clashB, theme.clashB]]);
        const device = this.getGPUDevice();
        if (repainted && device && this.pipeline) {
            this.scene.setColorOverrides(repainted, device, this.pipeline);
            this.requestRender();
        }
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
    setLineOverlay(channel: LineOverlayChannel, vertices: LineVertices | null, options?: LineOverlayOptions): void {
        this.overlays.setLineOverlay(channel, vertices, options);
    }

    /**
     * Show (or clear) the clash-overlap box: the wireframe AABB of a focused
     * clash, drawn in `color` so the overlap region reads as a distinct third
     * colour next to the two glowing clash elements (#1277). Omit `color` to
     * draw it in the overlay theme's `clashOverlap` and keep following it
     * across `setOverlayTheme` calls (#5490). Pass `null` to clear.
     * `min`/`max` are world-space corners (clash works in world frame).
     */
    setClashOverlapBox(
        box: { min: [number, number, number]; max: [number, number, number]; color?: [number, number, number, number] } | null,
    ): void {
        this.overlays.setClashOverlapBox(box);
    }

    /**
     * Draw the focused clash's CONTACT geometry as 3D line segments — the real
     * shared-face polygon outlines / intersection lines, not the AABB box.
     * `vertices` is a flat line-list (x,y,z per endpoint, 2 endpoints per
     * segment) in world frame. Omit `color` to follow the overlay theme's
     * `clashOverlap`, as for `setClashOverlapBox`. Pass `null` to clear. Shares
     * the clash-box line buffer, so only one of this / setClashOverlapBox is
     * shown at a time.
     */
    setClashContactLines(
        lines: { vertices: LineVertices; color?: [number, number, number, number] } | null,
    ): void {
        this.overlays.setClashContactLines(lines);
    }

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
    setClashIntersectionSolid(
        solid: { positions: Float32Array | Float64Array; origin?: [number, number, number]; indices: Uint32Array; color?: [number, number, number, number] } | null,
    ): void {
        this.overlays.setClashIntersectionSolid(solid);
    }

    /**
     * Upload filled IfcAnnotation regions for the symbolic overlay
     * (issue #653). Pass an empty array to clear.
     */
    uploadAnnotationFills3D(fills: readonly SymbolicFillInput[]): void {
        this.overlays.uploadAnnotationFills3D(fills);
    }

    /**
     * Upload IfcAnnotation text labels for the symbolic overlay
     * (issue #653). Pass an empty array to clear.
     */
    uploadAnnotationTexts3D(texts: readonly SymbolicTextInput[]): void {
        this.overlays.uploadAnnotationTexts3D(texts);
    }

    /**
     * Check if 2D section overlay has geometry to render
     */
    hasSection2DOverlay(): boolean {
        return this.overlays.hasSection2DOverlay();
    }

    /**
     * Get render pipeline (for batching). DELIBERATELY NOT NARROWED, unlike
     * `getScene()`: the measurement found ZERO external
     * `RenderPipeline` members — all 12 call sites pass the handle straight
     * back into a `SceneContents` upload method typed for the real class.
     */
    getPipeline(): RenderPipeline | null {
        return this.pipeline;
    }

    /** Report Gaussian qualification and the current renderer lifetime; this does not enable rendering. */
    getGaussianReadiness() { return this.gaussianLayer.readiness(); }
    get gaussianSplats(): GaussianSplatApi { return this.gaussianLayer; } // internal, unqualified adapter (#8564); readiness stays blocked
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
    isReady(): boolean {
        return this.ready && !this.deviceLost && this.device.isInitialized() && this.pipeline !== null;
    }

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
    getGPUDevice(): GPUDevice | null {
        if (!this.device.isInitialized() || this.deviceLost) {
            return null;
        }
        return this.device.getDevice();
    }

    captureScreenshot(): Promise<string | null> { return captureRendererScreenshot(this.device, this.canvas); }
    /** Capture the next submitted frame's bounded color pixels, not compositor state. */
    captureColorFrame(diagnostic = false): Promise<RendererColorFrame | null> { return requestRendererColorFrame(this, !this.destroyed && !this.deviceLost && this.device.isInitialized(), () => this.requestRender(), diagnostic); }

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
        this.initGeneration++;
        this.destroyed = true; cancelRendererColorFrame(this); this.canvasCssSize.disconnect();
        this.teardown();
        this.rejectReadyWaiters(rendererDestroyedError());
    }

    /**
     * Release every GPU object this renderer owns, WITHOUT invalidating an
     * in-flight init. Callers: the public `destroy()` (which invalidates first)
     * and `initOnce()`, tearing down the previous init before building its own.
     */
    private teardown(clearScene: boolean = true): void {
        // Nothing below survives this call, so `whenReady()` / `isReady()` must
        // go back to waiting. Set first: every release below is synchronous, but
        // the flag is what a caller holding a live reference actually reads.
        this.ready = false; cancelRendererColorFrame(this);

        // Scene mesh GPU buffers
        if (clearScene) {
            this.scene.clear();
            // Re-arm the section-bounds diagnostic log for the next model.
            this._loggedSectionBounds = false;
        }

        releaseRendererGpuTiming(this);
        this._selectionHighlight.clear(); // borrowed uniform slots, never source geometry
        this.pipeline?.destroy();
        this.pipeline = null; this.gpuTessellation.reset();
        cancelDeferredQuantizedProbe(this.recoveryHost());
        this.scene.setQuantizedBatches(false);

        // Picker GPU resources. The manager holds its own reference, so clear
        // that too — otherwise its `if (!this.picker) return null` guard keeps
        // pointing at a destroyed picker and a stray click still drives dead
        // GPU resources (#1901).
        this.picker?.destroy(); this.picker = null; this.pickerReady = false; this.pickingManager.setPicker(null);
        this.depthProbe?.destroy(); this.depthProbe = null;

        this.postPasses?.destroy();
        this.postPasses = null;
        this.rasterResolve?.destroy();
        this.rasterResolve = null;
        this.hoverMeshes.release(); this.hoverBatches.clear();
        this.skyPass?.destroy();
        this.skyPass = null;
        this.shadowPass?.destroy();
        this.shadowPass = null;
        this.drawStream.destroy(); this.externalTileLayer?.destroy(); this.externalTileLayer = null; this.scene.setExternalGpuBytesProvider(null); // its records, arenas, bundles and proxies belong to the old device

        // Section-plane gizmo, 2D section overlay and the symbolic annotation
        // pipelines — see RendererOverlays.destroy().
        this.overlays.destroy();
        this.referenceImages.destroy();

        // Point cloud GPU resources
        this.pointCloudNextHandleId = this.pointCloudRenderer?.handleIds?.current() ?? this.pointCloudNextHandleId;
        this.pointCloudStreamEpoch++; this.pointCloudStreamEpochs.clear(); this.pointCloudRenderer?.clear(); this.pickSources.noteEmbeddedChanged([]);
        this.pointCloudRenderer = null;

        // BIM ↔ scan deviation pipeline + cached BVH GPU buffers.
        // Done before queue.destroy() so the GPU calls inside
        // `destroy()` still have a valid device.
        this.deviationComputer?.destroy();
        this.gaussianLayer.release(clearScene, this.destroyed); // upstream allocations only; never the device destroyed below

        // Snap detector geometry cache
        this.raycastEngine.clearCaches();

        // Finally, release the GPU device itself. Every buffer/pipeline/texture
        // above was created from it and has already been destroyed, so nothing
        // will touch the device after this. Without it, an app that spins up a
        // renderer per model keeps N live devices (and their VRAM) alive. The
        // lost-handler excludes this retired lifetime so this is not reported
        // as a fault. render() early-returns while the device is uninitialised.
        this.device.destroy();
    }

    /**
     * Get the canvas element
     */
    getCanvas(): HTMLCanvasElement {
        return this.canvas;
    }
}
