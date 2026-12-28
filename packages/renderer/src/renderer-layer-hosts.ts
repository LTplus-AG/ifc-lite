/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The host objects the helper modules see a `Renderer` through, on top of `RendererState`,
 * whose fields hold them.
 */

import { sectionExclusions } from './section-exclusions.js';
import { setFrameLeadCommands } from './opaque-visibility-pass.js';
import type { DrawingBufferHost } from './renderer-viewport.js';
import { beginRendererGpuTiming } from './renderer-frame-timing.js';
import type { MeshData } from '@ifc-lite/geometry';
import type { RenderOptions, PickClipState, Mesh, BatchedMesh } from './types.js';
import type { RendererFramePassesHost } from './renderer-frame-setup.js';
import type { RendererFrameVisibilityHost } from './renderer-frame-visibility.js';
import type { resolveSectionPlaneFrame } from './render-section-plane.js';
import { encodeSunShadowPass, packIndividualMeshUniforms } from './renderer-environment-passes.js';
import type { RendererMainPassHost } from './renderer-main-pass.js';
import type { RendererFramePostHost } from './renderer-frame-post.js';
import { poolCullParams } from './gpu-instance-cull.js';
import { traceRendererColorFrameEncoder } from './renderer-color-readback.js';
import type { IndividualMeshFrame } from './individual-mesh-upload.js';
import type { PointCloudStreamHost } from './pointcloud/point-cloud-stream-lifecycle.js';
import type { RendererLifecycleHost } from './renderer-init-lifecycle.js';
import type { GpuUploadOutcome } from './gpu-upload-guard.js';
import { pickRectWithExternalTileLayer, pickWithExternalTileLayer, type ExternalTileLayer } from './external-tile-layer.js';
import { RendererState } from './renderer-layer-state.js';

export abstract class RendererHosts extends RendererState {
    // Implemented by the layers above.
    /* @internal */ protected abstract initOnce(generation: number, options?: { clearDeviceLost?: boolean; publishReady?: boolean }): Promise<void>;
    /* @internal */ protected abstract markReady(generation: number): void;
    /* @internal */ protected abstract rejectReadyWaiters(error: Error): void;
    abstract setPointCloudOptions(opts: import('./pointcloud/point-cloud-renderer.js').PointCloudRenderOptions): void;
    /* @internal */ protected abstract refreshPlacementBounds(): void;
    abstract ensureMeshResources(): GpuUploadOutcome<void>;
    /* @internal */ protected abstract resolveSectionFrame(options: RenderOptions, logSectionBounds?: boolean): ReturnType<typeof resolveSectionPlaneFrame>;
    /* @internal */ protected abstract shadowOccluderBatches(options: RenderOptions, device: GPUDevice): BatchedMesh[];
    /* @internal */ protected abstract individualMeshFrame(meshData: MeshData): IndividualMeshFrame;
    /* @internal */ protected abstract createMergedMeshes(pieces: readonly MeshData[], merged: NonNullable<Mesh['mergedSelection']>): boolean;
    /* @internal */ protected abstract guardedHighlightUpload<T>(kind: string, run: () => T): T | undefined;
    /* @internal */ protected abstract pickPathAlive(): boolean;
    /* @internal */ protected abstract activePickClip(): PickClipState;
    abstract getExternalTileLayer(): ExternalTileLayer | null;
    /* @internal */ protected abstract teardown(clearScene?: boolean): void;

    /* @internal */ protected createRecoveryHost(owner: RendererHosts = this): RendererLifecycleHost {
        return {
            get device() { return owner.device; },
            set device(value) { owner.device = value; },
            get pipeline() { return owner.pipeline; },
            set pipeline(value) { owner.pipeline = value; },
            get scene() { return owner.scene; },
            set scene(value) { owner.scene = value; },
            get overlays() { return owner.overlays; },
            get pointCloudRenderer() { return owner.pointCloudRenderer; },
            get recovery() { return owner.recovery; },
            get deviceLost() { return owner.deviceLost; },
            set deviceLost(value) { owner.deviceLost = value; },
            get destroyed() { return owner.destroyed; },
            set destroyed(value) { owner.destroyed = value; },
            get ready() { return owner.ready; },
            set ready(value) { owner.ready = value; },
            get initGeneration() { return owner.initGeneration; },
            set initGeneration(value) { owner.initGeneration = value; },
            get deviceLostGeneration() { return owner.deviceLostGeneration; },
            set deviceLostGeneration(value) { owner.deviceLostGeneration = value; },
            get initChain() { return owner.initChain; },
            set initChain(value) { owner.initChain = value; },
            get deviceLossSequence() { return owner.deviceLossSequence; },
            set deviceLossSequence(value) { owner.deviceLossSequence = value; },
            get deviceLostInfo() { return owner.deviceLostInfo; },
            set deviceLostInfo(value) { owner.deviceLostInfo = value; },
            get readyWaiters() { return owner.readyWaiters; },
            set readyWaiters(value) { owner.readyWaiters = value; },
            get deviceLostListeners() { return owner.deviceLostListeners; },
            observeCanvasCssSize: () => owner.canvasCssSize.observe(),
            getExternalTileLayer: () => owner.getExternalTileLayer(),
            setPointCloudOptions: (opts) => owner.setPointCloudOptions(opts),
            rejectReadyWaiters: (error) => owner.rejectReadyWaiters(error),
            teardown: (clearScene) => owner.teardown(clearScene),
            initOnce: (generation, options) => owner.initOnce(generation, options),
            markReady: (generation) => owner.markReady(generation),
            refreshPlacementBounds: () => owner.refreshPlacementBounds(),
            requestRender: () => owner.requestRender(),
        };
    }

    /* @internal */ protected createPointCloudStreamHost(owner: RendererHosts = this): PointCloudStreamHost {
        return {
            get deviceLost() { return owner.deviceLost; },
            set deviceLost(value) { owner.deviceLost = value; },
            get pointCloudRenderer() { return owner.pointCloudRenderer; },
            set pointCloudRenderer(value) { owner.pointCloudRenderer = value; },
            get pointCloudStreamEpoch() { return owner.pointCloudStreamEpoch; },
            set pointCloudStreamEpoch(value) { owner.pointCloudStreamEpoch = value; },
            get pointCloudStreamEpochs() { return owner.pointCloudStreamEpochs; },
            get pickSources() { return owner.pickSources; },
            get modelBoundsTracker() { return owner.modelBoundsTracker; },
            get camera() { return owner.camera; },
            get modelBounds() { return owner.modelBounds; },
            requestRender: () => owner.requestRender(),
            refreshPlacementBounds: () => owner.refreshPlacementBounds(),
        };
    }
    /* @internal */ protected createFrameVisibilityHost(owner: RendererHosts = this): RendererFrameVisibilityHost {
        return {
            get canvas() { return owner.canvas; }, get scene() { return owner.scene; }, get pipeline() { return owner.pipeline; },
            get visualEnhancementResolver() { return owner.visualEnhancementResolver; }, get interactionEffects() { return owner.interactionEffects; },
            get selection() { return owner._selection; }, get selectionHighlight() { return owner._selectionHighlight; },
            get visibilityEpochs() { return owner._visibilityEpochs; }, get markerVisibility() { return owner._markerVisibility; },
            get xrayEpochs() { return owner._xrayEpochs; }, get raycastEngine() { return owner.raycastEngine; },
            get visibilityVersion() { return owner._visibilityVersion; }, set visibilityVersion(v) { owner._visibilityVersion = v; },
            get lastColorOverrideGen() { return owner._lastColorOverrideGen; }, set lastColorOverrideGen(v) { owner._lastColorOverrideGen = v; },
            get xrayVersion() { return owner._xrayVersion; }, set xrayVersion(v) { owner._xrayVersion = v; },
            get partialBatchEpoch() { return owner._partialBatchEpoch; }, set partialBatchEpoch(v) { owner._partialBatchEpoch = v; },
            get lastHadPartialSources() { return owner._lastHadPartialSources; }, set lastHadPartialSources(v) { owner._lastHadPartialSources = v; },
            get xrayAlpha() { return owner._xrayAlpha; }, set xrayAlpha(v) { owner._xrayAlpha = v; },
            get xrayAlphaEpoch() { return owner._xrayAlphaEpoch; }, set xrayAlphaEpoch(v) { owner._xrayAlphaEpoch = v; },
            createMeshFromData: (piece) => owner.createMeshFromData(piece), createMergedMeshes: (pieces, merged) => owner.createMergedMeshes(pieces, merged),
            ensureMeshResources: () => owner.ensureMeshResources(), requestRender: () => owner.requestRender(), getSectionExclusions: sectionExclusions,
        };
    }
    /* @internal */ protected createFramePassesHost(owner: RendererHosts = this): RendererFramePassesHost {
        return {
            get canvas() { return owner.canvas; }, get device() { return owner.device; }, get camera() { return owner.camera; },
            get scene() { return owner.scene; }, get raycastEngine() { return owner.raycastEngine; }, get pipeline() { return owner.pipeline; },
            get frameVisibility() { return owner._frameVisibility; }, get pickClipRevision() { return owner._pickClipRevision; }, get pixelRatio() { return owner.pixelRatio; },
            get uniformScratch() { return owner.uniformScratch; }, get uniformScratchU32() { return owner.uniformScratchU32; },
            get uniformOverrideU32() { return owner.uniformOverrideU32; }, get shadowScratch() { return owner.shadowScratch; },
            get rasterResolve() { return owner.rasterResolve; }, get rasterResolveOptions() { return owner.rasterResolveOptions; },
            get loggedSectionBounds() { return owner._loggedSectionBounds; }, get visibilityVersion() { return owner._visibilityVersion; },
            get sectionFrameInput() { return owner._sectionFrameInput; }, set sectionFrameInput(v) { owner._sectionFrameInput = v; },
            get activePickSection() { return owner._activePickSection; }, set activePickSection(v) { owner._activePickSection = v; },
            get sectionExcludedIds() { return owner._sectionExcludedIds; }, set sectionExcludedIds(v) { owner._sectionExcludedIds = v; },
            get gpuVisibility() { return owner._gpuVisibility; }, set gpuVisibility(v) { owner._gpuVisibility = v; },
            get activePickExtraPlanes() { return owner._activePickExtraPlanes; }, set activePickExtraPlanes(v) { owner._activePickExtraPlanes = v; },
            get activePickClipBox() { return owner._activePickClipBox; }, set activePickClipBox(v) { owner._activePickClipBox = v; },
            get shadowPass() { return owner.shadowPass; }, set shadowPass(v) { owner.shadowPass = v; },
            get shadowsWired() { return owner.shadowsWired; }, set shadowsWired(v) { owner.shadowsWired = v; },
            resolveSectionFrame: (opts, log) => owner.resolveSectionFrame(opts, log),
            activePickClip: () => owner.activePickClip(), getDrawnBounds: () => owner.computeMeshBounds() ?? owner.getModelBounds(),
            shadowOccluderBatches: (opts, dev) => owner.shadowOccluderBatches(opts, dev), requestRender: () => owner.requestRender(),
            traceColorFrameEncoder: traceRendererColorFrameEncoder, beginGpuTiming: (dev, enc) => beginRendererGpuTiming(owner, dev, enc),
            packIndividualMeshUniforms, poolCullParams, setFrameLeadCommands, encodeSunShadowPass, getSectionExclusions: sectionExclusions,
        };
    }
    /* @internal */ protected createFrameEncodeHost(owner: RendererHosts = this): DrawingBufferHost & RendererMainPassHost & RendererFramePostHost {
        return {
            get canvas() { return owner.canvas; }, get canvasCssSize() { return owner.canvasCssSize; }, get device() { return owner.device; },
            get camera() { return owner.camera; }, get scene() { return owner.scene; }, get pipeline() { return owner.pipeline; },
            get parkedPipeline() { return owner.parkedPipeline; }, get maxPixelRatio() { return owner.maxPixelRatio; },
            get pixelRatio() { return owner.pixelRatio; }, set pixelRatio(v) { owner.pixelRatio = v; },
            get rasterResolve() { return owner.rasterResolve; }, get gaussianLayer() { return owner.gaussianLayer; },
            get externalTileLayer() { return owner.externalTileLayer; }, get pointCloudRenderer() { return owner.pointCloudRenderer; },
            get referenceImages() { return owner.referenceImages; }, get overlays() { return owner.overlays; },
            get activePickSection() { return owner._activePickSection; }, get activePickExtraPlanes() { return owner._activePickExtraPlanes; },
            get activePickClipBox() { return owner._activePickClipBox; }, get hoverBatches() { return owner.hoverBatches; },
            get hoverMeshes() { return owner.hoverMeshes; }, get edlOptions() { return owner.edlOptions; }, get overlayTheme() { return owner.overlayTheme; },
            get postPasses() { return owner.postPasses; }, set postPasses(v) { owner.postPasses = v; },
            getSkyPass: () => owner.skyPass, setSkyPass: (skyPass) => { owner.skyPass = skyPass; },
            activePickClip: () => owner.activePickClip(), getModelBounds: () => owner.getModelBounds(),
            guardedHighlightUpload: (kind, run) => owner.guardedHighlightUpload(kind, run),
            individualMeshFrame: (meshData) => owner.individualMeshFrame(meshData), requestRender: () => owner.requestRender(),
        };
    }
    /* @internal */ protected createPickingHost(owner: RendererHosts = this) {
        return {
            pickPathAlive: () => owner.pickPathAlive(), activePickClip: () => owner.activePickClip(),
            getExternalTileLayer: () => owner.externalTileLayer, getDepthProbe: () => owner.depthProbe,
            get device() { return owner.device; }, get canvas() { return owner.canvas; }, get camera() { return owner.camera; },
            get pickingManager() { return owner.pickingManager; },
            pickWithExternalTileLayer, pickRectWithExternalTileLayer,
            readCanvasCssSize: () => owner.canvasCssSize.read(),
        };
    }
}
