/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The selection highlight draw: after every other mesh of the main pass, so
 * transparent batches cannot paint over it (glass would otherwise read
 * unhighlighted). Three kinds of draw share it, each through the selection
 * pipeline (no depth write, `greater-equal`, coincident with its base):
 *
 * - copies built from CPU pieces (`selection-hydration.ts`);
 * - textured pieces' own buffers (`textured-selection.ts`);
 * - colour batches drawn whole, keeping only the highlighted entities
 *   (`batch-highlight.ts`, #10264 S3). These also carry their quantization
 *   and their lane anchor, as the colour pass draws them.
 */

import { highlightBatchOf, stageBatchHighlight } from './batch-highlight.js';
import { batchEntityIdAnchor } from './entity-color-table.js';
import { MESH_FLAG_HIGHLIGHTED_ENTITIES } from './entity-highlight-table.js';
import { packMeshMaterial } from './mesh-material.js';
import { MESH_FLAG_RTE_DRAWABLE, MESH_UNIFORM_OFFSET, packRteFragmentSpace, packSectionPlaneLanes } from './mesh-rte-uniforms.js';
import { ensureMeshUniform } from './mesh-uniform-resources.js';
import type { RenderPipeline } from './pipeline.js';
import type { RelativeToEyeFrame } from './relative-to-eye.js';
import { drawWithModes } from './lod-parts.js';
import { isBorrowedSelection, stageBorrowedSelection } from './textured-selection.js';
import type { BatchedMesh, ClipBox, ExtraClipPlane, Mesh } from './types.js';

export interface HighlightDrawFrame {
  pass: GPURenderPassEncoder;
  device: GPUDevice;
  pipeline: Pick<RenderPipeline, 'getUniformBufferSize' | 'getBindGroupLayout' | 'getSelectionPipeline' | 'getTexturedSelectionPipeline' | 'getBatchSelectionPipeline'>;
  bindPipeline(pipeline: GPURenderPipeline): void;
  /** The frame's shared uniform template, its flags lanes and its override lanes. */
  tpl: Float32Array;
  tplFlags: Uint32Array;
  overrideU32: Uint32Array;
  viewProj: Float32Array | number[];
  section: Parameters<typeof packRteFragmentSpace>[1];
  sectionFlipped: boolean;
  clipBit: number;
  clipBox: ClipBox | null | undefined;
  extraPlanes: readonly ExtraClipPlane[];
  relativeToEyeFrame: RelativeToEyeFrame;
  /** Keeps a borrowed batch resident through this frame's submit. */
  onBatchDrawn(batch: BatchedMesh): void;
}

/** Draw the highlight meshes; returns the draw calls issued. */
export function drawSelectionHighlights(meshes: readonly Mesh[], f: HighlightDrawFrame): number {
  const { tpl, tplFlags, pass } = f;
  let draws = 0;
  for (const mesh of meshes) ensureMeshUniform(f.device, f.pipeline, mesh);
  for (const mesh of meshes) {
    if (!mesh.bindGroup || !mesh.uniformBuffer) continue;
    const batch = highlightBatchOf(mesh);
    const pipeline = batch ? f.pipeline.getBatchSelectionPipeline(batch.quantized !== undefined)
      : isBorrowedSelection(mesh) ? f.pipeline.getTexturedSelectionPipeline() : f.pipeline.getSelectionPipeline();
    if (!pipeline) continue; // a batch record is only made while its pipeline exists

    tpl.set(f.viewProj, 0);
    tpl.set(mesh.transform.m, 16);
    // A batch's origin moves in place with model placement: read it live, never from the record.
    const batchOrigin: [number, number, number] | undefined = batch ? (batch.origin ? [batch.origin[0], batch.origin[1], batch.origin[2]] : [0, 0, 0]) : undefined;
    if (batchOrigin) tpl.set(batchOrigin, MESH_UNIFORM_OFFSET.model + 12); // the model matrix's translation column
    tpl[32] = mesh.color[0]; tpl[33] = mesh.color[1];
    tpl[34] = mesh.color[2]; tpl[35] = mesh.color[3];
    packMeshMaterial(tpl, mesh.color[3], mesh.finish ?? mesh.material);
    packSectionPlaneLanes(f.section, tpl);
    tplFlags[0] = 1; // isSelected
    tplFlags[1] = (f.section?.enabled ? 1 : 0) | (f.sectionFlipped ? 2 : 0) | f.clipBit;
    tplFlags[2] = 0;
    tplFlags[3] = 0;
    packRteFragmentSpace(f.relativeToEyeFrame, f.section, f.clipBox, tpl, f.extraPlanes);
    const origin = batchOrigin ?? mesh.rteOrigin ?? [mesh.transform.m[12], mesh.transform.m[13], mesh.transform.m[14]] as [number, number, number];
    if (!f.relativeToEyeFrame.tryPackDrawableOrigin(origin, tpl, MESH_UNIFORM_OFFSET.drawableDelta)) continue;
    tplFlags[0] |= MESH_FLAG_RTE_DRAWABLE | (batch ? MESH_FLAG_HIGHLIGHTED_ENTITIES : 0);
    const q = batch?.quantized;
    const quant = MESH_UNIFORM_OFFSET.quantParams;
    tpl[quant] = q ? q.min[0] : 0; tpl[quant + 1] = q ? q.min[1] : 0; tpl[quant + 2] = q ? q.min[2] : 0; tpl[quant + 3] = q ? q.step : 0;

    // A copy names its entity; a batch names its lane anchor, from which the shader rebuilds full ids.
    f.overrideU32[0] = batch ? batchEntityIdAnchor(batch) ?? 0xFFFFFFFF : mesh.expressId;
    if (!stageBatchHighlight(mesh, tpl) && !stageBorrowedSelection(mesh, tpl)) f.device.queue.writeBuffer(mesh.uniformBuffer, 0, tpl);
    if (batch) f.onBatchDrawn(batch);

    f.bindPipeline(pipeline);
    pass.setBindGroup(0, mesh.bindGroup);
    // A compact page grows in place while a model streams: draw its current buffers and count, not the record's.
    const page = batch?.indexFormat ? batch : undefined;
    pass.setVertexBuffer(0, page?.vertexBuffer ?? mesh.vertexBuffer);
    pass.setIndexBuffer(page?.indexBuffer ?? mesh.indexBuffer, page?.indexFormat ?? 'uint32');
    if (page?.normalModes) drawWithModes(pass, page.indexCount);
    else pass.drawIndexed(page?.indexCount ?? mesh.indexCount, 1, 0, 0, 0);
    draws++;
  }
  return draws;
}
