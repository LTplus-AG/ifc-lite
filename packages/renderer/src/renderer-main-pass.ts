/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The main colour pass of `Renderer.renderFrame` around its geometry draws
 * (renderer-geometry-pass.ts, #13378): opening it with the sky and the shared
 * bind groups, the point clouds and overlays drawn after the geometry, and
 * ending it with the external tile and Gaussian passes that continue its targets.
 */

import type { Camera } from './camera.js';
import { resolveEnvironment, type ResolvedEnvironment } from './environment.js';
import { encodeExternalTileLayer, spliceExternalOpaqueBeforeTransparent, type ExternalTileLayer } from './external-tile-layer.js';
import type { GaussianSplatLayer } from './gaussian/gaussian-splat-layer.js';
import type { ModelBoundsBox } from './model-bounds-tracker.js';
import type { RenderPipeline } from './pipeline.js';
import type { PointCloudRenderer } from './pointcloud/point-cloud-renderer.js';
import type { RasterResolve } from './raster-resolve.js';
import type { ReferenceImageManager } from './reference-images.js';
import { drawSkyPass, type SkyPassInput } from './renderer-environment-passes.js';
import type { normalizeFrameClearColor, PreparedRendererFramePasses, PreparedRendererFramePassesInput } from './renderer-frame-setup.js';
import { renderPassTimestampWrites } from './renderer-frame-timing.js';
import { MainPassState, type FrameDrawCounters } from './renderer-geometry-pass.js';
import type { RendererOverlays } from './renderer-overlays.js';
import type { Scene } from './scene.js';
import { bindSectionExclusions, emptyBindGroup, sectionExclusions } from './section-exclusions.js';
import type { PickClipState } from './types.js';

/** The renderer as the main pass sees it: built once, every field read live. */
export type RendererMainPassHost = SkyPassInput['state'] & {
    readonly canvas: HTMLCanvasElement;
    readonly camera: Camera;
    readonly scene: Pick<Scene, 'getEntityColorTable'>;
    /** Non-null here: `renderFrame` returns before this without a pipeline. */
    readonly pipeline: RenderPipeline | null;
    readonly pixelRatio: number;
    readonly rasterResolve: Pick<RasterResolve, 'clearColor'> | null;
    readonly gaussianLayer: Pick<GaussianSplatLayer, 'frameReady' | 'glassRecorder' | 'encode'>;
    readonly externalTileLayer: ExternalTileLayer | null;
    /** The SDR pipeline held aside while Live rendering owns the frame. */
    readonly parkedPipeline: RenderPipeline | null;
    readonly pointCloudRenderer: Pick<PointCloudRenderer, 'hasAssets' | 'draw'> | null;
    readonly referenceImages: Pick<ReferenceImageManager, 'draw'>;
    readonly overlays: Pick<RendererOverlays, 'draw'>;
    readonly activePickSection: PickClipState['sectionPlane'];
    readonly activePickExtraPlanes: PickClipState['extraPlanes'];
    readonly activePickClipBox: PickClipState['clipBox'];
    readonly activePickClip: () => PickClipState;
    readonly getModelBounds: () => ModelBoundsBox | null;
};

/** The open main pass and what it was opened with. */
export interface OpenedMainPass {
    main: MainPassState;
    /** The colour target draws go to: the multisampled one, or the scene colour. */
    colorView: GPUTextureView;
    useMSAA: boolean;
    /** A Gaussian pass follows, loads this pass's colour and resolves MSAA (#8564). */
    splatFrame: boolean;
    environment: ResolvedEnvironment;
}

/** Culls the instance pool for the colour view, opens the pass, draws the sky and binds the shared groups. */
export function openMainPass(
    host: RendererMainPassHost, input: PreparedRendererFramePassesInput, passes: PreparedRendererFramePasses,
    clearColor: ReturnType<typeof normalizeFrameClearColor>, counters: FrameDrawCounters,
): OpenedMainPass {
    const { options, device, relativeToEyeFrame } = input;
    const {
        encoder, sceneColorView, sceneFormat, objectIdView, msaaView, needsObjectIdPass,
        instancePool, colourCull, orthoPre, shadowsThisFrame, rendererPipeline,
    } = passes;
    const useMSAA = msaaView !== null && host.pipeline!.getSampleCount() > 1;
    const colorView = useMSAA ? msaaView : sceneColorView;

    const splatFrame = host.gaussianLayer.frameReady(); // #8564: the Gaussian pass after this one loads colour and resolves MSAA
    const glass = splatFrame ? host.gaussianLayer.glassRecorder(host.pipeline!.visibility) : null; // holds transparent IFC for the nearest-glass split
    if (instancePool && colourCull && (!orthoPre || shadowsThisFrame)) instancePool.cull(encoder, colourCull, renderPassTimestampWrites(encoder, 'instance-cull')); // (again, after the shadow view)
    const resolvesScene = useMSAA && !splatFrame && !host.externalTileLayer;
    const colorAttachments: GPURenderPassColorAttachment[] = [
        { view: colorView, resolveTarget: resolvesScene ? sceneColorView : undefined, loadOp: 'clear', clearValue: host.rasterResolve?.clearColor(clearColor) ?? clearColor, storeOp: resolvesScene ? 'discard' : 'store' },
        { view: objectIdView, loadOp: 'clear', clearValue: { r: 0, g: 0, b: 0, a: 0 }, storeOp: needsObjectIdPass ? 'store' : 'discard' },
    ];

    const pass = host.pipeline!.visibility.begin(encoder, {
        timestampWrites: renderPassTimestampWrites(encoder, 'main'),
        colorAttachments,
        depthStencilAttachment: {
            view: host.pipeline!.getDepthTextureView(),
            depthClearValue: 0.0,  // Reverse-Z: clear to 0.0 (far plane)
            depthLoadOp: 'clear',
            depthStoreOp: 'store',
            // No pipeline tests or writes stencil since the 2D-polygon cap
            // replaced the parity cap; never store it (saves the write-back).
            stencilClearValue: 0,
            stencilLoadOp: 'clear',
            stencilStoreOp: 'discard',
        },
    }, host.camera.getProjectionMode() === 'orthographic', host.canvas.width, host.canvas.height);

    // Global lighting environment: write the uniform once per frame.
    // The group(1) bind is deferred until AFTER the sky pass below —
    // the sky pipeline has an incompatible layout (its own group(0),
    // no group(1)), so drawing the sky invalidates a group(1) binding
    // on conformant WebGPU implementations (see the rebind after the
    // sky block).
    const environment = resolveEnvironment(options.environment);
    host.pipeline!.updateEnvironment(options.environment, relativeToEyeFrame.getCameraWorld());

    // Procedural sky background — replaces the flat clear colour.
    // Drawn before any geometry at the reverse-Z far plane with depth
    // writes off, so it never occludes anything and transparent
    // surfaces blend over it. (The viewer keeps this disabled while
    // the Cesium overlay composites underneath a transparent clear.)
    drawSkyPass({
        device,
        pass,
        pipeline: rendererPipeline,
        camera: host.camera,
        canvasWidth: host.canvas.width,
        canvasHeight: host.canvas.height,
        sceneFormat,
        environment,
        state: host,
    });

    // #8564: a splat frame holds every draw from its first transparent one to the pass end for the nearest-glass split, in order.
    const external = host.externalTileLayer;
    const main = new MainPassState(pass, host.pipeline!.getPipeline(), glass, external?.supportsStageSplit ? (current, bound, splitDepth) => {
        const r = spliceExternalOpaqueBeforeTransparent(current, external, device, encoder, colorView, colorAttachments, bound, rendererPipeline, sceneFormat, host.canvas, host.camera, relativeToEyeFrame, host.activePickClip(), options, splitDepth);
        counters.drawCalls += r.drawCalls; return r.pass;
    } : null);

    // Bind the global lighting environment at group(1) AFTER any sky
    // draw. The sky pipeline's layout (its own group(0), no group(1))
    // is incompatible with the main layout, so drawing the sky
    // invalidates the group(1) binding on strict WebGPU
    // implementations. The flat batch loops (renderer-geometry-pass.ts) re-set only group(0)
    // per batch (the instanced passes re-bind group(1) themselves), so
    // without this rebind every non-'default' lighting preset — the
    // only presets that enable the sky — blanked the model on those
    // drivers. Binding while the main pipeline is current keeps it
    // valid for every main-family draw that follows.
    host.pipeline!.setEntityColorTableBuffer(host.scene.getEntityColorTable().getBuffer());
    pass.setBindGroup(1, host.pipeline!.getEnvironmentBindGroup());
    bindSectionExclusions(pass, device, 2);

    return { main, colorView, useMSAA, splatFrame, environment };
}

/** Draws what follows the geometry inside the pass. Returns whether any point was drawn. */
export function drawMainPassOverlays(
    host: RendererMainPassHost, input: PreparedRendererFramePassesInput, passes: PreparedRendererFramePasses, main: MainPassState,
): boolean {
    const { options, viewProj, relativeToEyeFrame } = input;
    const { sectionPlaneData, extraClipPlanes } = passes;

    main.glass?.markLater(); // points, reference images and overlays keep their place after transparent IFC
    // Draw point clouds (IFCx inline + streamed LAS/LAZ).
    // Shares the depth buffer + section plane state with the mesh pipeline so
    // points occlude triangles and vice versa. The splat shader needs the
    // viewport size to convert pixel sizes into clip-space offsets.
    let drewPoints = false;
    if (!host.parkedPipeline && host.pointCloudRenderer && host.pointCloudRenderer.hasAssets()) {
        drewPoints = host.pointCloudRenderer.draw(main.pass, {
            hiddenIds: options.hiddenIds, isolatedIds: options.isolatedIds,
            viewProj: relativeToEyeFrame.getViewProjection().m,
            relativeToEyeFrame,
            sectionPlane: sectionPlaneData
                ? { ...sectionPlaneData, flipped: options.sectionPlane?.flipped === true }
                : null,
            clipBox: options.clipBox,
            extraPlanes: extraClipPlanes,
            viewport: { width: host.canvas.width / host.pixelRatio, height: host.canvas.height / host.pixelRatio },
        });
    }

    // Section-plane gizmo, 2D section cap and every standalone 3D
    // overlay (annotation / alignment / grid / DXF / clash / symbolic
    // text). One draw call into the pass — see RendererOverlays.draw().
    if (!host.parkedPipeline) host.referenceImages.draw(
        main.pass,
        viewProj,
        relativeToEyeFrame.getViewProjection().m,
        relativeToEyeFrame.getCameraWorld(),
    );
    if (!host.parkedPipeline) host.overlays.draw(main.pass, {
        options,
        viewProj,
        modelBounds: host.getModelBounds(),
        camera: host.camera,
        canvasWidth: host.canvas.width / host.pixelRatio, // CSS px: glyph sizes are CSS px
        canvasHeight: host.canvas.height / host.pixelRatio, pixelRatio: host.pixelRatio,
        relativeToEyeFrame,
        rteViewProj: relativeToEyeFrame.getViewProjection().m,
        rteCamera: relativeToEyeFrame.getCameraWorld(),
        extraPlanes: extraClipPlanes,
        primaryPlane: sectionPlaneData && options.sectionPlane?.enabled ? { ...sectionPlaneData, flipped: options.sectionPlane.flipped === true } : null,
        clip: { sectionPlane: host.activePickSection, extraPlanes: host.activePickExtraPlanes, clipBox: host.activePickClipBox },
    });
    return drewPoints;
}

/** Ends the main pass, then encodes the external tile layer and the Gaussian splats over its targets. */
export function endMainPass(
    host: RendererMainPassHost, input: PreparedRendererFramePassesInput, passes: PreparedRendererFramePasses,
    opened: OpenedMainPass, counters: FrameDrawCounters,
): void {
    const { options, device, relativeToEyeFrame } = input;
    const { encoder, sceneColorView, sceneFormat, objectIdView, needsObjectIdPass } = passes;
    const { main, colorView, useMSAA, splatFrame } = opened;
    const { glass } = main;

    if (glass && main.pass !== main.mainPass) { main.pass = main.mainPass; glass.end(main.mainPass); }
    main.pass.end();
    if (host.externalTileLayer) counters.drawCalls += encodeExternalTileLayer(host.externalTileLayer, device, encoder, colorView, useMSAA && !splatFrame ? sceneColorView : undefined, host.pipeline!, sceneFormat, host.canvas, host.camera, relativeToEyeFrame, host.activePickClip(), options, main.extOpaqueDone ? 'transparent' : 'all', main.extOpaqueDone && host.externalTileLayer.supportsTransparentDepthSplit && main.extSplitNdcZ !== undefined ? { minNdcZ: main.extSplitNdcZ } : undefined).drawCalls;
    if (splatFrame) host.gaussianLayer.encode({ encoder, colorView, resolveTarget: useMSAA ? sceneColorView : undefined, depthView: host.pipeline!.getDepthTextureView(), depthFormat: host.pipeline!.getDepthFormat(), colorFormat: sceneFormat, sampleCount: host.pipeline!.getSampleCount(), width: host.canvas.width, height: host.canvas.height, frame: relativeToEyeFrame, clip: { sectionPlane: host.activePickSection, extraPlanes: host.activePickExtraPlanes, clipBox: host.activePickClipBox },
        recorder: glass, objectIdView, objectIdStore: needsObjectIdPass ? 'store' : 'discard', visibility: host.pipeline!.visibility, initialBindGroups: [[1, host.pipeline!.getEnvironmentBindGroup()], [2, emptyBindGroup(device)], [3, sectionExclusions(device).bindGroup]] });
}
