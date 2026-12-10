/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * @experimental Opt-in WebGPU compute mesh-placement and all 4 IFC parametric
 * solid classes (`IfcExtrudedAreaSolid`, `IfcSweptDiskSolid`, `IfcRevolvedAreaSolid`,
 * `IfcSurfaceCurveSweptAreaSolid`) (`@ifc-lite/renderer/gpu-tessellation`).
 * Disabled by default (`gpuTessellation: false`).
 */

export {
  GPU_VERTEX_BYTES, GPU_VERTEX_WORDS, IDENTITY_3X4, MAX_FAST_EXTRUSION_SEGMENTS,
  MAX_GPU_ARB_HOLES, MAX_GPU_POLY_VERTS, MAX_MED_ARB_VERTS, MAX_PARAM_POLY_VERTS,
  MAX_SMALL_ARB_VERTS, MAX_SWEEP_HOLES, MAX_SWEEP_POLY_VERTS, MAX_TINY_ARB_VERTS,
  ParametricProfileKind,
  type Affine3x4, type ArbitraryExtrusionInput, type CpuReferenceMetrics, type GpuMeshSpan,
  type GpuTessellationResult, type MeshEquivalenceReport, type PackedArbitraryExtrusionBatch,
  type PackedParametricExtrusionBatch, type PackedRevolvedBatch, type PackedSurfaceSweepBatch,
  type PackedSweptDiskBatch, type ParametricExtrusionInput, type RevolvedInput,
  type SurfaceCurveSweepInput, type SweptDiskInput,
} from './types.js';
export {
  isFastAnalyticKind, parametricExtrusionBudget, packParametricExtrusions, packArbitraryExtrusions,
} from './pack-extrusions.js';
export {
  packSweptDisks, packRevolvedSolids, packSurfaceCurveSweeps,
} from './pack-sweeps.js';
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
export {
  decodeGpuParametricBlob,
  type DecodedGpuParametricBucket, type DecodeGpuParametricOptions,
} from './decode-ifgp.js';
export { readbackGpuBatchesAsMeshData, type ReadbackGpuBatchesOptions } from './scene-readback.js';
