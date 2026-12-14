/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Group(1) environment, shadow-sampling, selection-colour, and entity-colour-table
 * GPU resources owned by RenderPipeline.
 */

import {
  ENVIRONMENT_UNIFORM_SIZE,
  packEnvironmentUniforms,
  resolveEnvironment,
  type LightingEnvironment,
} from './environment.js';
import { SelectionColorUniform } from './overlay-theme-uniforms.js';

/**
 * Bytes of the sun shadow uniform (#2670): lightViewProj mat4 (64) + two vec4
 * param rows (32). Row 1 = (texelSize, enabled, normalBias, pcfRadius); row 2 =
 * (depthBias, _, _, _). Kept in lockstep with the WGSL `Shadow` struct.
 */
const SHADOW_UNIFORM_SIZE = 96;

export class PipelineEnvironment {
  private readonly device: GPUDevice;
  private readonly bindGroupLayout: GPUBindGroupLayout;
  private readonly environmentBuffer: GPUBuffer;
  private readonly environmentScratch = new Float32Array(ENVIRONMENT_UNIFORM_SIZE / 4);
  readonly selectionColorUniform: SelectionColorUniform; // (#5484) — Renderer.setOverlayTheme writes it via .update()
  private readonly shadowSampler: GPUSampler;
  private readonly shadowUniformBuffer: GPUBuffer;
  private readonly dummyShadowTexture: GPUTexture;
  private readonly dummyShadowView: GPUTextureView;
  private currentShadowView: GPUTextureView;
  private readonly emptyEntityColorTable: GPUBuffer; // header-only table bound until a scene writes one (#6076)
  private entityColorTableBuffer: GPUBuffer;
  private bindGroup: GPUBindGroup;
  private destroyed = false;

  private readonly probeSampler?: GPUSampler;
  private probeTexture?: GPUTexture;
  private levels?: readonly Uint16Array[];

  constructor(device: GPUDevice, hdr = false) {
    this.device = device;
    // Lighting environment at group(1) — written once per frame from
    // RenderOptions.environment, initialized to the legacy default look.
    // Bindings 1..3 carry the sun shadow map (#2670): depth texture,
    // comparison sampler, and the light matrix + params uniform.
    if (hdr) {
      this.probeSampler = device.createSampler({
        addressModeU: 'repeat', magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear',
      });
      this.probeTexture = this.uploadProbe();
    }
    this.bindGroupLayout = this.device.createBindGroupLayout({
      label: 'environment-bgl',
      entries: [
        ...(hdr ? [
          { binding: 6, visibility: GPUShaderStage.FRAGMENT, texture: {} },
          { binding: 7, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
        ] : []),
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'comparison' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } }, // selectionColorUniform (#5484)
        { binding: 5, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } }, // entity colour table (#6076); vertex: painted depth nudge
      ],
    });
    this.environmentBuffer = this.device.createBuffer({
      label: 'environment-uniforms',
      size: ENVIRONMENT_UNIFORM_SIZE,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.selectionColorUniform = new SelectionColorUniform(this.device);
    // Shadow-sampling resources. The comparison direction mirrors the
    // reverse-Z depth pass (a receiver is lit when its depth is ≥ the stored
    // closest-occluder depth). The dummy 1×1 depth texture is bound whenever
    // no shadow map is active.
    this.shadowSampler = this.device.createSampler({
      label: 'shadow-cmp-sampler',
      compare: 'greater-equal',
      magFilter: 'linear',
      minFilter: 'linear',
    });
    this.shadowUniformBuffer = this.device.createBuffer({
      label: 'shadow-uniforms',
      size: SHADOW_UNIFORM_SIZE,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.dummyShadowTexture = this.device.createTexture({
      label: 'shadow-dummy-depth',
      size: { width: 1, height: 1 },
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.dummyShadowView = this.dummyShadowTexture.createView();
    this.currentShadowView = this.dummyShadowView;
    this.emptyEntityColorTable = this.device.createBuffer({
      label: 'entity-color-table-empty',
      size: 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.entityColorTableBuffer = this.emptyEntityColorTable;
    this.bindGroup = this.buildBindGroup();
    this.updateEnvironment();
  }

  private buildBindGroup(): GPUBindGroup {
    return this.device.createBindGroup({
      label: 'environment-bg',
      layout: this.bindGroupLayout,
      entries: [
        ...(this.probeTexture && this.probeSampler ? [
          { binding: 6, resource: this.probeTexture.createView() },
          { binding: 7, resource: this.probeSampler },
        ] : []),
        { binding: 0, resource: { buffer: this.environmentBuffer } },
        { binding: 1, resource: this.currentShadowView },
        { binding: 2, resource: this.shadowSampler },
        { binding: 3, resource: { buffer: this.shadowUniformBuffer } },
        { binding: 4, resource: { buffer: this.selectionColorUniform.buffer } },
        { binding: 5, resource: { buffer: this.entityColorTableBuffer } },
      ],
    });
  }

  getBindGroupLayout(): GPUBindGroupLayout {
    return this.bindGroupLayout;
  }

  getBindGroup(): GPUBindGroup {
    return this.bindGroup;
  }

  /**
   * Write the global lighting environment uniform buffer. Cheap (224 bytes);
   * called once per frame with the resolved `RenderOptions.environment`.
   */
  updateEnvironment(env?: LightingEnvironment): void {
    if (this.probeSampler && this.levels !== env?.specularMipmaps) {
      const previous = this.probeTexture;
      this.probeTexture = this.uploadProbe(env?.specularMipmaps);
      this.levels = env?.specularMipmaps;
      this.bindGroup = this.buildBindGroup();
      previous?.destroy();
    }
    packEnvironmentUniforms(resolveEnvironment(env), this.environmentScratch);
    this.device.queue.writeBuffer(this.environmentBuffer, 0, this.environmentScratch);
  }

  /** Bind the scene's entity colour table (#6076); null binds the empty one. Rebuilds only on change. */
  setEntityColorTableBuffer(buffer: GPUBuffer | null): void {
    const next = buffer ?? this.emptyEntityColorTable;
    if (next === this.entityColorTableBuffer) return;
    this.entityColorTableBuffer = next;
    this.bindGroup = this.buildBindGroup();
  }

  /**
   * Point the environment bind group at the active shadow depth map (#2670).
   * Pass `null` to fall back to the 1×1 dummy (shadows off). Rebuilds the bind
   * group only when the view actually changes, so a steady enabled/disabled
   * state costs nothing per frame.
   */
  setShadowDepthView(view: GPUTextureView | null): void {
    const next = view ?? this.dummyShadowView;
    if (next === this.currentShadowView) return;
    this.currentShadowView = next;
    this.bindGroup = this.buildBindGroup();
  }

  /** Write the sun shadow uniform (light matrix + params). 96 bytes. */
  updateShadowUniform(data: Float32Array): void {
    this.device.queue.writeBuffer(this.shadowUniformBuffer, 0, data);
  }

  private uploadProbe(levels?: readonly Uint16Array[]): GPUTexture {
    if (levels && (levels.length !== 7 || levels.some((level, i) =>
      level.length !== (256 >> i) * (128 >> i) * 4))) {
      throw new RangeError('Expected seven RGBA16F environment levels from 256×128 to 4×2');
    }
    const texture = this.device.createTexture({
      label: 'Specular environment', format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      size: levels ? [256, 128] : [1, 1], mipLevelCount: levels?.length ?? 1,
    });
    levels?.forEach((data, mipLevel) => {
      const width = 256 >> mipLevel;
      this.device.queue.writeTexture({ texture, mipLevel }, new Uint16Array(data),
        { bytesPerRow: width * 8 }, [width, 128 >> mipLevel]);
    });
    return texture;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.environmentBuffer.destroy();
    this.shadowUniformBuffer.destroy();
    this.selectionColorUniform.destroy();
    this.probeTexture?.destroy();
    this.dummyShadowTexture.destroy();
    this.emptyEntityColorTable.destroy();
  }
}
