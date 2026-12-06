/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lazy-loaded bundle entry point for all GPU compute geometry expansion passes.
 * Imported dynamically by `gpu-codec-loader.ts` during `Renderer.init()`.
 */

import { canAssembleIndicesOnGpu, encodeAssembleIndicesOnGpu } from './gpu-index-rebase.js';
import { encodeExpandFlatIndices, encodeExpandSingleIndexArray, releaseTopologyDict } from './gpu-topology-dict.js';
import { encodeExpandFlatVertices, releaseVertexDict } from './gpu-vertex-expander.js';
import {
  canonicalAnchorsMatchInstanceCol3,
  createExpandedTemplateIndexBuffer,
  createExpandedTemplateVertexBuffer,
  encodeExpandInstanceRecords,
  InstancedUploadBatch,
} from './gpu-instanced-codec.js';
import {
  canComputeRteDeltasOnGpu,
  createGpuRteStreamCache,
  destroyGpuRteStreamCache,
  dispatchGpuRteDeltas,
  extendGpuRteStreamCache,
} from './gpu-instanced-rte.js';
import type { GpuCodecRuntime } from './gpu-codec-loader.js';

export const gpuCodecRuntime: GpuCodecRuntime = {
  canAssembleIndicesOnGpu,
  encodeAssembleIndicesOnGpu,
  encodeExpandFlatIndices,
  encodeExpandSingleIndexArray,
  releaseTopologyDict,
  encodeExpandFlatVertices,
  releaseVertexDict,
  createInstancedUploadBatch: (device) => new InstancedUploadBatch(device),
  createExpandedTemplateVertexBuffer,
  createExpandedTemplateIndexBuffer,
  encodeExpandInstanceRecords,
  canonicalAnchorsMatchInstanceCol3,
  canComputeRteDeltasOnGpu,
  createGpuRteStreamCache,
  extendGpuRteStreamCache,
  destroyGpuRteStreamCache,
  dispatchGpuRteDeltas,
};
