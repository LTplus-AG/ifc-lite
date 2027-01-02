/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { bindSectionExclusions, sectionExclusions, withSectionExclusions } from './section-exclusions.js';
/**
 * Sun shadow-map depth pre-pass (issue #2670, Phase 2a).
 *
 * Owns depth and four pipelines (flat, quantized, instanced, textured).
 * One timed depth-only pass rasterises occluders from the sun's viewpoint;
 * the main colour pass samples that map to decide lit vs. shadowed.
 *
 * Per-draw `model`/`quantParams` are supplied through ONE dynamic-offset
 * uniform buffer (a grow-only ring) rather than a buffer per batch, so a
 * CATIA-class model with thousands of batches costs one allocation, not
 * thousands. `lightViewProj` is shared (written once per frame).
 *
 * The pass is single-sample and double-sided (cullMode 'none'): IFC winding is
 * not reliably outward — the colour pipelines already draw double-sided for
 * the same reason — so front/back-face culling would drop occluders and punch
 * holes in the shadow.
 */

import { renderPassTimestampWrites } from './renderer-frame-timing.js';
import type { Mat4 } from './types.js';
import { shadowShaderSource } from './shaders/shadow.wgsl.js';
import { packRteOrigin } from './relative-to-eye.js';
import { drawInstanceRuns, uploadInstancedRteDeltas, type InstanceRun, type InstancedRteTemplate } from './instanced-rte.js';
import { INSTANCED_RTE_DELTA_SLOT } from './instanced-vertex-layout.js';
import {
  SHADOW_CLIP_BYTES,
  SHADOW_PER_DRAW_BYTES,
  createShadowBindGroupLayout,
  createShadowDepthTexture,
  createShadowDrawBindGroup,
  createShadowDrawBuffer,
  createShadowPipelineSet,
  packShadowDrawUniforms,
  writeShadowClipUniform,
} from './shadow-pass-resources.js';
import type {
  ShadowClip,
  ShadowDrawKind,
  ShadowOccluderDraw,
  ShadowRteFrame,
} from './shadow-types.js';

export { resolveShadowMapResolution } from './shadow-types.js';
export type { ShadowClip, ShadowDrawKind, ShadowOccluderDraw, ShadowRteFrame } from './shadow-types.js';

export class ShadowPass {
  private device: GPUDevice;
  private resolution: number;

  private depthTexture: GPUTexture;
  private depthTextureView: GPUTextureView;

  private bindGroupLayout: GPUBindGroupLayout;
  private pipelines: Record<ShadowDrawKind, GPURenderPipeline>;
  /** Twins of {@link pipelines} plus the discarding fragment stage, built on the
   *  first clipped or partly hidden frame only, so plain sessions never pay for them. */
  private clipPipelines: Record<ShadowDrawKind, GPURenderPipeline> | null = null;
  private shaderModule: GPUShaderModule;
  private pipelineLayout: GPUPipelineLayout;

  private lightBuffer: GPUBuffer;
  /** Light matrix plus retained RTE-frame fields for the stable uniform ABI. */
  private lightScratch: Float32Array<ArrayBuffer> = new Float32Array(24);

  /** Clip uniform (floats 0..11) with the flag word aliased as u32 (word 12). */
  private clipBuffer: GPUBuffer;
  private clipScratch: Float32Array<ArrayBuffer> = new Float32Array(SHADOW_CLIP_BYTES / 4);
  private clipFlags: Uint32Array<ArrayBuffer> = new Uint32Array(this.clipScratch.buffer);

  /** Grow-only ring for per-draw uniforms, bound with a dynamic offset. */
  private drawBuffer: GPUBuffer;
  private drawBufferSlots: number;
  private drawStride: number;
  private drawBindGroup: GPUBindGroup;
  private drawScratch: Float32Array<ArrayBuffer>;

  private destroyed = false;

  constructor(device: GPUDevice, resolution: number) {
    this.device = device;
    sectionExclusions(device).retain();
    this.resolution = Math.max(256, Math.floor(resolution));

    const align = device.limits.minUniformBufferOffsetAlignment || 256;
    this.drawStride = Math.ceil(SHADOW_PER_DRAW_BYTES / align) * align;

    this.depthTexture = createShadowDepthTexture(device, this.resolution);
    this.depthTextureView = this.depthTexture.createView();

    this.lightBuffer = device.createBuffer({
      label: 'shadow-light-uniform',
      size: 96,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    this.clipBuffer = device.createBuffer({
      label: 'shadow-clip-uniform',
      size: SHADOW_CLIP_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    this.bindGroupLayout = createShadowBindGroupLayout(device);

    this.drawBufferSlots = 256;
    this.drawBuffer = createShadowDrawBuffer(device, this.drawBufferSlots, this.drawStride);
    this.drawScratch = new Float32Array((this.drawStride / 4) * this.drawBufferSlots);
    this.drawBindGroup = createShadowDrawBindGroup(
      device,
      this.bindGroupLayout,
      this.lightBuffer,
      this.drawBuffer,
      this.clipBuffer,
    );

    this.shaderModule = device.createShaderModule({
      label: 'shadow-shader',
      code: shadowShaderSource,
    });
    this.pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: withSectionExclusions(this.device, [this.bindGroupLayout]) });
    this.pipelines = createShadowPipelineSet(device, this.shaderModule, this.pipelineLayout, false);
  }

  getDepthTextureView(): GPUTextureView {
    return this.depthTextureView;
  }

  getResolution(): number {
    return this.resolution;
  }

  /** Resize the shadow map (Quality-panel control, Phase 2b). No-op if same. */
  setResolution(resolution: number): void {
    const res = Math.max(256, Math.floor(resolution));
    if (res === this.resolution || this.destroyed) return;
    this.resolution = res;
    this.depthTexture.destroy();
    this.depthTexture = createShadowDepthTexture(this.device, res);
    this.depthTextureView = this.depthTexture.createView();
  }

  /**
   * Record the depth pre-pass: rasterise every occluder from the sun. Writes
   * all uniforms (queue ops, before the pass begins), then draws.
   *
   * `clip` mirrors the colour pass's section plane / clip box; when it cuts
   * anything the draws go through the clipping pipelines so removed geometry
   * casts nothing.
   */
  render(
    encoder: GPUCommandEncoder,
    lightViewProj: Mat4,
    draws: readonly ShadowOccluderDraw[],
    clip?: ShadowClip | null,
    rte?: ShadowRteFrame | null,
  ): void {
    if (this.destroyed) return;
    sectionExclusions(this.device).update(clip?.sectionExcludedIds);

    this.lightScratch.set(lightViewProj.m, 0);
    packRteOrigin(rte?.cameraWorld ?? [0, 0, 0], this.lightScratch, 16);
    this.device.queue.writeBuffer(this.lightBuffer, 0, this.lightScratch);
    // The fragment set runs for a cut, and for a partly hidden batch's visibility test (#10264 S2).
    const clipping = writeShadowClipUniform(this.device, this.clipBuffer, this.clipScratch, this.clipFlags, clip, rte);
    if ((clipping || draws.some((d) => d.visibilityFiltered)) && !this.clipPipelines) {
      this.clipPipelines = createShadowPipelineSet(this.device, this.shaderModule, this.pipelineLayout, true);
    }

    // Occluders outside the camera-relative envelope cannot be rasterised in
    // this RTE frame (#6128): a flat draw is skipped whole (`drawable`), an
    // instanced draw is limited to its in-envelope runs.
    // An instanced draw without its anchors or delta stream has no valid
    // camera-relative lanes to read, so it is skipped rather than drawn stale.
    // The camera must be the colour pass's: the streams are shared by every
    // pass in this submission (see `instanced-rte.ts`).
    const drawable = new Array<boolean>(draws.length).fill(true);
    const instanceRuns = new Array<readonly InstanceRun[]>(draws.length);
    const instancedIndices: number[] = [];
    const instancedTemplates: InstancedRteTemplate[] = [];
    for (let i = 0; i < draws.length; i++) {
      const draw = draws[i];
      if (draw.kind !== 'instanced' || !draw.instanceBuffer || !draw.instanceCount || !draw.canonicalAnchors || !draw.rteDeltas) continue;
      instancedIndices.push(i);
      instancedTemplates.push({
        instanceCount: draw.instanceCount,
        canonicalAnchors: draw.canonicalAnchors,
        rteDeltas: draw.rteDeltas,
      });
    }
    if (instancedTemplates.length > 0) {
      const batchedRuns = uploadInstancedRteDeltas(this.device, instancedTemplates, rte?.cameraWorld ?? [0, 0, 0]);
      for (let k = 0; k < instancedIndices.length; k++) {
        instanceRuns[instancedIndices[k]!] = batchedRuns[k]!;
      }
    }

    // One extra slot (identity model, no origin) for the pool's instanced draws.
    const pool = rte?.instancePool ?? null;
    const slotsNeeded = draws.length + (pool ? 1 : 0);
    if (slotsNeeded > this.drawBufferSlots) {
      let slots = this.drawBufferSlots;
      while (slots < slotsNeeded) slots *= 2;
      this.drawBufferSlots = slots;
      this.drawBuffer.destroy();
      this.drawBuffer = createShadowDrawBuffer(this.device, slots, this.drawStride);
      this.drawScratch = new Float32Array((this.drawStride / 4) * slots);
      this.drawBindGroup = createShadowDrawBindGroup(
        this.device,
        this.bindGroupLayout,
        this.lightBuffer,
        this.drawBuffer,
        this.clipBuffer,
      );
    }

    packShadowDrawUniforms(this.drawScratch, this.drawStride, draws, rte, drawable);
    if (slotsNeeded > 0) {
      this.device.queue.writeBuffer(
        this.drawBuffer,
        0,
        this.drawScratch.buffer,
        this.drawScratch.byteOffset,
        slotsNeeded * this.drawStride,
      );
    }

    const pass = encoder.beginRenderPass({
      label: 'shadow-depth-pass',
      timestampWrites: renderPassTimestampWrites(encoder, 'shadow-depth'),
      colorAttachments: [],
      depthStencilAttachment: {
        view: this.depthTextureView,
        depthClearValue: 0.0, // reverse-Z far
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    });

    // All shadow pipelines share `this.pipelineLayout`, so groups 1..3 stay valid across pipeline switches.
    if (draws.length > 0 || pool) bindSectionExclusions(pass, this.device, 1);
    let boundPipeline: GPURenderPipeline | null = null;
    for (let i = 0; i < draws.length; i++) {
      const d = draws[i];
      if (!drawable[i]) continue;
      const runs = d.kind === 'instanced' ? instanceRuns[i] : undefined;
      if (d.kind === 'instanced' && (!runs || runs.length === 0 || !d.instanceBuffer || !d.rteDeltas)) continue;
      const nextPipeline = (clipping || d.visibilityFiltered ? this.clipPipelines! : this.pipelines)[d.kind];
      if (nextPipeline !== boundPipeline) {
        pass.setPipeline(nextPipeline);
        boundPipeline = nextPipeline;
      }
      pass.setBindGroup(0, this.drawBindGroup, [i * this.drawStride]);
      pass.setVertexBuffer(0, d.vertexBuffer);
      pass.setIndexBuffer(d.indexBuffer, d.indexFormat ?? 'uint32');
      if (d.kind === 'instanced') {
        pass.setVertexBuffer(1, d.instanceBuffer!);
        pass.setVertexBuffer(INSTANCED_RTE_DELTA_SLOT, d.rteDeltas!.buffer);
        drawInstanceRuns(pass, d.indexCount, runs!);
      } else {
        pass.drawIndexed(d.indexCount);
      }
    }

    if (pool) {
      // Hidden, isolated-out and tombstoned occurrences are already compacted out of these streams.
      const nextPipeline = (clipping ? this.clipPipelines! : this.pipelines).instanced;
      if (nextPipeline !== boundPipeline) pass.setPipeline(nextPipeline);
      pass.setBindGroup(0, this.drawBindGroup, [draws.length * this.drawStride]);
      pool.draw(pass);
    }

    pass.end();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    sectionExclusions(this.device).release();
    this.depthTexture.destroy();
    this.lightBuffer.destroy();
    this.drawBuffer.destroy();
    this.clipBuffer.destroy();
  }
}
