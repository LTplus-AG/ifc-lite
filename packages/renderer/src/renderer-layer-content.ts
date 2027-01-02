/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What a `Renderer` holds: meshes, point clouds, their placement and bounds, and the scan
 * deviation, on top of `RendererLifecycle`.
 */

import {
    addRendererMeshes, addRendererPointClouds, applyRendererEdlOptions, assertRendererPointCloudSupport,
    computeRendererDeviations, ensureRendererPointCloudRenderer, fitRendererCameraToView, guardedRendererHighlightUpload,
    loadRendererGeometry, refreshRendererPlacementBounds, requireRendererDeviationComputer, restoreRendererForPointClouds,
    setRendererModelInstanceFrame, setRendererModelRotation, setRendererModelTranslation, setRendererPointCloudOptions, setRendererPointClouds,
    setRendererPointCloudTransform, setRendererPointCloudTranslation, setRendererPointCloudVisibility,
    type RendererGeometryUploadHost, type RendererPointCloudHost,
} from './renderer-uploads-and-clouds.js';
import { unionBounds } from './gaussian/gaussian-frame.js';
import { modelPlacementBounds, sceneMeshBounds } from './model-placement-bounds.js';
import type { InstanceFrame } from './instance-frame.js';
import { ensureMeshUniform } from './mesh-uniform-resources.js';
import { reportableItemId } from './pick-resolve.js';
import type { MeshData, PointCloudAsset } from '@ifc-lite/geometry';
import type { RenderOptions, Mesh } from './types.js';
import { resolveSectionPlaneFrame } from './render-section-plane.js';
import { addMergedSelectionMeshes } from './selection-hydration.js';
import { recordSelectionSource } from './selection-hydration-order.js';
import { isEntityVisible } from './entity-visibility.js';
import { uploadIndividualMesh, type IndividualMeshFrame } from './individual-mesh-upload.js';
import type { PointCloudRenderer, PointCloudAssetHandle } from './pointcloud/point-cloud-renderer.js';
import {
    appendPointCloudChunk as appendPointCloudChunkImpl, beginPointCloudStream as beginPointCloudStreamImpl,
    endPointCloudStream as endPointCloudStreamImpl, removePointCloudAsset as removePointCloudAssetImpl,
    removePointCloudChunk as removePointCloudChunkImpl,
} from './pointcloud/point-cloud-stream-lifecycle.js';
import type { DeviationComputer, DeviationComputeOptions, DeviationComputeResult } from './deviation/deviation-computer.js';
import type { DeviationAssetStats } from './deviation/deviation-readback.js';
import type { DeviationDistances } from './deviation/deviation-statistics.js';
import { runGuardedGpuUpload, type GpuUploadOutcome } from './gpu-upload-guard.js';
import { clearRendererModelForReplace } from './renderer-model-replace.js';
import { VisibilityEpochTracker } from './visibility-epoch.js';
import { RendererLifecycle } from './renderer-layer-lifecycle.js';

export abstract class RendererContent extends RendererLifecycle {
    // Implemented by the layers above.
    abstract clearCaches(): void;

    private pointCloudHost(): RendererPointCloudHost {
        return {
            device: this.device, scene: this.scene, pickSources: this.pickSources, gaussianLayer: this.gaussianLayer,
            raycastEngine: this.raycastEngine, modelBoundsTracker: this.modelBoundsTracker, camera: this.camera,
            getPipeline: () => this.pipeline, getParkedPipeline: () => this.parkedPipeline, getDeviceLost: () => this.deviceLost,
            isRasterHdr: () => this.rasterHdr, getPointCloudNextHandleId: () => this.pointCloudNextHandleId,
            getPointCloudPointCount: () => this.getPointCloudPointCount(),
            getPointCloudRenderer: () => this.pointCloudRenderer, setPointCloudRenderer: (r) => { this.pointCloudRenderer = r; },
            getPendingPointCloudOptions: () => this.pendingPointCloudOptions, setPendingPointCloudOptions: (o) => { this.pendingPointCloudOptions = o; },
            getRecoveryPointCloudOptions: () => this.recovery.pointCloudOptions, setRecoveryPointCloudOptions: (o) => { this.recovery.pointCloudOptions = o; },
            getDeviationComputer: () => this.deviationComputer, setDeviationComputer: (c) => { this.deviationComputer = c; },
            getModelBounds: () => this.modelBounds, setLiveRendering: (e) => this.setLiveRendering(e),
            clearCaches: () => this.clearCaches(), requestRender: () => this.requestRender(), deviationContext: this.deviationContext,
        };
    }

    private geometryUploadHost(): RendererGeometryUploadHost {
        return {
            isDeviceLost: () => this.isDeviceLost(), device: this.device, getPipeline: () => this.pipeline,
            scene: this.scene, modelBoundsTracker: this.modelBoundsTracker, getModelBounds: () => this.modelBounds,
            camera: this.camera, reportUploadLoss: (error) => this.reportUploadLoss(error),
            clearForReplace: () => this.clearModelForReplace(),
        };
    }

    private clearModelForReplace(): void {
        clearRendererModelForReplace({
            scene: this.scene,
            overlays: this.overlays,
            raycastEngine: this.raycastEngine,
            pickSources: this.pickSources,
            selection: this._selection,
            selectionHighlight: this._selectionHighlight,
            resetVisibilityEpochs: () => { this._visibilityEpochs = new VisibilityEpochTracker(); },
            markerVisibility: this._markerVisibility,
            batchVisibility: this._batchVisibility,
            frameVisibility: this._frameVisibility,
            fullDetail: this.fullDetail,
            xrayEpochs: this._xrayEpochs,
            resetRendererFlags: () => {
                this._visibilityVersion = 0;
                this._partialBatchEpoch = 0;
                this._gpuVisibility = false;
                this._xrayVersion = 0;
                this._xrayAlpha = null;
                this._xrayAlphaEpoch = -1;
                this._lastColorOverrideGen = -1;
                this._lastHadPartialSources = false;
                this._sectionExcludedIds = new Set();
                this._sectionFrameInput = null;
                this._loggedSectionBounds = false;
                this.recovery.releasedRebuild = null;
            },
            depthProbe: this.depthProbe,
            hoverMeshes: this.hoverMeshes,
            hoverBatches: this.hoverBatches,
            entityLayers: this.entityLayers,
            drawStream: this.drawStream,
            deviationComputer: this.deviationComputer,
            pointCloudRenderer: this.pointCloudRenderer,
            getDevice: () => (this.device.isInitialized() && !this.isDeviceLost() ? this.device.getDevice() : null),
            resetDeviationColorMode: () => {
                if (this.pendingPointCloudOptions?.colorMode === 'deviation') {
                    this.pendingPointCloudOptions = { ...this.pendingPointCloudOptions, colorMode: 'rgb' };
                }
                if (this.recovery.pointCloudOptions?.colorMode === 'deviation') {
                    this.recovery.pointCloudOptions = { ...this.recovery.pointCloudOptions, colorMode: 'rgb' };
                }
                if (this.pointCloudRenderer?.getOptions().colorMode === 'deviation') {
                    this.pointCloudRenderer.setOptions({ colorMode: 'rgb' });
                }
            },
            camera: this.camera,
            modelBoundsTracker: this.modelBoundsTracker,
            getModelBounds: () => this.modelBounds,
            requestRender: () => this.requestRender(),
        });
    }

    private ensurePointCloudRenderer(): PointCloudRenderer {
        return ensureRendererPointCloudRenderer(this.pointCloudHost());
    }
    /** Replace the embedded clouds with single-chunk inline IFCx `assets` (`pcd::base64`, `points::array`, `points::base64`); streamed scans stay. */
    setPointClouds(assets: ReadonlyArray<PointCloudAsset>): void {
        setRendererPointClouds(this.pointCloudHost(), assets);
    }

    /** Append additional point clouds without clearing existing ones. */
    addPointClouds(assets: ReadonlyArray<PointCloudAsset>): void {
        addRendererPointClouds(this.pointCloudHost(), assets);
    }

    // A batch can fail after a partial upload. Empty stream handles have
    // no drawable points and must not interrupt Live.
    private restoreForPointClouds(): void {
        restoreRendererForPointClouds(this.pointCloudHost());
    }

    /** Total number of point cloud assets currently uploaded. */
    getPointCloudAssetCount(): number { return this.pointCloudRenderer?.getNodeCount() ?? 0; }

    /** Total number of points across all point cloud assets. */
    getPointCloudPointCount(): number { return this.pointCloudRenderer?.getPointCount() ?? 0; }

    /** Drop all point cloud GPU resources. */
    clearPointClouds(): void {
        this.pointCloudRenderer?.clear(); this.pickSources.noteEmbeddedChanged([]);
        this.refreshPlacementBounds();
    }

    /** Streaming entry: open an empty asset that will receive chunks via `appendPointCloudChunk`. */
    beginPointCloudStream(meta: { expressId: number; ifcType?: string; modelIndex?: number }): PointCloudAssetHandle {
        assertRendererPointCloudSupport();
        this.ensurePointCloudRenderer();
        return beginPointCloudStreamImpl(this._pointCloudStreamHost, meta);
    }

    /** `key` makes the chunk removable on its own via `removePointCloudChunk` (one COPC node, #6869). */
    appendPointCloudChunk(handle: PointCloudAssetHandle, chunk: import('./pointcloud/point-cloud-node.js').PointCloudChunkInput, key?: string): void {
        try { appendPointCloudChunkImpl(this._pointCloudStreamHost, handle, chunk, key); }
        finally { this.restoreForPointClouds(); }
    }

    /** Free the chunks appended under `key`; returns the points removed (0 for a stale handle). */
    removePointCloudChunk(handle: PointCloudAssetHandle, key: string): number { return removePointCloudChunkImpl(this._pointCloudStreamHost, handle, key); }
    endPointCloudStream(handle: PointCloudAssetHandle): void { endPointCloudStreamImpl(this._pointCloudStreamHost, handle); }
    removePointCloudAsset(handle: PointCloudAssetHandle): void { removePointCloudAssetImpl(this._pointCloudStreamHost, handle); }

    /** Bind a streamed point cloud to its federation identity after upload (#6887). */
    relabelPointCloudAsset(handle: import('./pointcloud/point-cloud-renderer.js').PointCloudAssetHandle, newExpressId: number, modelIndex?: number): void {
        this.pointCloudRenderer?.relabelAsset(handle, newExpressId, modelIndex); this.pickSources.notePointClouds();
        this.requestRender();
    }

    /** Bounds across flat draw batches. */
    /* @internal */ protected computeMeshBounds() { return sceneMeshBounds(this.scene); }

    /** Apply rendering options (color mode, fixed override, point size). */
    setPointCloudOptions(opts: import('./pointcloud/point-cloud-renderer.js').PointCloudRenderOptions): void {
        setRendererPointCloudOptions(this.pointCloudHost(), opts);
    }

    getModelPlacementBounds(modelIndex: number, pointCloudHandle?: { id: number }, translation?: readonly [number, number, number]) {
        return modelPlacementBounds(this.scene, this.pointCloudRenderer, modelIndex, pointCloudHandle, translation);
    }

    /** Absolute workspace translation in renderer Y-up metres (#4226). */
    setModelTranslation(modelIndex: number, translation: readonly [number, number, number]): void {
        setRendererModelTranslation(this.pointCloudHost(), modelIndex, translation);
    }

    /** Absolute workspace yaw about the render-frame pivot; GPU-instanced only (#4890). */
    setModelRotation(modelIndex: number, angle: number, pivot: readonly [number, number, number]): boolean {
        return setRendererModelRotation(this.pointCloudHost(), modelIndex, angle, pivot);
    }

    /** The frame a federation alignment put the model in; GPU-instanced only, null is its own (#14862). */
    setModelInstanceFrame(modelIndex: number, frame: InstanceFrame | null): boolean {
        return setRendererModelInstanceFrame(this.pointCloudHost(), modelIndex, frame);
    }

    /** Streamed clouds are addressed by durable asset handle. */
    setPointCloudTranslation(handle: { id: number }, translation: readonly [number, number, number]): void {
        setRendererPointCloudTranslation(this.pointCloudHost(), handle, translation);
    }

    /** Toggle one resident streamed scan without releasing its GPU buffers. */
    setPointCloudVisibility(handle: { id: number }, visible: boolean): void {
        setRendererPointCloudVisibility(this.pointCloudHost(), handle, visible);
    }

    /* @internal */ protected refreshPlacementBounds(): void {
        refreshRendererPlacementBounds(this.pointCloudHost());
    }

    getPointCloudTransform(handle: { id: number }): Float32Array | undefined { return this.pointCloudRenderer?.getAssetTransform(handle); }
    /** Exact float64 placement copy for CPU math; the f32 transform rounds map-grid origins (#6894). */
    getPointCloudPlacement(handle: { id: number }): Float64Array | undefined { return this.pointCloudRenderer?.getAssetPlacement(handle); }

    /** Set/clear a streamed cloud's column-major model matrix (16 floats) for IfcMapConversion alignment (#1804). */
    setPointCloudTransform(handle: import('./pointcloud/point-cloud-renderer.js').PointCloudAssetHandle, matrix: Float32Array | Float64Array | null): void {
        setRendererPointCloudTransform(this.pointCloudHost(), handle, matrix);
    }

    /** Compute BIM ↔ scan deviation for every loaded point cloud asset. */
    async computeDeviations(opts: DeviationComputeOptions = {}): Promise<DeviationComputeResult> {
        return computeRendererDeviations(this.pointCloudHost(), opts);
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
        return requireRendererDeviationComputer(this.pointCloudHost());
    }

    /** Toggle Eye-Dome Lighting and tune its strength. */
    setEdlOptions(opts: { enabled?: boolean; strength?: number; radiusPx?: number; highQuality?: boolean }): void {
        applyRendererEdlOptions(this.edlOptions, opts, () => this.requestRender());
    }

    /**
     * Load geometry from GeometryResult or MeshData array.
     *
     * Appends to the current scene by default. Pass `{ replace: true }` to clear
     * the loaded model (scene meshes, batches, instances, overlays, caches,
     * cold source, and scan-to-model deviations) before uploading while keeping
     * the camera pose, viewport, theme, residency budgets, and loaded scans.
     */
    loadGeometry(geometry: import('@ifc-lite/geometry').GeometryResult | import('@ifc-lite/geometry').MeshData[]): GpuUploadOutcome<void>;
    loadGeometry(
        geometry: import('@ifc-lite/geometry').GeometryResult | import('@ifc-lite/geometry').MeshData[],
        options?: { replace?: boolean },
    ): GpuUploadOutcome<void>;
    loadGeometry(
        geometry: import('@ifc-lite/geometry').GeometryResult | import('@ifc-lite/geometry').MeshData[],
        options?: { replace?: boolean },
    ): GpuUploadOutcome<void> {
        return loadRendererGeometry(this.geometryUploadHost(), geometry, options);
    }

    /** Add multiple meshes to the scene (convenience method for streaming). */
    addMeshes(meshes: import('@ifc-lite/geometry').MeshData[], isStreaming: boolean = false): GpuUploadOutcome<void> {
        return addRendererMeshes(this.geometryUploadHost(), meshes, isStreaming);
    }

    /** Fit camera to view all loaded geometry. */
    fitToView(): void {
        fitRendererCameraToView(this.modelBounds, this.camera);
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
    /* @internal */ protected resolveSectionFrame(options: RenderOptions, logSectionBounds = false) {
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

    /** Guarded entry point (#4885) for the unguarded body below. */
    createMeshFromData(meshData: MeshData): GpuUploadOutcome<void> {
        return runGuardedGpuUpload(
            () => this.isDeviceLost(),
            () => this.createMeshFromDataUnguarded(meshData),
            (error) => this.reportUploadLoss(error),
        );
    }

    /** The source batch's frame for an individual copy of `meshData` (see individual-mesh-upload.ts). */
    /* @internal */ protected individualMeshFrame(meshData: MeshData): IndividualMeshFrame {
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
    /* @internal */ protected createMergedMeshes(pieces: readonly MeshData[], merged: NonNullable<Mesh['mergedSelection']>): boolean {
        return this.guardedHighlightUpload('merged selection highlight', () => { addMergedSelectionMeshes(this.scene, this.device.getDevice(), pieces, merged, (m) => this.individualMeshFrame(m)); return true; }) === true;
    }

    /** A highlight upload that fails leaves nothing behind and is retried next frame; it warns once per kind (#9192). */
    /* @internal */ protected guardedHighlightUpload<T>(kind: string, run: () => T): T | undefined {
        return guardedRendererHighlightUpload(
            { isDeviceLost: () => this.isDeviceLost(), reportUploadLoss: (error) => this.reportUploadLoss(error), warnedHighlightUploads: this.warnedHighlightUploads },
            kind,
            run,
        );
    }
}
