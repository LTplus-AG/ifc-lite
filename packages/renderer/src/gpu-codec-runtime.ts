/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lazy-loaded bundle entry point for all GPU compute geometry expansion passes
 * and upload adapters. Imported dynamically by `gpu-codec-loader.ts` during
 * `Renderer.init()`.
 */

import { assembleStreamBuffersGpu, stageSceneBatchBuffersGpu } from './gpu-codec-adapters.js';
import {
  appendKeyedInstanceGpu,
  growKeyedTemplateGpu,
  openKeyedTemplateBuffersGpu,
  uploadInstancedTemplateGpu,
} from './gpu-instanced-adapters.js';
import { InstancedUploadBatch } from './gpu-instanced-codec.js';
import {
  destroyGpuRteStreamCache,
  extendInstancedRteDeltasGpu,
  uploadInstancedRteDeltasGpu,
} from './gpu-instanced-rte.js';
import { releaseTopologyDict } from './gpu-topology-dict.js';
import { releaseVertexDict } from './gpu-vertex-expander.js';
import type { GpuCodecRuntime } from './gpu-codec-loader.js';

export const gpuCodecRuntime: GpuCodecRuntime = {
  stageBatch: stageSceneBatchBuffersGpu,
  assembleStream: assembleStreamBuffersGpu,
  releaseDicts: (device) => { releaseTopologyDict(device); releaseVertexDict(device); },
  beginInstBatch: (device) => new InstancedUploadBatch(device),
  uploadTemplate: uploadInstancedTemplateGpu,
  openKeyed: openKeyedTemplateBuffersGpu,
  appendKeyed: appendKeyedInstanceGpu,
  growKeyed: growKeyedTemplateGpu,
  freeRte: destroyGpuRteStreamCache,
  uploadRte: uploadInstancedRteDeltasGpu,
  extendRte: extendInstancedRteDeltasGpu,
};
