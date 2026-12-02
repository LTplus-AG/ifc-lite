/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { renderPassTimestampWrites } from './renderer-frame-timing.js';

export const RASTER_HDR_FORMAT: GPUTextureFormat = 'rgba16float';

const resolveShader = `
  @vertex fn vertex(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
    return vec4f(vec2f(f32(index & 1u), f32(index >> 1u)) * 4.0 - 1.0, 0.0, 1.0);
  }

  @group(0) @binding(0) var scene: texture_2d<f32>;

  @fragment fn fragment(@builtin(position) pixel: vec4f) -> @location(0) vec4f {
    return textureLoad(scene, vec2i(pixel.xy), 0);
  }
`;

/**
 * Single-sample floating-point scene colour. The scene still uses the existing
 * display-encoded shading and blending convention. The canvas's UNORM write
 * performs the SDR conversion after MSAA and before screen-space overlays.
 */
export class RasterResolve {
  private readonly pipeline: GPURenderPipeline;
  private target: { texture: GPUTexture; view: GPUTextureView; binding: GPUBindGroup } | null = null;

  constructor(private readonly device: GPUDevice, canvasFormat: GPUTextureFormat) {
    const shader = device.createShaderModule({ code: resolveShader, label: 'Raster resolve' });
    this.pipeline = device.createRenderPipeline({
      label: 'Raster resolve', layout: 'auto',
      vertex: { module: shader, entryPoint: 'vertex' },
      fragment: { module: shader, entryPoint: 'fragment', targets: [{ format: canvasFormat }] },
    });
  }

  get texture(): GPUTexture | null { return this.target?.texture ?? null; }

  sceneView(width: number, height: number): GPUTextureView {
    if (this.target && this.target.texture.width === width && this.target.texture.height === height) {
      return this.target.view;
    }

    const texture = this.device.createTexture({
      label: 'Raster HDR scene', size: { width, height }, format: RASTER_HDR_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    try {
      const view = texture.createView();
      const binding = this.device.createBindGroup({
        layout: this.pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: view }],
      });
      this.destroy();
      this.target = { texture, view, binding };
      return view;
    } catch (error) {
      texture.destroy();
      throw error;
    }
  }

  encode(encoder: GPUCommandEncoder, canvas: GPUTextureView): void {
    if (!this.target) return;
    const pass = encoder.beginRenderPass({
      label: 'Raster resolve',
      timestampWrites: renderPassTimestampWrites(encoder, 'raster-resolve'),
      colorAttachments: [{ view: canvas, loadOp: 'clear', storeOp: 'store' }],
    });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.target.binding);
    pass.draw(3);
    pass.end();
  }

  destroy(): void {
    this.target?.texture.destroy();
    this.target = null;
  }
}

/** The Gaussian pass takes over MSAA resolve when it loads the scene colour. */
export function rasterColorAttachments(
  scene: GPUTextureView,
  multisampled: GPUTextureView | null,
  gaussianPass: boolean,
  clearColor: GPUColor,
  objectId: GPUTextureView,
  storeObjectId: boolean,
): GPURenderPassColorAttachment[] {
  const resolves = multisampled !== null && !gaussianPass;
  return [
    {
      view: multisampled ?? scene,
      resolveTarget: resolves ? scene : undefined,
      loadOp: 'clear',
      clearValue: clearColor,
      storeOp: resolves ? 'discard' : 'store',
    },
    {
      view: objectId,
      loadOp: 'clear',
      clearValue: { r: 0, g: 0, b: 0, a: 0 },
      storeOp: storeObjectId ? 'store' : 'discard',
    },
  ];
}
