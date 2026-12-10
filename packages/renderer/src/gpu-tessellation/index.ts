/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * @experimental Opt-in WebGPU compute mesh-placement and full `IfcExtrudedAreaSolid`
 * (all 14 parametric profiles + arbitrary polygons with holes) subsystem
 * (`@ifc-lite/renderer/gpu-tessellation`). Disabled by default (`gpuTessellation: false`).
 */

export {
  GPU_VERTEX_BYTES, GPU_VERTEX_WORDS, IDENTITY_3X4, MAX_FAST_EXTRUSION_SEGMENTS,
  MAX_GPU_ARB_HOLES, MAX_GPU_POLY_VERTS, MAX_MED_ARB_VERTS, MAX_PARAM_POLY_VERTS,
  MAX_SMALL_ARB_VERTS, MAX_TINY_ARB_VERTS, ParametricProfileKind,
  type Affine3x4, type ArbitraryExtrusionInput, type CpuReferenceMetrics, type GpuMeshSpan,
  type GpuTessellationResult, type MeshEquivalenceReport, type PackedArbitraryExtrusionBatch,
  type PackedParametricExtrusionBatch, type ParametricExtrusionInput,
} from './types.js';
export {
  isFastAnalyticKind, parametricExtrusionBudget, packParametricExtrusions, packArbitraryExtrusions,
} from './pack-extrusions.js';
export { GpuTessellator, type GpuReadbackBuffers, type GpuDispatchHandle } from './gpu-tessellator.js';
export {
  EQUIVALENCE_BBOX_REL_TOL, EQUIVALENCE_VOLUME_REL_TOL, measurePackedGpuMesh,
  checkMeshEquivalence, classifyGpuEquivalence, type MeshMetrics, type GpuEquivalenceRoute,
} from './equivalence.js';
export {
  ifcZUpToViewerYUp, collectSpanEntityBounds, createGpuTessellatedBatchedMesh,
  readbackBatchAsMeshData, packMeshPlacements, dispatchGpuMeshPlacement,
  type MeshPlacementInstance, type PackedMeshPlacementBatch,
} from './scene-adapter.js';
