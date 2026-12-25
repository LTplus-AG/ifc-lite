/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The geometry draws of the main colour pass, lifted out of `Renderer.renderFrame`
 * (#13378): opaque and transparent colour batches, the draw stream, the
 * instanced and textured sub-passes, partial sub-batches, transparent
 * individual meshes and the selection highlight, or the per-mesh fallback when
 * the scene holds no batches. The frame owns everything before the pass opens
 * and everything after these draws; this module owns only the draws between.
 */

import type { RenderPipeline } from './pipeline.js';
import type { Camera } from './camera.js';
import type { Scene } from './scene.js';
import type { BatchedMesh, Mesh, RenderOptions } from './types.js';
import type { FrameStats } from './render-stats.js';
import type { RelativeToEyeFrame } from './relative-to-eye.js';
import type { StreamFrameStats } from './draw-stream.js';
import type { RendererDrawStream } from './draw-stream-frame.js';
import type { FullDetailBatches } from './full-detail-batches.js';
import type { EntityLayer, EntityLayers } from './entity-layers.js';
import type { BatchVisibilityCache } from './batch-visibility.js';
import type { GpuInstancePool } from './gpu-instance-pool.js';
import type { DeferredPassRecorder } from './gaussian/gaussian-pass-recorder.js';
import type { XRayAlpha, AlphaBatchLike } from './xray-alpha.js';
import { isRteAabbVisible } from './rte-frustum.js';
import { resolveContributionThresholdPx, projectedAabbRadiusPx } from './contribution-cull.js';
import { partDraw, PartDraw, type LodPart } from './lod-parts.js';
import { resolveOpaqueDrawMode } from './opaque-draw-variants.js';
import { sortOpaqueFrontToBack } from './opaque-draw-order.js';
import { MESH_FLAG_RTE_DRAWABLE } from './mesh-rte-uniforms.js';
import { MESH_FLAG_ENTITY_VISIBILITY } from './entity-visibility-table.js';
import { bindSectionExclusions, sectionExclusions } from './section-exclusions.js';
import { indexedBatchesHolding } from './batch-highlight.js';
import { drawSelectionHighlights } from './selection-highlight-draw.js';
import { DrawOrder } from './draw-order.js';
import { computeNativeTransparentSplitDepth } from './external-tile-layer.js';
import { drawInstancedOpaqueSubpass, drawInstancedTransparentSubpass, drawTexturedSubpass, drawTransparentIndividualMeshes } from './renderer-subpasses.js';
import {
    buildCullCameraState,
    classifyFrameBatches,
    drawPartialSubBatches,
    encodeBatchedMeshDraw,
    initBatchUniformTemplate,
    resolveBatchPipeline,
    type ClassifyFrameBatchesInput,
    type InitBatchUniformTemplateInput,
} from './renderer-batch-pass.js';

/** The geometry counters of one frame; `FrameStats` adds the timing and stream fields. */
export type FrameDrawCounters = Required<Omit<FrameStats, 'timestamp' | 'cpuMs' | 'stream'>>;

export function emptyFrameDrawCounters(): FrameDrawCounters {
    return {
        drawCalls: 0, batchesDrawn: 0, batchesFrustumCulled: 0, batchesContributionCulled: 0, batchesNotResident: 0,
        batchesAtLod1: 0, batchesFullDetail: 0, instancedDrawn: 0, instancedFrustumCulled: 0, instancedContributionCulled: 0,
    };
}

/**
 * Splices the external tile layer's opaque stage in before the first transparent
 * draw, ending `pass` and returning the pass that continues the frame.
 */
export type ExternalOpaqueSplice = (pass: GPURenderPassEncoder, boundPipeline: GPURenderPipeline, splitDepth: number | undefined) => GPURenderPassEncoder;

/**
 * The main colour pass across its geometry draws. `pass` is the encoder draws go
 * to now; it moves when the external layer splices its opaque stage in, and when
 * a splat frame (#8564) holds every draw from the first transparent one onward
 * for the nearest-glass split, in which case `mainPass` keeps the real pass.
 */
export class MainPassState {
    pass: GPURenderPassEncoder;
    mainPass: GPURenderPassEncoder;
    /** The external layer's opaque stage was spliced in, before the transparent draws. */
    extOpaqueDone = false;
    extSplitNdcZ: number | undefined;
    private boundPipeline: GPURenderPipeline;
    private held = false;

    /** Binds `pipeline` on `pass`; every draw site below binds through `bind`. */
    constructor(pass: GPURenderPassEncoder, pipeline: GPURenderPipeline,
        readonly glass: DeferredPassRecorder | null, private readonly spliceExternal: ExternalOpaqueSplice | null) {
        this.pass = this.mainPass = pass;
        this.boundPipeline = pipeline;
        pass.setPipeline(pipeline);
    }

    /** Sets `next` unless it is already bound: redundant setPipeline calls are skipped. */
    readonly bind = (next: GPURenderPipeline): void => {
        if (next !== this.boundPipeline) { this.pass.setPipeline(next); this.boundPipeline = next; }
    };

    /** Re-sets the bound pipeline after a bundle replay reset the pass state. */
    rebind(): void { this.pass.setPipeline(this.boundPipeline); }

    /** Marks the start of the transparent group; see the class comment. */
    readonly holdGlass = (transparent: boolean, splitDepth?: number): void => {
        if (this.spliceExternal && transparent && !this.extOpaqueDone) {
            this.extOpaqueDone = true; this.extSplitNdcZ = splitDepth;
            this.pass = this.mainPass = this.spliceExternal(this.pass, this.boundPipeline, splitDepth);
        }
        if (this.held || !this.glass) return;
        this.held = true; this.mainPass = this.pass;
        if (this.glass.begin(transparent)) { this.pass = this.glass.pass; this.pass.setPipeline(this.boundPipeline); }
    };
}

/** Everything the geometry draws read from the frame. */
export interface GeometryPassFrame {
    device: GPUDevice;
    pipeline: RenderPipeline;
    scene: Scene;
    camera: Camera;
    canvasHeight: number;
    pixelRatio: number;
    options: RenderOptions;
    main: MainPassState;
    counters: FrameDrawCounters;
    drawStream: RendererDrawStream;
    fullDetail: FullDetailBatches;
    entityLayers: EntityLayers;
    batchVisibility: BatchVisibilityCache;
    /** The shared 336-byte uniform scratch and its flag and override views. */
    tpl: Float32Array;
    tplFlags: Uint32Array;
    overrideU32: Uint32Array;
    frustum: ClassifyFrameBatchesInput['frustum'];
    rteCullCamera: ClassifyFrameBatchesInput['rteCullCamera'];
    viewProj: Float32Array;
    relativeToEyeFrame: RelativeToEyeFrame;
    sectionPlaneData: InitBatchUniformTemplateInput['sectionPlaneData'];
    extraClipPlanes: InitBatchUniformTemplateInput['extraClipPlanes'];
    shadowsThisFrame: boolean;
    needsObjectIdPass: boolean;
    deferPost: boolean;
    interacting: boolean;
    xray: XRayAlpha;
    alphaForMesh(expressId: number, fallback: number): number;
    alphaForBatch(batch: AlphaBatchLike, fallback: number): number;
    colorOverrides: ClassifyFrameBatchesInput['colorOverrides'];
    colorOverrideGen: number;
    hasVisibilityFiltering: boolean;
    hasIsolatedFilter: boolean;
    partialEpochChanged: boolean;
    partialBatchEpoch: number;
    visibilityVersion: number;
    gpuVisibility: boolean;
    selectedExpressIds: ReadonlySet<number>;
    selectedMeshes: readonly Mesh[];
    frameTemplates: ReturnType<Scene['getInstancedTemplates']>;
    directTemplates: ReturnType<Scene['getInstancedTemplates']>;
    instancePool: GpuInstancePool | null;
    opaqueMeshes: readonly Mesh[];
    transparentMeshes: readonly Mesh[];
    outsideEyeEnvelope: ReadonlySet<Mesh>;
    requestRender(): void;
}

/** What the rest of the frame needs back from the geometry draws. */
export interface GeometryPassResult {
    /** Selected meshes drawn this frame, for the selection-mask pass (#5390); empty in the fallback. */
    selectedMeshesForMask: readonly Mesh[];
    stream: StreamFrameStats | undefined;
}

/** Encodes the frame's geometry into `f.main`, accumulating `f.counters`. */
export function encodeGeometryPasses(f: GeometryPassFrame): GeometryPassResult {
    const { scene } = f;
    const allBatchedMeshes = scene.getBatchedMeshes();
    f.entityLayers.begin(f.device, f.partialBatchEpoch, allBatchedMeshes); // an empty scene too: it lets go of the last model's
    // Always batch when batches exist: visibility filters at the BATCH level keep
    // draw calls at ~50-200 instead of 60K+. #961: also enter for textured meshes
    // without colour batches; the textured sub-pass lives in the batched path.
    if (allBatchedMeshes.length > 0 || scene.getTexturedMeshes().length > 0 || scene.getInstancedTemplates().length > 0) {
        return encodeBatchedGeometry(f, allBatchedMeshes);
    }
    drawOrders.delete(scene);
    encodeIndividualMeshes(f);
    return { selectedMeshesForMask: [], stream: undefined };
}

const drawOrders = new WeakMap<Scene, DrawOrder<BatchedMesh, GeometryPassFrame['directTemplates'][number]>>();

function drawOrderOf(scene: Scene): DrawOrder<BatchedMesh, GeometryPassFrame['directTemplates'][number]> {
    let order = drawOrders.get(scene);
    if (!order) drawOrders.set(scene, (order = new DrawOrder()));
    return order;
}

function encodeBatchedGeometry(f: GeometryPassFrame, allBatchedMeshes: readonly BatchedMesh[]): GeometryPassResult {
    const { device, pipeline, scene, camera, options, main, counters, frustum, rteCullCamera, relativeToEyeFrame, xray, instancePool } = f;
    let stream: StreamFrameStats | undefined;
    // Copies made for picking or highlighting repeat what the batches draw: blended again, it would look stronger (#14925).
    const transparentMeshes = f.transparentMeshes.filter((mesh) => !mesh.hydrated);
    // Contribution culling (issue #1682): skip batches whose world AABB projects
    // below a pixel threshold; opt-in, and raised while interacting.
    const contribThresholdPx = resolveContributionThresholdPx(options.contributionCull, f.interacting);
    // LOD1 (issue #1682 phase 5): batches projecting below this draw their simplified indices, except a highlighted entity's (full-detail-batches.ts).
    // Shares the cull camera; a batch below the CULL threshold is skipped, so a lod threshold at or below it never fires.
    // No LOD1 under sun shadows: the map holds full detail, and a simplified receiver sits off
    // that surface, so it self-shadows into ragged acne that flips as parts cross the LOD radius.
    const lodScreenPx = !f.shadowsThisFrame && options.lod && options.lod.screenPx > 0 ? options.lod.screenPx : 0;
    const cullCam = (contribThresholdPx > 0 || lodScreenPx > 0) ? buildCullCameraState(camera, f.canvasHeight, f.pixelRatio) : null;

    // Discard-free / no-object-id twins when nothing clips (opaque-draw-variants.ts); clipBox.enabled = packClipBox's bit inside initBatchUniformTemplate.
    const opaqueMode = (instancedDiscards?: boolean) => resolveOpaqueDrawMode({ perspective: camera.getProjectionMode() !== 'orthographic',
        clipping: f.sectionPlaneData?.enabled === true || options.clipBox?.enabled === true || f.extraClipPlanes.length > 0, edges: f.needsObjectIdPass, instancedDiscards });
    const flatMode = opaqueMode();
    // Draw stream: once engaged, plain opaque whole batches move to it; the rest stay in this loop.
    const drawOrder = drawOrderOf(scene); // the frame's lists in an order that does not depend on the load (#14934); a list that still streams in is not final
    const loopBatches = f.drawStream.begin(device, pipeline, scene.hasStreamingFragments() ? allBatchedMeshes : drawOrder.batches(allBatchedMeshes), scene.getPickGeometryRevision(),
        `${f.partialBatchEpoch}|${xray.active}|${options.emphasizeOverrides === true}|${f.hasVisibilityFiltering}`, scene.getSpatialChunking()?.cellSize ?? 0, {
            visibility: (b) => (scene.isGpuTessellatedBatch(b) ? 'none' : f.hasVisibilityFiltering ? f.batchVisibility.classify(b, f.visibilityVersion, options.hiddenIds, options.isolatedIds) : 'all'),
            alpha: (b) => f.alphaForBatch(b, b.color[3]), colorOverrides: f.colorOverrides, colorOverrideGen: f.colorOverrideGen, emphasize: options.emphasizeOverrides === true, xrayActive: xray.active,
            forEachPiece: (visit) => scene.forEachFlatMeshData(visit), requestRender: f.requestRender,
        }, flatMode, !f.deferPost);
    const fullDetail = lodScreenPx > 0 || f.drawStream.engaged ? f.fullDetail.resolve(allBatchedMeshes, scene.getPickGeometryRevision(), f.selectedExpressIds, options.hoverOutline?.id ?? null, indexedBatchesHolding(scene)) : undefined;
    counters.batchesFullDetail = fullDetail?.size ?? 0;

    // Separate batches into opaque and transparent, filtering by visibility.
    // A partly hidden batch is drawn whole and the GPU discards its hidden
    // entities (#10264 S2): `filtered` maps each such draw to its visible
    // part, which decides its fade, ghosting and routing.
    const { opaqueBatches, transparentBatches, filtered, lodBatches, partiallyVisibleBatches, frustumCulled, contributionCulled, notResident } = classifyFrameBatches({
        loopBatches, frustum, rteCullCamera, cullCam, contribThresholdPx, lodScreenPx, fullDetail,
        hasVisibilityFiltering: f.hasVisibilityFiltering, batchVisibility: f.batchVisibility, visibilityVersion: f.visibilityVersion,
        hiddenIds: options.hiddenIds, isolatedIds: options.isolatedIds,
        alphaForBatch: f.alphaForBatch, colorOverrides: f.colorOverrides, xray, scene, gpuVisibility: f.gpuVisibility,
        device, pipeline, partialEpochChanged: f.partialEpochChanged,
        entityLayers: f.entityLayers, commitLayers: () => f.entityLayers.commit(sectionExclusions(device), f.requestRender),
    });
    counters.batchesFrustumCulled += frustumCulled;
    counters.batchesContributionCulled += contributionCulled;
    counters.batchesNotResident += notResident;
    const drawnPart = (batch: BatchedMesh): AlphaBatchLike => filtered.get(batch) ?? batch;

    const { tpl, tplFlags, overrideU32 } = f;
    const sectionFlipped = options.sectionPlane?.flipped === true;
    const tplClipBit = initBatchUniformTemplate({
        tpl, tplFlags, viewProj: f.viewProj, relativeToEyeFrame, sectionPlaneData: f.sectionPlaneData,
        sectionFlipped, clipBox: options.clipBox, extraClipPlanes: f.extraClipPlanes,
    });

    // Render a batch by patching its colour into the shared template.
    // Opaque draws shade colour overrides from the entity colour table (#6076).
    const choosePart = (p: LodPart): PartDraw => (cullCam ? partDraw(p, projectedAabbRadiusPx(p.bounds.min, p.bounds.max, cullCam), contribThresholdPx, lodScreenPx) : PartDraw.Lod0);
    const batchDrawCtx = {
        getPass: () => main.pass,
        tpl, tplFlags, overrideU32, relativeToEyeFrame,
        filtered, drawnPart, alphaForBatch: f.alphaForBatch, colorOverrides: f.colorOverrides, colorOverrideGen: f.colorOverrideGen, xray,
        emphasizeOverrides: options.emphasizeOverrides === true,
        lodBatches, fullDetail, choosePart, entityTables: sectionExclusions(device),
    };
    // The frame counters are a superset of BatchDrawCounters; draws add to them directly.
    const renderBatch = (batch: BatchedMesh, transparent: boolean, layer?: EntityLayer) => {
        encodeBatchedMeshDraw(batch, transparent, batchDrawCtx, counters, layer);
    };

    // Quantized batches (issue #1682 phase 6) draw through the quantized
    // variants; scene only quantizes once the probe verified they exist, so
    // the f32 fallback is type-safety (`flatMode`: see the draw stream above).
    const filteredMode = { ...flatMode, discardFree: false }; // the visibility test discards
    const batchPipeCtx = { flatMode, filteredMode, filtered, deferPost: f.deferPost, xray, drawnPart, requestRender: f.requestRender };
    const pipeFor = (batch: BatchedMesh, kind: 'opaque' | 'transparent', layer?: EntityLayer): GPURenderPipeline => resolveBatchPipeline(pipeline, batch, kind, batchPipeCtx, layer);

    // Render opaque batches with the opaque (double-sided) pipeline,
    // nearest first so early depth rejects the overdraw (opaque-draw-order.ts).
    // Material-layer slices are NOT backface-culled: since #1311 they are
    // open bands whose UNION is the wall's watertight skin, and IFC winding
    // is not reliably outward, so culling them punched holes (wall read hollow).
    sortOpaqueFrontToBack(opaqueBatches, camera.getPosition());
    for (const batch of opaqueBatches) {
        main.bind(pipeFor(batch, 'opaque'));
        renderBatch(batch, false);
    }
    if (f.drawStream.engaged) {
        tplFlags[0] = (tplFlags[0] | MESH_FLAG_RTE_DRAWABLE) & ~MESH_FLAG_ENTITY_VISIBILITY;
        overrideU32.fill(0);
        const ortho = camera.getProjectionMode() === 'orthographic';
        stream = f.drawStream.encode(tpl, relativeToEyeFrame, {
            pass: main.pass, mode: flatMode, allowBundles: !ortho, ortho: ortho && pipeline.visibility.getBinding() ? pipeline.visibility : undefined,
            visible: (min, max) => isRteAabbVisible(frustum, { min, max }, rteCullCamera),
            projectedPx: (min, max) => (cullCam ? projectedAabbRadiusPx(min, max, cullCam) : Infinity),
            contribPx: contribThresholdPx, lodPx: lodScreenPx, noProxies: f.shadowsThisFrame, eye: camera.getPosition(), interacting: f.interacting, fullDetail,
            projection: { ortho, orthoHalfHeight: camera.getOrthoSize(), fovYRadians: camera.getFOV(), viewportHeightPx: f.canvasHeight / f.pixelRatio },
        }, (b) => scene.recordBatchDrawn(b));
        counters.drawCalls += stream.draws; counters.batchesDrawn += stream.draws;
        // A bundle replay (and the stream's own binds) reset the pass state the code below assumes.
        main.rebind(); main.pass.setBindGroup(1, pipeline.getEnvironmentBindGroup()); bindSectionExclusions(main.pass, device, 2);
    }

    // GPU-instancing pass: repeated geometry as one template plus a per-occurrence
    // instance buffer (mat4 + entityId + rgba), drawn as drawIndexed(indexCount,
    // instanceCount). Inert until the worker feeds shards. The per-instance matrix
    // folds the IFC Z-up to WebGL Y-up swap, so the frame's viewProj, section and
    // flags come from `tpl`.
    const instancedOpaque = drawInstancedOpaqueSubpass({
        pass: main.pass, device, pipeline, bindPipeline: main.bind, tpl,
        getOpaqueMode: () => opaqueMode(scene.instancedMayDiscard()), deferPost: f.deferPost,
        instancedTemplates: drawOrder.templates(f.directTemplates), instancePool,
        frustum, rteCullCamera, cullCam, contribThresholdPx, relativeToEyeFrame,
    });
    const { visibleInstanced, visibleInstancedRuns } = instancedOpaque;
    counters.drawCalls += instancedOpaque.drawCalls;
    counters.instancedDrawn += instancedOpaque.instancedDrawn;
    counters.instancedFrustumCulled += instancedOpaque.frustumCulled;
    counters.instancedContributionCulled += instancedOpaque.contributionCulled;

    // #961: textured meshes draw right after the opaque batches and write depth
    // and object id, so overlays, sections and picking treat them as opaque.
    counters.drawCalls += drawTexturedSubpass(scene.getTexturedMeshes(), {
        pass: main.pass, device, pipeline, bindPipeline: main.bind, tpl, tplFlags, overrideU32,
        hasVisibilityFiltering: f.hasVisibilityFiltering, hasIsolatedFilter: f.hasIsolatedFilter,
        hiddenIds: options.hiddenIds, isolatedIds: options.isolatedIds,
        alphaForBatch: f.alphaForBatch, colorOverrides: f.colorOverrides, relativeToEyeFrame,
    });

    // The X-Ray and promotion subsets of a batch: cached sub-batches of its
    // pieces, or layers of a batch without pieces, each drawn with one call.
    const transparentInstanced = instancePool ? f.frameTemplates : visibleInstanced;
    drawPartialSubBatches({
        partiallyVisibleBatches, scene, device, pipeline, partialBatchEpoch: f.partialBatchEpoch,
        alphaForBatch: f.alphaForBatch, colorOverrides: f.colorOverrides, xrayFades: xray.fades,
        bindPipeline: main.bind, pipeFor, drawBatch: renderBatch, holdGlass: main.holdGlass, relativeToEyeFrame,
        transparentBatches, transparentMeshes,
        transparentInstances: scene.hasTransparentInstances() ? transparentInstanced : [],
    });

    // Transparent instanced sub-pass, after ALL opaque incl. the textured
    // sub-pass, so ghosted/x-rayed occurrences blend over a complete depth
    // buffer. Runs only when an override made some occurrence translucent.
    const instancedTransparentPipeline = pipeline.getInstancedTransparentPipeline();
    const instancedTransparent = (instancePool !== null || visibleInstanced.length > 0) && scene.hasTransparentInstances() && instancedTransparentPipeline !== null;
    main.holdGlass(transparentBatches.length + transparentMeshes.length > 0 || instancedTransparent,
        computeNativeTransparentSplitDepth(relativeToEyeFrame, transparentBatches, transparentMeshes, instancedTransparent ? transparentInstanced : []));
    if (instancedTransparent) {
        counters.drawCalls += drawInstancedTransparentSubpass({
            pass: main.pass, device, pipeline, instancedPipeline: instancedTransparentPipeline,
            bindPipeline: main.bind, tpl, instancePool, visibleInstanced, visibleInstancedRuns,
        });
    }

    // Transparent BATCHED meshes, after every opaque draw and the instanced
    // transparent sub-pass; the selection highlight follows below.
    for (const batch of transparentBatches) {
        main.bind(pipeFor(batch, 'transparent'));
        renderBatch(batch, true);
    }

    counters.drawCalls += drawTransparentIndividualMeshes(transparentMeshes, {
        pass: main.pass, device, pipeline, bindPipeline: main.bind, tpl, tplFlags,
        overrideU32, viewProj: f.viewProj, alphaForMesh: f.alphaForMesh,
        section: f.sectionPlaneData, sectionFlipped,
        clipBit: tplClipBit, clipBox: options.clipBox, extraPlanes: f.extraClipPlanes,
        relativeToEyeFrame,
    });

    // Selected meshes LAST, on top of transparent geometry too, so glass does
    // not overwrite the highlight colour.
    main.glass?.markGlassEnd();
    counters.drawCalls += drawSelectionHighlights(f.selectedMeshes, { pass: main.pass, device, pipeline, bindPipeline: main.bind, tpl, tplFlags, overrideU32,
        viewProj: f.viewProj, section: f.sectionPlaneData, sectionFlipped, clipBit: tplClipBit, clipBox: options.clipBox, extraPlanes: f.extraClipPlanes,
        relativeToEyeFrame, onBatchDrawn: (batch) => scene.recordBatchDrawn(batch) });
    overrideU32.fill(0);
    return { selectedMeshesForMask: f.selectedMeshes, stream };
}

/** Per-mesh bind groups, only when the scene holds no batches at all. */
function encodeIndividualMeshes(f: GeometryPassFrame): void {
    const { main, pipeline, counters } = f;
    const draw = (mesh: Mesh): void => {
        if (f.outsideEyeEnvelope.has(mesh)) return;
        main.pass.setBindGroup(0, mesh.bindGroup ?? pipeline.getBindGroup());
        main.pass.setVertexBuffer(0, mesh.vertexBuffer);
        main.pass.setIndexBuffer(mesh.indexBuffer, 'uint32');
        main.pass.drawIndexed(mesh.indexCount, 1, 0, 0, 0);
        counters.drawCalls++;
    };
    for (const mesh of f.opaqueMeshes) draw(mesh);
    // Transparent meshes with the transparent pipeline (alpha blending).
    main.holdGlass(f.transparentMeshes.length > 0, computeNativeTransparentSplitDepth(f.relativeToEyeFrame, f.transparentMeshes));
    if (f.transparentMeshes.length > 0) {
        main.pass.setPipeline(pipeline.getTransparentPipeline());
        for (const mesh of f.transparentMeshes) draw(mesh);
    }
}
