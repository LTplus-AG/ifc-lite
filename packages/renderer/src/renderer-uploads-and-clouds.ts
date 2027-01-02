/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure delegation helpers for `Renderer`'s point-cloud, placement-transform,
 * deviation, EDL, batched geometry upload, camera-fit, and highlight-upload
 * guard entry points.
 *
 * Keeps point-cloud VALUE imports out of `@ifc-lite/renderer/core`: lazy
 * collaborators are constructed strictly through `point-cloud-support.ts`.
 */

import type { GeometryResult, MeshData, PointCloudAsset } from '@ifc-lite/geometry';
import type { WebGPUDevice } from './device.js';
import type { RenderPipeline } from './pipeline.js';
import type { ModelBoundsBox } from './model-bounds-tracker.js';
import type { InstanceFrame } from './instance-frame.js';
import type { PointCloudAssetHandle, PointCloudRenderer, PointCloudRenderOptions } from './pointcloud/point-cloud-renderer.js';
import type { DeviationComputeContext, DeviationComputeOptions, DeviationComputeResult, DeviationComputer } from './deviation/deviation-computer.js';
import {
    createLazyDeviationComputer,
    createLazyPointCloudRenderer,
    mergePendingPointCloudOptions,
    pointCloudSupport,
    pointCloudsUnavailableError,
} from './point-cloud-support.js';
import { describeGpuUploadError, runGuardedGpuUpload, type GpuUploadOutcome } from './gpu-upload-guard.js';

export interface RendererEdlOptions {
    enabled: boolean;
    strength: number;
    radiusPx: number;
    highQuality: boolean;
}

export interface RendererPointCloudHost {
    readonly device: WebGPUDevice;
    readonly getPipeline: () => RenderPipeline | null;
    readonly getParkedPipeline: () => RenderPipeline | null;
    readonly getDeviceLost: () => boolean;
    readonly isRasterHdr: () => boolean;
    readonly getPointCloudNextHandleId: () => number;
    readonly getPointCloudPointCount: () => number;
    readonly getPointCloudRenderer: () => PointCloudRenderer | null;
    readonly setPointCloudRenderer: (renderer: PointCloudRenderer) => void;
    readonly getPendingPointCloudOptions: () => PointCloudRenderOptions | null;
    readonly setPendingPointCloudOptions: (opts: PointCloudRenderOptions | null) => void;
    readonly getRecoveryPointCloudOptions: () => PointCloudRenderOptions | null;
    readonly setRecoveryPointCloudOptions: (opts: PointCloudRenderOptions | null) => void;
    readonly getDeviationComputer: () => DeviationComputer | null;
    readonly setDeviationComputer: (computer: DeviationComputer) => void;
    readonly scene: {
        getModelTranslation(modelIndex: number): readonly [number, number, number];
        setModelTranslation(modelIndex: number, translation: readonly [number, number, number]): boolean;
        setModelRotation(modelIndex: number, angle: number, pivot: readonly [number, number, number]): boolean;
        setModelInstanceFrame(modelIndex: number, frame: InstanceFrame | null): boolean;
    };
    readonly pickSources: {
        setEmbeddedClouds(points: PointCloudRenderer, assets: ReadonlyArray<PointCloudAsset>): boolean;
        noteEmbeddedChanged(assets?: ReadonlyArray<PointCloudAsset>): void;
        notePointClouds(): void;
        setPointCloudOptions(points: PointCloudRenderer, opts: PointCloudRenderOptions): void;
        placePointCloud(points: PointCloudRenderer, handle: { id: number }, apply: () => void): boolean;
    };
    readonly gaussianLayer: { setModelTranslation(modelIndex: number): void };
    readonly raycastEngine: { modelMoved(modelIndex: number): void };
    readonly modelBoundsTracker: { expandForPointClouds(): void; recompute(): void };
    readonly getModelBounds: () => ModelBoundsBox | null;
    readonly camera: { setSceneBounds(bounds: ModelBoundsBox | null): void };
    readonly setLiveRendering: (enabled: boolean) => Promise<boolean>;
    readonly clearCaches: () => void;
    readonly requestRender: () => void;
    readonly deviationContext: () => DeviationComputeContext;
}

export interface RendererGeometryUploadHost<TPipeline = RenderPipeline, TDevice = GPUDevice> {
    readonly isDeviceLost: () => boolean;
    readonly device: { isInitialized(): boolean; getDevice(): TDevice };
    readonly getPipeline: () => TPipeline | null;
    readonly scene: {
        appendToBatches(meshes: MeshData[], device: TDevice, pipeline: TPipeline, isStreaming: boolean): void;
        getModelTranslation(modelIndex: number): readonly [number, number, number];
    };
    readonly modelBoundsTracker: {
        updateFromMeshes(meshes: MeshData[], getTranslation: (modelIndex: number) => readonly [number, number, number]): void;
    };
    readonly getModelBounds: () => ModelBoundsBox | null;
    readonly camera: { setSceneBounds(bounds: ModelBoundsBox | null, options?: { preservePerspectivePick?: boolean }): void };
    readonly reportUploadLoss: (error: unknown, options?: { silent?: boolean }) => void;
}

export interface RendererHighlightUploadHost {
    readonly isDeviceLost: () => boolean;
    readonly reportUploadLoss: (error: unknown) => void;
    readonly warnedHighlightUploads: Set<string>;
}

type BoundsRefreshHost = Pick<RendererPointCloudHost, 'modelBoundsTracker' | 'camera' | 'getModelBounds' | 'requestRender'>;

export function assertRendererPointCloudSupport(): void {
    if (!pointCloudSupport()) throw pointCloudsUnavailableError();
}

export function ensureRendererPointCloudRenderer(host: RendererPointCloudHost): PointCloudRenderer {
    const existing = host.getPointCloudRenderer();
    if (existing) return existing;
    const created = createLazyPointCloudRenderer(
        host.device,
        host.getParkedPipeline() ?? host.getPipeline(),
        host.isRasterHdr() ? 'rgba16float' : null,
        host.getDeviceLost(),
        host.getPointCloudNextHandleId(),
        host.getPendingPointCloudOptions(),
    );
    host.setPointCloudRenderer(created);
    return created;
}

export function restoreRendererForPointClouds(
    host: {
        readonly getParkedPipeline: () => unknown | null;
        readonly getPointCloudPointCount: () => number;
        readonly setLiveRendering: (enabled: boolean) => Promise<boolean>;
    },
): void {
    if (host.getParkedPipeline() && host.getPointCloudPointCount() > 0) {
        void host.setLiveRendering(false);
    }
}

export function refreshRendererPlacementBounds(host: BoundsRefreshHost): void {
    host.modelBoundsTracker.recompute();
    host.camera.setSceneBounds(host.getModelBounds());
    host.requestRender();
}

export function setRendererPointClouds(host: RendererPointCloudHost, assets: ReadonlyArray<PointCloudAsset>): void {
    const points = ensureRendererPointCloudRenderer(host);
    for (const asset of assets) {
        points.setModelTranslation(asset.modelIndex ?? 0, host.scene.getModelTranslation(asset.modelIndex ?? 0));
    }
    try {
        if (!host.pickSources.setEmbeddedClouds(points, assets)) return;
    } finally {
        restoreRendererForPointClouds(host);
    }
    refreshRendererPlacementBounds(host);
}

export function addRendererPointClouds(host: RendererPointCloudHost, assets: ReadonlyArray<PointCloudAsset>): void {
    const points = ensureRendererPointCloudRenderer(host);
    host.pickSources.noteEmbeddedChanged(); // first, so an upload that throws partway still counts
    for (const asset of assets) {
        points.setModelTranslation(asset.modelIndex ?? 0, host.scene.getModelTranslation(asset.modelIndex ?? 0));
    }
    try {
        points.addAssets(assets);
    } finally {
        restoreRendererForPointClouds(host);
    }
    host.modelBoundsTracker.expandForPointClouds();
    host.camera.setSceneBounds(host.getModelBounds());
    host.requestRender();
}

export function setRendererPointCloudOptions(
    host: Pick<
        RendererPointCloudHost,
        'getPendingPointCloudOptions' | 'setPendingPointCloudOptions' | 'getRecoveryPointCloudOptions' | 'setRecoveryPointCloudOptions' | 'getPointCloudRenderer' | 'pickSources' | 'requestRender'
    >,
    opts: PointCloudRenderOptions,
): void {
    host.setPendingPointCloudOptions(mergePendingPointCloudOptions(host.getPendingPointCloudOptions(), opts));
    const recoveryOpts = host.getRecoveryPointCloudOptions();
    if (recoveryOpts) host.setRecoveryPointCloudOptions(mergePendingPointCloudOptions(recoveryOpts, opts));
    const points = host.getPointCloudRenderer();
    if (points) host.pickSources.setPointCloudOptions(points, opts);
    host.requestRender();
}

export function setRendererModelTranslation(
    host: BoundsRefreshHost & {
        readonly getPointCloudRenderer: () => {
            validateModelTranslation(modelIndex: number, translation: readonly [number, number, number]): void;
            setModelTranslation(modelIndex: number, translation: readonly [number, number, number]): void;
        } | null;
        readonly scene: Pick<RendererPointCloudHost['scene'], 'setModelTranslation'>;
        readonly gaussianLayer: RendererPointCloudHost['gaussianLayer'];
        readonly raycastEngine: RendererPointCloudHost['raycastEngine'];
    },
    modelIndex: number,
    translation: readonly [number, number, number],
): void {
    host.getPointCloudRenderer()?.validateModelTranslation(modelIndex, translation);
    const moved = host.scene.setModelTranslation(modelIndex, translation);
    host.getPointCloudRenderer()?.setModelTranslation(modelIndex, translation);
    host.gaussianLayer.setModelTranslation(modelIndex);
    if (!moved) return; // the viewer re-sends unchanged placements; skip bounds refresh and RTE invalidation (#12878)
    host.raycastEngine.modelMoved(modelIndex);
    refreshRendererPlacementBounds(host);
}

export function setRendererModelRotation(
    host: BoundsRefreshHost & {
        readonly scene: Pick<RendererPointCloudHost['scene'], 'setModelRotation'>;
        readonly clearCaches: () => void;
    },
    modelIndex: number,
    angle: number,
    pivot: readonly [number, number, number],
): boolean {
    const changed = host.scene.setModelRotation(modelIndex, angle, pivot);
    if (!changed) return false;
    host.clearCaches();
    refreshRendererPlacementBounds(host);
    return true;
}

export function setRendererModelInstanceFrame(
    host: BoundsRefreshHost & {
        readonly scene: Pick<RendererPointCloudHost['scene'], 'setModelInstanceFrame'>;
        readonly clearCaches: () => void;
    },
    modelIndex: number,
    frame: InstanceFrame | null,
): boolean {
    if (!host.scene.setModelInstanceFrame(modelIndex, frame)) return false;
    host.clearCaches();
    refreshRendererPlacementBounds(host);
    return true;
}

export function setRendererPointCloudTranslation(
    host: BoundsRefreshHost & Pick<RendererPointCloudHost, 'getPointCloudRenderer' | 'pickSources'>,
    handle: { id: number },
    translation: readonly [number, number, number],
): void {
    const points = host.getPointCloudRenderer();
    if (!points || !host.pickSources.placePointCloud(points, handle, () => points.setAssetTranslation(handle, translation))) {
        return; // the pick caches hold meshes only (#12125)
    }
    refreshRendererPlacementBounds(host);
}

export function setRendererPointCloudVisibility(
    host: BoundsRefreshHost & Pick<RendererPointCloudHost, 'getPointCloudRenderer' | 'pickSources' | 'clearCaches'>,
    handle: { id: number },
    visible: boolean,
): void {
    if (!host.getPointCloudRenderer()?.setAssetVisible(handle, visible)) return;
    host.pickSources.notePointClouds();
    host.clearCaches();
    refreshRendererPlacementBounds(host);
}

export function setRendererPointCloudTransform(
    host: BoundsRefreshHost & Pick<RendererPointCloudHost, 'getPointCloudRenderer' | 'pickSources'>,
    handle: PointCloudAssetHandle,
    matrix: Float32Array | Float64Array | null,
): void {
    const points = host.getPointCloudRenderer();
    if (!points || !host.pickSources.placePointCloud(points, handle, () => points.setAssetTransform(handle, matrix))) return;
    refreshRendererPlacementBounds(host);
}

export function requireRendererDeviationComputer(
    host: Pick<RendererPointCloudHost, 'getDeviationComputer' | 'setDeviationComputer' | 'device' | 'getPipeline' | 'getDeviceLost'>,
): DeviationComputer {
    const existing = host.getDeviationComputer();
    if (existing) return existing;
    const created = createLazyDeviationComputer(host.device, host.getPipeline(), host.getDeviceLost());
    host.setDeviationComputer(created);
    return created;
}

export function computeRendererDeviations(
    host: RendererPointCloudHost,
    opts: DeviationComputeOptions = {},
): Promise<DeviationComputeResult> {
    const computer = requireRendererDeviationComputer(host);
    if (!host.getPointCloudRenderer() && !host.getDeviceLost() && host.getPipeline() && host.device.isInitialized()) {
        ensureRendererPointCloudRenderer(host);
    }
    return computer.compute(opts, host.deviationContext());
}

export function applyRendererEdlOptions(
    edlOptions: RendererEdlOptions,
    opts: Partial<RendererEdlOptions>,
    requestRender: () => void,
): void {
    if (opts.enabled !== undefined) edlOptions.enabled = opts.enabled;
    if (opts.strength !== undefined) edlOptions.strength = Math.max(0, Math.min(3, opts.strength));
    if (opts.radiusPx !== undefined) edlOptions.radiusPx = Math.max(1, Math.min(4, opts.radiusPx));
    if (opts.highQuality !== undefined) edlOptions.highQuality = opts.highQuality;
    requestRender();
}

function warnRefusedUpload(
    method: 'loadGeometry' | 'addMeshes',
    meshCount: number,
    outcome: GpuUploadOutcome<void>,
): GpuUploadOutcome<void> {
    if (outcome.ok || meshCount === 0) return outcome;
    const detail = outcome.reason === 'error' ? describeGpuUploadError(outcome.error) : '';
    const callSize = meshCount === 1 ? '1 shape' : `${meshCount} shapes`;
    const why = outcome.reason === 'device-lost'
        ? 'GPU upload skipped because the GPU device is lost'
        : outcome.deviceLostAtTime
            ? `GPU upload failed because the GPU device was lost during upload${detail ? ` (${detail})` : ''} — halting rendering until re-init`
            : `GPU upload failed${detail ? ` (${detail})` : ''}`;
    console.warn(`[Renderer] ${method} (${callSize}): ${why}; check the returned GpuUploadOutcome for details.`);
    return outcome;
}

export function loadRendererGeometry<TPipeline, TDevice>(
    host: RendererGeometryUploadHost<TPipeline, TDevice>,
    geometry: GeometryResult | MeshData[],
): GpuUploadOutcome<void> {
    if (host.isDeviceLost()) { // #4885: zombie device stays "initialized"
        const refused = Array.isArray(geometry) ? geometry : geometry.meshes;
        return warnRefusedUpload('loadGeometry', refused.length, { ok: false, reason: 'device-lost' });
    }
    if (!host.device.isInitialized() || !host.getPipeline()) throw new Error('Renderer not initialized. Call init() first.');
    const meshes = Array.isArray(geometry) ? geometry : geometry.meshes;

    if (meshes.length === 0) {
        console.warn('[Renderer] loadGeometry called with empty mesh array');
        return { ok: true, value: undefined };
    }

    const meshCount = meshes.length; // an onDeviceLost listener may empty the array during the upload
    const pipeline = host.getPipeline();
    const outcome = runGuardedGpuUpload(host.isDeviceLost, () => {
        if (!pipeline) throw new Error('Renderer not initialized. Call init() first.');
        const device = host.device.getDevice();
        host.scene.appendToBatches(meshes, device, pipeline, false);
        host.modelBoundsTracker.updateFromMeshes(meshes, (index) => host.scene.getModelTranslation(index));
        console.log(`[Renderer] Loaded ${meshes.length} meshes`);
        host.camera.setSceneBounds(host.getModelBounds(), { preservePerspectivePick: true });
    }, (error) => host.reportUploadLoss(error, { silent: true }));
    return warnRefusedUpload('loadGeometry', meshCount, outcome);
}

export function addRendererMeshes<TPipeline, TDevice>(
    host: RendererGeometryUploadHost<TPipeline, TDevice>,
    meshes: MeshData[],
    isStreaming: boolean = false,
): GpuUploadOutcome<void> {
    if (host.isDeviceLost()) return warnRefusedUpload('addMeshes', meshes.length, { ok: false, reason: 'device-lost' });
    if (!host.device.isInitialized() || !host.getPipeline()) throw new Error('Renderer not initialized. Call init() first.');
    if (meshes.length === 0) return { ok: true, value: undefined };

    const meshCount = meshes.length; // an onDeviceLost listener may empty the array during the upload
    const pipeline = host.getPipeline();
    const outcome = runGuardedGpuUpload(host.isDeviceLost, () => {
        if (!pipeline) throw new Error('Renderer not initialized. Call init() first.');
        const device = host.device.getDevice();
        host.scene.appendToBatches(meshes, device, pipeline, isStreaming);
        host.modelBoundsTracker.updateFromMeshes(meshes, (index) => host.scene.getModelTranslation(index));
        host.camera.setSceneBounds(host.getModelBounds(), { preservePerspectivePick: true });
    }, (error) => host.reportUploadLoss(error, { silent: true }));
    return warnRefusedUpload('addMeshes', meshCount, outcome);
}

export function fitRendererCameraToView(
    bounds: ModelBoundsBox | null,
    camera: { setPosition(x: number, y: number, z: number): void; setTarget(x: number, y: number, z: number): void },
): void {
    if (!bounds) {
        console.warn('[Renderer] fitToView called but no geometry loaded');
        return;
    }
    const { min, max } = bounds;
    const center = { x: (min.x + max.x) / 2, y: (min.y + max.y) / 2, z: (min.z + max.z) / 2 };
    const size = Math.max(max.x - min.x, max.y - min.y, max.z - min.z);
    const distance = size * 1.5;
    camera.setPosition(center.x + distance * 0.5, center.y + distance * 0.5, center.z + distance);
    camera.setTarget(center.x, center.y, center.z);
}

export function guardedRendererHighlightUpload<T>(
    host: RendererHighlightUploadHost,
    kind: string,
    run: () => T,
): T | undefined {
    const outcome = runGuardedGpuUpload(host.isDeviceLost, run, host.reportUploadLoss);
    if (outcome.ok) return outcome.value;
    if (outcome.reason === 'error' && !host.warnedHighlightUploads.has(kind)) {
        host.warnedHighlightUploads.add(kind);
        console.warn(`[Renderer] ${kind} upload failed; it is skipped and retried on a later frame:`, outcome.error);
    }
    return undefined;
}
