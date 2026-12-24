/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Shared payload and GPU residency types for `UnboundedTileLayer`. */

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
  /** Canonical fallback key when `hashLo`/`hashHi` are omitted. */
  protoKey: number;
  /** Lower 32 bits of canonical 64-bit geometry content hash (emitted by `meshUnboundedTileSparse`). */
  hashLo?: number;
  /** Upper 32 bits of canonical 64-bit geometry content hash (emitted by `meshUnboundedTileSparse`). */
  hashHi?: number;
  instances: Uint8Array;
}

export interface UnboundedTilePayload {
  tileId: number;
  /** Owning model index for federated picking (defaults to the layer's `modelIndex`, `0`). Entity IDs must be globally unique across distinct models. */
  modelIndex?: number;
  originYup: readonly [number, number, number];
  boundsMin: readonly [number, number, number];
  boundsMax: readonly [number, number, number];
  opaquePages: UnboundedTilePagePayload[];
  transparentPages: UnboundedTilePagePayload[];
  /** Globally unique 32-bit federated entity IDs (offset upstream via `toGlobalIdFromModels` when multi-model). */
  productIds: Uint32Array;
  productColors: Uint32Array;
  prototypes: UnboundedPrototypePayload[];
  instancedGroups: UnboundedInstancedGroupPayload[];
  flatTriangles: number;
  instanceCount: number;
}

export interface UnboundedBounds {
  min: readonly [number, number, number];
  max: readonly [number, number, number];
}

export interface UnboundedHlodBoxRecord {
  tileId: number;
  /** Owning model index for federated picking (defaults to the layer's `modelIndex`, `0`). `sampleProductId` must be globally unique across distinct models. */
  modelIndex?: number;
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
  /** Companion 4 B/instance visibility & selection bitmask (`@location(7) instFlags: u32`). */
  instFlagsSlice: GpuPageSlice;
  /** CPU copy of per-instance expressIds (4 B/instance) for O(tile) visibility updates without re-meshing. */
  expressIds: Uint32Array;
  instanceCount: number;
  /** True when instances in this group carry alpha < 255 and require alpha-blended transparent draws. */
  transparent: boolean;
}

export interface SharedPrototypeGpu {
  protoKey: number;
  repMapId: number;
  hashLo: number;
  hashHi: number;
  vb: GpuPageSlice;
  ib: GpuPageSlice;
  indexCount: number;
  triangles: number;
  localBounds: readonly [number, number, number, number, number, number];
  refCount: number;
}

export interface ResidentUnboundedTile {
  tileId: number;
  modelIndex: number;
  originYup: readonly [number, number, number];
  boundsMin: readonly [number, number, number];
  boundsMax: readonly [number, number, number];
  /** Conservative world-space AABB for HLOD occlusion guards (expands instanced transforms for GPU FMA rounding). */
  hlodBoundsMin?: readonly [number, number, number];
  hlodBoundsMax?: readonly [number, number, number];
  opaquePages: ResidentFlatPageGpu[];
  transparentPages: ResidentFlatPageGpu[];
  productBuffer: GPUBuffer | null;
  productIds: Uint32Array;
  productColors: Uint32Array;
  productCount: number;
  flatBindGroup?: GPUBindGroup | null;
  flatBindGroupEpoch?: number;
  instancedGroups: ResidentInstancedGroupGpu[];
  flatTriangles: number;
  instanceCount: number;
  totalTriangles: number;
  gpuBytes: number;
  lastUsedFrame: number;
  appliedVisVersion: number;
  /** Its caller ranks tiles, so none leaves by age for it. */
  ranked?: boolean;
  /** True while WebGPU `popErrorScope` is still verifying a newly allocated product buffer. */
  productBufferPending?: boolean;
}

export interface UnboundedTileStats {
  residentTiles: number;
  residentGpuBytes: number;
  tilePoolAllocatedBytes: number;
  tilePoolUsedBytes: number;
  protoCount: number;
  hlodBoxCount: number;
  hlodDrawnBoxes?: number;
  hlodOctreeLevels?: number;
  visibleTriangles: number;
  visibleDrawCalls: number;
  evictions: number;
}
