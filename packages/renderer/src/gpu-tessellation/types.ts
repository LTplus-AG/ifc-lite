/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared types and binary wire-layout constants for opt-in WebGPU compute
 * mesh placement and all 4 IFC parametric solid classes (`IfcExtrudedAreaSolid`,
 * `IfcSweptDiskSolid`, `IfcRevolvedAreaSolid`, `IfcSurfaceCurveSweptAreaSolid`).
 * Output vertices match `MESH_VERTEX_BUFFERS` (28 B: vec3 pos, vec3 normal, u32 entityId).
 */

export const GPU_VERTEX_WORDS = 7;
export const GPU_VERTEX_BYTES = GPU_VERTEX_WORDS * 4;
export const GPU_TESS_WORKGROUP = 64;
export const MAX_WG_X = 65535;
/** Max perimeter segments / bridged polygon vertices handled on GPU (larger profiles route to CPU fallback). */
export const MAX_GPU_POLY_VERTS = 192;
/** Alias kept for backwards compatibility with the fast analytic extrusion shader. */
export const MAX_FAST_EXTRUSION_SEGMENTS = MAX_GPU_POLY_VERTS;
/** Max vertices for complex parametric profiles (I/L/U/T/C/Z/Rounded/RectHollow). */
export const MAX_PARAM_POLY_VERTS = 64;
/** Max vertices for revolved & surface-curve sweep profiles. */
export const MAX_SWEEP_POLY_VERTS = 64;
/** Max holes supported per arbitrary polygon extrusion on GPU. */
export const MAX_GPU_ARB_HOLES = 32;
/** Max holes supported per revolved / surface-curve sweep profile on GPU. */
export const MAX_SWEEP_HOLES = 16;
/** Tiered arbitrary-polygon caps minimizing register / local-memory footprint per warp. */
export const MAX_TINY_ARB_VERTS = 16;
export const MAX_SMALL_ARB_VERTS = 32;
export const MAX_MED_ARB_VERTS = 64;
/** 128 bytes (32 words = 8 x vec4, includes compensated tLo) per parametric extrusion. */
export const PARAMETRIC_EXTRUSION_STRIDE_WORDS = 32;
export const PARAMETRIC_EXTRUSION_STRIDE_BYTES = PARAMETRIC_EXTRUSION_STRIDE_WORDS * 4;
/** 112 bytes (28 words = 7 x vec4, includes compensated tLo) per arbitrary extrusion. */
export const ARBITRARY_EXTRUSION_STRIDE_WORDS = 28;
export const ARBITRARY_EXTRUSION_STRIDE_BYTES = ARBITRARY_EXTRUSION_STRIDE_WORDS * 4;
/** 112 bytes (28 words = 7 x vec4, includes compensated tLo) per swept disk solid. */
export const SWEPT_DISK_STRIDE_WORDS = 28;
export const SWEPT_DISK_STRIDE_BYTES = SWEPT_DISK_STRIDE_WORDS * 4;
/** 144 bytes (36 words = 9 x vec4, includes compensated tLo) per revolved area solid. */
export const REVOLVED_STRIDE_WORDS = 36;
export const REVOLVED_STRIDE_BYTES = REVOLVED_STRIDE_WORDS * 4;
/** 128 bytes (32 words = 8 x vec4, includes compensated tLo) per surface-curve swept solid. */
export const SURFACE_SWEEP_STRIDE_WORDS = 32;
export const SURFACE_SWEEP_STRIDE_BYTES = SURFACE_SWEEP_STRIDE_WORDS * 4;

/** IFC parametric profile discriminants: all 14 kinds are handled on GPU (0,3,4,5,13 fast analytic; rest complex tier). */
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

/**
 * Packed GPU descriptor input for a parametric `IfcExtrudedAreaSolid`.
 *
 * Note: `params` uses the packed GPU wire layout below (NOT raw IFC EXPRESS attribute order;
 * curve/fillet segment counts occupy explicit trailing slots, and unsupported optional slopes
 * or asymmetric fillets must route to CPU fallback before packing):
 * - `Rectangle (0)`: `[xDim, yDim]`
 * - `RectangleHollow (1)`: `[xDim, yDim, wallThickness, innerFilletRadius?, outerFilletRadius?, filletSegs?]`
 * - `RoundedRectangle (2)`: `[xDim, yDim, roundingRadius, filletSegs?]`
 * - `Circle (3)`: `[radius, circleSegs?]`
 * - `CircleHollow (4)`: `[radius, wallThickness, circleSegs?]`
 * - `Ellipse (5)`: `[semiAxis1, semiAxis2, circleSegs?]`
 * - `IShape (6)`: `[overallWidth, overallDepth, webThickness, flangeThickness, filletRadius?, filletSegs?]`
 * - `AsymmetricIShape (7)`: `[bottomFlangeWidth, overallDepth, webThickness, bottomFlangeThickness, topFlangeWidth, topFlangeThickness]` (sharp corners only)
 * - `LShape (8)`: `[depth, width, thickness, filletRadius?, edgeRadius?, filletSegs?]`
 * - `UShape (9)`: `[depth, flangeWidth, webThickness, flangeThickness, filletRadius?, edgeRadius?, filletSegs?]`
 * - `TShape (10)`: `[depth, flangeWidth, webThickness, flangeThickness, filletRadius?, flangeEdgeRadius?, webEdgeRadius?, filletSegs?]`
 * - `CShape (11)`: `[depth, width, wallThickness, girth]`
 * - `ZShape (12)`: routes to CPU fallback (Rust CPU `process_z_shape` emits a distinct 12-vertex outline)
 * - `Trapezium (13)`: `[bottomXDim, topXDim, yDim, topXOffset]`
 */
export interface ParametricExtrusionInput {
  entityId: number;
  kind: ParametricProfileKind;
  params: readonly number[];
  depth: number;
  transform: Affine3x4;
}

export interface ArbitraryExtrusionInput {
  entityId: number;
  /** Flat 2D outer contour `[x0, y0, x1, y1, ...]`. */
  outer: readonly number[];
  /** Optional flat 2D hole contours. */
  holes?: readonly (readonly number[])[];
  depth: number;
  transform: Affine3x4;
  skipCaps?: boolean;
  smoothRadial?: boolean;
}

export interface SweptDiskInput {
  entityId: number;
  /** Flat 3D directrix sample points `[x0, y0, z0, ...]`. */
  points: readonly number[];
  radius: number;
  innerRadius?: number;
  segments: number;
  closed?: boolean;
  /** Optional pre-mitered section frame axes `[ux, uy, uz, ...]` / `[vx, vy, vz, ...]`. */
  uAxes?: readonly number[];
  vAxes?: readonly number[];
  transform: Affine3x4;
}

export interface RevolvedInput {
  entityId: number;
  outer: readonly number[];
  holes?: readonly (readonly number[])[];
  axisLocation: readonly [number, number, number];
  axisDirection: readonly [number, number, number];
  angle: number;
  segments: number;
  fullCircle: boolean;
  transform: Affine3x4;
}

export interface SurfaceCurveSweepInput {
  entityId: number;
  outer: readonly number[];
  holes?: readonly (readonly number[])[];
  /** Flat 3D directrix sample points `[x0, y0, z0, ...]`. */
  points: readonly number[];
  /** Optional pre-evaluated tangents `[tx, ty, tz, ...]`. */
  tangents?: readonly number[];
  rollMode?: 'rmf' | 'projected' | 'normals';
  rollVector?: readonly [number, number, number];
  rollNormals?: readonly number[];
  /** Optional precomputed flat `[ux,uy,uz,...]` and `[vx,vy,vz,...]` section frame axes per station. */
  uAxes?: readonly number[];
  vAxes?: readonly number[];
  /** Enable polyline corner mitre stretching when `tangents`/`uAxes` are omitted (default `true`, matching Rust). */
  mitreCorners?: boolean;
  closed?: boolean;
  transform: Affine3x4;
}

export interface GpuMeshSpan {
  entityId: number; inputIndex: number; vertexOffset: number; vertexCount: number;
  indexOffset: number; indexCount: number; boundsMin: [number, number, number]; boundsMax: [number, number, number];
}

export interface PackedParametricExtrusionBatch {
  descriptors: ArrayBuffer; count: number; fastCount: number; totalVertices: number; totalIndices: number;
  spans: GpuMeshSpan[]; fallbackIndices: number[];
}

export interface PackedArbitraryExtrusionBatch {
  descriptors: ArrayBuffer;
  points: Float32Array;
  holeMeta: Uint32Array;
  count: number;
  tinyCount: number;
  smallCount: number;
  medCount: number;
  totalVertices: number;
  totalIndices: number;
  spans: GpuMeshSpan[];
  fallbackIndices: number[];
}

export interface PackedSweptDiskBatch {
  descriptors: ArrayBuffer;
  stations: Float32Array;
  count: number;
  totalStations: number;
  totalRingWork: number;
  totalVertices: number;
  totalIndices: number;
  spans: GpuMeshSpan[];
  fallbackIndices: number[];
}

export interface PackedRevolvedBatch {
  descriptors: ArrayBuffer;
  points: Float32Array;
  holeMeta: Uint32Array;
  count: number;
  totalVertices: number;
  totalIndices: number;
  spans: GpuMeshSpan[];
  fallbackIndices: number[];
}

export interface PackedSurfaceSweepBatch {
  descriptors: ArrayBuffer;
  points2d: Float32Array;
  holeMeta: Uint32Array;
  frames3d: Float32Array;
  count: number;
  totalVertices: number;
  totalIndices: number;
  spans: GpuMeshSpan[];
  fallbackIndices: number[];
}

export interface GpuTessellationResult {
  vertexBuffer: GPUBuffer; indexBuffer: GPUBuffer; vertexCount: number; indexCount: number;
  spans: GpuMeshSpan[]; fallbackIndices: number[]; gpuTimeMs: number | null; destroy(): void;
}

export interface CpuReferenceMetrics {
  bboxMin: [number, number, number]; bboxMax: [number, number, number]; signedVolume: number;
  openEdges: number; nonManifoldEdges: number; outwardNormalRatio: number; vertexCount: number; triangleCount: number;
}

export interface MeshEquivalenceReport {
  passed: boolean; bboxRelError: number; volumeRelError: number; gpuOpenEdges: number;
  gpuNonManifoldEdges: number; watertightOk: boolean; normalOrientationOk: boolean; outwardNormalRatio: number; reasons: string[];
}
