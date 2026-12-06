/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lazy loader for the GPU compute geometry-expansion codec.
 *
 * Keeps the WGSL compute shaders and dictionary encoders out of the viewer's
 * eager startup bundle (`viewer-eager-js-bytes`). `Renderer.init()` preloads
 * the chunk in parallel with `device.init()`, so it is resident before the
 * first geometry upload while tests that construct `Scene` without `Renderer`
 * fall back cleanly to CPU `createStaticGpuBuffer`.
 */

import type { IndexRebaseRun } from './gpu-index-rebase.js';
import type { FlatVertexExpandOptions } from './gpu-vertex-expander.js';
import type { InstancedUploadBatch } from './gpu-instanced-codec.js';
import type { GpuRteStreamCache } from './gpu-instanced-rte.js';
import type { MeshData } from '@ifc-lite/geometry';
import type { WorldPoint } from './relative-to-eye.js';

export type { IndexRebaseRun, FlatVertexExpandOptions, InstancedUploadBatch, GpuRteStreamCache };

export interface GpuCodecRuntime {
  canAssembleIndicesOnGpu(device: GPUDevice, runs: readonly IndexRebaseRun[], dstBytes: number): boolean;
  encodeAssembleIndicesOnGpu(device: GPUDevice, encoder: GPUCommandEncoder, runs: readonly IndexRebaseRun[], dstBuffer: GPUBuffer, transient: GPUBuffer[]): void;
  encodeExpandFlatIndices(device: GPUDevice, encoder: GPUCommandEncoder, meshes: readonly MeshData[], totalIndices: number, dstBuffer: GPUBuffer, transient: GPUBuffer[], retired: GPUBuffer[]): boolean;
  encodeExpandSingleIndexArray(device: GPUDevice, encoder: GPUCommandEncoder, indices: Uint32Array, dstBuffer: GPUBuffer, transient: GPUBuffer[], retired: GPUBuffer[], intern: boolean): boolean;
  releaseTopologyDict(device?: GPUDevice | null): void;
  encodeExpandFlatVertices(device: GPUDevice, encoder: GPUCommandEncoder, meshes: readonly MeshData[], totalVerts: number, dstBuffer: GPUBuffer, options: FlatVertexExpandOptions, transient: GPUBuffer[], retired: GPUBuffer[]): boolean;
  releaseVertexDict(device?: GPUDevice | null): void;
  createInstancedUploadBatch(device: GPUDevice): InstancedUploadBatch;
  createExpandedTemplateVertexBuffer(device: GPUDevice, positions: Float32Array, normals: Float32Array, batch?: InstancedUploadBatch): GPUBuffer | null;
  createExpandedTemplateIndexBuffer(device: GPUDevice, indices: Uint32Array, batch?: InstancedUploadBatch): GPUBuffer | null;
  encodeExpandInstanceRecords(device: GPUDevice, srcRecords: ArrayBuffer, count: number, dstBuffer: GPUBuffer, dstInstanceOffset: number, batch?: InstancedUploadBatch): boolean;
  canonicalAnchorsMatchInstanceCol3(instanceBuffer: ArrayBuffer, canonicalAnchors: Float64Array, count: number): boolean;
  canComputeRteDeltasOnGpu(device: GPUDevice, dstBuffer: GPUBuffer): boolean;
  createGpuRteStreamCache(device: GPUDevice, canonicalAnchors: Float64Array, count: number, dstBuffer: GPUBuffer, sourceInstanceBuffer?: GPUBuffer, sourceMatchesAnchors?: boolean, capacity?: number): GpuRteStreamCache | null;
  extendGpuRteStreamCache(device: GPUDevice, cache: GpuRteStreamCache, canonicalAnchors: Float64Array, first: number, appended: number): boolean;
  destroyGpuRteStreamCache(cache: GpuRteStreamCache | undefined): void;
  dispatchGpuRteDeltas(device: GPUDevice, camera: WorldPoint, caches: readonly GpuRteStreamCache[]): void;
}

/** True when `device` exposes WebGPU compute pipeline APIs. */
export function canUseGpuCompute(device: GPUDevice): boolean {
  return (
    typeof device.createComputePipeline === 'function' &&
    typeof device.createShaderModule === 'function' &&
    typeof device.createCommandEncoder === 'function' &&
    typeof device.createBindGroup === 'function' &&
    typeof device.createBindGroupLayout === 'function' &&
    typeof device.createPipelineLayout === 'function'
  );
}

let cachedRuntime: GpuCodecRuntime | null = null;
let loadingPromise: Promise<GpuCodecRuntime | null> | null = null;

/** Return the loaded GPU codec runtime if preloaded, else null (CPU fallback). */
export function getGpuCodecRuntime(): GpuCodecRuntime | null {
  return cachedRuntime;
}

/** Preload the GPU codec chunk once; safe to call concurrently and idempotent. */
export function preloadGpuCodecRuntime(): Promise<GpuCodecRuntime | null> {
  if (cachedRuntime) return Promise.resolve(cachedRuntime);
  return (loadingPromise ??= import('./gpu-codec-runtime.js')
    .then((mod) => {
      cachedRuntime = mod.gpuCodecRuntime;
      return cachedRuntime;
    })
    .catch((err) => {
      loadingPromise = null;
      console.warn('[Renderer] GPU codec runtime load failed; falling back to CPU uploads:', err);
      return null;
    }));
}
