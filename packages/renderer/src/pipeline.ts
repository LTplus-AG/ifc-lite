/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { sectionExclusions } from './section-exclusions.js';
/**
 * WebGPU render pipeline setup
 */

import { WebGPUDevice } from './device.js';
import { OpaqueVisibilityPass } from './opaque-visibility-pass.js';
import { RasterPipelineVariants } from './raster-pipeline-variants.js';
import type { OpaqueDrawVariants, OpaqueDrawKind, OpaqueDrawMode } from './opaque-draw-variants.js';
import { packClipBox } from './clip-box.js';
import { MESH_FLAGS_BYTE_OFFSET, MESH_UNIFORM_BYTES, MESH_UNIFORM_FLOATS } from './mesh-rte-uniforms.js';
import { packMeshMaterial } from './mesh-material.js';
import type { LightingEnvironment } from './environment.js';
import type { SelectionColorUniform } from './overlay-theme-uniforms.js';
import { PipelineAttachments, readMaxSampleCount } from './pipeline-attachments.js';
import { PipelineEnvironment } from './pipeline-environment.js';

export class RenderPipeline {
    readonly visibility: OpaqueVisibilityPass;
    /** Discard-free / no-object-id twins of the opaque pipelines (opaque-draw-variants.ts). */
    readonly opaqueVariants: OpaqueDrawVariants;
    private device: GPUDevice;
    private readonly variants: RasterPipelineVariants;
    private readonly attachments: PipelineAttachments;
    private readonly environment: PipelineEnvironment;
    private readonly colorFormat: GPUTextureFormat;
    private readonly depthFormat: GPUTextureFormat;
    private readonly sampleCount: number;
    private uniformBuffer: GPUBuffer;
    private bindGroup: GPUBindGroup;
    private bindGroupLayout: GPUBindGroupLayout;  // Explicit layout shared between pipelines
    readonly selectionColorUniform: SelectionColorUniform; // (#5484) — Renderer.setOverlayTheme writes it via .update()

    constructor(device: WebGPUDevice, width: number = 1, height: number = 1, colorFormat = device.getFormat()) {
        this.device = device.getDevice();
        this.colorFormat = colorFormat;

        // Check MSAA support and adjust sample count
        // 4x MSAA provides good anti-aliasing for thin geometry
        this.sampleCount = Math.min(4, readMaxSampleCount(this.device.limits));
        this.visibility = new OpaqueVisibilityPass(this.device, this.sampleCount, () => sectionExclusions(this.device).bindGroup);
        this.attachments = new PipelineAttachments(this.device, width, height, this.colorFormat, this.sampleCount);
        this.depthFormat = this.attachments.getDepthFormat();

        // Per-draw mesh uniform: camera, model, colour, material, section/clip, quant params,
        // the appended RTE frame and overrideParams (MESH_UNIFORM_OFFSET, mesh-rte-uniforms.ts).
        this.uniformBuffer = this.device.createBuffer({
            size: this.getUniformBufferSize(), // keep in lockstep with the WGSL Uniforms struct
            usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });

        // Create explicit bind group layout (shared between main and selection pipelines)
        this.bindGroupLayout = this.device.createBindGroupLayout({
            entries: [
                {
                    binding: 0,
                    visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
                    buffer: { type: 'uniform' },
                },
            ],
        });

        this.environment = new PipelineEnvironment(this.device, this.colorFormat === 'rgba16float');
        this.selectionColorUniform = this.environment.selectionColorUniform;
        sectionExclusions(this.device).retain();

        this.variants = new RasterPipelineVariants(this.device, this.visibility, this.bindGroupLayout, this.environment.getBindGroupLayout(), {
            colorFormat: this.colorFormat,
            depthFormat: this.depthFormat,
            objectIdFormat: this.attachments.getObjectIdFormat(),
            sampleCount: this.sampleCount,
        });
        this.opaqueVariants = this.variants.opaqueVariants;

        // Create bind group using the explicit bind group layout
        this.bindGroup = this.device.createBindGroup({
            layout: this.bindGroupLayout,
            entries: [
                {
                    binding: 0,
                    resource: { buffer: this.uniformBuffer },
                },
            ],
        });
    }

    /**
     * Update uniform buffer with camera matrices, PBR material, section plane, and selection state
     */
    updateUniforms(
        viewProj: Float32Array,
        model: Float32Array,
        color?: [number, number, number, number],
        material?: { metallic?: number; roughness?: number },
        sectionPlane?: { normal: [number, number, number]; distance: number; enabled: boolean; flipped?: boolean },
        isSelected?: boolean,
        clipBox?: { min: [number, number, number]; max: [number, number, number]; enabled: boolean }
    ): void {
        // Create buffer with proper alignment:
        // viewProj (16) + model (16) + baseColor (4) + metallicRoughness (2) + padding (2)
        // + sectionPlane/flags/clip (16) + quant(4) + RTE frame/origin/camera(32) + overrideParams(4) = 96 floats.
        const buffer = new Float32Array(MESH_UNIFORM_FLOATS);
        const flagBuffer = new Uint32Array(buffer.buffer, MESH_FLAGS_BYTE_OFFSET, 4); // flags at byte 176

        // viewProj: mat4x4<f32> at offset 0 (16 floats)
        buffer.set(viewProj, 0);

        // model: mat4x4<f32> at offset 16 (16 floats)
        buffer.set(model, 16);

        // baseColor: vec4<f32> at offset 32 (4 floats)
        if (color) {
            buffer.set(color, 32);
        } else {
            // Default white color
            buffer.set([1.0, 1.0, 1.0, 1.0], 32);
        }

        // metallicRoughness: vec2<f32> at offset 36 (2 floats) + padding
        packMeshMaterial(buffer, color?.[3], material);

        // sectionPlane: vec4<f32> at offset 40 (4 floats - normal xyz + distance w)
        if (sectionPlane) {
            buffer[40] = sectionPlane.normal[0];
            buffer[41] = sectionPlane.normal[1];
            buffer[42] = sectionPlane.normal[2];
            buffer[43] = sectionPlane.distance;
        }

        // clipBoxMin / clipBoxMax: vec4<f32> at float offsets 48 / 52 (xyz + pad);
        // returns the flags.y clip-enabled bit (or 0).
        const clipBit = packClipBox(clipBox, buffer, 48);

        // flags: vec4<u32> at offset 44 (4 u32 - using flagBuffer view)
        // flags.y packs: bit 0 = sectionEnabled, bit 1 = sectionFlipped, bit 2 = clipBoxEnabled.
        flagBuffer[0] = isSelected ? 1 : 0;
        flagBuffer[1] =
            (sectionPlane?.enabled ? 1 : 0) |
            (sectionPlane?.flipped ? 2 : 0) |
            clipBit;
        flagBuffer[2] = 0;                             // unused since #5746, kept for layout
        flagBuffer[3] = 0;                             // unused since #5746, kept for layout

        // Write the buffer
        this.device.queue.writeBuffer(this.uniformBuffer, 0, buffer);
    }

    /** Validate BOTH variants before admitting quantized batches. A synchronous
     * createRenderPipeline result is not proof that GPU validation succeeded.
     * #7655: an async completion belongs only to this live device lifetime. */
    ensureQuantizedPipelines(): Promise<boolean> {
        return this.variants.ensureQuantizedPipelines();
    }

    /** Cache-only reader for the quantized variants (see ensureQuantizedPipelines); `'overlay'` is never built since #6076. */
    getQuantizedPipelineVariant(kind: 'opaque' | 'transparent' | 'overlay'): GPURenderPipeline | null {
        return this.variants.getQuantizedPipelineVariant(kind);
    }

    private lastRawData: Float32Array | null = null;
    private lastRawFlagsView: Uint32Array | null = null;

    writeRawUniforms(data: Float32Array, extraFlagsX = 0): void {
        if (extraFlagsX === 0) {
            this.device.queue.writeBuffer(this.uniformBuffer, 0, data);
            return;
        }
        // OR extra bits into flags.x (u32 at byte 176) for this synchronous upload
        // and restore immediately so the caller's shared template stays unchanged.
        if (this.lastRawData !== data) {
            const view = new Uint32Array(data.buffer, data.byteOffset + MESH_FLAGS_BYTE_OFFSET, 1);
            this.lastRawData = data;
            this.lastRawFlagsView = view;
        }
        const flagsView = this.lastRawFlagsView!;
        const baseFlagsX = flagsView[0];
        flagsView[0] = (baseFlagsX | extraFlagsX) >>> 0;
        try {
            this.device.queue.writeBuffer(this.uniformBuffer, 0, data);
        } finally {
            flagsView[0] = baseFlagsX;
        }
    }

    /**
     * Write the global lighting environment uniform buffer. Cheap (240 bytes);
     * called once per frame with the resolved `RenderOptions.environment`.
     */
    updateEnvironment(env?: LightingEnvironment, eye?: readonly number[]): void {
        this.environment.updateEnvironment(env, eye);
    }

    /** Base opaque descriptor + group(1) layout for the draw-stream pipelines (draw-stream.ts). */
    getStreamBase(): { descriptor: GPURenderPipelineDescriptor; environmentLayout: GPUBindGroupLayout; colorFormat: GPUTextureFormat; depthFormat: GPUTextureFormat; sampleCount: number } { return { descriptor: this.variants.streamBaseDescriptor, environmentLayout: this.environment.getBindGroupLayout(), colorFormat: this.colorFormat, depthFormat: this.depthFormat, sampleCount: this.sampleCount }; }
    /** Lighting-environment bind group — set at group(1) once per render pass. */
    getEnvironmentBindGroup(): GPUBindGroup {
        return this.environment.getBindGroup();
    }

    /** Bind the scene's entity colour table (#6076); null binds the empty one. Rebuilds only on change. */
    setEntityColorTableBuffer(buffer: GPUBuffer | null): void {
        this.environment.setEntityColorTableBuffer(buffer);
    }

    /**
     * Point the environment bind group at the active shadow depth map (#2670).
     * Pass `null` to fall back to the 1×1 dummy (shadows off). Rebuilds the bind
     * group only when the view actually changes, so a steady enabled/disabled
     * state costs nothing per frame.
     */
    setShadowDepthView(view: GPUTextureView | null): void {
        this.environment.setShadowDepthView(view);
    }

    /** Write the sun shadow uniform (light matrix + params). 96 bytes. */
    updateShadowUniform(data: Float32Array): void {
        this.environment.updateShadowUniform(data);
    }

    /**
     * Check if resize is needed
     */
    needsResize(width: number, height: number): boolean {
        return this.attachments.needsResize(width, height);
    }

    /**
     * Resize depth texture
     */
    resize(width: number, height: number): void {
        this.attachments.resize(width, height);
    }

    getPipeline(): GPURenderPipeline {
        return this.variants.opaque;
    }

    /** An opaque draw of `kind` under this frame's `mode`: its ready twin (opaque-draw-variants.ts), else the base pipeline. */
    opaquePipeline(kind: OpaqueDrawKind, mode: OpaqueDrawMode, allowBuild = true): GPURenderPipeline {
        const { instanced, opaque } = this.variants;
        const base = kind === 'instanced' ? instanced : kind === 'quantized' ? this.variants.getQuantizedPipelineVariant('opaque') ?? opaque : opaque;
        return this.opaqueVariants.get(kind, mode, allowBuild) ?? base;
    }

    /** GPU-instancing pipeline (template vertex buffer at slot 0 + per-instance buffer at slot 1). */
    getInstancedPipeline(): GPURenderPipeline {
        return this.variants.instanced;
    }

    getInstancedTransparentPipeline(): GPURenderPipeline | null {
        return this.variants.getInstancedTransparentPipeline();
    }

    getTexturedSelectionPipeline(): GPURenderPipeline { return this.variants.getTexturedSelectionPipeline(); }

    getSelectionPipeline(): GPURenderPipeline { return this.variants.getSelectionPipeline(); }

    /** The highlight draw of a colour batch (#10264 S3). The quantized one is built on first ask, outside the admission probe; null until then. */
    getBatchSelectionPipeline(quantized: boolean, onReady?: () => void): GPURenderPipeline | null {
        return this.variants.getBatchSelectionPipeline(quantized, onReady);
    }

    getTransparentPipeline(): GPURenderPipeline { return this.variants.getTransparentPipeline(); }

    /**
     * The X-Ray ghost pipeline, or null until it is built: the first call starts
     * the async build and `onReady` runs when it lands. A failed build leaves
     * ghosts on the transparent pipeline.
     */
    getGhostPipeline(quantized: boolean, onReady: () => void): GPURenderPipeline | null {
        return this.variants.getGhostPipeline(quantized, onReady);
    }

    /** @deprecated Unused since #6076 (overrides shade from the entity colour table). TODO(remove-by: next major, #6076) */
    getOverlayPipeline(): GPURenderPipeline {
        return this.variants.getOverlayPipeline();
    }

    /** Textured-mesh pipeline (#961). */
    getTexturedPipeline(): GPURenderPipeline { return this.variants.getTexturedPipeline(); }

    /**
     * Create a bind group for a textured mesh (#961): the mesh's own uniform
     * buffer at binding 0, plus its albedo texture view + sampler at 1 & 2.
     */
    createTexturedBindGroup(
        uniformBuffer: GPUBuffer,
        textureView: GPUTextureView,
        sampler: GPUSampler,
    ): GPUBindGroup {
        return this.device.createBindGroup({
            layout: this.variants.texturedBindGroupLayout,
            entries: [
                { binding: 0, resource: { buffer: uniformBuffer } },
                { binding: 1, resource: textureView },
                { binding: 2, resource: sampler },
            ],
        });
    }

    getDepthTexture(): GPUTexture {
        return this.attachments.getDepthTexture();
    }

    getDepthTextureView(): GPUTextureView {
        return this.attachments.getDepthTextureView();
    }

    /** Depth-only view (for sampling as texture_depth_* in shaders). */
    getDepthOnlyTextureView(): GPUTextureView {
        return this.attachments.getDepthOnlyTextureView();
    }

    /** Stencil-only view (for sampling stencil in the cap fill pass). */
    getStencilTextureView(): GPUTextureView {
        return this.attachments.getStencilTextureView();
    }

    getDepthFormat(): GPUTextureFormat {
        return this.attachments.getDepthFormat();
    }

    getObjectIdTextureView(): GPUTextureView {
        return this.attachments.getObjectIdTextureView();
    }

    /** Screen-sized attachments this pipeline owns, for render-target telemetry. */
    renderTargets(): (GPUTexture | null)[] {
        return [...this.attachments.renderTargets(), this.visibility.renderTarget()];
    }

    /**
     * Get multisample texture view (for MSAA rendering)
     */
    getMultisampleTextureView(): GPUTextureView | null {
        return this.attachments.getMultisampleTextureView();
    }

    /**
     * Get sample count
     */
    getSampleCount(): number {
        return this.attachments.getSampleCount();
    }

    getBindGroup(): GPUBindGroup {
        return this.bindGroup;
    }

    getBindGroupLayout(): GPUBindGroupLayout {
        return this.bindGroupLayout;
    }

    getUniformBufferSize(): number {
        // 96 floats * 4 bytes: legacy material/clip/quant fields plus appended
        // RTE view-projection, drawable high/low lanes and overrideParams. Must match WGSL and
        // renderer's uniformScratch length.
        return MESH_UNIFORM_BYTES;
    }

    private destroyed = false;

    /**
     * Destroy all GPU resources held by this pipeline.
     * After calling this method the pipeline is no longer usable.
     * Safe to call multiple times.
     */
    destroy(): void {
        this.visibility.destroy();
        this.variants.destroy();
        if (this.destroyed) return;
        this.destroyed = true;
        this.attachments.destroy();
        this.uniformBuffer.destroy();
        this.environment.destroy();
        sectionExclusions(this.device).release();
    }
}
