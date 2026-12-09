/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Shared types for the `?perf.unbounded=1` streaming tile renderer. */

import type { GpuPageSlice } from './unbounded-gpu-pool.js';

export interface UnboundedTilePagePayload {
  vertices: Uint8Array;
  indices: Uint16Array;
  vertexCount: number;
}

export interface UnboundedPrototypePayload {
  repMapId: number;
  hashLo: number;
  hashHi: number;
  vertices: Uint8Array;
  indices: Uint32Array;
  localBounds: Float32Array;
}

export interface UnboundedInstancedGroupPayload {
  repMapId: number;
  /** Canonical content hash key (`hashLo:hashHi`) when deduped, else `repMapId`. */
  protoKey: number;
  instances: Uint8Array;
}

export interface UnboundedTilePayload {
  tileId: number;
  originYup: readonly [number, number, number];
  boundsMin: readonly [number, number, number];
  boundsMax: readonly [number, number, number];
  opaquePages: UnboundedTilePagePayload[];
  transparentPages: UnboundedTilePagePayload[];
  productIds: Uint32Array;
  productColors: Uint32Array;
  prototypes: UnboundedPrototypePayload[];
  instancedGroups: UnboundedInstancedGroupPayload[];
  flatTriangles: number;
  instanceCount: number;
}

export interface UnboundedHlodBoxRecord {
  tileId: number;
  min: readonly [number, number, number];
  max: readonly [number, number, number];
  rgba8: number;
  sampleProductId?: number;
}

export interface ResidentFlatPageGpu {
  vb: GpuPageSlice;
  ib: GpuPageSlice;
  indexCount: number;
}

export interface ResidentInstancedGroupGpu {
  protoKey: number;
  ibSlice: GpuPageSlice;
  instanceCount: number;
}

export interface SharedPrototypeGpu {
  protoKey: number;
  vb: GpuPageSlice;
  ib: GpuPageSlice;
  indexCount: number;
  triangles: number;
}

export interface ResidentUnboundedTile {
  tileId: number;
  originYup: readonly [number, number, number];
  boundsMin: readonly [number, number, number];
  boundsMax: readonly [number, number, number];
  opaquePages: ResidentFlatPageGpu[];
  transparentPages: ResidentFlatPageGpu[];
  productBuffer: GPUBuffer | null;
  productCount: number;
  flatBindGroup?: GPUBindGroup | null;
  flatBindGroupEpoch?: number;
  instancedGroups: ResidentInstancedGroupGpu[];
  flatTriangles: number;
  instanceCount: number;
  totalTriangles: number;
  gpuBytes: number;
  lastUsedFrame: number;
}
