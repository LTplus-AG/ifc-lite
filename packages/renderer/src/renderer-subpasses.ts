/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Main colour-pass sub-passes extracted from `Renderer.renderFrame` (`renderer-layer-frame.ts`):
 *   - `drawInstancedOpaqueSubpass` (frustum + contribution cull, GPU pool + per-template runs)
 *   - `drawTexturedSubpass` (per-mesh visibility, X-Ray/override tint, RTE origin)
 *   - `drawInstancedTransparentSubpass` (translucent override instanced pass)
 *   - `drawTransparentIndividualMeshes` (fallback/individual transparent mesh draws)
 */

import { projectedInstancedRadiusPx, type CullCameraState } from './contribution-cull.js';
import { MESH_FLAG_ENTITY_VISIBILITY } from './entity-visibility-table.js';
import type { GpuInstancePool } from './gpu-instance-pool.js';
import { drawInstanceRuns, uploadInstancedRteDeltas, type InstanceRun } from './instanced-rte.js';
import { INSTANCED_RTE_DELTA_SLOT } from './instanced-vertex-layout.js';
import { packMeshMaterial } from './mesh-material.js';
import {
  MESH_FLAG_RTE_DRAWABLE,
  MESH_UNIFORM_OFFSET,
  packRteFragmentSpace,
  packSectionPlaneLanes,
} from './mesh-rte-uniforms.js';
import type { OpaqueDrawMode } from './opaque-draw-variants.js';
import type { RenderPipeline } from './pipeline.js';
import type { RelativeToEyeFrame } from './relative-to-eye.js';
import { isRteAabbVisible } from './rte-frustum.js';
import type { InstancedTemplateGPU } from './scene-instance-types.js';
import { bindSectionExclusions } from './section-exclusions.js';
import type { TexturedMesh } from './textured-drawable.js';
import type { TransparentDrawOrder } from './transparent-draw-order.js';
import type { ClipBox, ExtraClipPlane, Mesh } from './types.js';
import type { AlphaBatchLike } from './xray-alpha.js';

/** Inputs for the opaque GPU-instancing sub-pass (GPU pool and direct templates). */
export interface InstancedOpaqueSubpassFrame {
  pass: GPURenderPassEncoder;
  device: GPUDevice;
  pipeline: Pick<RenderPipeline, 'writeRawUniforms' | 'opaquePipeline' | 'getBindGroup' | 'getEnvironmentBindGroup'>;
  bindPipeline(pipeline: GPURenderPipeline): void;
  tpl: Float32Array;
  getOpaqueMode(): OpaqueDrawMode;
  deferPost: boolean;
  instancedTemplates: readonly InstancedTemplateGPU[];
  instancePool: Pick<GpuInstancePool, 'draw'> | null;
  frustum: Parameters<typeof isRteAabbVisible>[0];
  rteCullCamera: Parameters<typeof isRteAabbVisible>[2];
  cullCam: CullCameraState | null;
  contribThresholdPx: number;
  relativeToEyeFrame: RelativeToEyeFrame;
}

/** Visible direct templates/runs reused by the transparent instanced pass plus frame stats deltas. */
export interface InstancedOpaqueSubpassResult {
  visibleInstanced: readonly InstancedTemplateGPU[];
  visibleInstancedRuns: (readonly InstanceRun[])[];
  drawCalls: number;
  instancedDrawn: number;
  frustumCulled: number;
  contributionCulled: number;
}

/** Inputs for the dedicated opaque textured-mesh sub-pass (#961). */
export interface TexturedSubpassFrame {
  pass: GPURenderPassEncoder;
  device: GPUDevice;
  pipeline: Pick<RenderPipeline, 'getTexturedPipeline'>;
  bindPipeline(pipeline: GPURenderPipeline): void;
  tpl: Float32Array;
  tplFlags: Uint32Array;
  overrideU32: Uint32Array;
  hasVisibilityFiltering: boolean;
  hasIsolatedFilter: boolean;
  hiddenIds?: Set<number>;
  isolatedIds?: Set<number> | null;
  alphaForBatch(batch: AlphaBatchLike, fallback: number): number;
  colorOverrides: ReadonlyMap<number, readonly [number, number, number, number]> | null;
  relativeToEyeFrame: RelativeToEyeFrame;
}

/** Inputs for the translucent-override instanced sub-pass. */
export interface InstancedTransparentSubpassFrame {
  pass: GPURenderPassEncoder;
  device: GPUDevice;
  pipeline: Pick<RenderPipeline, 'writeRawUniforms' | 'getBindGroup' | 'getEnvironmentBindGroup'>;
  instancedPipeline: GPURenderPipeline;
  bindPipeline(pipeline: GPURenderPipeline): void;
  tpl: Float32Array;
  instancePool: Pick<GpuInstancePool, 'draw'> | null;
  visibleInstanced: readonly InstancedTemplateGPU[];
  visibleInstancedRuns: readonly (readonly InstanceRun[])[];
  drawOrder: Pick<TransparentDrawOrder, 'templateOrder'>;
}

/** Inputs for transparent per-mesh draws inside the main batched frame. */
export interface TransparentIndividualSubpassFrame {
  pass: GPURenderPassEncoder;
  device: GPUDevice;
  pipeline: Pick<RenderPipeline, 'getTransparentPipeline'>;
  bindPipeline(pipeline: GPURenderPipeline): void;
  tpl: Float32Array;
  tplFlags: Uint32Array;
  overrideU32: Uint32Array;
  viewProj: Float32Array | number[];
  alphaForMesh(expressId: number, fallback: number): number;
  section: Parameters<typeof packRteFragmentSpace>[1];
  sectionFlipped: boolean;
  clipBit: number;
  clipBox: ClipBox | null | undefined;
  extraPlanes: readonly ExtraClipPlane[];
  relativeToEyeFrame: RelativeToEyeFrame;
}

/** Cull and draw opaque GPU-instanced templates (indirect pool + direct template runs). */
export function drawInstancedOpaqueSubpass(
  f: InstancedOpaqueSubpassFrame,
): InstancedOpaqueSubpassResult {
  let frustumCulled = 0;
  let contributionCulled = 0;
  let drawCalls = 0;
  let instancedDrawn = 0;

  // Cull templates ONCE per frame; the transparent instanced
  // sub-pass below reuses this list. Frustum: the union of the
  // occurrences' world AABBs off-screen ⇒ every occurrence is.
  // Contribution: the LARGEST occurrence projected at the union
  // box's nearest view depth is an upper bound for any single
  // occurrence — bolts-scattered-everywhere templates cull as
  // soon as no bolt can exceed the pixel threshold, even though
  // the union box itself is model-sized. Templates with a
  // selected occurrence are exempt so the highlight can't vanish.
  // CATIA-class models put ~97% of draw calls in this pass, so
  // this is where interactive frame cost lives (issue #1682).
  let visibleInstanced: readonly InstancedTemplateGPU[] = f.instancedTemplates;
  if (f.instancedTemplates.length > 0) {
    const kept: InstancedTemplateGPU[] = [];
    for (const it of f.instancedTemplates) {
      if (it.bounds) {
        if (!isRteAabbVisible(f.frustum, it.bounds, f.rteCullCamera)) {
          frustumCulled++;
          continue;
        }
        if (
          f.contribThresholdPx > 0 &&
          f.cullCam &&
          it.selectedCount === 0 &&
          projectedInstancedRadiusPx(it.bounds.min, it.bounds.max, it.maxOccRadius, f.cullCam) <
            f.contribThresholdPx
        ) {
          contributionCulled++;
          continue;
        }
      }
      kept.push(it);
    }
    visibleInstanced = kept;
  }

  let visibleInstancedRuns: (readonly InstanceRun[])[] = [];
  if (f.instancePool) {
    // Same uniforms, pipeline and shaders as below; the pool binds each
    // draw group's compacted region and draws it indirect.
    f.pipeline.writeRawUniforms(f.tpl, MESH_FLAG_RTE_DRAWABLE | 0x4);
    f.bindPipeline(f.pipeline.opaquePipeline('instanced', f.getOpaqueMode(), !f.deferPost));
    f.pass.setBindGroup(0, f.pipeline.getBindGroup());
    f.pass.setBindGroup(1, f.pipeline.getEnvironmentBindGroup());
    bindSectionExclusions(f.pass, f.device, 2);
    const draws = f.instancePool.draw(f.pass);
    drawCalls += draws;
    instancedDrawn += draws;
  }

  if (visibleInstanced.length > 0) {
    visibleInstancedRuns = uploadInstancedRteDeltas(
      f.device,
      visibleInstanced,
      f.relativeToEyeFrame.getCameraWorld(),
    );
    // Opaque instanced pass. flags.x bit 2 marks "instanced pass" so the
    // shader routes per-instance opacity: opaque (or selected) occurrences
    // draw here; translucent ones (lens/x-ray/compare overrides) are
    // discarded and drawn in the transparent sub-pass below.
    f.pipeline.writeRawUniforms(f.tpl, MESH_FLAG_RTE_DRAWABLE | 0x4);
    f.bindPipeline(f.pipeline.opaquePipeline('instanced', f.getOpaqueMode(), !f.deferPost));
    f.pass.setBindGroup(0, f.pipeline.getBindGroup());
    f.pass.setBindGroup(1, f.pipeline.getEnvironmentBindGroup());
    bindSectionExclusions(f.pass, f.device, 2);
    for (const [i, it] of visibleInstanced.entries()) {
      f.pass.setVertexBuffer(0, it.vertexBuffer);
      f.pass.setVertexBuffer(1, it.instanceBuffer);
      f.pass.setVertexBuffer(INSTANCED_RTE_DELTA_SLOT, it.rteDeltas.buffer);
      f.pass.setIndexBuffer(it.indexBuffer, 'uint32');
      const runs = visibleInstancedRuns[i]!;
      drawCalls += drawInstanceRuns(f.pass, it.indexCount, runs);
      if (runs.length > 0) instancedDrawn++;
    }
  }

  return {
    visibleInstanced,
    visibleInstancedRuns,
    drawCalls,
    instancedDrawn,
    frustumCulled,
    contributionCulled,
  };
}

/** Draw per-mesh textured geometry; returns draw calls issued. */
export function drawTexturedSubpass(
  texturedMeshes: readonly TexturedMesh[],
  f: TexturedSubpassFrame,
): number {
  if (texturedMeshes.length === 0) return 0;

  const { tpl, tplFlags, overrideU32, pass, device } = f;
  let drawCalls = 0;
  f.bindPipeline(f.pipeline.getTexturedPipeline());

  for (const tm of texturedMeshes) {
    // Honour hide/isolate — textured meshes bypass the batch
    // visibility filtering above, so apply it per-mesh here or
    // hidden/isolated elements would stay visible and keep
    // writing depth + object IDs.
    if (f.hasVisibilityFiltering) {
      if (f.hiddenIds?.has(tm.expressId)) continue;
      if (f.hasIsolatedFilter && !f.isolatedIds!.has(tm.expressId)) continue;
    }
    // Per-entity transparency override (e.g. a Pset/lens alpha):
    // a fully-transparent override hides the mesh. NOTE: the
    // textured pipeline is opaque, so a *partial* alpha can't
    // blend — textured surfaces render opaque (acceptable for
    // the photo/pattern type-geometry these carry; a transparent
    // textured pipeline would be needed for true blending).
    const txAlpha = f.alphaForBatch(
      { expressIds: [tm.expressId], color: tm.color },
      tm.color[3],
    );
    if (txAlpha <= 0.01) continue;
    // Lens / Pset colour override tints the sampled texel — the
    // entity colour table is off for textured draws (#6076),
    // so applying the override here is what recolours them.
    const txOverride = f.colorOverrides?.get(tm.expressId);
    // `world = origin + position`: the vertex buffer stores
    // positions in this mesh's per-element local frame, so the
    // model translation carries the world magnitude (#1973).
    // Per mesh, which also overwrites the column renderBatch
    // left set to the last opaque batch's origin. This used to
    // be hoisted out of the loop and hard-zeroed — right only
    // for the orphan type-geometry path (origin == 0), and it
    // drew every textured occurrence collapsed toward the
    // world origin.
    tpl[28] = tm.origin[0];
    tpl[29] = tm.origin[1];
    tpl[30] = tm.origin[2];
    if (!f.relativeToEyeFrame.tryPackDrawableOrigin(tm.origin, tpl, MESH_UNIFORM_OFFSET.drawableDelta)) {
      continue;
    }
    tplFlags[0] = (tplFlags[0] | MESH_FLAG_RTE_DRAWABLE) & ~MESH_FLAG_ENTITY_VISIBILITY; // filtered on the CPU above
    tpl[32] = txOverride ? txOverride[0] : tm.color[0];
    tpl[33] = txOverride ? txOverride[1] : tm.color[1];
    tpl[34] = txOverride ? txOverride[2] : tm.color[2];
    tpl[35] = txAlpha;
    // Same authored-alpha + material contract as the flat/batched
    // paths (mesh-material.ts) — a call with neither argument
    // silently gave every textured metal or translucent mesh the
    // opaque dielectric default (#5623 review). The pipeline
    // itself is still opaque/depth-write only (no blend state,
    // see `txAlpha` above), so a translucent authored alpha still
    // never actually blends here — only the glass/roughness
    // CHOICE in the shader follows the same rule as everywhere
    // else, for the same reason `tm.material` does.
    packMeshMaterial(tpl, tm.color[3], tm.finish ?? tm.material);
    overrideU32[0] = tm.expressId;
    device.queue.writeBuffer(tm.uniformBuffer, 0, tpl);
    pass.setBindGroup(0, tm.bindGroup);
    pass.setVertexBuffer(0, tm.vertexBuffer);
    pass.setIndexBuffer(tm.indexBuffer, 'uint32');
    pass.drawIndexed(tm.indexCount);
    drawCalls++;
  }

  return drawCalls;
}

/** Draw translucent-override instanced occurrences after opaque passes; returns draw calls issued. */
export function drawInstancedTransparentSubpass(f: InstancedTransparentSubpassFrame): number {
  let drawCalls = 0;
  f.pipeline.writeRawUniforms(f.tpl, MESH_FLAG_RTE_DRAWABLE | 0x4 | 0x8);
  f.bindPipeline(f.instancedPipeline);
  f.pass.setBindGroup(0, f.pipeline.getBindGroup());
  f.pass.setBindGroup(1, f.pipeline.getEnvironmentBindGroup());
  bindSectionExclusions(f.pass, f.device, 2);
  if (f.instancePool) drawCalls += f.instancePool.draw(f.pass);
  for (const i of f.drawOrder.templateOrder(f.visibleInstanced)) { // not in arrival order (#14934)
    const it = f.visibleInstanced[i]!;
    f.pass.setVertexBuffer(0, it.vertexBuffer);
    f.pass.setVertexBuffer(1, it.instanceBuffer);
    f.pass.setVertexBuffer(INSTANCED_RTE_DELTA_SLOT, it.rteDeltas.buffer);
    f.pass.setIndexBuffer(it.indexBuffer, 'uint32');
    drawCalls += drawInstanceRuns(f.pass, it.indexCount, f.visibleInstancedRuns[i]!);
  }
  return drawCalls;
}

/** Draw transparent individual meshes inside the batched branch; returns draw calls issued. */
export function drawTransparentIndividualMeshes(
  transparentMeshes: readonly Mesh[],
  f: TransparentIndividualSubpassFrame,
): number {
  if (transparentMeshes.length === 0) return 0;

  const { tpl, tplFlags, overrideU32, pass, device } = f;
  let drawCalls = 0;
  f.bindPipeline(f.pipeline.getTransparentPipeline());

  for (const mesh of transparentMeshes) {
    if (!mesh.bindGroup || !mesh.uniformBuffer) {
      continue;
    }

    tpl.set(f.viewProj, 0);
    tpl.set(mesh.transform.m, 16);
    tpl[32] = mesh.color[0];
    tpl[33] = mesh.color[1];
    tpl[34] = mesh.color[2];
    tpl[35] = f.alphaForMesh(mesh.expressId, mesh.color[3]);
    packMeshMaterial(tpl, mesh.color[3], mesh.finish ?? mesh.material);
    packSectionPlaneLanes(f.section, tpl);
    tplFlags[0] = 0;
    tplFlags[1] =
      (f.section?.enabled ? 1 : 0) |
      (f.sectionFlipped ? 2 : 0) |
      f.clipBit;
    tplFlags[2] = 0;
    tplFlags[3] = 0;
    packRteFragmentSpace(f.relativeToEyeFrame, f.section, f.clipBox, tpl, f.extraPlanes);
    const transparentOrigin =
      mesh.rteOrigin ?? ([mesh.transform.m[12], mesh.transform.m[13], mesh.transform.m[14]] as [number, number, number]);
    if (!f.relativeToEyeFrame.tryPackDrawableOrigin(transparentOrigin, tpl, MESH_UNIFORM_OFFSET.drawableDelta)) {
      continue;
    }
    tplFlags[0] |= MESH_FLAG_RTE_DRAWABLE;

    overrideU32[0] = mesh.expressId;
    device.queue.writeBuffer(mesh.uniformBuffer, 0, tpl);

    pass.setBindGroup(0, mesh.bindGroup);
    pass.setVertexBuffer(0, mesh.vertexBuffer);
    pass.setIndexBuffer(mesh.indexBuffer, 'uint32');
    pass.drawIndexed(mesh.indexCount, 1, 0, 0, 0);
    drawCalls++;
  }

  return drawCalls;
}
