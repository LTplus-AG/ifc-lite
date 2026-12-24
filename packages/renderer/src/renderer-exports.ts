/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What `renderer.ts` re-exports next to the `Renderer` class. */
export { WebGPUDevice, ADAPTER_REQUEST_TIMEOUT_MS, prewarmAdapterWithTimeout, requestAdapterWithTimeout } from './device.js';
export type { AdapterInfoSnapshot } from './device.js';
export { RenderPipeline } from './pipeline.js';
export { Camera } from './camera.js';
// The MEASURED surface `getScene()` publishes — see its docs.
export type { SceneContents, SceneInstancedPiece } from './scene-contents.js';
export { decodeSceneSnapshot, sceneSnapshotPolicyCompatible, type CompactSnapshotSource, type SceneCaptureCallback, type SceneCaptureDrop, type SceneSnapshot, type SceneSnapshotCompactPage } from './scene-snapshot.js';
export { encodeSceneSnapshot, encodeSceneSnapshotInSlices } from './scene-snapshot-encode.js';
export { reorderSnapshotPieces } from './scene-snapshot-batches.js';
export { appearanceSourceTriangle, expandAppearanceCorners, equivalentAppearanceGeometry } from './appearance-uvs.js';
export { sameCompanionParts } from './appearance-companions.js';
export { invertAppearancePartition, validateAppearancePartition, type AppearancePreview, type AppearanceOwner, type AppearanceToken, type AppearanceChange, type AppearancePartition, type AppearancePartitionPart } from './appearance-preview.js';
export type { ReferenceImages, ReferenceImageInput, ReferenceImageHit, ReferenceCorners } from './reference-image-types.js';
export type { ProjectionMode } from './camera-state.js';
export type { InteractionMode } from './camera-controls.js';
export { pickFitPolicy } from './camera-fit-policy.js';
export type { FitPolicy, FitPolicyKind, Bounds3, PickFitPolicyOptions } from './camera-fit-policy.js';
// `Scene` is NOT exported: an exported class republishes every method `SceneContents` above just froze.
export { Picker } from './picker.js';
export { MathUtils, viewBasis } from './math.js';
export { SectionPlaneRenderer } from './section-plane.js';
// `Section2DOverlayRenderer` is NOT exported: `Renderer.setLineOverlay` and the section cap drive it from inside.
export {
    SymbolicFillPipeline,
    SymbolicTextPipeline,
    type SymbolicFillInput,
    type SymbolicTextInput,
} from './symbolic-overlay-pipelines.js';
export { SymbolicTextAtlas } from './symbolic-text-atlas.js';
export { DEFAULT_CAP_STYLE, HATCH_PATTERN_IDS } from './section-cap-style.js';
export type { SectionCapStyle, HatchPatternId } from './section-cap-style.js';
export { planeBasis, nearestCardinalAxis } from './section-plane-basis.js';
export type { PlaneBasis, Vec3Tuple } from './section-plane-basis.js';
export { capHighlightKey } from './section-2d-overlay.js';
export { SECTION_BOX_CAP_FACES, sectionBoxCapKey } from './section-box-caps.js';
export type { SectionBoxCapFace } from './section-box-caps.js';
export type { Section2DOverlayOptions, Section2DOverlayCapStyle, CutPolygon2D, DrawingLine2D, LineOverlayChannel, LineOverlayOptions } from './section-2d-overlay.js';
export { LINE_OVERLAY_CHANNELS } from './section-2d-overlay.js';
export { Raycaster } from './raycaster.js';
export { SnapDetector, SnapType } from './snap-detector.js';
export { BVH } from './bvh.js';
export { hostsOtherEntities } from './mesh-entity-hosting.js';
export { instanceNormalMatrix } from './instance-normal-matrix.js';
export { materializeShardOccurrences } from './scene-instance-materialization.js';
export { measureShardInstances } from './scene-instance-measure.js';
export { emptyInstanceExtent, sourceDisplacement } from './instance-frame.js';
export type { InstanceExtent, InstanceFrame, InstancePointMap } from './instance-frame.js';
export { OverlayIdSpaceExhaustedError } from './overlay-id-space-exhausted-error.js';
export { FederationRegistry, federationRegistry, ModelRangeExtensionRefusedError } from './federation-registry.js';
export type { ModelRange, GlobalIdLookup } from './federation-registry.js';
export { MAX_EXTRA_CLIP_PLANES } from './extra-clip-planes.js';
export type { SectionPlaneFrame, SectionFrameInput } from './section-plane-frames.js';
export {
    resolveEnvironment,
    deriveSkyGradient,
    packEnvironmentUniforms,
    ENVIRONMENT_UNIFORM_SIZE,
} from './environment.js';
export type { LightingEnvironment, ResolvedEnvironment, SkyGradient, Vec3Color } from './environment.js';
export { replayReleasedGeometry } from './released-geometry-replay-lazy.js';
export type { ReleasedSceneRebuild, ReleasedSceneRebuildContext } from './released-scene-recovery.js';
export type { ReleasedGeometryReplayOptions, ReleasedGeometryReplayResult } from './released-geometry-replay.js';
export * from './types.js';
export type { OverlayTheme, Rgba as OverlayThemeRgba } from './overlay-theme.js';
export { DEFAULT_OVERLAY_THEME } from './overlay-theme.js';
export type { Ray, Vec3, Intersection } from './raycaster.js';
export type { SnapTarget, SnapOptions, EdgeLockInput, MagneticSnapResult } from './snap-detector.js';
export type { ScreenCornerSnapOptions, ScreenCornerCandidate } from './snap-screen-corners.js';
export type { ScreenCornerMarkers } from './screen-corner-markers.js';
export type { SourceCurveIdentity, SourceSnapCurve } from './source-curve-snap.js';
// `PickingManager` is NOT exported: its constructor takes the internal `Scene`.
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
export { sumResidentGpuBytes } from './render-stats.js';
export type { RendererColorFrame } from './renderer-color-readback.js';
export { isEntityVisible } from './entity-visibility.js';
export { DEFAULT_GHOST_ALPHA, OPAQUE_ALPHA_CUTOFF } from './overlay-routing.js';
export { DEFAULT_MIN_CAST_ALPHA } from './shadow-occluders.js';
export { VisibilityEpochTracker } from './visibility-epoch.js';
export type { FrameStats, ResidentGpuBytes } from './render-stats.js';
export type { RenderTargetBytes } from './render-target-bytes.js';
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
// Point cloud types stay here for Renderer methods; runtime factories live in index.ts only.
export * from './gaussian/gaussian-public.js';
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
