/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared types and binary wire-layout constants for opt-in WebGPU compute
 * mesh placement and analytic parametric extrusion tessellation.
 * Output vertices match `MESH_VERTEX_BUFFERS` (28 B: vec3 pos, vec3 normal, u32 entityId).
 */

export const GPU_VERTEX_WORDS = 7;
export const GPU_VERTEX_BYTES = GPU_VERTEX_WORDS * 4;
export const GPU_TESS_WORKGROUP = 64;
export const MAX_WG_X = 65535;
/** Max perimeter segments handled by the fast analytic extrusion shader. */
export const MAX_FAST_EXTRUSION_SEGMENTS = 192;
/** 128 bytes (32 words = 8 x vec4, includes compensated tLo) per parametric extrusion. */
export const PARAMETRIC_EXTRUSION_STRIDE_WORDS = 32;
export const PARAMETRIC_EXTRUSION_STRIDE_BYTES = PARAMETRIC_EXTRUSION_STRIDE_WORDS * 4;

/** IFC parametric profile discriminants; fast analytic kinds (0, 3, 4, 5, 13) run on GPU, others route to CPU fallback. */
export enum ParametricProfileKind {
  Rectangle = 0, RectangleHollow = 1, RoundedRectangle = 2, Circle = 3, CircleHollow = 4,
  Ellipse = 5, IShape = 6, AsymmetricIShape = 7, LShape = 8, UShape = 9,
  TShape = 10, CShape = 11, ZShape = 12, Trapezium = 13,
}

/** 3x4 row-major affine matrix (12 floats): rows 0..2 = (m00,m01,m02,tx), ... */
export type Affine3x4 = readonly [
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
];

export const IDENTITY_3X4: Affine3x4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

export interface ParametricExtrusionInput {
  entityId: number;
  kind: ParametricProfileKind;
  params: readonly number[];
  depth: number;
  transform: Affine3x4;
}

export interface GpuMeshSpan {
  entityId: number;
  inputIndex: number;
  vertexOffset: number;
  vertexCount: number;
  indexOffset: number;
  indexCount: number;
  boundsMin: [number, number, number];
  boundsMax: [number, number, number];
}

export interface PackedParametricExtrusionBatch {
  descriptors: ArrayBuffer;
  count: number;
  totalVertices: number;
  totalIndices: number;
  spans: GpuMeshSpan[];
  fallbackIndices: number[];
}

export interface GpuTessellationResult {
  vertexBuffer: GPUBuffer;
  indexBuffer: GPUBuffer;
  vertexCount: number;
  indexCount: number;
  spans: GpuMeshSpan[];
  fallbackIndices: number[];
  gpuTimeMs: number | null;
  destroy(): void;
}

export interface CpuReferenceMetrics {
  bboxMin: [number, number, number];
  bboxMax: [number, number, number];
  signedVolume: number;
  openEdges: number;
  nonManifoldEdges: number;
  outwardNormalRatio: number;
  vertexCount: number;
  triangleCount: number;
}

export interface MeshEquivalenceReport {
  passed: boolean;
  bboxRelError: number;
  volumeRelError: number;
  gpuOpenEdges: number;
  gpuNonManifoldEdges: number;
  watertightOk: boolean;
  normalOrientationOk: boolean;
  outwardNormalRatio: number;
  reasons: string[];
}
