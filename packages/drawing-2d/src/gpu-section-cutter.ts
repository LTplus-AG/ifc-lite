/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * GPU Section Cutter - WebGPU compute shader for fast section cutting
 *
 * Accelerates triangle-plane intersection using parallel GPU computation.
 * Falls back to CPU implementation when WebGPU is not available.
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { CutSegment, SectionPlaneConfig } from './types.js';
import { SECTION_CUT_SHADER } from './gpu-section-cut-shader.js';
import { collectTriangles, createPlaneData, parseSegments } from './gpu-section-cut-buffers.js';

// ═══════════════════════════════════════════════════════════════════════════
// GPU SECTION CUTTER CLASS
// ═══════════════════════════════════════════════════════════════════════════

interface GPUResources {
  pipeline: GPUComputePipeline;
  triangleBuffer: GPUBuffer;
  planeBuffer: GPUBuffer;
  segmentBuffer: GPUBuffer;
  countBuffer: GPUBuffer;
  readbackBuffer: GPUBuffer;
  countReadbackBuffer: GPUBuffer;
  bindGroup: GPUBindGroup;
  maxTriangles: number;
  maxSegments: number;
}

export class GPUSectionCutter {
  private device: GPUDevice;
  private resources: GPUResources | null = null;

  constructor(device: GPUDevice) {
    this.device = device;
  }

  /**
   * Initialize GPU resources for a given maximum triangle count
   */
  async initialize(maxTriangles: number): Promise<void> {
    // Free any previously-allocated buffers before reallocating (e.g. when
    // cutMeshes() grows capacity), otherwise the old GPU buffer set leaks.
    if (this.resources) {
      this.resources.triangleBuffer.destroy();
      this.resources.planeBuffer.destroy();
      this.resources.segmentBuffer.destroy();
      this.resources.countBuffer.destroy();
      this.resources.readbackBuffer.destroy();
      this.resources.countReadbackBuffer.destroy();
      this.resources = null;
    }

    const maxSegments = maxTriangles; // At most one segment per triangle

    // Create shader module
    const shaderModule = this.device.createShaderModule({
      code: SECTION_CUT_SHADER,
    });

    // Create compute pipeline
    const pipeline = this.device.createComputePipeline({
      layout: 'auto',
      compute: {
        module: shaderModule,
        entryPoint: 'main',
      },
    });

    // Triangle buffer (input)
    // WGSL std layout for `struct Triangle { v0,v1,v2: vec3<f32>; entityId: u32 }`:
    // each vec3<f32> occupies 16 bytes (12 data + 4 align pad), and entityId (u32)
    // lands in the last vec3's trailing pad slot at byte 44 → 48-byte (12-float)
    // stride. (Not 64: there is no member forcing the struct past 48.)
    const triangleBufferSize = maxTriangles * 48;
    const triangleBuffer = this.device.createBuffer({
      size: triangleBufferSize,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });

    // Plane uniform buffer
    const planeBuffer = this.device.createBuffer({
      size: 32, // normal (vec3) + distance + axisU + axisV + flipU + triangleCount = 32 bytes
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    // Segment buffer (output)
    // Each segment: 2 vec3 + 2 vec2 + 2 u32 = 64 bytes
    const segmentBufferSize = maxSegments * 64;
    const segmentBuffer = this.device.createBuffer({
      size: segmentBufferSize,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });

    // Atomic counter buffer
    const countBuffer = this.device.createBuffer({
      size: 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });

    // Readback buffers
    const readbackBuffer = this.device.createBuffer({
      size: segmentBufferSize,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });

    const countReadbackBuffer = this.device.createBuffer({
      size: 4,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });

    // Create bind group
    const bindGroup = this.device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: triangleBuffer } },
        { binding: 1, resource: { buffer: planeBuffer } },
        { binding: 2, resource: { buffer: segmentBuffer } },
        { binding: 3, resource: { buffer: countBuffer } },
      ],
    });

    this.resources = {
      pipeline,
      triangleBuffer,
      planeBuffer,
      segmentBuffer,
      countBuffer,
      readbackBuffer,
      countReadbackBuffer,
      bindGroup,
      maxTriangles,
      maxSegments,
    };
  }

  /**
   * Cut meshes using GPU compute shader
   */
  async cutMeshes(
    meshes: MeshData[],
    config: SectionPlaneConfig
  ): Promise<CutSegment[]> {
    if (!this.resources) {
      throw new Error('GPU resources not initialized. Call initialize() first.');
    }

    // Collect all triangles with entity info
    const triangleData = collectTriangles(meshes.filter(mesh => !config.sectionExcludedIds?.has(mesh.expressId)));
    const triangleCount = triangleData.count;

    if (triangleCount === 0) {
      return [];
    }

    // Ensure we have enough buffer space
    if (triangleCount > this.resources.maxTriangles) {
      await this.initialize(triangleCount * 2);
    }

    // Capture resources reference after potential reinitialization to avoid race conditions
    const resources = this.resources;
    if (!resources) {
      throw new Error('GPU resources became unavailable after initialization');
    }

    // Upload triangle data
    this.device.queue.writeBuffer(
      resources.triangleBuffer,
      0,
      triangleData.buffer.buffer as ArrayBuffer,
      triangleData.buffer.byteOffset,
      triangleData.buffer.byteLength
    );

    // Upload plane data
    const planeData = createPlaneData(config, triangleCount);
    this.device.queue.writeBuffer(
      resources.planeBuffer,
      0,
      planeData.buffer as ArrayBuffer,
      planeData.byteOffset,
      planeData.byteLength
    );

    // Reset counter
    this.device.queue.writeBuffer(
      resources.countBuffer,
      0,
      new Uint32Array([0])
    );

    // Dispatch compute shader
    const encoder = this.device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(resources.pipeline);
    pass.setBindGroup(0, resources.bindGroup);

    const workgroupCount = Math.ceil(triangleCount / 64);
    pass.dispatchWorkgroups(workgroupCount);
    pass.end();

    // Copy results to readback buffers
    encoder.copyBufferToBuffer(
      resources.countBuffer,
      0,
      resources.countReadbackBuffer,
      0,
      4
    );

    this.device.queue.submit([encoder.finish()]);

    // Read back count first
    await resources.countReadbackBuffer.mapAsync(GPUMapMode.READ);
    const countData = new Uint32Array(
      resources.countReadbackBuffer.getMappedRange()
    );
    const segmentCount = countData[0];
    resources.countReadbackBuffer.unmap();

    if (segmentCount === 0) {
      return [];
    }

    // Copy and read back segments
    const encoder2 = this.device.createCommandEncoder();
    encoder2.copyBufferToBuffer(
      resources.segmentBuffer,
      0,
      resources.readbackBuffer,
      0,
      segmentCount * 64
    );
    this.device.queue.submit([encoder2.finish()]);

    await resources.readbackBuffer.mapAsync(GPUMapMode.READ);
    const segmentData = new Float32Array(
      resources.readbackBuffer.getMappedRange(0, segmentCount * 64)
    );

    // Parse segments
    const segments = parseSegments(segmentData, segmentCount, triangleData.entityMap);

    resources.readbackBuffer.unmap();

    return segments;
  }

  /**
   * Release GPU resources
   */
  destroy(): void {
    if (this.resources) {
      this.resources.triangleBuffer.destroy();
      this.resources.planeBuffer.destroy();
      this.resources.segmentBuffer.destroy();
      this.resources.countBuffer.destroy();
      this.resources.readbackBuffer.destroy();
      this.resources.countReadbackBuffer.destroy();
      this.resources = null;
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// GPU AVAILABILITY CHECK
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Check if WebGPU compute shaders are available
 */
export function isGPUComputeAvailable(): boolean {
  return typeof navigator !== 'undefined' && 'gpu' in navigator;
}
