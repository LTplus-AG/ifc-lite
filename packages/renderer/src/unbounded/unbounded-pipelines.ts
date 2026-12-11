/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** WebGPU render pipelines & bind-group layouts for `UnboundedTileLayer`. */

import { rasterSceneShader } from '../shaders/color-transfer.wgsl.js';
import { UNBOUNDED_UNIFORM_BYTES, UNBOUNDED_UNIFORM_STRIDE } from './unbounded-clip.js';
import {
  UNBOUNDED_FLAT_WGSL,
  UNBOUNDED_HLOD_BOX_WGSL,
  UNBOUNDED_INSTANCED_WGSL,
} from './unbounded-shaders.js';

export { UNBOUNDED_UNIFORM_BYTES, UNBOUNDED_UNIFORM_STRIDE };
export const UNBOUNDED_INSTANCE_STRIDE = 56;
export const UNBOUNDED_PRODUCT_ENTRY_BYTES = 16; // expressId + rgba8 + flags + _pad

export interface UnboundedPipelines {
  key: string;
  flatOpaque: GPURenderPipeline;
  flatTransparent: GPURenderPipeline;
  instanced: GPURenderPipeline;
  instancedTransparent: GPURenderPipeline;
  hlod: GPURenderPipeline;
  flatLayout: GPUBindGroupLayout;
  uniformOnlyLayout: GPUBindGroupLayout;
}

export function createUnboundedPipelines(
  device: GPUDevice,
  colorFormat: GPUTextureFormat,
  depthFormat: GPUTextureFormat,
  sampleCount: number,
): UnboundedPipelines {
  const key = `${colorFormat}:${depthFormat}:${sampleCount}`;
  const uniformVis = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
  const flatLayout = device.createBindGroupLayout({
    label: 'unbounded-flat-bgl',
    entries: [
      { binding: 0, visibility: uniformVis, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: UNBOUNDED_UNIFORM_BYTES } },
      { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
    ],
  });
  const uniformOnlyLayout = device.createBindGroupLayout({
    label: 'unbounded-uniform-bgl',
    entries: [
      { binding: 0, visibility: uniformVis, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: UNBOUNDED_UNIFORM_BYTES } },
    ],
  });

  const flatMod = device.createShaderModule({ label: 'unbounded-flat', code: rasterSceneShader(UNBOUNDED_FLAT_WGSL, colorFormat) });
  const flatVerts: GPUVertexBufferLayout[] = [{
    arrayStride: 20,
    attributes: [
      { shaderLocation: 0, offset: 0, format: 'float32x3' },
      { shaderLocation: 1, offset: 12, format: 'uint32' },
      { shaderLocation: 2, offset: 16, format: 'uint32' },
    ],
  }];
  const flatOpaque = device.createRenderPipeline({
    label: 'unbounded-flat-opaque',
    layout: device.createPipelineLayout({ bindGroupLayouts: [flatLayout] }),
    vertex: { module: flatMod, entryPoint: 'vs_main', buffers: flatVerts },
    fragment: { module: flatMod, entryPoint: 'fs_main', targets: [{ format: colorFormat }] },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: { format: depthFormat, depthWriteEnabled: true, depthCompare: 'greater' },
    multisample: { count: sampleCount },
  });
  const alphaBlend: GPUBlendState = {
    color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  };
  const flatTransparent = device.createRenderPipeline({
    label: 'unbounded-flat-transparent',
    layout: device.createPipelineLayout({ bindGroupLayouts: [flatLayout] }),
    vertex: { module: flatMod, entryPoint: 'vs_main', buffers: flatVerts },
    fragment: { module: flatMod, entryPoint: 'fs_main', targets: [{ format: colorFormat, blend: alphaBlend }] },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: { format: depthFormat, depthWriteEnabled: false, depthCompare: 'greater' },
    multisample: { count: sampleCount },
  });

  const instMod = device.createShaderModule({ label: 'unbounded-inst', code: rasterSceneShader(UNBOUNDED_INSTANCED_WGSL, colorFormat) });
  const instVerts: GPUVertexBufferLayout[] = [
    {
      arrayStride: 16,
      stepMode: 'vertex',
      attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' },
        { shaderLocation: 1, offset: 12, format: 'uint32' },
      ],
    },
    {
      arrayStride: UNBOUNDED_INSTANCE_STRIDE,
      stepMode: 'instance',
      attributes: [
        { shaderLocation: 2, offset: 0, format: 'float32x4' },
        { shaderLocation: 3, offset: 16, format: 'float32x4' },
        { shaderLocation: 4, offset: 32, format: 'float32x4' },
        { shaderLocation: 5, offset: 48, format: 'uint32' },
        { shaderLocation: 6, offset: 52, format: 'uint32' },
      ],
    },
    {
      arrayStride: 4,
      stepMode: 'instance',
      attributes: [{ shaderLocation: 7, offset: 0, format: 'uint32' }],
    },
  ];
  const instLayout = device.createPipelineLayout({ bindGroupLayouts: [uniformOnlyLayout] });
  const instanced = device.createRenderPipeline({
    label: 'unbounded-instanced',
    layout: instLayout,
    vertex: { module: instMod, entryPoint: 'vs_main', buffers: instVerts },
    fragment: { module: instMod, entryPoint: 'fs_main', targets: [{ format: colorFormat }] },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: { format: depthFormat, depthWriteEnabled: true, depthCompare: 'greater' },
    multisample: { count: sampleCount },
  });
  const instancedTransparent = device.createRenderPipeline({
    label: 'unbounded-instanced-transparent',
    layout: instLayout,
    vertex: { module: instMod, entryPoint: 'vs_main', buffers: instVerts },
    fragment: { module: instMod, entryPoint: 'fs_main', targets: [{ format: colorFormat, blend: alphaBlend }] },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: { format: depthFormat, depthWriteEnabled: false, depthCompare: 'greater' },
    multisample: { count: sampleCount },
  });

  const hlodMod = device.createShaderModule({ label: 'unbounded-hlod', code: rasterSceneShader(UNBOUNDED_HLOD_BOX_WGSL, colorFormat) });
  const hlod = device.createRenderPipeline({
    label: 'unbounded-hlod-box',
    layout: device.createPipelineLayout({ bindGroupLayouts: [uniformOnlyLayout] }),
    vertex: {
      module: hlodMod,
      entryPoint: 'vs_main',
      buffers: [
        {
          arrayStride: 24,
          stepMode: 'vertex',
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x3' },
            { shaderLocation: 1, offset: 12, format: 'float32x3' },
          ],
        },
        {
          arrayStride: 32,
          stepMode: 'instance',
          attributes: [
            { shaderLocation: 2, offset: 0, format: 'float32x3' },
            { shaderLocation: 3, offset: 12, format: 'float32x3' },
            { shaderLocation: 4, offset: 24, format: 'uint32' },
          ],
        },
      ],
    },
    fragment: { module: hlodMod, entryPoint: 'fs_main', targets: [{ format: colorFormat }] },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: { format: depthFormat, depthWriteEnabled: true, depthCompare: 'greater' },
    multisample: { count: sampleCount },
  });

  return { key, flatOpaque, flatTransparent, instanced, instancedTransparent, hlod, flatLayout, uniformOnlyLayout };
}
