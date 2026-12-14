/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * WebGPU resource creation, pipeline setup, and uniform packing helpers for
 * {@link ShadowPass} (`shadow-pass.ts`).
 */

import { INSTANCED_VERTEX_BUFFERS } from './instanced-vertex-layout.js';
import { tryPackRteDrawableDelta } from './relative-to-eye.js';
import { packRteClipBox, rtePlaneDistance } from './rte-clip-space.js';
import { EXTRA_CLIP_BYTES, packExtraClip } from './extra-clip-planes.js';
import type {
  ShadowClip,
  ShadowDrawKind,
  ShadowOccluderDraw,
  ShadowRteFrame,
} from './shadow-types.js';

/** Bytes of the per-draw uniform: linear model + quant params + split RTE origin. */
export const SHADOW_PER_DRAW_BYTES = 128;

/** Bytes of the clip uniform: sectionPlane + boxMin + boxMax + flags (4 vec4), then the extra-plane block (#7545). */
export const SHADOW_CLIP_BYTES = 64 + EXTRA_CLIP_BYTES;

/** Depth format for the shadow map — sampleable and comparison-filterable. */
export const SHADOW_DEPTH_FORMAT: GPUTextureFormat = 'depth32float';

function posBuffer(stride: number): GPUVertexBufferLayout {
  return {
    arrayStride: stride,
    attributes: [
      { shaderLocation: 0, offset: 0, format: 'float32x3' },
      { shaderLocation: 2, offset: 24, format: 'uint32' },
    ],
  };
}

function quantBuffer(): GPUVertexBufferLayout {
  return {
    arrayStride: 12,
    attributes: [
      { shaderLocation: 0, offset: 0, format: 'uint16x4' },
      { shaderLocation: 2, offset: 8, format: 'uint32' },
    ],
  };
}

function createShadowPipeline(
  device: GPUDevice,
  module: GPUShaderModule,
  layout: GPUPipelineLayout,
  entryPoint: string,
  buffers: GPUVertexBufferLayout[],
  clipped: boolean,
): GPURenderPipeline {
  return device.createRenderPipeline({
    label: `shadow-pipeline-${entryPoint}${clipped ? '-clipped' : ''}`,
    layout,
    vertex: { module, entryPoint, buffers },
    // Depth-only unless a clip is active, in which case a fragment stage
    // with no colour targets discards the cut-away fragments before they
    // write depth.
    ...(clipped
      ? { fragment: { module, entryPoint: 'fs_shadow_clip', targets: [] } }
      : {}),
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: {
      format: SHADOW_DEPTH_FORMAT,
      depthWriteEnabled: true,
      // Reverse-Z: keep the fragment CLOSEST to the light (largest depth).
      depthCompare: 'greater-equal',
      // Slope-scaled depth bias — the canonical fix for shadow acne on large
      // flat receivers at a grazing sun, where a normal-offset bias is
      // ineffective (the offset is nearly perpendicular to the light). The
      // slope term grows the push with the polygon's tilt to the light, so a
      // ground plane under an evening sun stops self-shadowing into moiré.
      // Reverse-Z inverts the sign: negative pushes the stored occluder depth
      // AWAY from the light, so a co-planar receiver passes `greater-equal`.
      //
      // Kept SMALL for depth32float: the constant-bias unit for a float depth
      // format is implementation-defined and scales with the depth exponent,
      // so a large constant behaves unpredictably across the range/hardware
      // (#2670 review). The shader-side slope bias (sunShadowFactor) is the
      // primary acne defense; this is a light occluder-side nudge, bounded by
      // a clamp so no driver can turn it into peter-panning.
      depthBias: -1,
      depthBiasSlopeScale: -2,
      depthBiasClamp: -0.004,
    },
  });
}

/** One pipeline per geometry path, with or without the clipping fragment stage. */
export function createShadowPipelineSet(
  device: GPUDevice,
  shaderModule: GPUShaderModule,
  pipelineLayout: GPUPipelineLayout,
  clipped: boolean,
): Record<ShadowDrawKind, GPURenderPipeline> {
  const make = (entryPoint: string, buffers: GPUVertexBufferLayout[]) =>
    createShadowPipeline(device, shaderModule, pipelineLayout, entryPoint, buffers, clipped);
  return {
    flat: make('vs_shadow_flat', [posBuffer(28)]),
    textured: make('vs_shadow_textured', [posBuffer(36)]),
    quantized: make('vs_shadow_quantized', [quantBuffer()]),
    instanced: make('vs_shadow_instanced', INSTANCED_VERTEX_BUFFERS),
  };
}

export function createShadowDepthTexture(device: GPUDevice, resolution: number): GPUTexture {
  return device.createTexture({
    label: 'shadow-depth',
    size: [resolution, resolution, 1],
    format: SHADOW_DEPTH_FORMAT,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
  });
}

export function createShadowBindGroupLayout(device: GPUDevice): GPUBindGroupLayout {
  return device.createBindGroupLayout({
    label: 'shadow-bgl',
    entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
      // The fragment stage reads `entity.y`, the visibility-test flag (#10264 S2).
      {
        binding: 1,
        visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: SHADOW_PER_DRAW_BYTES },
      },
      // Read only by the fragment stage; the depth-only pipelines leave it unused.
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
    ],
  });
}

export function createShadowDrawBuffer(device: GPUDevice, slots: number, drawStride: number): GPUBuffer {
  return device.createBuffer({
    label: 'shadow-per-draw-uniform',
    size: slots * drawStride,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
}

export function createShadowDrawBindGroup(
  device: GPUDevice,
  bindGroupLayout: GPUBindGroupLayout,
  lightBuffer: GPUBuffer,
  drawBuffer: GPUBuffer,
  clipBuffer: GPUBuffer,
): GPUBindGroup {
  return device.createBindGroup({
    label: 'shadow-bg',
    layout: bindGroupLayout,
    entries: [
      { binding: 0, resource: { buffer: lightBuffer } },
      { binding: 1, resource: { buffer: drawBuffer, size: SHADOW_PER_DRAW_BYTES } },
      { binding: 2, resource: { buffer: clipBuffer } },
    ],
  });
}

/**
 * Pack this frame's clip into the uniform, laid out like the colour pass's.
 * Returns whether anything is cut (the caller then picks the clipping pipelines).
 */
export function writeShadowClipUniform(
  device: GPUDevice,
  clipBuffer: GPUBuffer,
  clipScratch: Float32Array<ArrayBuffer>,
  clipFlags: Uint32Array<ArrayBuffer>,
  clip: ShadowClip | null | undefined,
  rte?: ShadowRteFrame | null,
): boolean {
  const section = clip?.section;
  const box = clip?.box;
  if (!section && !box && !clip?.extraPlanes?.length) {
    // The fragment set may still run for visibility: leave it nothing to cut.
    if (clipFlags[12] !== 0 || clipFlags[16] !== 0) {
      clipScratch.fill(0);
      device.queue.writeBuffer(clipBuffer, 0, clipScratch);
    }
    return false;
  }

  const camera = rte?.cameraWorld ?? ([0, 0, 0] as const);
  clipScratch.fill(0);
  if (section) {
    clipScratch[0] = section.normal[0];
    clipScratch[1] = section.normal[1];
    clipScratch[2] = section.normal[2];
    clipScratch[3] = rtePlaneDistance(section.distance, section.normal, camera);
  }
  packRteClipBox(box, camera, clipScratch, 4);
  packExtraClip(clip?.extraPlanes, camera, clipScratch, 16); // float 16: after the four legacy vec4s
  // flags.x — bit 0 section enabled, bit 1 flipped, bit 2 clip box enabled.
  clipFlags[12] = (section ? 1 : 0) | (section?.flipped ? 2 : 0) | (box ? 4 : 0);
  device.queue.writeBuffer(clipBuffer, 0, clipScratch);
  return true;
}

export function packShadowDrawUniforms(
  drawScratch: Float32Array<ArrayBuffer>,
  drawStride: number,
  draws: readonly ShadowOccluderDraw[],
  rte: ShadowRteFrame | null | undefined,
  drawable: boolean[],
): void {
  const strideFloats = drawStride / 4;
  const words = new Uint32Array(drawScratch.buffer);
  for (let i = 0; i < draws.length; i++) {
    const d = draws[i];
    const base = i * strideFloats;
    words[base + 28] = d.entityIdAnchor ?? 0;
    words[base + 29] = d.visibilityFiltered ? 1 : 0;
    if (d.model) drawScratch.set(d.model, base);
    // Translation is always supplied through the f64 origin lanes below.
    // Retaining it in the f32 model matrix would add a 5,000-km number before
    // the RTE subtraction and erase the centimetre residual we are preserving.
    drawScratch[base + 12] = 0;
    drawScratch[base + 13] = 0;
    drawScratch[base + 14] = 0;
    drawScratch[base + 15] = 1;
    const q = d.quantParams;
    drawScratch[base + 16] = q ? q[0] : 0;
    drawScratch[base + 17] = q ? q[1] : 0;
    drawScratch[base + 18] = q ? q[2] : 0;
    drawScratch[base + 19] = q ? q[3] : 0;
    // Instanced vertices read their per-occurrence CPU-packed submission
    // deltas in `vs_shadow_instanced`; they deliberately have no single draw
    // origin. Packing a fictitious [0,0,0] here rejects a valid 5,000-km
    // camera before that shader can run.
    if (d.kind !== 'instanced') {
      const origin = d.origin ?? ([d.model?.[12] ?? 0, d.model?.[13] ?? 0, d.model?.[14] ?? 0] as const);
      const camera = rte?.cameraWorld ?? ([0, 0, 0] as const);
      drawable[i] = tryPackRteDrawableDelta(origin, camera, drawScratch, base + 20);
    }
  }
  if (rte?.instancePool) {
    const o = draws.length * strideFloats;
    drawScratch.fill(0, o, o + strideFloats);
    for (const k of [0, 5, 10, 15]) drawScratch[o + k] = 1;
  }
}
