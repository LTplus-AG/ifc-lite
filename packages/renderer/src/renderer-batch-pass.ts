/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Batched mesh classification, uniform template setup, pipeline selection,
 * and draw issuance extracted from `Renderer.renderFrame` (`renderer-layer-frame.ts`).
 */

import { canFilterOnGpu, batchEntities, type BatchVisibilityCache } from './batch-visibility.js';
import type { Camera } from './camera.js';
import { packClipBox } from './clip-box.js';
import { projectedAabbRadiusPx, type CullCameraState } from './contribution-cull.js';
import { batchEntityIdAnchor, batchHasColorOverride, packOverrideParams } from './entity-color-table.js';
import { MESH_FLAG_ENTITY_VISIBILITY } from './entity-visibility-table.js';
import { computeNativeTransparentSplitDepth, type NativeTransparentDepthSource } from './external-tile-layer.js';
import { fullDetailParts, type FullDetailBatches } from './full-detail-batches.js';
import { drawBatchIndices, type LodPart, type PartDraw } from './lod-parts.js';
import { packMeshMaterial } from './mesh-material.js';
import {
  MESH_FLAG_RTE_DRAWABLE,
  MESH_UNIFORM_OFFSET,
  packRteCameraOrigin,
  packRteFragmentSpace,
  packSectionPlaneLanes,
} from './mesh-rte-uniforms.js';
import { stageMeshUniforms } from './mesh-uniform-arena.js';
import type { OpaqueDrawMode } from './opaque-draw-variants.js';
import { shouldRouteBatchTransparent, type RGBAOverrideMap } from './overlay-routing.js';
import { PartialBatchRequests, type PartialBatchRequest } from './partial-batch-requests.js';
import type { RenderPipeline } from './pipeline.js';
import type { RelativeToEyeFrame } from './relative-to-eye.js';
import { batchForWholeDraw, pushSplit } from './residency.js';
import { isRteAabbVisible } from './rte-frustum.js';
import type { Scene } from './scene.js';
import { transparentDrawOrderOf } from './transparent-draw-order.js';
import type { BatchedMesh, ClipBox, ExtraClipPlane } from './types.js';
import type { AlphaBatchLike, XRayAlpha } from './xray-alpha.js';

const DEFAULT_BATCH_ORIGIN: readonly [number, number, number] = [0, 0, 0];

/** Mutable per-frame batch draw counters accumulated in-place across draw loops. */
export interface BatchDrawCounters {
  drawCalls: number;
  batchesDrawn: number;
  batchesAtLod1: number;
  batchesContributionCulled: number;
}

/** Inputs for classifying non-streamed colour batches before opaque/transparent passes. */
export interface ClassifyFrameBatchesInput {
  loopBatches: Iterable<BatchedMesh>;
  frustum: Parameters<typeof isRteAabbVisible>[0];
  rteCullCamera: Parameters<typeof isRteAabbVisible>[2];
  cullCam: CullCameraState | null;
  contribThresholdPx: number;
  lodScreenPx: number;
  fullDetail: FullDetailBatches | undefined;
  hasVisibilityFiltering: boolean;
  batchVisibility: BatchVisibilityCache;
  visibilityVersion: number;
  hiddenIds?: Set<number>;
  isolatedIds?: Set<number> | null;
  alphaForBatch(batch: AlphaBatchLike, fallback: number): number;
  colorOverrides: RGBAOverrideMap | null;
  xray: XRayAlpha;
  scene: Scene;
  gpuVisibility: boolean;
  device: GPUDevice;
  pipeline: RenderPipeline;
  partialEpochChanged: boolean;
}

/** Classified batch buckets and per-frame cull/residency deltas. */
export interface ClassifyFrameBatchesResult {
  opaqueBatches: BatchedMesh[];
  transparentBatches: BatchedMesh[];
  filtered: Map<BatchedMesh, AlphaBatchLike>;
  lodBatches: Set<number>;
  partiallyVisibleBatches: PartialBatchRequest[];
  frustumCulled: number;
  contributionCulled: number;
  notResident: number;
}

/** Inputs for initializing the frame's shared batch uniform scratch buffer. */
export interface InitBatchUniformTemplateInput {
  tpl: Float32Array;
  tplFlags: Uint32Array;
  viewProj: Float32Array | number[];
  relativeToEyeFrame: RelativeToEyeFrame;
  sectionPlaneData: Parameters<typeof packRteFragmentSpace>[1];
  sectionFlipped: boolean;
  clipBox: ClipBox | null | undefined;
  extraClipPlanes: readonly ExtraClipPlane[];
}

/** Context for resolving a batch's opaque or transparent render pipeline. */
export interface ResolveBatchPipelineContext {
  flatMode: OpaqueDrawMode;
  filteredMode: OpaqueDrawMode;
  filtered: ReadonlyMap<BatchedMesh, AlphaBatchLike>;
  deferPost: boolean;
  xray: XRayAlpha;
  drawnPart(batch: BatchedMesh): AlphaBatchLike;
  requestRender(): void;
}

/** Context for staging per-batch uniforms and issuing a batched indexed draw. */
export interface EncodeBatchedMeshDrawContext {
  getPass(): GPURenderPassEncoder;
  tpl: Float32Array;
  tplFlags: Uint32Array;
  overrideU32: Uint32Array;
  relativeToEyeFrame: RelativeToEyeFrame;
  filtered: ReadonlyMap<BatchedMesh, AlphaBatchLike>;
  drawnPart(batch: BatchedMesh): AlphaBatchLike;
  alphaForBatch(batch: AlphaBatchLike, fallback: number): number;
  colorOverrides: RGBAOverrideMap | null;
  colorOverrideGen: number;
  xray: XRayAlpha;
  emphasizeOverrides: boolean;
  lodBatches: ReadonlySet<number>;
  fullDetail: FullDetailBatches | undefined;
  choosePart(part: LodPart): PartDraw;
}

/** Context for building and drawing X-Ray / colour-override partial sub-batches. */
export interface DrawPartialSubBatchesContext {
  partiallyVisibleBatches: readonly PartialBatchRequest[];
  scene: Scene;
  device: GPUDevice;
  pipeline: RenderPipeline;
  partialBatchEpoch: number;
  alphaForBatch(batch: AlphaBatchLike, fallback: number): number;
  colorOverrides: RGBAOverrideMap | null;
  xrayFades: ((expressId: number) => boolean) | undefined;
  bindPipeline(pipeline: GPURenderPipeline): void;
  pipeFor(batch: BatchedMesh, kind: 'opaque' | 'transparent'): GPURenderPipeline;
  drawBatch(batch: BatchedMesh, transparent: boolean): void;
  holdGlass(transparent: boolean, splitDepth?: number): void;
  relativeToEyeFrame: RelativeToEyeFrame;
  transparentBatches: readonly NativeTransparentDepthSource[];
  transparentMeshes: readonly NativeTransparentDepthSource[];
  transparentInstances: readonly NativeTransparentDepthSource[];
}

/** Capture camera eye/direction and viewport projection height for screen-space culling & LOD1. */
export function buildCullCameraState(camera: Camera, canvasHeight: number, pixelRatio: number): CullCameraState {
  const eye = camera.getPosition();
  const tgt = camera.getTarget();
  const dx = tgt.x - eye.x, dy = tgt.y - eye.y, dz = tgt.z - eye.z;
  const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
  return {
    eye,
    // Degenerate (eye == target) stays zero-length so the projection helper fails open.
    viewDir: len > 0 ? { x: dx / len, y: dy / len, z: dz / len } : { x: 0, y: 0, z: 0 },
    mode: camera.getProjectionMode(),
    fovYRadians: camera.getFOV(),
    orthoHalfHeight: camera.getOrthoSize(),
    viewportHeightPx: canvasHeight / pixelRatio,
  };
}

/** Classify non-streamed colour batches into opaque, transparent, and partial sub-batch draws. */
export function classifyFrameBatches(input: ClassifyFrameBatchesInput): ClassifyFrameBatchesResult {
  const opaqueBatches: BatchedMesh[] = [];
  const transparentBatches: BatchedMesh[] = [];
  const filtered = new Map<BatchedMesh, AlphaBatchLike>();
  const lodBatches = new Set<number>();
  let frustumCulled = 0;
  let contributionCulled = 0;
  let notResident = 0;

  const partialRequests = new PartialBatchRequests(
    input.colorOverrides,
    input.xray,
    (b) => input.scene.canPartitionBatch(b),
    input.xray.fades,
  );
  const route = (b: BatchedMesh, part: AlphaBatchLike | null): void => {
    if (part) filtered.set(b, part);
    const drawn = part ?? b;
    (shouldRouteBatchTransparent(input.alphaForBatch(drawn, b.color[3]), batchEntities(drawn), input.colorOverrides, input.xray.fades)
      ? transparentBatches
      : opaqueBatches).push(b);
  };

  for (const batch of input.loopBatches) {
    if (batch.bounds) {
      if (!isRteAabbVisible(input.frustum, batch.bounds, input.rteCullCamera)) { frustumCulled++; continue; }
      if (input.cullCam && !batch.lodParts) { // batches with parts decide per part during draw (lod-parts.ts)
        const px = projectedAabbRadiusPx(batch.bounds.min, batch.bounds.max, input.cullCam);
        if (input.contribThresholdPx > 0 && px < input.contribThresholdPx) { contributionCulled++; continue; }
        if (input.lodScreenPx > 0 && px < input.lodScreenPx && batch.lod1IndexBuffer && !input.fullDetail?.has(batch)) {
          lodBatches.add(batch.id);
        }
      }
    }

    const vis = input.hasVisibilityFiltering
      ? input.batchVisibility.classify(batch, input.visibilityVersion, input.hiddenIds, input.isolatedIds)
      : 'all';
    if (vis === 'none') continue;
    const part = vis === 'all' ? null : vis;
    const alpha = input.alphaForBatch(part ?? batch, batch.color[3]);
    const nativelyTransparent = alpha < 0.99;

    // Split before residency check: subsets never read the parent batch's own GPU buffers (#9136).
    const split = pushSplit(partialRequests, input.scene, batch, nativelyTransparent, part?.visibleIds ?? null);
    if (split !== 'whole') { if (split === 'pieces') notResident++; continue; }
    if (part && !canFilterOnGpu(batch, input.gpuVisibility)) { notResident++; continue; }

    const whole = batchForWholeDraw(input.scene, batch, input.device, input.pipeline);
    if (!whole) {
      notResident++;
      for (const sub of input.scene.subsetStandIns(batch)) route(sub, part);
      continue;
    }
    route(whole, part);
  }

  // Only retire on epoch changes (#4129): steady-state frames keep the exact same split shape.
  if (input.partialEpochChanged) input.scene.retireUnusedAlphaSlots(partialRequests.requestedKeys());

  return {
    opaqueBatches, transparentBatches: transparentDrawOrderOf(input.scene).sortBatches(transparentBatches, 'batches'), filtered, lodBatches,
    partiallyVisibleBatches: partialRequests.items,
    frustumCulled, contributionCulled, notResident,
  };
}

/** Populate the shared mesh uniform scratch template for batched, instanced, and textured draws; returns clip-box enable bit. */
export function initBatchUniformTemplate(input: InitBatchUniformTemplateInput): number {
  const { tpl, tplFlags, viewProj, relativeToEyeFrame, sectionPlaneData, sectionFlipped, clipBox, extraClipPlanes } = input;
  tpl.set(viewProj, 0);
  relativeToEyeFrame.packUniforms(tpl, MESH_UNIFORM_OFFSET.rteViewProj);
  packRteCameraOrigin(relativeToEyeFrame, tpl);
  // Identity model matrix (positions already in world space)
  tpl[16] = 1; tpl[17] = 0; tpl[18] = 0; tpl[19] = 0;
  tpl[20] = 0; tpl[21] = 1; tpl[22] = 0; tpl[23] = 0;
  tpl[24] = 0; tpl[25] = 0; tpl[26] = 1; tpl[27] = 0;
  tpl[28] = 0; tpl[29] = 0; tpl[30] = 0; tpl[31] = 1;
  packMeshMaterial(tpl);
  packSectionPlaneLanes(sectionPlaneData, tpl);
  const tplClipBit = packClipBox(clipBox, tpl, 48);
  // flags: x = selected/RTE/visibility bits; y = sectionEnabled(1) | flipped(2) | clipBoxEnabled(4); z,w = zeroed legacy lanes (#5746).
  tplFlags[0] = 0;
  tplFlags[1] = (sectionPlaneData?.enabled ? 1 : 0) | (sectionFlipped ? 2 : 0) | tplClipBit;
  tplFlags[2] = 0;
  tplFlags[3] = 0;
  packRteFragmentSpace(relativeToEyeFrame, sectionPlaneData, clipBox, tpl, extraClipPlanes);
  return tplClipBit;
}

/** Resolve the GPU render pipeline for a batched mesh (flat vs quantized, visibility discard, ghost). */
export function resolveBatchPipeline(
  pipeline: RenderPipeline,
  batch: BatchedMesh,
  kind: 'opaque' | 'transparent',
  ctx: ResolveBatchPipelineContext,
): GPURenderPipeline {
  if (kind === 'opaque') {
    return pipeline.opaquePipeline(
      batch.quantized ? 'quantized' : 'flat',
      ctx.filtered.has(batch) ? ctx.filteredMode : ctx.flatMode,
      !ctx.deferPost,
    );
  }
  const ghost = ctx.xray.isGhostBatch(ctx.drawnPart(batch))
    ? pipeline.getGhostPipeline(!!batch.quantized, ctx.requestRender)
    : null;
  return ghost ?? (batch.quantized ? pipeline.getQuantizedPipelineVariant('transparent') : null) ?? pipeline.getTransparentPipeline();
}

/** Stage per-batch colour, RTE origin, quantization, and override params, then draw indexed parts into `ctx.getPass()`. */
export function encodeBatchedMeshDraw(
  batch: BatchedMesh,
  transparent: boolean,
  ctx: EncodeBatchedMeshDrawContext,
  stats: BatchDrawCounters,
): void {
  if (!batch.bindGroup || !batch.uniformSlot) return;

  const { tpl, tplFlags, overrideU32, relativeToEyeFrame, filtered, drawnPart, lodBatches, fullDetail, choosePart } = ctx;
  const part = drawnPart(batch);
  tpl[32] = batch.color[0];
  tpl[33] = batch.color[1];
  tpl[34] = batch.color[2];
  tpl[35] = ctx.alphaForBatch(part, batch.color[3]);
  packMeshMaterial(tpl, batch.color[3], batch.finish); // material tracks AUTHORED alpha, not X-Ray fade (#5386)

  const o = batch.origin;
  tpl[28] = o ? o[0] : 0;
  tpl[29] = o ? o[1] : 0;
  tpl[30] = o ? o[2] : 0;
  if (!relativeToEyeFrame.tryPackDrawableOrigin(o ?? DEFAULT_BATCH_ORIGIN, tpl, MESH_UNIFORM_OFFSET.drawableDelta)) return;
  tplFlags[0] = (tplFlags[0] | MESH_FLAG_RTE_DRAWABLE) & ~MESH_FLAG_ENTITY_VISIBILITY | (filtered.has(batch) ? MESH_FLAG_ENTITY_VISIBILITY : 0);

  const qz = batch.quantized;
  tpl[56] = qz ? qz.min[0] : 0;
  tpl[57] = qz ? qz.min[1] : 0;
  tpl[58] = qz ? qz.min[2] : 0;
  tpl[59] = qz ? qz.step : 0;

  // Transparent draws holding user-faded ids keep their fade alongside override paint (#13179).
  const painted = batchHasColorOverride(batch, ctx.colorOverrides, ctx.colorOverrideGen)
    && (!transparent || ctx.xray.holdsFade(part));
  packOverrideParams(overrideU32, batchEntityIdAnchor(batch), painted, ctx.emphasizeOverrides, transparent);
  overrideU32[0] = batchEntityIdAnchor(batch) ?? 0xFFFFFFFF;
  stageMeshUniforms(batch.uniformSlot, tpl);
  overrideU32.fill(0);

  const useLod1 = batch.lod1IndexBuffer && batch.lod1IndexCount && lodBatches.has(batch.id);
  const pass = ctx.getPass();
  pass.setBindGroup(0, batch.bindGroup);
  pass.setVertexBuffer(0, batch.vertexBuffer);
  const drawn = drawBatchIndices(pass, batch, !!useLod1, fullDetail?.has(batch) ? fullDetailParts(choosePart) : choosePart);
  if (drawn & 1) stats.batchesAtLod1++;
  stats.drawCalls += drawn >> 1;
  if (drawn > 0) stats.batchesDrawn++; else if (batch.lodParts) stats.batchesContributionCulled++;
}

/** Resolve cached partial sub-batches and draw opaque subsets before holding glass and drawing transparent subsets. */
export function drawPartialSubBatches(ctx: DrawPartialSubBatchesContext): void {
  if (ctx.partiallyVisibleBatches.length === 0) return;

  // Transparent subsets wait until after all opaque subsets so X-Rayed opaque groups keep full depth.
  const transparentSubBatches: BatchedMesh[] = [];
  for (const { sourceBatch, sourceBatchKey, colorKey, visibleIds, color } of ctx.partiallyVisibleBatches) {
    const subBatch = ctx.scene.getOrCreatePartialBatch(
      sourceBatchKey, colorKey, visibleIds, ctx.device, ctx.pipeline, ctx.partialBatchEpoch,
    );
    if (!subBatch) continue;

    ctx.scene.recordBatchSubsetDrawn(sourceBatch, true, sourceBatchKey);
    const isTransparent = shouldRouteBatchTransparent(
      ctx.alphaForBatch(subBatch, color[3]), batchEntities(subBatch), ctx.colorOverrides, ctx.xrayFades,
    );
    if (isTransparent) { transparentSubBatches.push(subBatch); continue; }
    ctx.bindPipeline(ctx.pipeFor(subBatch, 'opaque'));
    ctx.drawBatch(subBatch, false);
  }
  if (transparentSubBatches.length > 0) {
    ctx.holdGlass(
      true,
      computeNativeTransparentSplitDepth(
        ctx.relativeToEyeFrame, transparentSubBatches, ctx.transparentBatches, ctx.transparentMeshes, ctx.transparentInstances,
      ),
    );
  }
  for (const subBatch of transparentDrawOrderOf(ctx.scene).sortBatches(transparentSubBatches, 'subsets')) {
    ctx.bindPipeline(ctx.pipeFor(subBatch, 'transparent'));
    ctx.drawBatch(subBatch, true);
  }
}
