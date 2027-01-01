/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Message protocol types exchanged between the main thread and
 * `geometry.worker.ts` (requests and responses).
 *
 * Re-exported from `geometry.worker.ts` so existing consumer imports remain
 * unchanged while the worker runtime stays decoupled from schema definitions.
 */

import type { BatchSizingConfig } from './batch-sizing.js';
import type { ProjectUnitColumns } from './project-unit-batches.js';
import type { CompactPayload } from './compact-geometry.js';
import type { GeometryDiagnostics } from './diagnostics.js';
import type { PackedFlatVertices, PackedMesh } from './flat-batch-pack.js';
import type {
  GeometryWorkerAddKeyPlanMessage,
  GlobalKeyPlanningField,
  GlobalPlanColumns,
} from './global-instance-plan.js';
import type { GeometryWorkerSetSparseSourceMessage } from './geometry-worker-sparse.js';
import type { GeometryWorkerScanFileShardMessage } from './shard-file-scan.js';
import type { TessellationQuality } from './types.js';
import type { GeometryWorkerSetCompactGeometryMessage } from './worker-compact.js';
import type { GeometryWorkerSetGpuParametricMessage } from './worker-gpu-parametric.js';
import type {
  GeometryWorkerPrefixScoutMessage,
  GeometryWorkerWarmupInlineMessage,
} from './worker-prefix-scout.js';
import type { GeometryWorkerPrePassSparseMessage } from './worker-sparse-prepass.js';

export interface GeometryWorkerInitMessage {
  type: 'init';
  wasmModule?: import('./geometry-worker-init.js').WorkerWasm;
  /** Explicit URL to the wasm-bindgen `.wasm` binary (overrides `import.meta.url` resolution). */
  wasmUrl?: string;
}

/**
 * Sent once with session metadata before `stream-chunk` job slices and
 * `stream-end` completion.
 */
export interface GeometryWorkerStreamStartMessage {
  type: 'stream-start';
  /** A structured-cloned ArrayBuffer on non-isolated hosts. */
  sharedBuffer?: ArrayBufferLike;
  sourceSessionId?: string;
  unitScale: number;
  rtcX: number;
  rtcY: number;
  rtcZ: number;
  needsShift: boolean;
  voidKeys: Uint32Array;
  voidCounts: Uint32Array;
  voidValues: Uint32Array;
  styleIds: Uint32Array;
  styleColors: Uint8Array;
  planeAngleToRadians?: number;
  materialElementIds?: Uint32Array;
  materialColorCounts?: Uint32Array;
  materialColors?: Uint8Array;
  batchSizing?: Partial<BatchSizingConfig>;
}

export interface GeometryWorkerStreamChunkMessage {
  type: 'stream-chunk';
  jobsFlat: Uint32Array;
  /** Host ledger id (#4884), echoed on heartbeats and `slice-done`. */
  seq?: number;
  /** Per-call job cap (#4884): 1 re-runs a hung call's jobs one by one. */
  maxBatchJobs?: number;
}

export interface GeometryWorkerStreamEndMessage {
  type: 'stream-end';
}

/** Update active session style/void arrays mid-stream once pre-pass styles arrive. */
export interface GeometryWorkerSetStylesMessage {
  type: 'set-styles';
  voidKeys: Uint32Array;
  voidCounts: Uint32Array;
  voidValues: Uint32Array;
  styleIds: Uint32Array;
  styleColors: Uint8Array;
  styleFinishes?: Float32Array;
  materialElementIds?: Uint32Array;
  materialColorCounts?: Uint32Array;
  materialColors?: Uint8Array;
}

/** Install a pre-built entity index into the worker's IfcAPI. */
export interface GeometryWorkerSetEntityIndexMessage {
  type: 'set-entity-index';
  ids: Uint32Array;
  starts: Uint32Array;
  lengths: Uint32Array;
}

/** Install pre-computed per-content pre-pass columns (repmaps, type ids, MLI, instance plan). */
export interface GeometryWorkerSetPrepassColumnsMessage extends GlobalPlanColumns {
  type: 'set-prepass-columns';
  referencedRepmaps: Uint32Array;
  instantiatedTypeIds: Uint32Array;
  mappedInstancePlan?: Uint32Array;
  mliElementIds: Uint32Array;
  mliAxis: Uint32Array;
  mliLayerCounts: Uint32Array;
  mliDirectionSense: Float64Array;
  mliOffset: Float64Array;
  mliLayerMaterialIds: Uint32Array;
  mliLayerThicknesses: Float64Array;
}

/** Sharded pre-pass: scan the entity index over one byte range of the shared file buffer. */
export interface GeometryWorkerScanShardMessage {
  type: 'scan-shard';
  sharedBuffer: SharedArrayBuffer;
  sourceSessionId?: string;
  shardIndex: number;
  rangeStart: number;
  rangeEnd: number;
  windowed?: boolean;
}

export interface GeometryWorkerPrePassMessage extends GlobalKeyPlanningField {
  type: 'prepass-streaming';
  sourceFingerprint?: SharedArrayBuffer;
  /** A structured-cloned ArrayBuffer on non-isolated hosts. */
  sharedBuffer: ArrayBufferLike;
  emitSparseFacts?: boolean;
  chunkSize?: number;
  disabledTypes?: string[];
  skipTypeGeometry?: boolean;
}

/** Forward the "Merge Multilayer Walls" toggle (#540) to the worker's IfcAPI. */
export interface GeometryWorkerSetMergeLayersMessage {
  type: 'set-merge-layers';
  enabled: boolean;
}

/** Toggle GPU-instancing partition for this worker (disabled for federated loads). */
export interface GeometryWorkerSetInstancingMessage {
  type: 'set-instancing-enabled';
  enabled: boolean;
}

/** Forward the model-diff "compute geometry hashes" tolerance (#924) to the worker. */
export interface GeometryWorkerSetComputeGeometryHashesMessage {
  type: 'set-compute-geometry-hashes';
  tolerance: number | null;
}

/** Forward the consumer-selected tessellation detail level (#976) to the worker. */
export interface GeometryWorkerSetTessellationQualityMessage {
  type: 'set-tessellation-quality';
  level: TessellationQuality | null;
}

/** Per-load cut policies, replayed on worker recovery. */
export interface GeometryWorkerSetSkipSmallCutsMessage {
  type: 'set-skip-small-cuts';
  enabled: boolean;
  skipVoids?: boolean;
}

/** Sharded pre-pass: resolve one contiguous slice of styled-item spans on this worker. */
export interface GeometryWorkerResolveStylesShardMessage {
  type: 'resolve-styles-shard';
  sharedBuffer: SharedArrayBuffer;
  sourceSessionId?: string;
  sliceIndex: number;
  spans: Uint32Array;
}

/** Sharded pre-pass main call using prebuilt stitched entity-index columns. */
export interface GeometryWorkerPrePassShardedMessage extends GlobalKeyPlanningField {
  type: 'prepass-streaming-sharded';
  sourceFingerprint?: SharedArrayBuffer;
  sharedBuffer: SharedArrayBuffer;
  chunkSize?: number;
  disabledTypes?: string[];
  skipTypeGeometry?: boolean;
  indexIds: Uint32Array;
  indexStarts: Uint32Array;
  indexLengths: Uint32Array;
  indexClasses: Uint8Array;
  emitSparseFacts?: boolean;
}

/** Merge shard-resolved style maps with support spans and emit the canonical `styles` event. */
export interface GeometryWorkerFinalizeStylesMessage {
  type: 'finalize-styles';
  sharedBuffer: SharedArrayBuffer;
  sourceSessionId?: string;
  orphanIds: Uint32Array;
  orphanColors: Float32Array;
  geomIds: Uint32Array;
  geomColors: Float32Array;
  geomFinishes?: Float32Array;
  colourMapSpans: Uint32Array;
  materialDefSpans: Uint32Array;
  relMaterialSpans: Uint32Array;
  voidSpans: Uint32Array;
  fillsSpans: Uint32Array;
  aggregateSpans: Uint32Array;
  /** `IfcRelDefinesByType` records: finalize gives an occurrence without its own material its type's. */
  definesByTypeSpans: Uint32Array;
  planeAngleToRadians: number;
}

export interface GeometryWorkerSetProjectUnitsMessage {
  type: 'set-project-units';
  projectUnits: ProjectUnitColumns;
}

/** Load optional lazy `pkg-extras` raster decoder before meshing `IfcBlobTexture` records. */
export interface GeometryWorkerEnsureBlobRasterMessage {
  type: 'ensure-blob-raster';
}

export type GeometryWorkerRequest =
  | GeometryWorkerInitMessage
  | GeometryWorkerStreamStartMessage
  | GeometryWorkerStreamChunkMessage
  | GeometryWorkerStreamEndMessage
  | GeometryWorkerSetStylesMessage
  | GeometryWorkerEnsureBlobRasterMessage
  | GeometryWorkerSetProjectUnitsMessage
  | GeometryWorkerSetEntityIndexMessage
  | GeometryWorkerSetPrepassColumnsMessage
  | GeometryWorkerAddKeyPlanMessage
  | GeometryWorkerSetMergeLayersMessage
  | GeometryWorkerSetInstancingMessage
  | GeometryWorkerSetComputeGeometryHashesMessage
  | GeometryWorkerSetTessellationQualityMessage
  | GeometryWorkerSetSkipSmallCutsMessage
  | GeometryWorkerSetCompactGeometryMessage
  | GeometryWorkerSetGpuParametricMessage
  | GeometryWorkerScanShardMessage
  | GeometryWorkerScanFileShardMessage
  | GeometryWorkerPrePassSparseMessage
  | { type: 'set-source-buffer'; sharedBuffer: SharedArrayBuffer }
  | GeometryWorkerResolveStylesShardMessage
  | GeometryWorkerPrePassShardedMessage
  | GeometryWorkerFinalizeStylesMessage
  | GeometryWorkerSetSparseSourceMessage
  | GeometryWorkerPrePassMessage
  | GeometryWorkerWarmupInlineMessage
  | GeometryWorkerPrefixScoutMessage;

/** Response to `scan-shard`: one shard's entity-index columns + global handoff offset. */
export interface GeometryWorkerShardResultMessage {
  type: 'shard-result';
  shardIndex: number;
  ids: Uint32Array;
  starts: Uint32Array;
  lengths: Uint32Array;
  classes: Uint8Array;
  handoff: number;
  oversizedIdStarts?: Uint32Array;
  malformedStarts?: Uint32Array;
  typeIndices?: Uint16Array;
  typeStrings?: string[];
  compressedBlocks?: Uint8Array;
  blockSizes?: Uint32Array;
  storedMask?: Uint8Array;
  sha256ChunkHexes?: string[];
}

/** Response to `resolve-styles-shard`: raw resolved style maps as flat columns. */
export interface GeometryWorkerStylesShardResultMessage {
  type: 'styles-shard-result';
  sliceIndex: number;
  orphanIds: Uint32Array;
  orphanColors: Float32Array;
  geomIds: Uint32Array;
  geomColors: Float32Array;
  geomFinishes?: Float32Array;
  error?: string;
}

export interface GeometryWorkerBatchMessage {
  type: 'batch';
  meshes: PackedMesh[];
  flatVertices?: PackedFlatVertices;
  instancedShards?: ArrayBuffer[];
  compactBatches?: CompactPayload[];
  gpuParametricBlobs?: ArrayBuffer[];
  gpuParametricItems?: number;
  instancedOccurrences?: number;
  instancedGeometryHashIds?: Uint32Array;
  instancedGeometryHashValues?: BigUint64Array;
  instancedGeometryAabbValues?: Float64Array;
  instancedGeometryVolumeValues?: Float64Array;
}

export interface GeometryWorkerProgressMessage {
  type: 'progress';
  processedJobs: number;
  totalJobs: number;
  seq?: number;
  callJobs?: number;
  diagnostics?: GeometryDiagnostics;
}

/** Every call of slice `seq` returned (#4884): the host drops it from its ledger. */
export interface GeometryWorkerSliceDoneMessage {
  type: 'slice-done';
  seq: number;
}

export interface GeometryWorkerErrorMessage {
  type: 'error';
  message: string;
  wasmPanicLocation?: string;
  wasmPanicAt?: number;
}

/** Optional memory snapshot emitted right after `complete`. */
export interface GeometryWorkerMemoryMessage {
  type: 'memory';
  meshBytes: number;
  wasmHeapBytes: number;
}
