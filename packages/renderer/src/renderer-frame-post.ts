/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What `Renderer.renderFrame` encodes after the main pass (#13378): the
 * selection/hover outline input, the HDR resolve and the post-pass chain, plus
 * the metadata a diagnostic colour capture carries.
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { HoverBatches } from './batch-highlight.js';
import type { Camera } from './camera.js';
import type { WebGPUDevice } from './device.js';
import type { ResolvedEnvironment } from './environment.js';
import type { GaussianSplatLayer } from './gaussian/gaussian-splat-layer.js';
import type { HoverMeshCache } from './hover-mesh-cache.js';
import type { IndividualMeshFrame } from './individual-mesh-upload.js';
import type { OverlayTheme } from './overlay-theme.js';
import type { RenderPipeline } from './pipeline.js';
import { PostPassChain, type PostPassFrame } from './post-pass-chain.js';
import type { RasterResolve } from './raster-resolve.js';
import type { PreparedRendererFramePasses, PreparedRendererFramePassesInput } from './renderer-frame-setup.js';
import { renderPassTimestampWrites } from './renderer-frame-timing.js';
import type { FrameDrawCounters } from './renderer-geometry-pass.js';
import type { OpenedMainPass } from './renderer-main-pass.js';
import type { Scene } from './scene.js';
import { buildSelectionOutlineFrame, hoverSources, type SelectionOutlineFrameResult } from './selection-outline-frame.js';
import type { Mesh } from './types.js';

/** The renderer as the post passes see it: built once, every field read live. */
export interface RendererFramePostHost {
    readonly canvas: { readonly width: number; readonly height: number };
    readonly device: WebGPUDevice;
    readonly camera: Pick<Camera, 'getProjMatrix'>;
    readonly scene: Scene;
    /** Non-null here: `renderFrame` returns before this without a pipeline. */
    readonly pipeline: RenderPipeline | null;
    readonly pixelRatio: number;
    readonly rasterResolve: Pick<RasterResolve, 'encode' | 'encodeTemporal'> | null;
    readonly hoverBatches: Pick<HoverBatches, 'resolve'>;
    readonly hoverMeshes: Pick<HoverMeshCache, 'resolve' | 'release'>;
    readonly edlOptions: NonNullable<PostPassFrame['edl']> & { enabled: boolean };
    readonly overlayTheme: OverlayTheme;
    readonly gaussianLayer: Pick<GaussianSplatLayer, 'getStats' | 'captureDiagnostics'>;
    postPasses: PostPassChain | null;
    readonly guardedHighlightUpload: <T>(kind: string, run: () => T) => T | undefined;
    readonly individualMeshFrame: (meshData: MeshData) => IndividualMeshFrame;
    readonly requestRender: () => void;
}

/** This frame's selection/hover outline input; uploads or frees the hovered entity's copies. */
export function resolveFrameOutline(
    host: RendererFramePostHost, input: PreparedRendererFramePassesInput, passes: PreparedRendererFramePasses, selectedMeshesForMask: readonly Mesh[],
): SelectionOutlineFrameResult {
    const { options, device, viewProj, relativeToEyeFrame, visibility: { hasIsolatedFilter } } = input;
    const { sectionPlaneData, extraClipPlanes, instancePool } = passes;
    // Selection/hover outline input (#5390): built from the meshes the
    // geometry pass's highlight-draw loop already prepared this frame.
    // A hidden / isolated-out entity is never outlined; the lookup is scoped to the hovered entity's own model.
    const hovered = options.hoverOutline;
    const hoverId = hovered && !options.hiddenIds?.has(hovered.id)
        && (!hasIsolatedFilter || options.isolatedIds!.has(hovered.id)) ? hovered.id : null;
    const hoverModel = hovered?.modelIndex;
    const { ownHover, needsBatches } = hoverSources(selectedMeshesForMask, hoverId, hoverModel);
    // From the colour batches when they hold all of it (#10264 S3), else copies of its pieces.
    const hoverBatches = needsBatches && hoverId != null ? host.hoverBatches.resolve(host.scene, hoverId, hoverModel, { device, pipeline: host.pipeline!, onPipelineReady: () => host.requestRender() }) : null;
    for (const batch of hoverBatches ?? []) host.scene.recordBatchDrawn(batch);
    const hoverPieces = ownHover && hoverId != null && !hoverBatches
        ? host.guardedHighlightUpload('hover highlight', () => host.hoverMeshes.resolve(device, hoverId, hoverModel, () => host.scene.getMeshDataPieces(hoverId, hoverModel), (m) => host.individualMeshFrame(m), host.scene.getPickGeometryRevision())) ?? []
        : (host.hoverMeshes.release(), []);
    return buildSelectionOutlineFrame({
        uniformBufferSize: host.pipeline!.getUniformBufferSize(), viewProj, relativeToEyeFrame,
        section: sectionPlaneData, sectionFlipped: options.sectionPlane?.flipped, clipBox: options.clipBox, extraPlanes: extraClipPlanes,
        selectedMeshes: selectedMeshesForMask, hoverPieces, hoverBatches, hoveredId: hoverId, selectedModelIndex: hoverModel,
        instancedTemplates: host.scene.getInstancedTemplates(),
        instancedHovered: hoverId != null ? host.scene.getInstancedTemplatesOf(hoverId, hoverModel) : [],
        instancePool,
    });
}

/** Resolves the HDR scene colour onto the canvas, then runs the post-pass chain over it. */
export function encodeFramePost(
    host: RendererFramePostHost, input: PreparedRendererFramePassesInput, passes: PreparedRendererFramePasses,
    environment: ResolvedEnvironment, selectionOutline: SelectionOutlineFrameResult, drewPoints: boolean, counters: FrameDrawCounters,
): void {
    const { options, relativeToEyeFrame, visibility: { visualEnhancement, newVisibilityVersion, colorOverrideGen } } = input;
    const { encoder, canvasView, objectIdView, effectsLive } = passes;
    // Created lazily on the first non-empty frame (empty frames skip compiling AO/edge/outline pipelines).
    const postEdl = host.edlOptions.enabled && drewPoints ? host.edlOptions : null;
    const hasSelectionOutline = selectionOutline !== null && (selectionOutline.selected.length > 0 || selectionOutline.hovered.length > 0 || selectionOutline.instanced !== null);
    host.rasterResolve?.encode(encoder, canvasView, renderPassTimestampWrites(encoder, 'raster-resolve'), host.rasterResolve.encodeTemporal(encoder, relativeToEyeFrame, host.pipeline!.getDepthOnlyTextureView(), host.pipeline!.getSampleCount(), newVisibilityVersion, host.scene.getPickGeometryRevision(), colorOverrideGen, options, environment, objectIdView));
    if (host.postPasses || counters.drawCalls > 0 || drewPoints || hasSelectionOutline) {
        host.postPasses ??= new PostPassChain(host.device, host.pipeline!.getSampleCount(), host.pipeline!.getBindGroupLayout());
        host.postPasses.encode({
            encoder, targetView: canvasView, width: host.canvas.width, height: host.canvas.height,
            depthView: host.pipeline!.getDepthOnlyTextureView(), maskDepthView: host.pipeline!.getDepthTextureView(),
            objectIdView, projection: host.camera.getProjMatrix(), enhancement: visualEnhancement, effectsLive,
            pixelRatio: host.pixelRatio, edl: postEdl, selectionOutline, outlineTheme: host.overlayTheme,
            geometricVisibility: host.pipeline!.visibility.getBinding(), entityColorTable: host.scene.getEntityColorTable().getBuffer(),
        });
    }
}

/** Internal opt-in witness metadata: snapshot synchronously alongside the submitted copy. */
export function recordCaptureDiagnostics(
    host: RendererFramePostHost, input: PreparedRendererFramePassesInput, passes: PreparedRendererFramePasses, opened: OpenedMainPass,
): void {
    const { colorCapture, currentTexture, viewProj, relativeToEyeFrame, visibility: { visualEnhancement } } = input;
    const { objectIdView, effectsLive } = passes;
    const { useMSAA, splatFrame } = opened;
    if (colorCapture?.pending.diagnostic) colorCapture.metadata = { ...colorCapture.metadata,
        rteEye: [...relativeToEyeFrame.getCameraWorld()], rteViewProjection: Array.from(relativeToEyeFrame.getViewProjection().m),
        worldViewProjection: Array.from(viewProj), sampleCount: host.pipeline!.getSampleCount(), useMSAA,
        depthFormat: host.pipeline!.getDepthFormat(), gaussianPass: splatFrame,
        viewport: [0, 0, host.canvas.width, host.canvas.height], scissor: 'see atomic pass command trace',
        attachments: { color: currentTexture.label, depth: 'pipeline depth', resolve: useMSAA, objectId: Boolean(objectIdView) },
        postpass: structuredClone({ visualEnhancement, effectsLive, edl: host.edlOptions }),
        gaussian: host.gaussianLayer.getStats(), drawInputs: host.gaussianLayer.captureDiagnostics(),
    };
}
