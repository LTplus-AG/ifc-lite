/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Opt-in WebGPU compute mesh-placement and analytic parametric extrusion subsystem (`@ifc-lite/renderer/gpu-tessellation`). */

export * from './types.js';
export { isFastAnalyticKind, parametricExtrusionBudget, packParametricExtrusions, transformAabb, writeAffine } from './pack-extrusions.js';
export { GpuTessellator, type GpuReadbackBuffers, type GpuDispatchHandle } from './gpu-tessellator.js';
export {
  EQUIVALENCE_BBOX_REL_TOL, EQUIVALENCE_VOLUME_REL_TOL, measurePackedGpuMesh,
  checkMeshEquivalence, classifyGpuEquivalence, type MeshMetrics, type GpuEquivalenceRoute,
} from './equivalence.js';
export { extrusionFastWgsl } from './extrusion-fast.wgsl.js';
export { MESH_PLACEMENT_STRIDE_WORDS, meshPlacementWgsl } from './mesh-placement.wgsl.js';
export {
  DEFAULT_GPU_TESSELLATION_OPTIONS, ifcZUpToViewerYUp, collectSpanEntityBounds,
  createGpuTessellatedBatchedMesh, readbackBatchAsMeshData, packMeshPlacements, dispatchGpuMeshPlacement,
  type GpuExportStrategy, type GpuTessellationOptions, type MeshPlacementInstance, type PackedMeshPlacementBatch,
} from './scene-adapter.js';
