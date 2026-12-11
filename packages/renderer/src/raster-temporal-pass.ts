/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { RasterTemporalHistory, type TemporalRasterFrame } from './raster-temporal-history.js';
import { temporalRasterShader } from './raster-temporal-shader.js';

interface TemporalTarget {
  color: GPUTexture;
  depth: GPUTexture;
  colorView: GPUTextureView;
  depthView: GPUTextureView;
}

export class RasterTemporalPass {
  private readonly history = new RasterTemporalHistory();
  private readonly pipeline: GPURenderPipeline;
  private readonly params: GPUBuffer;
  private targets: readonly [TemporalTarget, TemporalTarget] | null = null;
  private writeIndex = 0;
  private reusedHistory = false;

  constructor(private readonly device: GPUDevice, samples: number) {
    const fragment = GPUShaderStage.FRAGMENT;
    const layout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: fragment, texture: { sampleType: 'unfilterable-float' } },
        { binding: 1, visibility: fragment, texture: { sampleType: 'depth', multisampled: samples > 1 } },
        { binding: 2, visibility: fragment, texture: { sampleType: 'unfilterable-float' } },
        { binding: 3, visibility: fragment, texture: { sampleType: 'unfilterable-float' } },
        { binding: 4, visibility: fragment, buffer: { type: 'uniform' } },
      ],
    });
    const module = device.createShaderModule({ code: temporalRasterShader(samples), label: 'Raster temporal AA' });
    this.pipeline = device.createRenderPipeline({
      label: 'Raster temporal AA',
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      vertex: { module, entryPoint: 'vertex' },
      fragment: { module, entryPoint: 'fragment', targets: [{ format: 'rgba16float' }, { format: 'r32float' }] },
    });
    this.params = device.createBuffer({ label: 'Raster temporal reprojection', size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }

  encode(encoder: GPUCommandEncoder, frame: TemporalRasterFrame, color: GPUTextureView, depth: GPUTextureView): GPUTextureView {
    if (!this.targets || this.targets[0].color.width !== frame.width || this.targets[0].color.height !== frame.height) {
      this.releaseTargets();
      const first = this.createTarget(frame);
      try {
        this.targets = [first, this.createTarget(frame)];
      } catch (error) {
        first.color.destroy();
        first.depth.destroy();
        throw error;
      }
    }
    const previous = this.targets[1 - this.writeIndex];
    const current = this.targets[this.writeIndex];
    const reprojection = this.history.reproject(frame);
    this.reusedHistory = reprojection !== null;
    const data = new ArrayBuffer(80);
    if (reprojection) {
      new Float32Array(data, 0, 16).set(reprojection);
      new Uint32Array(data, 64, 4)[0] = 1;
    }
    this.device.queue.writeBuffer(this.params, 0, data);

    const bind = this.device.createBindGroup({
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: color }, { binding: 1, resource: depth },
        { binding: 2, resource: previous.colorView }, { binding: 3, resource: previous.depthView },
        { binding: 4, resource: { buffer: this.params } },
      ],
    });
    const pass = encoder.beginRenderPass({
      label: 'Raster temporal AA',
      colorAttachments: [current.colorView, current.depthView].map((view) => ({ view, loadOp: 'clear', storeOp: 'store' })),
    });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, bind);
    pass.draw(3);
    pass.end();
    return current.colorView;
  }

  submitted(frame: TemporalRasterFrame): boolean {
    this.writeIndex = 1 - this.writeIndex;
    return this.history.submitted(frame, this.reusedHistory);
  }

  reset(): void {
    this.history.reset();
  }

  renderTargets(): GPUTexture[] {
    return this.targets?.flatMap(({ color, depth }) => [color, depth]) ?? [];
  }

  private createTarget({ width, height }: TemporalRasterFrame): TemporalTarget {
    const size = { width, height };
    const usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT;
    const color = this.device.createTexture({ label: 'Raster temporal color', size, format: 'rgba16float', usage });
    let depth: GPUTexture | undefined;
    try {
      depth = this.device.createTexture({ label: 'Raster temporal depth', size, format: 'r32float', usage });
      return { color, depth, colorView: color.createView(), depthView: depth.createView() };
    } catch (error) {
      color.destroy();
      depth?.destroy();
      throw error;
    }
  }

  private releaseTargets(): void {
    for (const texture of this.renderTargets()) texture.destroy();
    this.targets = null;
    this.reset();
  }

  destroy(): void {
    this.releaseTargets();
    this.params.destroy();
  }
}
