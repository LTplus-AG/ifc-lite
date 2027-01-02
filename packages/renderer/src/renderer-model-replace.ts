/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Two-phase model replacement clear for `Renderer.loadGeometry(..., { replace: true })` (#16138).
 *
 * Phase 1 synchronously invalidates every model-owned logical state without any
 * throwing GPU call. Phase 2 frees graphics memory with each step individually
 * guarded so one failure never skips subsequent releases, then refreshes bounds
 * and schedules a frame before surfacing the first error to `runGuardedGpuUpload`.
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { BatchVisibilityCache } from './batch-visibility.js';
import type { DeviationComputer } from './deviation/deviation-computer.js';
import type { FrameEntityVisibility } from './entity-visibility-table.js';
import type { FrameDepthProbe } from './frame-depth-probe.js';
import type { FullDetailBatches } from './full-detail-batches.js';
import type { ModelBoundsBox } from './model-bounds-tracker.js';
import type { PointCloudRenderer } from './pointcloud/point-cloud-renderer.js';
import type { RendererOverlays } from './renderer-overlays.js';
import type { Scene } from './scene.js';
import { cancelFinalizeForReplace } from './scene-finalize.js';
import type { SelectionHighlight, SelectionSnapshot } from './selection-highlight.js';
import type { LastingVisibility } from './visibility-epoch.js';
import type { XRayEpochTracker } from './xray-alpha.js';

export interface RendererModelReplaceHost {
    readonly scene: Scene;
    readonly overlays: RendererOverlays;
    readonly raycastEngine: {
        setReadbackMeshes(meshes: readonly MeshData[] | null, at?: { x: number; y: number }): void;
        setSourceSnapCurves(curves: readonly never[]): void;
        clearCaches(): void;
    };
    readonly pickSources: { noteCurves(curves: readonly never[]): void };
    readonly selection: SelectionSnapshot;
    readonly selectionHighlight: SelectionHighlight;
    readonly resetVisibilityEpochs: () => void;
    readonly markerVisibility: LastingVisibility;
    readonly batchVisibility: BatchVisibilityCache;
    readonly frameVisibility: FrameEntityVisibility;
    readonly fullDetail: FullDetailBatches;
    readonly xrayEpochs: XRayEpochTracker;
    readonly resetRendererFlags: () => void;
    readonly depthProbe: FrameDepthProbe | null;
    readonly hoverMeshes: { release(): void };
    readonly hoverBatches: { clear(): void };
    readonly entityLayers: { clear(): void };
    readonly drawStream: { destroy(): void };
    readonly deviationComputer: DeviationComputer | null;
    readonly pointCloudRenderer: PointCloudRenderer | null;
    readonly getDevice: () => GPUDevice | null;
    readonly resetDeviationColorMode: () => void;
    readonly camera: {
        setOrbitAnchorBounds(bounds: ModelBoundsBox | null): void;
        setSceneBounds(bounds: ModelBoundsBox | null, options?: { preservePerspectivePick?: boolean }): void;
    };
    readonly modelBoundsTracker: { recompute(): void };
    readonly getModelBounds: () => ModelBoundsBox | null;
    readonly requestRender: () => void;
}

/**
 * Clear all model-owned state while keeping camera pose, viewport, theme,
 * residency budgets, and loaded scans intact.
 */
export function clearRendererModelForReplace(host: RendererModelReplaceHost): void {
    // Phase 1: synchronous logical invalidation (no GPU calls, cannot throw).
    cancelFinalizeForReplace(host.scene);
    host.scene.detachColdStorageForReplace();
    host.scene.bumpPickGeometryRevision();
    host.deviationComputer?.invalidateLogicalForReplace();
    host.resetDeviationColorMode();
    host.overlays.clearLogicalModelContent();
    host.raycastEngine.setReadbackMeshes(null);
    host.raycastEngine.setSourceSnapCurves([]);
    host.pickSources.noteCurves([]);
    host.raycastEngine.clearCaches();
    host.selection.reset();
    host.resetVisibilityEpochs();
    host.markerVisibility.reset();
    host.batchVisibility.clear();
    host.frameVisibility.reset();
    host.fullDetail.clear();
    host.xrayEpochs.reset();
    host.resetRendererFlags();
    host.depthProbe?.invalidate();
    host.camera.setOrbitAnchorBounds(null);

    // Phase 2: individually guarded GPU resource frees.
    let firstError: unknown;
    let hasError = false;
    const record = (err: unknown): void => {
        if (!hasError) {
            hasError = true;
            firstError = err;
        }
    };
    const guard = (fn: () => void): void => {
        try { fn(); } catch (err) { record(err); }
    };

    guard(() => host.scene.clear());
    host.overlays.clearModelContent(record);
    guard(() => host.selectionHighlight.clear());
    guard(() => host.hoverMeshes.release());
    guard(() => host.hoverBatches.clear());
    guard(() => host.entityLayers.clear());
    guard(() => host.drawStream.destroy());
    host.deviationComputer?.releaseGpuForReplace(host.pointCloudRenderer, host.getDevice(), record);

    host.modelBoundsTracker.recompute();
    host.camera.setSceneBounds(host.getModelBounds(), { preservePerspectivePick: true });
    host.requestRender();

    if (hasError) throw firstError;
}
