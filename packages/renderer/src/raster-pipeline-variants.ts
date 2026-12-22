/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { withSectionExclusions } from './section-exclusions.js';
import type { OpaqueVisibilityPass } from './opaque-visibility-pass.js';
import { rasterSceneShader } from './shaders/color-transfer.wgsl.js';
import { mainShaderSource } from './shaders/main.wgsl.js';
import { ghostShaderSource } from './shaders/ghost.wgsl.js';
import { TEXTURED_HIGHLIGHT_VERTEX_BUFFERS } from './instanced-vertex-layout.js';
import { rasterDescriptors, texturedDescriptor, type RasterTargets } from './raster-pipeline-descriptors.js';
import { OpaqueDrawVariants } from './opaque-draw-variants.js';
import { opaqueFastShaderSource } from './shaders/main-opaque-fast.wgsl.js';
import { texturedShaderSource } from './shaders/textured.wgsl.js';

/** Compiled scene pipelines and their lazy variants for one device lifetime. */
export class RasterPipelineVariants {
    readonly opaque: GPURenderPipeline;
    readonly instanced: GPURenderPipeline;
    readonly opaqueVariants: OpaqueDrawVariants;
    readonly texturedBindGroupLayout: GPUBindGroupLayout;
    private readonly descriptors: ReturnType<typeof rasterDescriptors>;
    private destroyed = false;
    private quantizedEnabled = true;
    private instancedTransparentPipeline: GPURenderPipeline | null = null;  // instanced pipeline with alpha blend (lens/x-ray/compare overlays); lazily built, null if unbuilt/rejected
    private quantizedPipelines: Partial<Record<'opaque' | 'transparent' | 'overlay' | 'selection', GPURenderPipeline>> = {};
    private quantizedSelectionBuilding = false;
    private readonly ghostPipelines = new Map<boolean, GPURenderPipeline | null>();
    private instancedTransparentPipelineTried = false;  // built-or-failed once; don't retry a rejecting backend every frame
    private texturedSelectionPipeline: GPURenderPipeline | null = null;
    private selectionPipeline: GPURenderPipeline | null = null;  // Pipeline for selected meshes (lazy)
    private transparentPipeline: GPURenderPipeline | null = null;  // Pipeline for transparent meshes (lazy)
    private overlayPipeline: GPURenderPipeline | null = null;  // deprecated equal-depth overlay (#6076); built only if getOverlayPipeline() is called
    private texturedPipeline: GPURenderPipeline | null = null;  // Pipeline for textured meshes (#961, lazy)

    constructor(
        private readonly device: GPUDevice,
        private readonly visibility: OpaqueVisibilityPass,
        bindGroupLayout: GPUBindGroupLayout,
        private readonly environmentLayout: GPUBindGroupLayout,
        private readonly targets: RasterTargets,
    ) {
        const shaderModule = device.createShaderModule({
            code: rasterSceneShader(mainShaderSource, targets.colorFormat),
        });
        const pipelineLayout = device.createPipelineLayout({
            bindGroupLayouts: withSectionExclusions(device, [bindGroupLayout, environmentLayout]),
        });
        this.descriptors = rasterDescriptors(shaderModule, pipelineLayout, targets);
        const { opaque, instancedVertex, quantizedVertex } = this.descriptors;

        // Extra synchronous builds at startup can lose the device on SwiftShader.
        this.opaque = visibility.create(opaque);
        this.instanced = visibility.create({ ...opaque, vertex: instancedVertex });
        this.opaqueVariants = new OpaqueDrawVariants(device, rasterSceneShader(opaqueFastShaderSource, targets.colorFormat), {
            flat: opaque,
            quantized: { ...opaque, vertex: quantizedVertex },
            instanced: { ...opaque, vertex: instancedVertex },
        });

        // Textured meshes add an albedo texture and sampler to group 0 (#961).
        this.texturedBindGroupLayout = this.device.createBindGroupLayout({
            label: 'textured-bgl',
            entries: [
                {
                    binding: 0,
                    visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
                    buffer: { type: 'uniform' },
                },
                { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
                { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
            ],
        });
    }

    get streamBaseDescriptor(): GPURenderPipelineDescriptor {
        return this.descriptors.opaque;
    }

    getSelectionPipeline(): GPURenderPipeline {
        return this.selectionPipeline ??= this.visibility.create(this.descriptors.selection);
    }

    getTexturedSelectionPipeline(): GPURenderPipeline {
        const { selection } = this.descriptors;
        return this.texturedSelectionPipeline ??= this.visibility.create({
            ...selection,
            vertex: { ...selection.vertex, buffers: TEXTURED_HIGHLIGHT_VERTEX_BUFFERS },
        });
    }

    getTransparentPipeline(): GPURenderPipeline {
        return this.transparentPipeline ??= this.visibility.create(this.descriptors.transparent);
    }

    getOverlayPipeline(): GPURenderPipeline {
        return this.overlayPipeline ??= this.visibility.create(this.descriptors.overlay);
    }

    getTexturedPipeline(): GPURenderPipeline {
        if (this.texturedPipeline) return this.texturedPipeline;
        const source = rasterSceneShader(texturedShaderSource, this.targets.colorFormat);
        const module = this.device.createShaderModule({ label: 'textured-shader', code: source });
        const layout = this.device.createPipelineLayout({
            bindGroupLayouts: withSectionExclusions(this.device, [this.texturedBindGroupLayout, this.environmentLayout]),
        });
        this.texturedPipeline = this.visibility.create(texturedDescriptor(module, layout, this.targets), source);
        return this.texturedPipeline;
    }

    getInstancedTransparentPipeline(): GPURenderPipeline | null {
        // Lazy build on first request (when an overlay first makes an instanced
        // occurrence translucent). Kept off the init path so a fragile backend that
        // can't build it doesn't lose the device at startup. Tried once.
        if (!this.instancedTransparentPipelineTried) {
            this.instancedTransparentPipelineTried = true;
            // WebGPU reports pipeline *validation* errors asynchronously via an
            // error scope, NOT as a synchronous throw — the try/catch alone only
            // catches device-loss / OOM-style failures. Wrap the build in a
            // validation scope so a pipeline that fails validation is nulled
            // instead of being used (broken) for instanced blending. (#1238 review)
            this.device.pushErrorScope('validation');
            try {
                const { transparent, instancedVertex } = this.descriptors;
                this.instancedTransparentPipeline = this.visibility.create({ ...transparent, vertex: instancedVertex });
            } catch (err) {
                console.warn('[RenderPipeline] transparent instanced pipeline unavailable; instanced overlays will not blend:', err);
                this.instancedTransparentPipeline = null;
            }
            this.device.popErrorScope().then((error) => {
                if (error) {
                    console.warn('[RenderPipeline] transparent instanced pipeline failed validation; instanced overlays will not blend:', error.message);
                    this.instancedTransparentPipeline = null;
                }
            }).catch(() => { /* swallow-ok: device lost while popping validation scope; pipeline is already unusable */ });
        }
        return this.instancedTransparentPipeline;
    }

    private createQuantized(kind: 'opaque' | 'transparent' | 'selection'): Promise<GPURenderPipeline> {
        return this.visibility.createAsync({ ...this.descriptors[kind], vertex: this.descriptors.quantizedVertex });
    }

    /** Validate BOTH variants before admitting quantized batches. A synchronous
     * createRenderPipeline result is not proof that GPU validation succeeded.
     * #7655: an async completion belongs only to this live device lifetime. */
    async ensureQuantizedPipelines(): Promise<boolean> {
        if (this.destroyed || !this.quantizedEnabled) return false;
        const kinds = ['opaque', 'transparent'] as const;
        try {
            for (const kind of kinds) {
                if (!this.quantizedPipelines[kind]) {
                    const pipeline = await this.createQuantized(kind);
                    if (this.destroyed) return false;
                    this.quantizedPipelines[kind] = pipeline;
                }
            }
            return true;
        } catch (err) {
            if (this.destroyed) return false;
            console.warn('[Pipeline] quantized pipeline validation failed; staying on f32 vertices:', err);
            this.quantizedEnabled = false;
            return false;
        }
    }

    /** Cache-only reader for the quantized variants (see ensureQuantizedPipelines); `'overlay'` is never built since #6076. */
    getQuantizedPipelineVariant(kind: 'opaque' | 'transparent' | 'overlay'): GPURenderPipeline | null {
        return this.quantizedPipelines[kind] ?? null;
    }

    /** The highlight draw of a colour batch (#10264 S3). The quantized one is built on first ask, outside the admission probe; null until then. */
    getBatchSelectionPipeline(quantized: boolean, onReady?: () => void): GPURenderPipeline | null {
        if (!quantized) return this.getSelectionPipeline();
        if (!this.quantizedPipelines.selection && !this.quantizedSelectionBuilding && this.quantizedEnabled) {
            this.quantizedSelectionBuilding = true;
            this.createQuantized('selection').then((pipeline) => {
                if (this.destroyed) return;
                this.quantizedPipelines.selection = pipeline;
                onReady?.();
            }, (err) => console.warn('[Pipeline] quantized selection pipeline build failed; quantized batches keep highlight copies:', err));
        }
        return this.quantizedPipelines.selection ?? null;
    }

    /**
     * The X-Ray ghost pipeline, or null until it is built: the first call starts
     * the async build and `onReady` runs when it lands. A failed build leaves
     * ghosts on the transparent pipeline.
     */
    getGhostPipeline(quantized: boolean, onReady: () => void): GPURenderPipeline | null {
        if (!this.ghostPipelines.has(quantized)) {
            this.ghostPipelines.set(quantized, null);
            const { transparent, quantizedVertex } = this.descriptors;
            const source = rasterSceneShader(ghostShaderSource, this.targets.colorFormat);
            this.visibility.createAsync({
                ...transparent,
                ...(quantized && { vertex: quantizedVertex }),
                fragment: { ...transparent.fragment!, module: this.device.createShaderModule({ code: source }) },
            }, source).then(
                (pipeline) => { this.ghostPipelines.set(quantized, pipeline); onReady(); },
                (err) => console.warn('[Pipeline] ghost pipeline build failed; X-Ray ghosts stay on the transparent pipeline:', err),
            );
        }
        return this.ghostPipelines.get(quantized) ?? null;
    }

    destroy(): void {
        this.opaqueVariants.destroy();
        if (this.destroyed) return;
        this.destroyed = true;
        this.quantizedEnabled = false;
        this.quantizedPipelines = {};
    }
}
