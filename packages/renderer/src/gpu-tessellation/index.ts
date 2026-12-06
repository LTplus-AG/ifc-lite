/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * WebGPU compute tessellation subsystem for IFC parametric solids.
 *
 * Opt-in behind `gpuTessellation` flag (default `false`); CPU kernel stays
 * the fallback when WebGPU is unavailable, a profile is unsupported, or an
 * equivalence check fails.
 */

export * from './types.js';
export {
  parametricExtrusionBudget,
  packParametricExtrusions,
  packArbitraryExtrusions,
} from './pack-extrusions.js';
export {
  packSweptDisks,
  packRevolvedSolids,
  packSurfaceCurveSweeps,
} from './pack-sweeps.js';
export { GpuTessellator, type GpuReadbackBuffers, type GpuDispatchHandle } from './gpu-tessellator.js';
export {
  EQUIVALENCE_BBOX_REL_TOL,
  EQUIVALENCE_VOLUME_REL_TOL,
  measurePackedGpuMesh,
  checkMeshEquivalence,
  type MeshMetrics,
} from './equivalence.js';
export { extrusionFastWgsl } from './extrusion-fast.wgsl.js';
export { extrusionParametricWgsl } from './extrusion-parametric.wgsl.js';
export {
  extrusionArbitraryTinyWgsl,
  extrusionArbitrarySmallWgsl,
  extrusionArbitraryMedWgsl,
  extrusionArbitraryWgsl,
} from './extrusion-arbitrary.wgsl.js';
export { sweptDiskWgsl } from './swept-disk.wgsl.js';
export { revolvedWgsl } from './revolved.wgsl.js';
export { surfaceCurveSweepWgsl } from './surface-curve-sweep.wgsl.js';
export { MESH_PLACEMENT_STRIDE_WORDS, meshPlacementWgsl } from './mesh-placement.wgsl.js';
export {
  DEFAULT_GPU_TESSELLATION_OPTIONS,
  ifcZUpToViewerYUp,
  collectSpanEntityBounds,
  createGpuTessellatedBatchedMesh,
  readbackBatchAsMeshData,
  packMeshPlacements,
  dispatchGpuMeshPlacement,
  type GpuExportStrategy,
  type GpuTessellationOptions,
  type MeshPlacementInstance,
  type PackedMeshPlacementBatch,
} from './scene-adapter.js';
