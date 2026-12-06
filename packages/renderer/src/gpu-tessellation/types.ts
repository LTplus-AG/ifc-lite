/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared types and binary wire-layout constants for WebGPU compute tessellation
 * of IFC parametric solids (`IfcExtrudedAreaSolid`, `IfcSweptDiskSolid`,
 * `IfcRevolvedAreaSolid`, `IfcSurfaceCurveSweptAreaSolid`).
 *
 * Output vertex layout matches `MESH_VERTEX_BUFFERS` (28 bytes/vertex:
 * `vec3<f32> pos`, `vec3<f32> normal`, `u32 entityId`) so compute outputs bind
 * directly to the renderer's main, pick, selection, shadow and section passes
 * with zero CPU readback.
 */

export const GPU_VERTEX_WORDS = 7; // 28 bytes: px, py, pz, nx, ny, nz, entityId
export const GPU_VERTEX_BYTES = GPU_VERTEX_WORDS * 4;
export const GPU_TESS_WORKGROUP = 64;
export const MAX_WG_X = 65535;
/** Max bridged polygon vertices handled by the in-shader WGSL ear-clipper. */
export const MAX_GPU_POLY_VERTS = 192;
export const MAX_PARAM_POLY_VERTS = 64;
export const MAX_TINY_ARB_VERTS = 8;
export const MAX_SMALL_ARB_VERTS = 32;
export const MAX_MED_ARB_VERTS = 64;
export const MAX_SWEEP_POLY_VERTS = 64;

/** Parametric profile discriminants matching `extrusion-parametric.wgsl.ts`. */
export const enum ParametricProfileKind {
  Rectangle = 0,
  RectangleHollow = 1,
  RoundedRectangle = 2,
  Circle = 3,
  CircleHollow = 4,
  Ellipse = 5,
  IShape = 6,
  AsymmetricIShape = 7,
  LShape = 8,
  UShape = 9,
  TShape = 10,
  CShape = 11,
  ZShape = 12,
  Trapezium = 13,
}

/** 3x4 row-major affine matrix (12 floats): rows 0..2 = (m00,m01,m02,tx), ... */
export type Affine3x4 = readonly [
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
];

export const IDENTITY_3X4: Affine3x4 = [
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
];

/** 128 bytes (32 x u32/f32 = 8 x vec4, includes compensated tLo) per parametric extrusion. */
export const PARAMETRIC_EXTRUSION_STRIDE_WORDS = 32;
export const PARAMETRIC_EXTRUSION_STRIDE_BYTES = PARAMETRIC_EXTRUSION_STRIDE_WORDS * 4;

/** 112 bytes (28 x u32/f32 = 7 x vec4, includes compensated tLo) per arbitrary/voids extrusion. */
export const ARBITRARY_EXTRUSION_STRIDE_WORDS = 28;
export const ARBITRARY_EXTRUSION_STRIDE_BYTES = ARBITRARY_EXTRUSION_STRIDE_WORDS * 4;

/** 112 bytes (28 x u32/f32 = 7 x vec4, includes compensated tLo) per swept-disk solid. */
export const SWEPT_DISK_STRIDE_WORDS = 28;
export const SWEPT_DISK_STRIDE_BYTES = SWEPT_DISK_STRIDE_WORDS * 4;

/** 144 bytes (36 x u32/f32 = 9 x vec4, includes compensated tLo) per revolved solid. */
export const REVOLVED_STRIDE_WORDS = 36;
export const REVOLVED_STRIDE_BYTES = REVOLVED_STRIDE_WORDS * 4;

/** 128 bytes (32 x u32/f32 = 8 x vec4, includes compensated tLo) per surface-curve sweep. */
export const SURFACE_SWEEP_STRIDE_WORDS = 32;
export const SURFACE_SWEEP_STRIDE_BYTES = SURFACE_SWEEP_STRIDE_WORDS * 4;

export interface ParametricExtrusionInput {
  entityId: number;
  kind: ParametricProfileKind;
  /** Up to 8 profile-specific floats (`p0..p7`). */
  params: readonly number[];
  depth: number;
  /** Composed f64->f32 affine matrix (profile2D -> shear/z-flip -> Position -> scale -> placement -> RTC [-> Y-up]). */
  transform: Affine3x4;
}

export interface ArbitraryExtrusionInput {
  entityId: number;
  /** Outer contour as flat `[x0, y0, x1, y1, ...]`. */
  outer: readonly number[];
  /** Optional hole contours, each flat `[x0, y0, ...]`. */
  holes?: readonly (readonly number[])[];
  depth: number;
  transform: Affine3x4;
  /** Force skip caps (extreme aspect ratio > 10000:1). */
  skipCaps?: boolean;
  /** Emit smooth radial normals matching CPU `is_approximately_circular_profile`. */
  smoothRadial?: boolean;
}

export interface SweptDiskInput {
  entityId: number;
  /** Directrix stations `[x0, y0, z0, ...]`. */
  points: readonly number[];
  /** Optional precomputed miter/tangent ring U axes `[ux0, uy0, uz0, ...]`. */
  uAxes?: readonly number[];
  /** Optional precomputed miter/tangent ring V axes `[vx0, vy0, vz0, ...]`. */
  vAxes?: readonly number[];
  radius: number;
  /** 0 or undefined for solid tube; > 0 for hollow pipe. */
  innerRadius?: number;
  segments: number;
  closed?: boolean;
  transform: Affine3x4;
}

export interface RevolvedInput {
  entityId: number;
  /** Outer contour as flat `[x0, y0, ...]`. */
  outer: readonly number[];
  holes?: readonly (readonly number[])[];
  axisLocation: readonly [number, number, number];
  axisDirection: readonly [number, number, number];
  angle: number;
  fullCircle: boolean;
  segments: number;
  transform: Affine3x4;
}

export interface SurfaceCurveSweepInput {
  entityId: number;
  outer: readonly number[];
  holes?: readonly (readonly number[])[];
  /** Placed directrix points `[x0, y0, z0, ...]`. */
  points: readonly number[];
  /** Optional per-station unit tangents `[tx0, ty0, tz0, ...]`. */
  tangents?: readonly number[];
  /** Directrix local +Z up vector for tangent-based frames. */
  up?: readonly [number, number, number];
  /**
   * Section roll convention:
   * - `'rmf'`: rotation-minimising frame
   * - `'projected'`: project `rollVector` onto tangent normal plane
   * - `'normals'`: per-station `rollNormals` (`[nx0, ny0, nz0, ...]`)
   */
  rollMode?: 'rmf' | 'projected' | 'normals';
  rollVector?: readonly [number, number, number];
  rollNormals?: readonly number[];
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
  /** Prefix `[0, fastCount)` uses the zero-lmem analytic shader; `[fastCount, count)` uses general parametric profiles. */
  fastCount: number;
  totalVertices: number;
  totalIndices: number;
  spans: GpuMeshSpan[];
  fallbackIndices: number[];
}

export interface PackedArbitraryExtrusionBatch {
  descriptors: ArrayBuffer;
  points: Float32Array;
  holeMeta: Uint32Array;
  count: number;
  /** `[0, tinyCount)`: <= 8 verts, 0 holes; `[tinyCount, smallCount)`: <= 32 verts, 0 holes; `[smallCount, medCount)`: <= 64 verts (incl. holes); `[medCount, count)`: <= 192 verts. */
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
  /** Packed station data: 12 floats per station (px,py,pz,0, ux,uy,uz,0, vx,vy,vz,0). */
  stations: Float32Array;
  count: number;
  totalStations: number;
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
  /** Packed 3D station frames: 12 floats per station (px,py,pz,0, p1x,p1y,p1z,0, p2x,p2y,p2z,0). */
  frames3d: Float32Array;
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
  /** GPU kernel execution time in ms when `timestamp-query` is supported. */
  gpuTimeMs: number | null;
  /** Release owned GPU buffers. */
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
