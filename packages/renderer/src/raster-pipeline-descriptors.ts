/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Descriptors of the scene raster pipelines that `RenderPipeline` builds from
 * one shader module and pipeline layout: the opaque base, the selection
 * highlight, the alpha-blended transparent pass and the deprecated
 * equal-depth overlay, plus the instanced and quantized vertex stages their
 * variants swap in. Every descriptor targets the same colour, depth and
 * object-id formats and MSAA count as the render-pass attachments.
 */

import { INSTANCED_VERTEX_BUFFERS, MESH_VERTEX_BUFFERS, QUANTIZED_VERTEX_BUFFERS } from './instanced-vertex-layout.js';

/** The attachment formats and MSAA count every scene raster pipeline must match. */
export interface RasterTargets {
    colorFormat: GPUTextureFormat;
    depthFormat: GPUTextureFormat;
    objectIdFormat: GPUTextureFormat;
    sampleCount: number;
}

interface RasterDescriptors {
    opaque: GPURenderPipelineDescriptor;
    selection: GPURenderPipelineDescriptor;
    transparent: GPURenderPipelineDescriptor;
    overlay: GPURenderPipelineDescriptor;
    instancedVertex: GPUVertexState;
    quantizedVertex: GPUVertexState;
}

/** Build the scene raster descriptors; creates no GPU object. */
export function rasterDescriptors(
    shaderModule: GPUShaderModule,
    pipelineLayout: GPUPipelineLayout,
    { colorFormat, depthFormat, objectIdFormat, sampleCount }: RasterTargets,
): RasterDescriptors {
    const opaque: GPURenderPipelineDescriptor = {
        layout: pipelineLayout,
        vertex: {
            module: shaderModule,
            entryPoint: 'vs_main',
            buffers: MESH_VERTEX_BUFFERS, // position, normal, expressId (28 bytes)
        },
        fragment: {
            module: shaderModule,
            entryPoint: 'fs_main',
            targets: [{ format: colorFormat }, { format: objectIdFormat }],
        },
        primitive: {
            topology: 'triangle-list',
            cullMode: 'none', // Disable culling to debug - IFC winding order varies
        },
        depthStencil: {
            format: depthFormat,
            depthWriteEnabled: true,
            depthCompare: 'greater',  // Reverse-Z: greater instead of less
            // The old stencil-based cap needed a "below-plane geometry
            // was drawn here" marker in bit 1; the 2D-polygon-driven cap
            // uses exact silhouettes from SectionCutter instead, so no
            // stencil state is required on the main pipeline.
        },
        // MSAA configuration - must match render pass attachment sample count
        multisample: {
            count: sampleCount,
        },
    };

    // Shared vertex stage for both instanced pipelines (opaque + transparent):
    // vs_instanced + a SECOND vertex buffer (slot 1, stepMode 'instance')
    // carrying the per-occurrence record. The layout is shared with the
    // selection mask (instanced-vertex-layout.ts, #5745).
    const instancedVertex: GPUVertexState = {
        module: shaderModule,
        entryPoint: 'vs_instanced',
        buffers: INSTANCED_VERTEX_BUFFERS,
    };

    const selection: GPURenderPipelineDescriptor = {
        layout: pipelineLayout,
        vertex: {
            module: shaderModule,
            entryPoint: 'vs_main',
            buffers: MESH_VERTEX_BUFFERS,
        },
        fragment: {
            module: shaderModule,
            entryPoint: 'fs_main',
            targets: [{ format: colorFormat }, { format: objectIdFormat }],
        },
        primitive: {
            topology: 'triangle-list',
            cullMode: 'none',
        },
        depthStencil: {
            format: depthFormat,
            depthWriteEnabled: false,  // Don't overwrite depth - selected objects render on top of existing depth
            depthCompare: 'greater-equal',  // Allow rendering at same depth, but still respect objects in front
            // No extra highlight bias. Its canonical upload matches the base.
            // Same shared origin and f32 reconstruction as its base, so
            // it sits exactly coincident and 'greater-equal' draws it on top
            // without a bias. A bias here would x-ray the highlight through
            // neighbouring geometry and spike at grazing angles.
            depthBias: 0,
            depthBiasSlopeScale: 0,
        },
        // MSAA configuration - must match render pass attachment sample count
        multisample: {
            count: sampleCount,
        },
    };

    // Same shader as the opaque pipeline, but with alpha blending.
    const transparent: GPURenderPipelineDescriptor = {
        layout: pipelineLayout,
        vertex: {
            module: shaderModule,
            entryPoint: 'vs_main',
            buffers: MESH_VERTEX_BUFFERS,
        },
        fragment: {
            module: shaderModule,
            entryPoint: 'fs_main',
            targets: [{
                format: colorFormat,
                blend: {
                    color: {
                        srcFactor: 'src-alpha',
                        dstFactor: 'one-minus-src-alpha',
                    },
                    alpha: {
                        srcFactor: 'one',
                        dstFactor: 'one-minus-src-alpha',
                    },
                },
            }, { format: objectIdFormat }],
        },
        primitive: {
            topology: 'triangle-list',
            cullMode: 'none',
        },
        depthStencil: {
            format: depthFormat,
            depthWriteEnabled: false,  // Don't write depth for transparent objects
            depthCompare: 'greater',   // Still test depth to respect opaque objects
        },
        // MSAA configuration - must match render pass attachment sample count
        multisample: {
            count: sampleCount,
        },
    };

    // Equal-depth overlay (#6076: see RenderPipeline.getOverlayPipeline).
    const overlay: GPURenderPipelineDescriptor = {
        layout: pipelineLayout,
        vertex: {
            module: shaderModule,
            entryPoint: 'vs_main',
            buffers: MESH_VERTEX_BUFFERS,
        },
        fragment: {
            module: shaderModule,
            entryPoint: 'fs_main',
            targets: [
                {
                    format: colorFormat,
                    blend: {
                        color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' },
                        alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
                    },
                },
                { format: objectIdFormat },
            ],
        },
        primitive: {
            topology: 'triangle-list',
            cullMode: 'none',
        },
        depthStencil: {
            format: depthFormat,
            depthWriteEnabled: false,
            depthCompare: 'equal',  // Only draw where depth matches exactly (same geometry)
        },
        multisample: {
            count: sampleCount,
        },
    };

    // The 12-byte lattice-quantized vertex stage (#1682).
    const quantizedVertex: GPUVertexState = { module: shaderModule, entryPoint: 'vs_main_quantized', buffers: QUANTIZED_VERTEX_BUFFERS };

    return { opaque, selection, transparent, overlay, instancedVertex, quantizedVertex };
}

/**
 * The textured-mesh pipeline (#961): the opaque pipeline's depth, MSAA and
 * both colour targets (including the object-id picking target), plus a UV lane
 * at location 12 on a 36-byte vertex.
 */
export function texturedDescriptor(
    texturedModule: GPUShaderModule,
    layout: GPUPipelineLayout,
    { colorFormat, depthFormat, objectIdFormat, sampleCount }: RasterTargets,
): GPURenderPipelineDescriptor {
    return {
        label: 'textured-pipeline',
        layout,
        vertex: {
            module: texturedModule, entryPoint: 'vs_main',
            buffers: [{
                arrayStride: 36,
                attributes: [
                    { shaderLocation: 0, offset: 0, format: 'float32x3' },
                    { shaderLocation: 1, offset: 12, format: 'float32x3' },
                    { shaderLocation: 2, offset: 24, format: 'uint32' },
                    { shaderLocation: 12, offset: 28, format: 'float32x2' },
                ],
            }],
        },
        fragment: { module: texturedModule, entryPoint: 'fs_main', targets: [{ format: colorFormat }, { format: objectIdFormat }] },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
        depthStencil: { format: depthFormat, depthWriteEnabled: true, depthCompare: 'greater' },
        multisample: { count: sampleCount },
    };
}
