/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Per-frame visibility, selection/X-Ray epoch bookkeeping, mesh partitioning,
 * section/clip snapshot, and pre-main-pass setup extracted from `Renderer.renderFrame`.
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { Camera } from './camera.js';
import { resolveContributionThresholdPx } from './contribution-cull.js';
import type { WebGPUDevice } from './device.js';
import { isEntityVisible } from './entity-visibility.js';
import type { poolCullParams } from './gpu-instance-cull.js';
import type { GpuInstancePool } from './gpu-instance-pool.js';
import type { GpuUploadOutcome } from './gpu-upload-guard.js';
import type { InteractionEffectsGovernor } from './interaction-effects-governor.js';
import type { ModelBoundsBox } from './model-bounds-tracker.js';
import type { shouldRouteMeshTransparent } from './overlay-routing.js';
import type { PickClipRevision } from './pick-clip-revision.js';
import type { RenderPipeline } from './pipeline.js';
import type { RasterResolve, RasterResolveOptions } from './raster-resolve.js';
import type { RelativeToEyeFrame } from './relative-to-eye.js';
import type { resolveSectionPlaneFrame } from './render-section-plane.js';
import type { RendererColorFrameCapture } from './renderer-color-readback.js';
import type { encodeSunShadowPass, packIndividualMeshUniforms } from './renderer-environment-passes.js';
import type { rteFrustum, sourceFrustumFromRte } from './rte-frustum.js';
import type { Scene } from './scene.js';
import type { sectionExclusions } from './section-exclusions.js';
import type { SectionFrameInput } from './section-plane-frames.js';
import type { SelectionHighlight, SelectionSnapshot } from './selection-highlight.js';
import type { MergedSelectionCoverage } from './selection-hydration.js';
import type { ShadowPass } from './shadow-pass.js';
import type { BatchedMesh, ClipBox, ExtraClipPlane, Mesh, PickClipState, RenderOptions } from './types.js';
import type { LastingVisibility, VisibilityEpochTracker } from './visibility-epoch.js';
import type { ResolvedVisualEnhancement, VisualEnhancementResolver, livePostEffects } from './visual-enhancement.js';
import { XRayAlpha, type AlphaBatchLike, type XRayEpochTracker } from './xray-alpha.js';

export interface RendererFrameVisibilityHost<
    TPipeline extends Pick<RenderPipeline, 'getUniformBufferSize' | 'getBindGroupLayout' | 'getBatchSelectionPipeline' | 'needsResize' | 'resize'> = RenderPipeline,
    TDevice = GPUDevice,
    TScene extends Pick<Scene, 'hasQueuedMeshes' | 'getColorOverrideGeneration' | 'dropAllPartialCaches' | 'getBatchedMeshes' | 'getTexturedMeshes' | 'getMeshes' | 'setInstancedVisibility' | 'setInstancedGhosting' | 'getColorOverrides'> = Scene,
> {
    readonly canvas: { readonly width: number; readonly height: number };
    readonly scene: TScene;
    readonly visualEnhancementResolver: Pick<VisualEnhancementResolver, 'resolve'>;
    readonly interactionEffects: Pick<InteractionEffectsGovernor, 'frame'>;
    readonly selection: Pick<SelectionSnapshot, 'update' | 'getVersion'>;
    readonly visibilityEpochs: Pick<VisibilityEpochTracker, 'update'>;
    readonly markerVisibility: Pick<LastingVisibility, 'changed'>;
    readonly xrayEpochs: Pick<XRayEpochTracker, 'update'>;
    readonly selectionHighlight: {
        resolve: (
            scene: TScene,
            input: Parameters<SelectionHighlight['resolve']>[1],
            createMesh: Parameters<SelectionHighlight['resolve']>[2],
            createMerged: Parameters<SelectionHighlight['resolve']>[3],
            gpu: { device: TDevice; pipeline: TPipeline; readonly table: ReturnType<typeof sectionExclusions>; onTableReady: () => void; onPipelineReady: () => void },
        ) => readonly Mesh[];
    };
    readonly raycastEngine: { readonly cornerMarkers: { set: (value: null) => void } };
    readonly defaultGhostAlpha: number;
    readonly pipeline: TPipeline | null;
    visibilityVersion: number; lastColorOverrideGen: number; xrayVersion: number;
    partialBatchEpoch: number; lastHadPartialSources: boolean;
    xrayAlpha: XRayAlpha | null; xrayAlphaEpoch: number;
    createMeshFromData: (piece: MeshData) => GpuUploadOutcome<unknown>;
    createMergedMeshes: (pieces: readonly MeshData[], merged: MergedSelectionCoverage) => boolean;
    ensureMeshResources: () => void; requestRender: () => void;
    getSectionExclusions: (device: TDevice) => ReturnType<typeof sectionExclusions>;
}

export interface PreparedRendererFrameVisibility {
    visualEnhancement: ResolvedVisualEnhancement; interacting: boolean; governorEffectsLive: boolean;
    hasIsolatedFilter: boolean; hasVisibilityFiltering: boolean;
    selectedId: number | null | undefined; selectedIds: Set<number> | undefined;
    selectedModelIndex: number | undefined; selectedExpressIds: ReadonlySet<number>;
    newVisibilityVersion: number; colorOverrideGen: number; partialEpochChanged: boolean; xrayActive: boolean;
    selectedMeshes: readonly Mesh[]; meshes: Mesh[]; xray: XRayAlpha;
    alphaForMesh: (expressId: number, fallback: number) => number;
    alphaForBatch: (batch: AlphaBatchLike, fallback: number) => number;
    colorOverrides: ReturnType<Scene['getColorOverrides']>;
}

export function prepareRendererFrameVisibility<
    TPipeline extends Pick<RenderPipeline, 'getUniformBufferSize' | 'getBindGroupLayout' | 'getBatchSelectionPipeline' | 'needsResize' | 'resize'> = RenderPipeline,
    TDevice = GPUDevice,
    TScene extends Pick<Scene, 'hasQueuedMeshes' | 'getColorOverrideGeneration' | 'dropAllPartialCaches' | 'getBatchedMeshes' | 'getTexturedMeshes' | 'getMeshes' | 'setInstancedVisibility' | 'setInstancedGhosting' | 'getColorOverrides'> = Scene,
>(
    host: RendererFrameVisibilityHost<TPipeline, TDevice, TScene>,
    options: RenderOptions,
    device: TDevice,
    sourceCullFrustum: ReturnType<typeof sourceFrustumFromRte>,
): PreparedRendererFrameVisibility {
    const visualEnhancement = host.visualEnhancementResolver.resolve(options.visualEnhancement);
    const interacting = options.isInteracting === true;
    const timingUnstable = options.isStreaming === true || host.scene.hasQueuedMeshes();
    const governorEffectsLive = host.interactionEffects.frame(
        interacting, performance.now(), timingUnstable, options.interactionFrameIntervalMs ?? 0,
    );

    const hasHiddenFilter = Boolean(options.hiddenIds && options.hiddenIds.size > 0);
    const hasIsolatedFilter = options.isolatedIds !== null && options.isolatedIds !== undefined;
    const hasVisibilityFiltering = hasHiddenFilter || hasIsolatedFilter;

    const selectedId = options.selectedId;
    const selectedIds = options.selectedIds;
    const selectedModelIndex = options.selectedModelIndex;
    const selectedExpressIds = host.selection.update(selectedId, selectedIds, options.isInteracting === true);
    const itemFilterExpressId = (options.selectedItemId !== undefined && selectedId !== undefined && selectedId !== null) ? selectedId : undefined;
    const itemFilterItemId = itemFilterExpressId !== undefined ? options.selectedItemId : undefined;

    const newVisibilityVersion = host.visibilityEpochs.update(options.hiddenIds, options.isolatedIds);
    const visibilityChanged = newVisibilityVersion !== host.visibilityVersion;
    host.visibilityVersion = newVisibilityVersion;
    if (host.markerVisibility.changed(newVisibilityVersion, options.hiddenIds, options.isolatedIds, options.restoreEvictedForCapture === true)) {
        host.raycastEngine.cornerMarkers.set(null);
    }
    const colorOverrideGen = host.scene.getColorOverrideGeneration();
    const xrayVersion = host.xrayEpochs.update(options, selectedExpressIds, host.selection.getVersion());
    const partialEpochChanged = visibilityChanged || colorOverrideGen !== host.lastColorOverrideGen || xrayVersion !== host.xrayVersion;
    if (partialEpochChanged) {
        host.lastColorOverrideGen = colorOverrideGen;
        host.xrayVersion = xrayVersion;
        host.partialBatchEpoch++;
    }

    const xrayActive = (options.transparencyOverrides?.size ?? 0) > 0 || options.ghostExceptIds != null;
    const hasPartialSources = hasVisibilityFiltering || xrayActive;
    if (host.lastHadPartialSources && !hasPartialSources) {
        host.scene.dropAllPartialCaches(true);
    }
    host.lastHadPartialSources = hasPartialSources;

    const selectedMeshes = host.selectionHighlight.resolve(
        host.scene,
        {
            selected: selectedExpressIds, selectionVersion: host.selection.getVersion(),
            hiddenIds: options.hiddenIds, isolatedIds: options.isolatedIds, visibilityVersion: newVisibilityVersion,
            modelIndex: selectedModelIndex, itemFilterExpressId, itemFilterItemId,
            pool: host.scene.getBatchedMeshes().length > 0 || host.scene.getTexturedMeshes().length > 0,
        },
        (piece) => host.createMeshFromData(piece).ok,
        (pieces, merged) => host.createMergedMeshes(pieces, merged),
        {
            device, pipeline: host.pipeline!, get table() { return host.getSectionExclusions(device); },
            onTableReady: () => host.requestRender(), onPipelineReady: () => host.requestRender(),
        },
    );

    let meshes = host.scene.getMeshes();
    host.scene.setInstancedVisibility(options.hiddenIds, options.isolatedIds);

    const ghostAlpha = options.ghostAlpha ?? host.defaultGhostAlpha;
    host.scene.setInstancedGhosting(options.ghostExceptIds ?? null, selectedExpressIds, ghostAlpha, options.transparencyOverrides);
    if (host.xrayAlpha === null || host.xrayAlphaEpoch !== host.partialBatchEpoch) {
        host.xrayAlpha = new XRayAlpha(options, selectedExpressIds);
        host.xrayAlphaEpoch = host.partialBatchEpoch;
    }
    const xray = host.xrayAlpha;
    const alphaForMesh = (expressId: number, fallback: number): number => xray.forEntity(expressId, fallback);
    const alphaForBatch = (batch: AlphaBatchLike, fallback: number): number => xray.forBatch(batch, fallback);

    const colorOverrides = host.scene.getColorOverrides();
    host.ensureMeshResources();

    if (options.enableFrustumCulling && options.spatialIndex) {
        try {
            const visibleIds = new Set(options.spatialIndex.queryFrustum(sourceCullFrustum));
            meshes = meshes.filter(mesh => visibleIds.has(mesh.expressId));
        } catch (error) {
            console.warn('Frustum culling failed:', error);
        }
    }
    if ((options.hiddenIds && options.hiddenIds.size > 0) || options.isolatedIds != null) {
        meshes = meshes.filter(mesh => isEntityVisible(mesh.expressId, options.hiddenIds, options.isolatedIds));
    }
    if (host.pipeline!.needsResize(host.canvas.width, host.canvas.height)) {
        host.pipeline!.resize(host.canvas.width, host.canvas.height);
    }

    return {
        visualEnhancement, interacting, governorEffectsLive, hasIsolatedFilter, hasVisibilityFiltering,
        selectedId, selectedIds, selectedModelIndex, selectedExpressIds, newVisibilityVersion,
        colorOverrideGen, partialEpochChanged, xrayActive, selectedMeshes, meshes, xray,
        alphaForMesh, alphaForBatch, colorOverrides,
    };
}

export interface RendererFramePassesHost<
    TPipeline extends Pick<RenderPipeline, 'getObjectIdTextureView' | 'getMultisampleTextureView'> = RenderPipeline,
    TDevice extends Pick<GPUDevice, 'createCommandEncoder'> = GPUDevice,
    TPool extends Pick<GpuInstancePool, 'flush' | 'cull'> = GpuInstancePool,
    TExclusions extends { update: (ids: ReadonlySet<number>) => void } = ReturnType<typeof sectionExclusions>,
    TCamera extends Pick<Camera, 'getProjectionMode'> = Camera,
> {
    readonly canvas: { readonly width: number; readonly height: number };
    readonly device: Pick<WebGPUDevice, 'getFormat'>;
    readonly camera: TCamera;
    readonly scene: Pick<Scene, 'getInstancedTemplates' | 'setGpuPoolHover' | 'getTexturedMeshes' | 'getMeshes'> & { getGpuInstancePool: () => TPool | null };
    readonly raycastEngine: { readonly cornerMarkers: { set: (value: null) => void } };
    readonly frameVisibility: { write: (table: TExclusions, version: number, hiddenIds: RenderOptions['hiddenIds'], isolatedIds: RenderOptions['isolatedIds'], onReady: () => void) => boolean };
    readonly pickClipRevision: Pick<PickClipRevision, 'note'>;
    readonly uniformScratch: Float32Array<ArrayBuffer>;
    readonly uniformScratchU32: Uint32Array<ArrayBuffer>;
    readonly uniformOverrideU32: Uint32Array<ArrayBuffer>;
    readonly shadowScratch: Float32Array<ArrayBuffer>;
    readonly pipeline: TPipeline | null; readonly pixelRatio: number;
    readonly rasterResolve: Pick<RasterResolve, 'sceneView'> | null;
    readonly rasterResolveOptions: RasterResolveOptions;
    readonly loggedSectionBounds: boolean; readonly visibilityVersion: number;
    sectionFrameInput: SectionFrameInput | null;
    activePickSection: { normal: [number, number, number]; distance: number; flipped: boolean } | null;
    sectionExcludedIds: ReadonlySet<number>; gpuVisibility: boolean;
    activePickExtraPlanes: ExtraClipPlane[] | null; activePickClipBox: ClipBox | null;
    shadowPass: ShadowPass | null; shadowsWired: boolean;
    resolveSectionFrame: (options: RenderOptions, logSectionBounds: boolean) => ReturnType<typeof resolveSectionPlaneFrame>;
    activePickClip: () => PickClipState; getModelBounds: () => ModelBoundsBox | null;
    shadowOccluderBatches: (options: RenderOptions, device: TDevice) => BatchedMesh[];
    requestRender: () => void;
    livePostEffects: typeof livePostEffects;
    shouldRouteMeshTransparent: typeof shouldRouteMeshTransparent;
    packIndividualMeshUniforms: (input: Omit<Parameters<typeof packIndividualMeshUniforms>[0], 'device'> & { device: TDevice }) => Set<Mesh>;
    traceColorFrameEncoder: (capture: RendererColorFrameCapture | null, encoder: GPUCommandEncoder) => GPUCommandEncoder;
    beginGpuTiming: (device: TDevice, encoder: GPUCommandEncoder) => void;
    poolCullParams: (camera: TCamera, ...rest: [readonly [number, number, number], ReturnType<typeof rteFrustum>['planes'], number, number]) => ReturnType<typeof poolCullParams>;
    setFrameLeadCommands: (encoder: GPUCommandEncoder, buffer: GPUCommandBuffer) => void;
    encodeSunShadowPass: (input: Omit<Parameters<typeof encodeSunShadowPass>[0], 'device' | 'pipeline' | 'camera' | 'instancePool'> & { device: TDevice; pipeline: TPipeline; camera: TCamera; instancePool: TPool | null }) => boolean;
    getSectionExclusions: (device: TDevice) => TExclusions;
}

export interface PreparedRendererFramePassesInput<
    TDevice extends Pick<GPUDevice, 'createCommandEncoder'> = GPUDevice,
    TTexture extends Pick<GPUTexture, 'createView'> = GPUTexture,
> {
    options: RenderOptions; device: TDevice; currentTexture: TTexture;
    colorCapture: RendererColorFrameCapture | null; viewProj: Float32Array;
    relativeToEyeFrame: RelativeToEyeFrame; rteCullFrustum: ReturnType<typeof rteFrustum>;
    rteCullCamera: readonly [number, number, number]; visibility: PreparedRendererFrameVisibility;
}

export interface PreparedRendererFramePasses<TPipeline = RenderPipeline, TPool = GpuInstancePool> {
    deferPost: boolean; effectsLive: boolean; needsObjectIdPass: boolean;
    canvasView: GPUTextureView; sceneColorView: GPUTextureView; sceneFormat: GPUTextureFormat;
    objectIdView: GPUTextureView; opaqueMeshes: Mesh[]; transparentMeshes: Mesh[];
    sectionPlaneData: ReturnType<typeof resolveSectionPlaneFrame>['sectionPlaneData'];
    extraClipPlanes: ExtraClipPlane[]; outsideEyeEnvelope: Set<Mesh>; encoder: GPUCommandEncoder;
    frameTemplates: ReturnType<Scene['getInstancedTemplates']>; instancePool: TPool | null;
    directTemplates: ReturnType<Scene['getInstancedTemplates']>;
    colourCull: ReturnType<typeof poolCullParams> | null; orthoPre: boolean;
    rendererPipeline: TPipeline; shadowsThisFrame: boolean; msaaView: GPUTextureView | null;
}

export function normalizeFrameClearColor(
    options: { readonly clearColor?: RenderOptions['clearColor'] | { r: number; g: number; b: number; a: number } },
): { r: number; g: number; b: number; a: number } {
    return options.clearColor
        ? (Array.isArray(options.clearColor)
            ? { r: options.clearColor[0], g: options.clearColor[1], b: options.clearColor[2], a: options.clearColor[3] }
            : options.clearColor)
        : { r: 0.1, g: 0.1, b: 0.1, a: 1 };
}

export function prepareRendererFramePasses<
    TPipeline extends Pick<RenderPipeline, 'getObjectIdTextureView' | 'getMultisampleTextureView'> = RenderPipeline,
    TDevice extends Pick<GPUDevice, 'createCommandEncoder'> = GPUDevice,
    TTexture extends Pick<GPUTexture, 'createView'> = GPUTexture,
    TPool extends Pick<GpuInstancePool, 'flush' | 'cull'> = GpuInstancePool,
    TExclusions extends { update: (ids: ReadonlySet<number>) => void } = ReturnType<typeof sectionExclusions>,
    TCamera extends Pick<Camera, 'getProjectionMode'> = Camera,
>(
    host: RendererFramePassesHost<TPipeline, TDevice, TPool, TExclusions, TCamera>,
    input: PreparedRendererFramePassesInput<TDevice, TTexture>,
): PreparedRendererFramePasses<TPipeline, TPool> {
    const { options, device, currentTexture, colorCapture, viewProj, relativeToEyeFrame, rteCullFrustum, rteCullCamera, visibility } = input;
    const { visualEnhancement, interacting, governorEffectsLive, selectedId, selectedIds, selectedModelIndex, meshes, xray, alphaForMesh, colorOverrides } = visibility;

    const deferPost = options.deferPostPasses === true && colorCapture === null;
    const effectsLive = governorEffectsLive && !deferPost;
    const needsObjectIdPass = host.livePostEffects(visualEnhancement, effectsLive).edges
        || (!!host.rasterResolve && host.rasterResolveOptions.reflections === true);
    const canvasView = currentTexture.createView();
    const sceneColorView = host.rasterResolve?.sceneView(host.canvas.width, host.canvas.height) ?? canvasView;
    const sceneFormat: GPUTextureFormat = host.rasterResolve ? 'rgba16float' : host.device.getFormat();
    const objectIdView = host.pipeline!.getObjectIdTextureView();

    const opaqueMeshes: Mesh[] = [];
    const transparentMeshes: Mesh[] = [];
    for (const mesh of meshes) {
        const alpha = alphaForMesh(mesh.expressId, mesh.color[3]);
        const transparency = mesh.material?.transparency ?? 0.0;
        const isTransparent = host.shouldRouteMeshTransparent(alpha, transparency, mesh.expressId, colorOverrides, xray.fades);
        if (isTransparent) { transparentMeshes.push(mesh); } else { opaqueMeshes.push(mesh); }
    }
    if (transparentMeshes.length > 0) {
        transparentMeshes.sort((a, b) => b.expressId - a.expressId);
    }

    const allMeshes = [...opaqueMeshes, ...transparentMeshes];
    const sectionFrame = host.resolveSectionFrame(options, !host.loggedSectionBounds);
    const sectionPlaneData = sectionFrame.sectionPlaneData;
    const extraClipPlanes = sectionFrame.extraPlanes;
    const { bounds: frameBounds } = sectionFrame;
    host.sectionFrameInput = frameBounds && { primary: options.sectionPlane ?? null, extras: options.extraSectionPlanes ?? [], bounds: frameBounds, buildingRotation: options.buildingRotation };
    host.activePickSection = sectionPlaneData?.enabled
        ? { normal: [...sectionPlaneData.normal] as [number, number, number], distance: sectionPlaneData.distance, flipped: !!options.sectionPlane?.flipped }
        : null;
    host.sectionExcludedIds = new Set(options.sectionExcludedIds);
    host.getSectionExclusions(device).update(host.sectionExcludedIds);
    host.gpuVisibility = host.frameVisibility.write(host.getSectionExclusions(device), host.visibilityVersion, options.hiddenIds, options.isolatedIds, () => host.requestRender());
    host.activePickExtraPlanes = extraClipPlanes.length > 0
        ? extraClipPlanes.map((p) => ({ normal: [...p.normal] as [number, number, number], distance: p.distance, flipped: p.flipped }))
        : null;
    host.activePickClipBox = options.clipBox?.enabled
        ? { enabled: true, min: [...options.clipBox.min] as [number, number, number], max: [...options.clipBox.max] as [number, number, number] }
        : null;
    if (host.pickClipRevision.note(host.activePickClip(), options.restoreEvictedForCapture === true)) {
        host.raycastEngine.cornerMarkers.set(null);
    }

    const outsideEyeEnvelope = host.packIndividualMeshUniforms({
        device, meshes: allMeshes, viewProj, relativeToEyeFrame,
        meshBuf: host.uniformScratch, meshFlags: host.uniformScratchU32, overrideU32: host.uniformOverrideU32,
        selectedId, selectedIds, selectedModelIndex, alphaForMesh, sectionPlaneData,
        sectionFlipped: options.sectionPlane?.flipped === true, clipBox: options.clipBox, extraClipPlanes,
    });

    const encoder = host.traceColorFrameEncoder(colorCapture, device.createCommandEncoder());
    host.beginGpuTiming(device, encoder);

    const frameTemplates = host.scene.getInstancedTemplates();
    const instancePool: TPool | null = frameTemplates.length > 0 ? host.scene.getGpuInstancePool() : null;
    const directTemplates = instancePool ? frameTemplates.filter((template) => template.poolGroup === undefined) : frameTemplates;
    if (instancePool) { host.scene.setGpuPoolHover(options.hoverOutline?.id ?? null, options.hoverOutline?.modelIndex); instancePool.flush(); }
    const colourCull = instancePool && host.poolCullParams(
        host.camera, rteCullCamera, rteCullFrustum.planes,
        resolveContributionThresholdPx(options.contributionCull, interacting), host.canvas.height / host.pixelRatio,
    );
    const orthoPre = instancePool !== null && colourCull !== null && host.camera.getProjectionMode() === 'orthographic';
    if (orthoPre) {
        const pre = device.createCommandEncoder({ label: 'instance-cull' });
        instancePool.cull(pre, colourCull);
        host.setFrameLeadCommands(encoder, pre.finish());
    }

    const rendererPipeline = host.pipeline!;
    const shadowsThisFrame = host.encodeSunShadowPass({
        device, encoder, pipeline: rendererPipeline, camera: host.camera,
        canvasWidth: host.canvas.width, canvasHeight: host.canvas.height, options,
        bounds: options.sunShadows?.enabled ? host.getModelBounds() : null,
        relativeToEyeFrame, sectionPlaneData, sectionExcludedIds: host.sectionExcludedIds,
        extraClipPlanes, instancePool,
        getOccluderBatches: () => host.shadowOccluderBatches(options, device),
        directTemplates, textured: host.scene.getTexturedMeshes(), meshes: host.scene.getMeshes(),
        state: {
            getShadowPass: () => host.shadowPass, setShadowPass: (shadowPass) => { host.shadowPass = shadowPass; },
            getShadowsWired: () => host.shadowsWired, setShadowsWired: (wired) => { host.shadowsWired = wired; },
            shadowScratch: host.shadowScratch,
        },
    });

    const msaaView = host.pipeline!.getMultisampleTextureView();

    return {
        deferPost, effectsLive, needsObjectIdPass, canvasView, sceneColorView, sceneFormat,
        objectIdView, opaqueMeshes, transparentMeshes, sectionPlaneData, extraClipPlanes, outsideEyeEnvelope,
        encoder, frameTemplates, instancePool, directTemplates, colourCull, orthoPre, rendererPipeline,
        shadowsThisFrame, msaaView,
    };
}
