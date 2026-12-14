/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Screen-sized depth, stencil, object-ID, and MSAA attachment textures for RenderPipeline.
 */

export function readMaxSampleCount(limits: GPUSupportedLimits | undefined): number {
  if (limits && 'maxSampleCount' in limits && typeof limits.maxSampleCount === 'number') {
    return limits.maxSampleCount;
  }
  return 4;
}

interface AttachmentTextures {
  depthTexture: GPUTexture;
  depthTextureView: GPUTextureView;
  depthOnlyTextureView: GPUTextureView;
  stencilTextureView: GPUTextureView;
  objectIdTexture: GPUTexture;
  objectIdTextureView: GPUTextureView;
  multisampleTexture: GPUTexture | null;
  multisampleTextureView: GPUTextureView | null;
}

export class PipelineAttachments {
  private readonly device: GPUDevice;
  private readonly colorFormat: GPUTextureFormat;
  // depth24plus-stencil8: depth range is enough at reverse-Z precision, and
  // stencil8 lets SectionCapRenderer count back/front face intersections
  // with the clipping plane for filled cap rendering.
  private readonly depthFormat: GPUTextureFormat = 'depth24plus-stencil8';
  private readonly objectIdFormat: GPUTextureFormat = 'rgba8unorm';
  private readonly sampleCount: number;
  private textures: AttachmentTextures;
  private currentWidth: number;
  private currentHeight: number;
  private destroyed = false;

  constructor(
    device: GPUDevice,
    width: number,
    height: number,
    colorFormat: GPUTextureFormat,
    sampleCount: number,
  ) {
    this.device = device;
    this.currentWidth = width;
    this.currentHeight = height;
    this.colorFormat = colorFormat;
    this.sampleCount = sampleCount;
    this.textures = this.allocateTextures(width, height);
  }

  private allocateTextures(width: number, height: number): AttachmentTextures {
    const attachmentSamples = this.sampleCount > 1 ? this.sampleCount : 1;
    const depthTexture = this.device.createTexture({
      size: { width, height },
      format: this.depthFormat,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      sampleCount: attachmentSamples,
    });
    const objectIdTexture = this.device.createTexture({
      size: { width, height },
      format: this.objectIdFormat,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      sampleCount: attachmentSamples,
    });
    let multisampleTexture: GPUTexture | null = null;
    let multisampleTextureView: GPUTextureView | null = null;
    if (this.sampleCount > 1) {
      multisampleTexture = this.device.createTexture({
        size: { width, height },
        format: this.colorFormat,
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
        sampleCount: this.sampleCount,
      });
      multisampleTextureView = multisampleTexture.createView();
    }
    return {
      depthTexture,
      depthTextureView: depthTexture.createView(),
      // Explicit aspects required because depth24plus-stencil8 is a combined format.
      depthOnlyTextureView: depthTexture.createView({ aspect: 'depth-only' }),
      stencilTextureView: depthTexture.createView({ aspect: 'stencil-only' }),
      objectIdTexture,
      objectIdTextureView: objectIdTexture.createView(),
      multisampleTexture,
      multisampleTextureView,
    };
  }

  needsResize(width: number, height: number): boolean {
    return this.currentWidth !== width || this.currentHeight !== height;
  }

  resize(width: number, height: number): void {
    if (width <= 0 || height <= 0) return;

    // Belt-and-suspenders clamp: callers are expected to clamp upstream, but
    // texture creation must never exceed maxTextureDimension2D or every frame fails.
    const maxDim = this.device.limits.maxTextureDimension2D;
    width = Math.min(width, maxDim);
    height = Math.min(height, maxDim);

    this.currentWidth = width;
    this.currentHeight = height;

    this.textures.depthTexture.destroy();
    this.textures.objectIdTexture.destroy();
    if (this.textures.multisampleTexture) {
      this.textures.multisampleTexture.destroy();
    }
    this.textures = this.allocateTextures(width, height);
  }

  getDepthTexture(): GPUTexture { return this.textures.depthTexture; }
  getDepthTextureView(): GPUTextureView { return this.textures.depthTextureView; }
  getDepthOnlyTextureView(): GPUTextureView { return this.textures.depthOnlyTextureView; }
  getStencilTextureView(): GPUTextureView { return this.textures.stencilTextureView; }
  getDepthFormat(): GPUTextureFormat { return this.depthFormat; }
  getObjectIdFormat(): GPUTextureFormat { return this.objectIdFormat; }
  getObjectIdTextureView(): GPUTextureView { return this.textures.objectIdTextureView; }
  getMultisampleTextureView(): GPUTextureView | null { return this.textures.multisampleTextureView; }
  getSampleCount(): number { return this.sampleCount; }

  renderTargets(): (GPUTexture | null)[] {
    return [this.textures.depthTexture, this.textures.objectIdTexture, this.textures.multisampleTexture];
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.textures.depthTexture.destroy();
    this.textures.objectIdTexture.destroy();
    this.textures.multisampleTexture?.destroy();
    this.textures.multisampleTexture = null;
    this.textures.multisampleTextureView = null;
  }
}
