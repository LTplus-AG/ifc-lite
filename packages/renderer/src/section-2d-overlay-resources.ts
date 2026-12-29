/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Stateless GPU resource factory, stride alignment, and draw-resource packing
 * helpers for `Section2DOverlayRenderer` (built here, owned there — issue #2456).
 */

import { rasterSceneShader } from './shaders/color-transfer.wgsl.js';
import { PIPELINE_CONSTANTS } from './constants.js';
import { createSectionCapPipelines } from './section-cap-pipelines.js';
import type { CapDrawResources } from './section-cap-set.js';
import { CAP_CLIP_BYTES, MAX_CAP_CLIP_PLANES, packExtraClip } from './extra-clip-planes.js';
import type { ExtraClipPlane } from './clip-types.js';
import {
  SECTION_2D_CAP_FILL_WGSL,
  SECTION_2D_CAP_LINE_WGSL,
  SECTION_2D_MAX_EXTRA_CAPS,
  SECTION_2D_OVERLAY_LINE_WGSL,
  SECTION_2D_UNIFORM_BYTES,
  SECTION_2D_UNIFORM_SLOT_COUNT,
  sectionUniformSlotStride,
} from './shaders/section-2d-overlay.wgsl.js';
import type { SectionLinePipelineResources } from './section-2d-line-buffer.js';

/** The clip slots after the caps' (#8767): the section-clipped line channels' planes, world and eye-relative. */
const OVERLAY_CLIP_SLOT_WORLD = 1 + SECTION_2D_MAX_EXTRA_CAPS;
const OVERLAY_CLIP_SLOT_EYE = OVERLAY_CLIP_SLOT_WORLD + 1;

export type Section2DLinePipelineDescriptor = GPURenderPipelineDescriptor & {
  readonly depthStencil: GPUDepthStencilState;
};

/** Single-owner bundle of WebGPU pipelines, bind groups, and uniform buffers held by `Section2DOverlayRenderer`. */
export interface Section2DOverlayGpuResources {
  readonly fillPipeline: GPURenderPipeline;
  readonly fillDepthPipeline: GPURenderPipeline;
  readonly linePipeline: GPURenderPipeline;
  readonly capLinePipeline: GPURenderPipeline;
  readonly linePipelineDescriptor: Section2DLinePipelineDescriptor;
  readonly lineFragment: GPUFragmentState;
  /** The line descriptor's layout and the clip block as group 1. */
  readonly clippedPipelineLayout: GPUPipelineLayout;
  readonly bindGroupLayout: GPUBindGroupLayout;
  readonly uniformBuffer: GPUBuffer;
  readonly bindGroup: GPUBindGroup;
  readonly clipBindGroup: GPUBindGroup;
  readonly clipBuffer: GPUBuffer;
  readonly uniformStride: number;
  readonly clipStride: number;
}

/** Dynamic-offset stride between cap / overlay clip uniform blocks for `device`. */
export function computeOverlayClipStride(device: GPUDevice): number {
  const align = device.limits?.minUniformBufferOffsetAlignment ?? 256;
  const safeAlign = Number.isFinite(align) && align > 0 ? align : 256;
  return Math.ceil(CAP_CLIP_BYTES / safeAlign) * safeAlign;
}

/**
 * Create the complete GPU resource epoch for `Section2DOverlayRenderer`.
 * Preserves resource creation order, aligned dynamic-offset buffer sizing, and
 * binding size pinning required by WebGPU dynamic offsets.
 */
export function createSection2DOverlayGpuResources(
  device: GPUDevice,
  format: GPUTextureFormat,
  sampleCount: number,
): Section2DOverlayGpuResources {
  // Create bind group layout
  // `hasDynamicOffset`: one bind group serves every draw site, each reading
  // its own 160-byte slot at a per-draw offset. See
  // SECTION_2D_UNIFORM_SLOT_INDEX for why the slots exist at all.
  const bindGroupLayout = device.createBindGroupLayout({
    entries: [
      {
        binding: 0,
        visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        buffer: {
          type: 'uniform',
          hasDynamicOffset: true,
          minBindingSize: SECTION_2D_UNIFORM_BYTES,
        },
      },
    ],
  });

  const pipelineLayout = device.createPipelineLayout({
    bindGroupLayouts: [bindGroupLayout],
  });
  // The cap pipelines add group 1: the planes that clip this cap, one block per cap
  // addressed by a dynamic offset (the primary cap and up to seven more, #7545).
  const clipLayout = device.createBindGroupLayout({
    entries: [{
      binding: 0,
      visibility: GPUShaderStage.FRAGMENT,
      buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: CAP_CLIP_BYTES },
    }],
  });
  const capPipelineLayout = device.createPipelineLayout({
    bindGroupLayouts: [bindGroupLayout, clipLayout],
  });

  const fillShader = device.createShaderModule({ code: rasterSceneShader(SECTION_2D_CAP_FILL_WGSL, format) });
  const lineShader = device.createShaderModule({ code: rasterSceneShader(SECTION_2D_OVERLAY_LINE_WGSL, format) });

  // Pipelines for filled polygons: the cap colour, and its depth (#5384).
  const cap = createSectionCapPipelines(device, capPipelineLayout, fillShader, format, sampleCount);

  // The descriptor is retained so the selected-centreline depth variant can
  // be created only when used; normal model loads pay for one line pipeline.
  const lineFragment: GPUFragmentState = {
    module: lineShader,
    entryPoint: 'fs_main',
    targets: [
      { format },
      { format: 'rgba8unorm', writeMask: 0 },
    ],
  };
  const lineDepthStencil: GPUDepthStencilState = {
    format: PIPELINE_CONSTANTS.DEPTH_FORMAT,
    depthWriteEnabled: false,
    // Section and authored surface lines respect depth. The shader carries
    // the #812 decal nudge; WebGPU forbids depthBias on line topologies.
    depthCompare: 'greater-equal',
  };
  const linePipelineDescriptor: Section2DLinePipelineDescriptor = {
    layout: pipelineLayout,
    vertex: {
      module: lineShader,
      entryPoint: 'vs_main',
      buffers: [
        {
          arrayStride: 12, // 3 position floats
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x3' },
          ],
        },
      ],
    },
    fragment: lineFragment,
    primitive: {
      topology: 'line-list',
      cullMode: 'none',
    },
    depthStencil: lineDepthStencil,
    multisample: {
      count: sampleCount,
    },
  };
  const linePipeline = device.createRenderPipeline(linePipelineDescriptor);
  const capLineShader = device.createShaderModule({ code: rasterSceneShader(SECTION_2D_CAP_LINE_WGSL, format) });
  const capLinePipeline = device.createRenderPipeline({
    ...linePipelineDescriptor,
    layout: capPipelineLayout,
    vertex: { ...linePipelineDescriptor.vertex, module: capLineShader },
    fragment: { ...lineFragment, module: capLineShader },
  });

  // One 160-byte uniform buffer shared by BOTH pipelines, allocated with
  // dynamic-offset stride alignment across SECTION_2D_UNIFORM_SLOT_COUNT sites.
  const uniformStride = sectionUniformSlotStride(device);
  const uniformBuffer = device.createBuffer({
    size: uniformStride * SECTION_2D_UNIFORM_SLOT_COUNT,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });

  // Create bind group. `size` pins the binding to ONE record — without it
  // the binding would span the whole buffer and the dynamic offset would be
  // rejected for every slot but the first.
  const bindGroup = device.createBindGroup({
    layout: bindGroupLayout,
    entries: [
      {
        binding: 0,
        resource: { buffer: uniformBuffer, offset: 0, size: SECTION_2D_UNIFORM_BYTES },
      },
    ],
  });

  // One clip block per cap (the primary plane's and each extra plane's), then the two blocks the
  // section-clipped line channels share (#8767): world space for legacy, eye-relative for RTE.
  const clipStride = computeOverlayClipStride(device);
  const clipBuffer = device.createBuffer({
    size: clipStride * (OVERLAY_CLIP_SLOT_EYE + 1),
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const clipBindGroup = device.createBindGroup({
    layout: clipLayout,
    entries: [{ binding: 0, resource: { buffer: clipBuffer, offset: 0, size: CAP_CLIP_BYTES } }],
  });

  return {
    fillPipeline: cap.fill,
    fillDepthPipeline: cap.depth,
    linePipeline,
    capLinePipeline,
    linePipelineDescriptor,
    lineFragment,
    clippedPipelineLayout: capPipelineLayout,
    bindGroupLayout,
    uniformBuffer,
    bindGroup,
    clipBindGroup,
    clipBuffer,
    uniformStride,
    clipStride,
  };
}

/** Lazy depth-always line pipeline used so the centreline draws through its opaque swept disk. */
export function createCentrelineOverlayPipeline(
  device: GPUDevice,
  baseDescriptor: Section2DLinePipelineDescriptor,
): GPURenderPipeline {
  return device.createRenderPipeline({
    ...baseDescriptor,
    depthStencil: { ...baseDescriptor.depthStencil, depthCompare: 'always' },
  });
}

/** Borrowed GPU handles needed to render section caps from the current resource epoch. */
export function buildCapDrawResources(
  device: GPUDevice,
  gpu: Section2DOverlayGpuResources,
  lineColor: readonly [number, number, number, number],
): CapDrawResources | null {
  if (!gpu.fillPipeline || !gpu.fillDepthPipeline || !gpu.capLinePipeline || !gpu.uniformBuffer
    || !gpu.bindGroup || !gpu.clipBindGroup || !gpu.clipBuffer) {
    return null;
  }
  return {
    device,
    fillPipeline: gpu.fillPipeline,
    fillDepthPipeline: gpu.fillDepthPipeline,
    outlinePipeline: gpu.capLinePipeline,
    bindGroup: gpu.bindGroup,
    uniformBuffer: gpu.uniformBuffer,
    uniformStride: gpu.uniformStride,
    clipBindGroup: gpu.clipBindGroup,
    clipBuffer: gpu.clipBuffer,
    clipStride: gpu.clipStride,
    lineColor,
  };
}

/** Borrowed GPU handles needed to render an unclipped world-space line channel. */
export function buildLineDrawResources(
  device: GPUDevice,
  gpu: Section2DOverlayGpuResources,
  pipeline: GPURenderPipeline | null,
): SectionLinePipelineResources | null {
  if (!pipeline || !gpu.uniformBuffer || !gpu.bindGroup || !gpu.bindGroupLayout) return null;
  return {
    device,
    pipeline,
    bindGroupLayout: gpu.bindGroupLayout,
    bindGroup: gpu.bindGroup,
    uniformBuffer: gpu.uniformBuffer,
    uniformStride: gpu.uniformStride,
  };
}

/**
 * Borrowed GPU handles for a section-clipped line channel (#8767), packing
 * `clippedBy` into the shared world and optional eye-relative clip uniform slots.
 */
export function buildClippedLineDrawResources(
  device: GPUDevice,
  gpu: Section2DOverlayGpuResources,
  scratch: Float32Array<ArrayBuffer>,
  clippedBy: readonly ExtraClipPlane[],
  camera: readonly [number, number, number] | undefined,
): SectionLinePipelineResources | null {
  const base = buildLineDrawResources(device, gpu, gpu.capLinePipeline);
  if (!base || !gpu.clipBuffer || !gpu.clipBindGroup) return null;
  const worldOffset = OVERLAY_CLIP_SLOT_WORLD * gpu.clipStride;
  const eyeOffset = OVERLAY_CLIP_SLOT_EYE * gpu.clipStride;
  packExtraClip(clippedBy, null, scratch, 0, MAX_CAP_CLIP_PLANES);
  device.queue.writeBuffer(gpu.clipBuffer, worldOffset, scratch);
  if (camera) {
    packExtraClip(clippedBy, camera, scratch, 0, MAX_CAP_CLIP_PLANES);
    device.queue.writeBuffer(gpu.clipBuffer, eyeOffset, scratch);
  }
  return { ...base, clip: { bindGroup: gpu.clipBindGroup, worldOffset, eyeOffset } };
}
