/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Second half of `Renderer.renderFrame`'s setup: mesh partitioning, the
 * section/clip snapshot picks read, and the work recorded before the main pass.
 */

import type { Camera } from './camera.js';
import { resolveContributionThresholdPx } from './contribution-cull.js';
import type { WebGPUDevice } from './device.js';
import type { poolCullParams } from './gpu-instance-cull.js';
import type { GpuInstancePool } from './gpu-instance-pool.js';
import type { ModelBoundsBox } from './model-bounds-tracker.js';
import { shouldRouteMeshTransparent } from './overlay-routing.js';
import type { PickClipRevision } from './pick-clip-revision.js';
import type { RenderPipeline } from './pipeline.js';
import type { RasterResolve, RasterResolveOptions } from './raster-resolve.js';
import type { RelativeToEyeFrame } from './relative-to-eye.js';
import type { resolveSectionPlaneFrame } from './render-section-plane.js';
import type { RendererColorFrameCapture } from './renderer-color-readback.js';
import type { PreparedRendererFrameVisibility } from './renderer-frame-visibility.js';
import type { encodeSunShadowPass, packIndividualMeshUniforms } from './renderer-environment-passes.js';
import type { rteFrustum } from './rte-frustum.js';
import type { Scene } from './scene.js';
import type { sectionExclusions } from './section-exclusions.js';
import type { SectionFrameInput } from './section-plane-frames.js';
import type { ShadowPass } from './shadow-pass.js';
import type { BatchedMesh, ClipBox, ExtraClipPlane, Mesh, PickClipState, RenderOptions } from './types.js';
import { livePostEffects } from './visual-enhancement.js';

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
    activePickClip: () => PickClipState; /** Box around everything loaded in the scene. */ getDrawnBounds: () => ModelBoundsBox | null;
    shadowOccluderBatches: (options: RenderOptions, device: TDevice) => BatchedMesh[];
    requestRender: () => void;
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
    const needsObjectIdPass = livePostEffects(visualEnhancement, effectsLive).edges
        || (!!host.rasterResolve && host.rasterResolveOptions.reflections === true);
    const canvasView = currentTexture.createView();
    const sceneColorView = host.rasterResolve?.sceneView(host.canvas.width, host.canvas.height) ?? canvasView;
    const sceneFormat: GPUTextureFormat = host.rasterResolve ? 'rgba16float' : host.device.getFormat();
    const objectIdView = host.pipeline!.getObjectIdTextureView();

    // Separate meshes into opaque and transparent
    const opaqueMeshes: Mesh[] = [];
    const transparentMeshes: Mesh[] = [];
    for (const mesh of meshes) {
        const alpha = alphaForMesh(mesh.expressId, mesh.color[3]);
        const transparency = mesh.material?.transparency ?? 0.0;
        const isTransparent = shouldRouteMeshTransparent(alpha, transparency, mesh.expressId, colorOverrides, xray.fades);
        if (isTransparent) { transparentMeshes.push(mesh); } else { opaqueMeshes.push(mesh); }
    }
    // Sort transparent meshes back-to-front for proper blending
    if (transparentMeshes.length > 0) {
        transparentMeshes.sort((a, b) => b.expressId - a.expressId); // Back to front (simplified)
    }

    const allMeshes = [...opaqueMeshes, ...transparentMeshes];
    const sectionFrame = host.resolveSectionFrame(options, !host.loggedSectionBounds);
    const sectionPlaneData = sectionFrame.sectionPlaneData;
    const extraClipPlanes = sectionFrame.extraPlanes;
    const { bounds: frameBounds } = sectionFrame;
    host.sectionFrameInput = frameBounds && { primary: options.sectionPlane ?? null, extras: options.extraSectionPlanes ?? [], bounds: frameBounds, buildingRotation: options.buildingRotation };
    // Keep section bounds frame-local; Gaussian depth and model fitting are independent (#8564).
    // Snapshot the clip for picking so caller mutations cannot change what was rendered.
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
    // a capture's clip lasts one frame (#9002); a cut exposes other surfaces
    if (host.pickClipRevision.note(host.activePickClip(), options.restoreEvictedForCapture === true)) {
        host.raycastEngine.cornerMarkers.set(null);
    }

    const outsideEyeEnvelope = host.packIndividualMeshUniforms({
        device, meshes: allMeshes, viewProj, relativeToEyeFrame,
        meshBuf: host.uniformScratch, meshFlags: host.uniformScratchU32, overrideU32: host.uniformOverrideU32,
        selectedId, selectedIds, selectedModelIndex, alphaForMesh, sectionPlaneData,
        sectionFlipped: options.sectionPlane?.flipped === true, clipBox: options.clipBox, extraClipPlanes,
    });

    // Now record draw commands
    const encoder = host.traceColorFrameEncoder(colorCapture, device.createCommandEncoder());
    host.beginGpuTiming(device, encoder);

    // GPU-driven instancing: upload state edits, then each view culls + compacts on the GPU before the passes that read it.
    const frameTemplates = host.scene.getInstancedTemplates();
    const instancePool: TPool | null = frameTemplates.length > 0 ? host.scene.getGpuInstancePool() : null;
    const directTemplates = instancePool ? frameTemplates.filter((template) => template.poolGroup === undefined) : frameTemplates;
    if (instancePool) { host.scene.setGpuPoolHover(options.hoverOutline?.id ?? null, options.hoverOutline?.modelIndex); instancePool.flush(); }
    const colourCull = instancePool && host.poolCullParams(
        host.camera, rteCullCamera, rteCullFrustum.planes,
        resolveContributionThresholdPx(options.contributionCull, interacting), host.canvas.height / host.pixelRatio,
    );
    const orthoPre = instancePool !== null && colourCull !== null && host.camera.getProjectionMode() === 'orthographic'; // its depth prepass is a separate, earlier command buffer
    if (orthoPre) {
        const pre = device.createCommandEncoder({ label: 'instance-cull' });
        instancePool.cull(pre, colourCull);
        host.setFrameLeadCommands(encoder, pre.finish());
    }

    const rendererPipeline = host.pipeline!;
    const shadowsThisFrame = host.encodeSunShadowPass({
        device, encoder, pipeline: rendererPipeline, camera: host.camera,
        canvasWidth: host.canvas.width, canvasHeight: host.canvas.height, options,
        // Not the tracked model bounds: hosts that upload to the scene directly leave those unset or behind.
        bounds: options.sunShadows?.enabled ? host.getDrawnBounds() : null,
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

    // Set up MSAA rendering if enabled
    const msaaView = host.pipeline!.getMultisampleTextureView();

    return {
        deferPost, effectsLive, needsObjectIdPass, canvasView, sceneColorView, sceneFormat,
        objectIdView, opaqueMeshes, transparentMeshes, sectionPlaneData, extraClipPlanes, outsideEyeEnvelope,
        encoder, frameTemplates, instancePool, directTemplates, colourCull, orthoPre, rendererPipeline,
        shadowsThisFrame, msaaView,
    };
}
