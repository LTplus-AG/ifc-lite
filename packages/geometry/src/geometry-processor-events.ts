/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Public streaming event, batch configuration, and geometry-hashing constants
 * for `GeometryProcessor`.
 */

import type { CoordinateInfo, MeshData } from './types.js';
import type { NativeBatchTelemetry } from './platform-bridge.js';
import type { UnitRefusedEvent } from './byte-streaming-prepass-result.js';
import type { GeometryDiagnostics } from './diagnostics.js';
import type { SkippedHungElements } from './hung-job-recovery.js';
import type { GlobalPlanSkip } from './global-instance-plan.js';

/**
 * Default quantization grid (metres) for per-entity geometry hashing,
 * mirroring `ifc_lite_geometry::DEFAULT_GEOM_HASH_TOLERANCE` on the Rust
 * side (1 mm). Used by {@link GeometryProcessor.enableGeometryHashes}.
 */
export const DEFAULT_GEOM_HASH_TOLERANCE = 1.0e-3;

/**
 * Dynamic batch configuration for streaming.
 *
 * The batch size is a function of the model's size alone: `getStreamingBatchSize`
 * reads `fileSizeMB` (falling back to the buffer's own length when it is absent
 * or zero) and picks a fixed value from a size ladder. There is no ramp-up, and
 * no other field on this object is consulted.
 */
export interface DynamicBatchConfig {
  /** File size in MB for adaptive sizing; omitted ⇒ measured from the buffer. */
  fileSizeMB?: number;
}

export type StreamingGeometryEvent =
  | { type: 'start'; totalEstimate: number }
  | { type: 'model-open'; modelID: number }
  | {
      type: 'batch';
      meshes: MeshData[];
      totalSoFar: number;
      coordinateInfo?: CoordinateInfo;
      nativeTelemetry?: NativeBatchTelemetry;
      /** Emit-both GPU-instancing: per-batch IFNS shards (transferable). The
       *  consumer decodes + uploads them as instanced overlays; present only
       *  once the wasm exposes processGeometryBatchInstanced. */
      instancedShards?: ArrayBuffer[];
      /** Opt-in compact `IFGP` binary GPU parametric descriptor blobs (transferable). */
      gpuParametricBlobs?: ArrayBuffer[];
      gpuParametricItems?: number;
      /** Geometry-diff hashes (#924) for instanced-ONLY entities — those whose
       *  whole geometry went to the shard, so no flat MeshData carries the hash.
       *  Parallel arrays (express id → hash) so compare still detects changes on
       *  repeated opaque elements. Present only when geometry hashing is on. */
      instancedGeometryHashIds?: Uint32Array;
      instancedGeometryHashValues?: BigUint64Array;
      /** World boxes (#1891) for those same instanced-only entities: SIX values
       *  per `instancedGeometryHashIds` entry, `minXYZ` then `maxXYZ`, absolute
       *  world in the renderer's Y-up frame. A NaN span means that entity
       *  produced no box; the whole array is omitted when none did. */
      instancedGeometryAabbValues?: Float64Array;
      /** Proved enclosed volumes in m³ (#1993) for those same instanced-only
       *  entities: ONE value per `instancedGeometryHashIds` entry, `NaN` where
       *  the kernel could not prove one. The whole array is omitted when no
       *  entity in the batch had a volume. */
      instancedGeometryVolumeValues?: Float64Array;
    }
  | { type: 'colorUpdate'; updates: Map<number, [number, number, number, number]> }
  | { type: 'rtcOffset'; rtcOffset: { x: number; y: number; z: number }; hasRtc: boolean }
  | UnitRefusedEvent
  | {
      /**
       * Per-worker memory snapshot, emitted once per geometry worker once
       * it has finished processing. Aggregated by the viewer's
       * `memoryAccounting` module to surface total WASM heap and mesh
       * byte counts across all parallel workers.
       */
      type: 'workerMemory';
      workerIndex: number;
      wasmHeapBytes: number;
      meshBytes: number;
    }
  /**
   * Liveness heartbeat from a long-running pre-pass / parallel pipeline.
   * Carries no payload other than a phase tag. Consumers should treat any
   * `progress` event as "pipeline still alive" and reset their watchdog.
   * Existing consumers safely ignore unknown discriminants — this variant
   * is additive.
   */
  | { type: 'progress'; phase: 'prepass' | 'workers' }
  | {
      type: 'complete';
      totalMeshes: number;
      coordinateInfo: CoordinateInfo;
      /** CSG / opening diagnostics aggregated over the whole load (the
       *  GeometryDiagnostics contract). Omitted when none were recorded or on
       *  non-parallel load paths. See ./diagnostics.ts for the field semantics
       *  and which counts are exact vs batch-summed upper bounds. */
      diagnostics?: GeometryDiagnostics;
      /** Elements skipped because their geometry never finished (#4884); omitted when none. */
      skippedHungElements?: SkippedHungElements;
      /** Distinct type records whose type geometry the prepass left out as undecodable (F2, #8341). Absent when unknown (older wasm, native path), which is not 0. */
      omittedTypeRecords?: number;
      /** Why a requested global instance plan did not run (`job-cap`: more pre-pass jobs than it plans; `mixed-units`: projects whose units differ); absent otherwise. */
      globalPlanSkipped?: GlobalPlanSkip;
    };
