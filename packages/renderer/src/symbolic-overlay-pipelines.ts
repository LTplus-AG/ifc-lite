/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * WebGPU pipelines for IfcAnnotation overlays: text labels here, filled regions
 * in `symbolic-fill-pipeline.ts` (re-exported below). Each pipeline is self-contained (owns its own buffers, bind groups,
 * pipeline state, optional atlas texture) and exposes a `render(pass,
 * viewProj)` entry point that the caller invokes from inside an existing
 * RGBA-blended render pass.
 *
 * Triangulation lives in `fill-triangulate.ts` and is shared with the section
 * cut caps: rings are nested by the even-odd rule, holes are bridged in, and
 * the result is ear-clipped.
 */

import { rasterSceneShader } from './shaders/color-transfer.wgsl.js';
import type { AnnotationPickGlyph } from './annotation-picking.js';
import { SymbolicTextAtlas } from './symbolic-text-atlas.js';
import { SYMBOLIC_TEXT_WGSL } from './shaders/symbolic-overlay.wgsl.js';
import type { PickClipState } from './pick-types.js';
import { pointClipped } from './scene-raycaster.js';
import { PIPELINE_CONSTANTS } from './constants.js';
import type { WorldPoint } from './relative-to-eye.js';
import type { InstanceRun } from './instanced-rte.js';
import { packTextRteDeltas, TEXT_RTE_DELTA_FLOATS, TEXT_RTE_DELTA_STRIDE_BYTES } from './symbolic-text-rte.js';
import {
  DEFAULT_TEXT_TARGET_PX,
  TEXT_INSTANCE_STRIDE_BYTES,
  TEXT_UNIFORM_BYTES,
  packSymbolicTextInstances,
  packSymbolicTextUniform,
  type SymbolicTextInput,
} from './symbolic-text-layout.js';
// The fill half lives in its own module (#8767); this path keeps exporting it.
export { SymbolicFillPipeline, type SymbolicFillInput } from './symbolic-fill-pipeline.js';
export type { SymbolicTextInput } from './symbolic-text-layout.js';

// ─── Text pipeline ──────────────────────────────────────────────────────────

export class SymbolicTextPipeline {
  pickGlyphs: AnnotationPickGlyph[] = [];
  private readonly device: GPUDevice;
  private readonly format: GPUTextureFormat;
  private readonly sampleCount: number;
  private readonly atlas: SymbolicTextAtlas;
  private pipeline: GPURenderPipeline | null = null;
  private bindGroupLayout: GPUBindGroupLayout | null = null;
  private uniformBuffer: GPUBuffer | null = null;
  private cornerBuffer: GPUBuffer | null = null;
  private instanceBuffer: GPUBuffer | null = null;
  private rteDeltaBuffer: GPUBuffer | null = null;
  private atlasTexture: GPUTexture | null = null;
  private atlasView: GPUTextureView | null = null;
  private sampler: GPUSampler | null = null;
  private bindGroup: GPUBindGroup | null = null;
  private instanceCount = 0;
  /** CPU-side dynamic delta stream; never derived from f32 instance lanes. */
  private rteDeltaData: Float32Array | null = null;
  private instanceAnchors: Array<WorldPoint | null> = [];
  /**
   * Per glyph, its label's world anchor when the label is section-clipped (#8767), else null. The
   * whole label hides with its anchor, so every glyph of one label carries the same point.
   */
  private instanceClipAnchors: Array<WorldPoint | null> = [];
  private hasClippedGlyphs = false;
  private uploadedAtlasVersion = -1;

  constructor(
    device: GPUDevice,
    presentationFormat: GPUTextureFormat,
    sampleCount: number = 1,
    atlas?: SymbolicTextAtlas,
  ) {
    this.device = device;
    this.format = presentationFormat;
    this.sampleCount = sampleCount;
    this.atlas = atlas ?? new SymbolicTextAtlas();
  }

  /** Expose the atlas so the upload pre-warms glyphs before instance encoding. */
  getAtlas(): SymbolicTextAtlas {
    return this.atlas;
  }

  private init(): void {
    if (this.pipeline) return;

    this.bindGroupLayout = this.device.createBindGroupLayout({
      label: 'symbolic-text-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });

    const module = this.device.createShaderModule({
      label: 'symbolic-text-shader',
      code: rasterSceneShader(SYMBOLIC_TEXT_WGSL, this.format),
    });

    this.pipeline = this.device.createRenderPipeline({
      label: 'symbolic-text-pipeline',
      layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.bindGroupLayout] }),
      vertex: {
        module,
        entryPoint: 'vs_main',
        buffers: [
          // Per-vertex: corner index 0..3 as a u32.
          {
            arrayStride: 4,
            stepMode: 'vertex',
            attributes: [{ shaderLocation: 0, offset: 0, format: 'uint32' }],
          },
          // Per-instance: origin + rightAxis + upAxis + uvBounds + color
          // + anchor + capHeight + billboard + glyphOffsetSize + targetPxOverride.
          {
            arrayStride: TEXT_INSTANCE_STRIDE_BYTES,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 1,  offset: 0,                                         format: 'float32x3' }, // origin
              { shaderLocation: 2,  offset: 3 * 4,                                     format: 'float32x3' }, // rightAxis
              { shaderLocation: 3,  offset: (3 + 3) * 4,                               format: 'float32x3' }, // upAxis
              { shaderLocation: 4,  offset: (3 + 3 + 3) * 4,                           format: 'float32x4' }, // uvBounds
              { shaderLocation: 5,  offset: (3 + 3 + 3 + 4) * 4,                       format: 'float32x4' }, // color
              { shaderLocation: 6,  offset: (3 + 3 + 3 + 4 + 4) * 4,                   format: 'float32x3' }, // anchor
              { shaderLocation: 7,  offset: (3 + 3 + 3 + 4 + 4 + 3) * 4,               format: 'float32'   }, // capHeight
              { shaderLocation: 8,  offset: (3 + 3 + 3 + 4 + 4 + 3 + 1) * 4,           format: 'float32'   }, // billboard
              { shaderLocation: 9,  offset: (3 + 3 + 3 + 4 + 4 + 3 + 1 + 1) * 4,       format: 'float32x4' }, // glyphOffsetSize
              { shaderLocation: 10, offset: (3 + 3 + 3 + 4 + 4 + 3 + 1 + 1 + 4) * 4,   format: 'float32'   }, // targetPxOverride
            ],
          },
          {
            // Per-frame f64-split drawable-minus-camera delta.
            arrayStride: TEXT_RTE_DELTA_STRIDE_BYTES,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 11, offset: 0, format: 'float32x4' },
              { shaderLocation: 12, offset: 4 * 4, format: 'float32x4' },
            ],
          },
        ],
      },
      fragment: {
        module,
        entryPoint: 'fs_main',
        // Matches the main render pass attachments — see SymbolicFillPipeline
        // for the full reasoning.
        targets: [
          {
            format: this.format,
            blend: {
              color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
              alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
            },
            writeMask: GPUColorWrite.ALL,
          },
          { format: 'rgba8unorm', writeMask: 0 },
        ],
      },
      primitive: { topology: 'triangle-strip', cullMode: 'none' },
      depthStencil: {
        format: PIPELINE_CONSTANTS.DEPTH_FORMAT,
        depthWriteEnabled: false,
        // Reverse-Z: see SymbolicFillPipeline.
        depthCompare: 'greater-equal',
        // Decal bias so text labels stay legible when sitting exactly on
        // a wall/floor face (issue #812). Reverse-Z → negative bias.
        depthBias: -4,
        depthBiasSlopeScale: -0.5,
        depthBiasClamp: 0,
      },
      multisample: { count: this.sampleCount },
    });

    // Per-vertex corner buffer: 4 corner indices for the triangle-strip quad.
    // Corner ordering matches the (u, v) decoder in the vertex shader:
    //   0 = BL, 1 = BR, 2 = TL, 3 = TR
    const corners = new Uint32Array([0, 1, 2, 3]);
    this.cornerBuffer = this.device.createBuffer({
      label: 'symbolic-text-corner',
      size: corners.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    this.device.queue.writeBuffer(this.cornerBuffer, 0, corners);

    this.uniformBuffer = this.device.createBuffer({
      label: 'symbolic-text-camera',
      size: TEXT_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    this.sampler = this.device.createSampler({
      label: 'symbolic-text-sampler',
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
      // Atlas glyphs are isolated; clamp keeps neighboring glyphs from
      // bleeding when minified.
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });
  }

  /** Re-upload the atlas to a GPUTexture when its version changes. */
  private syncAtlasTexture(): void {
    if (this.uploadedAtlasVersion === this.atlas.getVersion() && this.atlasTexture) return;

    if (this.atlasTexture) {
      this.atlasTexture.destroy();
      this.atlasTexture = null;
      this.atlasView = null;
    }
    this.atlasTexture = this.device.createTexture({
      label: 'symbolic-text-atlas',
      size: { width: this.atlas.atlasSize, height: this.atlas.atlasSize, depthOrArrayLayers: 1 },
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    const pixels = typeof this.atlas.getPixels === 'function' ? this.atlas.getPixels() : null;
    if (pixels && typeof this.device.queue.writeTexture === 'function') {
      this.device.queue.writeTexture({ texture: this.atlasTexture }, pixels as Uint8ClampedArray<ArrayBuffer>, { bytesPerRow: this.atlas.atlasSize * 4, rowsPerImage: this.atlas.atlasSize }, { width: this.atlas.atlasSize, height: this.atlas.atlasSize });
    } else {
      this.device.queue.copyExternalImageToTexture({ source: this.atlas.canvas, flipY: false }, { texture: this.atlasTexture }, { width: this.atlas.atlasSize, height: this.atlas.atlasSize });
    }
    this.atlasView = this.atlasTexture.createView();
    this.uploadedAtlasVersion = this.atlas.getVersion();
    // Rebuild the bind group with the new texture view.
    this.bindGroup = null;
  }

  private ensureBindGroup(): void {
    if (this.bindGroup) return;
    if (!this.bindGroupLayout || !this.uniformBuffer || !this.atlasView || !this.sampler) return;
    this.bindGroup = this.device.createBindGroup({
      label: 'symbolic-text-bg',
      layout: this.bindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuffer } },
        { binding: 1, resource: this.atlasView },
        { binding: 2, resource: this.sampler },
      ],
    });
  }

  /**
   * Lay out the given text labels into the atlas, encode an instance buffer,
   * and upload to the GPU. Pass an empty array to clear.
   */
  upload(texts: readonly SymbolicTextInput[]): void {
    this.init();

    if (this.instanceBuffer) {
      this.instanceBuffer.destroy();
      this.instanceBuffer = null;
    }
    if (this.rteDeltaBuffer) {
      this.rteDeltaBuffer.destroy();
      this.rteDeltaBuffer = null;
    }
    this.instanceCount = 0;
    this.pickGlyphs = [];
    this.rteDeltaData = null;
    this.instanceAnchors = [];
    this.instanceClipAnchors = [];
    this.hasClippedGlyphs = false;

    if (texts.length === 0) return;

    // Pack glyphs into static instance buffers and upload to the GPU.
    const packed = packSymbolicTextInstances(texts, this.atlas);
    if (packed.instanceCount === 0) return;

    this.pickGlyphs = packed.pickGlyphs;
    this.instanceAnchors = packed.instanceAnchors;
    this.instanceClipAnchors = packed.instanceClipAnchors;
    this.hasClippedGlyphs = packed.hasClippedGlyphs;

    this.instanceBuffer = this.device.createBuffer({
      label: 'symbolic-text-instances',
      size: packed.data.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    this.device.queue.writeBuffer(this.instanceBuffer, 0, packed.data as Float32Array<ArrayBuffer>);
    this.rteDeltaData = new Float32Array(packed.instanceCount * TEXT_RTE_DELTA_FLOATS);
    this.rteDeltaBuffer = this.device.createBuffer({
      label: 'symbolic-text-rte-deltas',
      size: this.rteDeltaData.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    this.device.queue.writeBuffer(this.rteDeltaBuffer, 0, this.rteDeltaData);
    this.instanceCount = packed.instanceCount;
  }

  /** Refresh the per-glyph delta stream; returns the glyph runs to draw (see `packTextRteDeltas`). */
  private updateRteInstanceDeltas(camera: WorldPoint | undefined, clip: PickClipState | null | undefined): InstanceRun[] {
    if (!this.rteDeltaBuffer || !this.rteDeltaData || this.instanceAnchors.length === 0) {
      return [{ first: 0, count: this.instanceCount }];
    }
    // A section-clipped label hides while the model's clip removes its anchor (#8767).
    const clipAnchors = this.instanceClipAnchors;
    const hidden = clip && this.hasClippedGlyphs
      ? (index: number) => { const a = clipAnchors[index]; return !!a && pointClipped(clip, a[0], a[1], a[2]); }
      : undefined;
    const runs = packTextRteDeltas(this.instanceAnchors, camera, this.rteDeltaData, hidden);
    this.device.queue.writeBuffer(this.rteDeltaBuffer, 0, this.rteDeltaData);
    return runs;
  }

  hasGeometry(): boolean { return this.instanceCount > 0; }

  render(
    pass: GPURenderPassEncoder,
    viewProj: Float32Array,
    viewportPxWidth: number,
    viewportPxHeight: number,
    cameraRight: readonly [number, number, number],
    cameraUp: readonly [number, number, number],
    targetGlyphPx: number = DEFAULT_TEXT_TARGET_PX,
    rteViewProj?: Float32Array,
    rteCamera?: readonly [number, number, number],
    /** The frame's model clip, for the section-clipped labels (#8767). */
    clip?: PickClipState | null,
  ): void {
    if (!this.pipeline || !this.uniformBuffer || !this.cornerBuffer || !this.instanceBuffer || !this.rteDeltaBuffer) return;
    if (this.instanceCount === 0) return;
    this.syncAtlasTexture();
    this.ensureBindGroup();
    if (!this.bindGroup) return;

    const uniformData = packSymbolicTextUniform(
      viewProj,
      viewportPxWidth,
      viewportPxHeight,
      cameraRight,
      cameraUp,
      targetGlyphPx,
      rteViewProj,
      rteCamera,
    );
    // RTE text consumes CPU-packed per-instance drawable deltas. Retain the
    // camera split slots above for the established 208-byte uniform ABI.
    const runs = this.updateRteInstanceDeltas(rteViewProj && rteCamera ? rteCamera : undefined, clip);
    this.device.queue.writeBuffer(this.uniformBuffer, 0, uniformData as Float32Array<ArrayBuffer>);

    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.setVertexBuffer(0, this.cornerBuffer);
    pass.setVertexBuffer(1, this.instanceBuffer);
    pass.setVertexBuffer(2, this.rteDeltaBuffer);
    for (const run of runs) pass.draw(4, run.count, 0, run.first);
  }

  destroy(): void {
    if (this.instanceBuffer) this.instanceBuffer.destroy();
    if (this.rteDeltaBuffer) this.rteDeltaBuffer.destroy();
    if (this.cornerBuffer) this.cornerBuffer.destroy();
    if (this.uniformBuffer) this.uniformBuffer.destroy();
    if (this.atlasTexture) this.atlasTexture.destroy();
    this.instanceBuffer = null;
    this.rteDeltaBuffer = null;
    this.rteDeltaData = null;
    this.instanceAnchors = [];
    this.instanceClipAnchors = [];
    this.hasClippedGlyphs = false;
    this.cornerBuffer = null;
    this.uniformBuffer = null;
    this.atlasTexture = null;
    this.atlasView = null;
    this.sampler = null;
    this.bindGroup = null;
    this.bindGroupLayout = null;
    this.pipeline = null;
    this.instanceCount = 0;
    this.pickGlyphs = [];
    this.uploadedAtlasVersion = -1;
  }
}
