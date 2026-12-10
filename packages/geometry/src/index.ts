/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * @ifc-lite/geometry - Geometry processing bridge
 * Now powered by IFC-Lite native Rust WASM (exact-arithmetic CSG kernel)
 */

// IFC-Lite components (recommended - faster)
export { IfcLiteBridge, type SymbolicRepresentationCollection, type SymbolicPolyline, type SymbolicCircle, type ProfileCollection, type ProfileEntryJs } from './ifc-lite-bridge.js';
export type { ExtrusionDefinitions, SweptDiskDescriptions } from './analytic-descriptions.js';
export { exportRhinoScene, RHINO_SCENE_DEFAULTS, RHINO_UNITS, RHINO_COORDINATES, RHINO_LAYER_SCHEMES, RHINO_PROPERTIES, type RhinoSceneBuffers, type RhinoSceneExportOptions } from './rhino-export.js';
import { safeUtf8Decode, yieldForPaint } from '@ifc-lite/data';

// Platform bridge abstraction (auto-selects WASM or native based on environment)
export {
  createPlatformBridge,
  isTauri,
  type IPlatformBridge,
  type GeometryProcessingResult,
  type GeometryStats as PlatformGeometryStats,
  type StreamingOptions,
  type StreamingProgress,
  type GeometryBatch,
  type MetadataBootstrapPayload,
  type MetadataBootstrapEntitySummary,
  type MetadataBootstrapSpatialNode,
} from './platform-bridge.js';

// Public CSG / opening diagnostics contract (surfaced on the streaming `complete`
// event and the native ProcessingStats).
export type { GeometryDiagnostics } from './diagnostics.js';
export { mergeGeometryDiagnostics } from './diagnostics.js';
export type { HbjsonStats } from './hbjson-stats.js'; // consumed by the CLI + viewer energy-export UI

// Typed export-failure contract (fail-closed empty exports, mirrors Rust ExportError).
export { NO_RENDER_GEOMETRY, isNoRenderGeometryError, TERRAIN_REFUSED, terrainRefusalReason } from './export-errors.js';
export { exportCityJson, CITYJSON_REFUSED, cityJsonRefusalReason, exportGeoParquet, type CityJsonExport, type CityJsonExportOptions, type GeoParquetExport } from './payload-exports.js';
export type { LandXmlTerrainExport, LandXmlTerrainExportOptions, LandXmlTerrainSurface } from './landxml-terrain-export.js';

// The index-parallel layouts the geometry-hash pass emits — six values per id
// for the world box (#1891), one for the proved volume (#1993) — shared with
// consumers that read the instanced-only side-channel off the streaming `batch`
// event rather than off a `MeshData`. Both resolve the absent `NaN` sentinel to
// `undefined`, which is the only place that conversion is allowed to happen.
export { geometryAabbAt, geometryVolumeAt } from './geometry-fingerprints.js';

// Support components
export { BufferBuilder } from './buffer-builder.js';
export { CoordinateHandler, NORMAL_COORD_THRESHOLD_M } from './coordinate-handler.js';
export type { RtcFrame } from './rtc-frame.js';
export { canRunWorkerPool, computeWorkerCount, pickWorkerCount, type WorkerCountInputs, type WorkerCountResult } from './worker-count.js';
export { getGeometryStreamWatchdogMs, type WatchdogInputs } from './watchdog.js';
export { DEFAULT_HUNG_JOB_TIMEOUT_MS, type SkippedHungElements } from './hung-job-recovery.js';
// #4902: which pre-worker pipeline phase a consumer's own stream watchdog
// should attribute a stall to, derived from the pool's own gate state.
export { type StallPhase, type StallPhaseHandle } from './stall-phase.js';
// Cold-start prewarm: start the shared wasm fetch+compile before a file is
// opened so the download overlaps think time instead of blocking first
// geometry. The host app decides when (idle / intent) and affordability.
export { prewarmSharedWasmModule, compileSharedWasmModule } from './wasm-shared-module.js';
export type { GeometryMeshingSettings } from './meshing-settings.js';
// `__IFC_LITE_*` flag bindings the host reads; the viewer registry spreads these (#6962).
export { GEOMETRY_PERF_FLAG_BINDINGS, GLOBAL_INSTANCING_MIN_BYTES, globalInstancingApplies, inSmallFileTier, readGlobalInstancingFlag } from './perf-flags.js';
// Stale-deployment WASM-asset detection (#1363). The host app subscribes to
// WASM_ASSET_UNAVAILABLE_EVENT and uses `isWasmAssetUnavailableError` to
// reload onto the deployment; `notifyIfWasmAssetUnavailable` stays internal.
export {
  isWasmAssetUnavailableError, isWorkerScriptSkewMessage,
  WASM_ASSET_UNAVAILABLE_EVENT,
} from './wasm-asset-error.js';
// WebAssembly runtime-trap contract (#1898). A trap taken by an operation
// drops only the engine handle that took it and propagates unchanged, so the
// host can report it; a trap taken while INITIALIZING cannot be recovered in
// this document and is reported as `WASM_RUNTIME_UNRECOVERABLE` + the event,
// which the host answers by offering a reload (never automatically — a crash
// mid-session would discard the user's work).
export {
  isWasmRuntimeTrap,
  isWasmRuntimeUnrecoverableError,
  WASM_RUNTIME_UNRECOVERABLE_CODE,
  WASM_RUNTIME_UNRECOVERABLE_EVENT,
} from './wasm-runtime-trap.js';
export {
  // The magic/version/layout constants are intentionally NOT re-exported: no consumer outside the codec and
  // its tests; `DecodedInstancedShard.carriesItemIds` is the stride answer. (#1238, #2985)
  decodeInstancedShard,
  type DecodedInstancedShard,
  type DecodedInstancedTemplate,
  type DecodedInstance,
} from './packed-instanced-decoder.js';
export { encodeInstancedShard, type InstancedShardTemplateInput, type InstancedShardInstanceInput } from './packed-instanced-encoder.js';

export * from './types.js';
export * from './spatial-reference.js';
import { IfcLiteBridge } from './ifc-lite-bridge.js';
import type { ExtrusionDefinitions, SweptDiskDescriptions } from './analytic-descriptions.js';
import { notifyIfWasmAssetUnavailable } from './wasm-asset-error.js';
import { exportMerged, planMapConversionNormalization, planSectionExport } from './map-normalization-capability.js';
import { BufferBuilder } from './buffer-builder.js';
import { CoordinateHandler } from './coordinate-handler.js';
import { GEOM_CLASS_OCCURRENCE, geometryClassOf } from './geometry-class.js';
import { createLifetime } from '@ifc-lite/wasm-lifecycle';
import { createPlatformBridge, isTauri, type GeometryStats as PlatformGeometryStats, type IPlatformBridge } from './platform-bridge.js';
import type { GeometryMeshingSettings } from './meshing-settings.js';
import type { GeometryResult, MeshData, CoordinateInfo, GridAxis, TessellationQuality, KmzAltitudeMode, SimplifyMeshesResult } from './types.js';
import type { HbjsonStats } from './hbjson-stats.js';
import type { LandXmlTerrainExport, LandXmlTerrainExportOptions } from './landxml-terrain-export.js';

// Extracted sub-modules
import { getStreamingBatchSize, convertMeshCollectionToBatch, withBuildingRotation } from './geometry-coordinate.js';
import { resolveRtcFrame, type RtcFrame } from './rtc-frame.js';
import { streamNativeGeometry } from './geometry-native.js';
import { processParallel, type ProcessParallelOptions } from './geometry-parallel.js';
import { acquireWasmStreamingOperation } from './wasm-streaming-guard.js';
import { canRunWorkerPool } from './worker-count.js';
import type { StallPhaseHandle } from './stall-phase.js';
import type { ByteStreamingPrePassResult, UnitRefusedEvent } from './byte-streaming-prepass-result.js';
import { buildPrePassWithFinishes } from './style-finishes.js';
import { omittedTypeRecordsField, readOmittedTypeRecords } from './omitted-type-records.js';
import { extractCollectionGpuParametric } from './worker-gpu-parametric.js';

/**
 * Default quantization grid (metres) for per-entity geometry hashing,
 * mirroring `ifc_lite_geometry::DEFAULT_GEOM_HASH_TOLERANCE` on the Rust
 * side (1 mm). Used by {@link GeometryProcessor.enableGeometryHashes}.
 */
export const DEFAULT_GEOM_HASH_TOLERANCE = 1.0e-3;

export type { GeometryProcessorOptions } from './geometry-processor-options.js';
import type { GeometryProcessorOptions } from './geometry-processor-options.js';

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
      coordinateInfo?: import('./types.js').CoordinateInfo;
      nativeTelemetry?: import('./platform-bridge.js').NativeBatchTelemetry;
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
      coordinateInfo: import('./types.js').CoordinateInfo;
      /** CSG / opening diagnostics aggregated over the whole load (the
       *  GeometryDiagnostics contract). Omitted when none were recorded or on
       *  non-parallel load paths. See ./diagnostics.ts for the field semantics
       *  and which counts are exact vs batch-summed upper bounds. */
      diagnostics?: import('./diagnostics.js').GeometryDiagnostics;
      /** Elements skipped because their geometry never finished (#4884); omitted when none. */
      skippedHungElements?: import('./hung-job-recovery.js').SkippedHungElements;
      /** Distinct type records whose type geometry the prepass left out as undecodable (F2, #8341). Absent when unknown (older wasm, native path), which is not 0. */
      omittedTypeRecords?: number;
      /** Why a requested global instance plan did not run (`job-cap`: more pre-pass jobs than it plans); absent otherwise. */ globalPlanSkipped?: import('./global-instance-plan.js').GlobalPlanSkip;
    };

// QueuedNativeStreamingEvent and the native stream constants
// have been extracted to ./geometry-native.ts

export class GeometryProcessor {
  private static largeFileByteStreamingThreshold = 256 * 1024 * 1024;

  private bridge: IfcLiteBridge | null = null;
  private platformBridge: IPlatformBridge | null = null;
  /** Native path: one platform bridge per processor, single-flight, released by `dispose()` (F5). */
  private readonly nativeLifetime = createLifetime<IPlatformBridge>({
    start: async () => {
      const bridge = await createPlatformBridge();
      try {
        await bridge.init();
      } catch (error) {
        bridge.dispose?.();
        throw error;
      }
      return bridge;
    },
    release: (bridge) => bridge.dispose?.(),
    supersededError: () => new Error('GeometryProcessor.init() was superseded by dispose() before it finished'),
  });
  private bufferBuilder: BufferBuilder;
  private coordinateHandler: CoordinateHandler;
  private isNative: boolean = false;
  private lastNativeStats: PlatformGeometryStats | null = null;
  private mergeLayers: boolean;
  private enableInstancing: boolean;
  private tessellationQuality: TessellationQuality | null;
  private skipSmallCuts: boolean;
  private skipVoids: boolean; private deferMainThreadInit: boolean; outOfCore?: boolean; onOutOfCoreDecision?: (ran: boolean) => void; // out-of-core ingest as the host decided it (unset = explicit global/URL) and whether each pool load ran it (`ProcessParallelOptions`)
  compactCellSize?: number; // worker-pool compact GPU records at this cell size, after `loadCompactGeometry()` (`ProcessParallelOptions.compactCellSize`); unset = off
  globalInstancing?: boolean; onGlobalInstancingDecision?: (applies: boolean) => void; gpuParametric?: boolean;

  constructor(options: GeometryProcessorOptions = {}) {
    this.bufferBuilder = new BufferBuilder();
    this.coordinateHandler = new CoordinateHandler();
    this.isNative = options.preferNative !== false && isTauri();
    this.mergeLayers = options.mergeLayers === true;
    this.enableInstancing = options.enableInstancing !== false;
    this.tessellationQuality = options.tessellationQuality ?? null;
    this.skipSmallCuts = options.skipSmallCuts === true;
    this.skipVoids = options.skipVoids === true;
    this.gpuParametric = options.gpuParametric === true;
    this.deferMainThreadInit = options.deferMainThreadInit === true;
    if (this.isNative && this.skipVoids) {
      throw new Error("skipVoids requires preferNative: false; the third-party native bridge has no gross-geometry contract.");
    }

    if (!this.isNative) {
      this.bridge = new IfcLiteBridge();
      // Cache the merge-layers flag on the bridge eagerly — if init() hasn't
      // run yet the bridge stores the value and replays it on the freshly-
      // built IfcAPI. Call sites opt in via { mergeLayers: true }.
      this.bridge.setMergeLayers(this.mergeLayers);
      // Same eager cache-and-replay for the tessellation level (#976).
      this.bridge.setTessellationQuality(this.tessellationQuality);
      // …and the tier-independent small-cut skip (#1286).
      this.bridge.setSkipSmallCuts(this.skipSmallCuts);
      this.bridge.setSkipVoids(this.skipVoids);
    }
  }

  /**
   * Initialize the geometry processor
   * In Tauri: Creates platform bridge for native Rust processing
   * In browser: Loads WASM
   */
  async init(): Promise<void> {
    if (this.isNative) {
      // Concurrent and repeated calls share one platform bridge.
      this.platformBridge = await this.nativeLifetime.init();
    } else {
      // WASM path
      if (this.bridge) {
        try {
          await this.bridge.init();
        } catch (err) {
          // A rotated/missing engine binary after a redeploy (#1363) can't be
          // recovered by retrying the same hashed URL — signal the host to
          // reload onto the current deployment. No-op for any other failure.
          notifyIfWasmAssetUnavailable(err);
          throw err;
        }
      }
    }
  }

  /**
   * Process IFC file and extract geometry (synchronous, use processStreaming for large files)
   * @param buffer IFC file buffer
   * @param entityIndex Optional entity index for priority-based loading
   */
  async process(buffer: Uint8Array, entityIndex?: Map<number, any>): Promise<GeometryResult> {
    void entityIndex;

    let meshes: MeshData[];

    if (this.isNative && this.platformBridge) {
      // NATIVE PATH - Use Tauri commands
      console.time('[GeometryProcessor] native-processing');
      const result = await this.platformBridge.processGeometry(buffer);
      meshes = result.meshes;
      console.timeEnd('[GeometryProcessor] native-processing');
    } else {
      // WASM PATH - Synchronous processing on main thread
      // For large files, use processStreaming() instead
      if (!this.bridge?.isInitialized()) {
        await this.init();
      }
      const mainThreadResult = await this.collectMeshesMainThread(buffer);
      meshes = mainThreadResult.meshes;
      // Merge building rotation from WASM into coordinate info
      const coordinateInfoFromHandler = this.coordinateHandler.processMeshes(meshes);
      const buildingRotation = mainThreadResult.buildingRotation;
      const coordinateInfo: CoordinateInfo = {
        ...coordinateInfoFromHandler,
        buildingRotation,
      };
      // Build GPU-ready buffers
      const bufferResult = this.bufferBuilder.processMeshes(meshes);

      // Combine results
      return {
        meshes: bufferResult.meshes,
        totalTriangles: bufferResult.totalTriangles,
        totalVertices: bufferResult.totalVertices,
        coordinateInfo,
      };
    }

    // Handle large coordinates by shifting to origin
    const coordinateInfo = this.coordinateHandler.processMeshes(meshes);

    // Build GPU-ready buffers
    const bufferResult = this.bufferBuilder.processMeshes(meshes);

    // Combine results
    const result: GeometryResult = {
      meshes: bufferResult.meshes,
      totalTriangles: bufferResult.totalTriangles,
      totalVertices: bufferResult.totalVertices,
      coordinateInfo,
    };

    return result;
  }

  /**
   * Process IFC geometry directly from a filesystem path in native desktop
   * hosts. This avoids copying IFC content through JS when the host already
   * has the file path.
   */
  async processPath(path: string): Promise<GeometryResult> {
    if (!this.isNative) {
      throw new Error('Path-based geometry processing is only available in native desktop builds');
    }
    if (!this.platformBridge) {
      await this.init();
    }
    if (!this.platformBridge?.processGeometryPath) {
      throw new Error('Native platform bridge does not support file-path geometry processing');
    }

    const result = await this.platformBridge.processGeometryPath(path);
    const coordinateInfo = this.coordinateHandler.processMeshes(result.meshes);

    return {
      meshes: result.meshes,
      totalTriangles: result.totalTriangles,
      totalVertices: result.totalVertices,
      coordinateInfo,
    };
  }

  /**
   * Collect ALL meshes for a buffer via the Family-A pre-pass + job-batch
   * path — the same WASM entry points (`buildPrePassOnce` +
   * `processGeometryBatch`) that the worker pool and the >256 MB streaming
   * path already use. This is the single main-thread mesh-production
   * implementation; it replaces the legacy whole-file
   * `IfcLiteMeshCollector` / `parseMeshes` path.
   *
   * The merge-layers toggle is stateful on the bridge's IfcAPI (applied in
   * `init()` via `bridge.setMergeLayers`), so the batch path honours it
   * without any per-call argument. Bytes are passed straight through —
   * no `TextDecoder` materialization of the whole file.
   */
  /**
   * Surface the world→render metadata (unit scale + applied RTC offset) from
   * a pre-pass result onto the coordinate handler (issue #945). Used by the
   * sync WASM mesh path and the streaming path; the federation-override rule
   * itself lives in `resolveRtcFrame` (rtc-frame.ts), shared with
   * `geometry-parallel.ts`.
   */
  private applyPrePassMetadata(
    prePass: ByteStreamingPrePassResult,
    sharedRtcOffset?: { x: number; y: number; z: number },
  ): RtcFrame {
    const frame = resolveRtcFrame(prePass, sharedRtcOffset);
    this.coordinateHandler.setWasmMetadata(
      prePass.unitScale,
      frame.needsShift ? { x: frame.x, y: frame.y, z: frame.z } : null,
      frame,
      prePass.siteOrigin,
    );
    return frame;
  }

  private collectMeshesViaPrePass(
    buffer: Uint8Array,
    sharedRtcOffset?: { x: number; y: number; z: number },
  ): { meshes: MeshData[]; buildingRotation?: number; omittedTypeRecords?: number } {
    if (!this.bridge) {
      throw new Error('WASM bridge not initialized');
    }

    const api = this.bridge.getApi();
    const prePass = buildPrePassWithFinishes(api, buffer);
    const omittedTypeRecords = readOmittedTypeRecords(api); // F2 #8341: before the next install resets it
    const rtc = this.applyPrePassMetadata(prePass, sharedRtcOffset);
    try {
      const meshes: MeshData[] = [];
      const totalJobs = prePass.totalJobs ?? 0;

      if (prePass.jobs && totalJobs > 0) {
        // One batch over all jobs — synchronous callers want the full set.
        const collection = api.processGeometryBatch(
          buffer,
          prePass.jobs,
          prePass.unitScale,
          rtc.x,
          rtc.y,
          rtc.z,
          rtc.needsShift,
          prePass.voidKeys,
          prePass.voidCounts,
          prePass.voidValues,
          prePass.styleIds,
          prePass.styleColors,
          prePass.planeAngleToRadians,
          prePass.materialElementIds,
          prePass.materialColorCounts,
          prePass.materialColors,
        );
        // Loop, not `push(...batch)`: spreading passes one ARGUMENT per mesh,
        // and past V8's ~65k argument ceiling that throws RangeError "Maximum
        // call stack size exceeded" — Holter Tower (~110k meshes) hits it.
        const batch = convertMeshCollectionToBatch(collection);
        for (let i = 0; i < batch.length; i++) meshes.push(batch[i]);
      }

      return { meshes, buildingRotation: prePass.buildingRotation ?? undefined, omittedTypeRecords };
    } finally {
      // Always release the pre-pass cache — even if processGeometryBatch throws.
      api.clearPrePassCache?.();
    }
  }

  /**
   * Collect meshes on main thread using IFC-Lite WASM.
   */
  private async collectMeshesMainThread(buffer: Uint8Array, _entityIndex?: Map<number, any>): Promise<{ meshes: MeshData[]; buildingRotation?: number }> {
    return this.collectMeshesViaPrePass(buffer);
  }

  // getStreamingBatchSize, convertMeshCollectionToBatch,
  // convertInstancedCollectionToBatch, and withBuildingRotation have been
  // extracted to ./geometry-coordinate.ts and are used as free functions.

  private async *processStreamingBytes(
    buffer: Uint8Array,
    batchConfig: number | DynamicBatchConfig,
    // Federation RTC origin, overriding the pre-pass's per-model detection so
    // every model shares one coordinate space — mirrors `geometry-parallel.ts`.
    sharedRtcOffset?: { x: number; y: number; z: number },
  ): AsyncGenerator<StreamingGeometryEvent> {
    if (!this.bridge) {
      throw new Error('WASM bridge not initialized');
    }

    const api = this.bridge.getApi();
    const prePass = buildPrePassWithFinishes(api, buffer);
    const omitted = omittedTypeRecordsField(readOmittedTypeRecords(api)); // F2 #8341
    const rtc = this.applyPrePassMetadata(prePass, sharedRtcOffset);

    // try/finally releases the pre-pass cache on every exit: the totalJobs===0
    // early return, a throw, or the consumer abandoning the generator.
    try {
      yield { type: 'model-open', modelID: 0 };

      // Always publish the selected frame, including authoritative false/zero.
      yield { type: 'rtcOffset', rtcOffset: { x: rtc.x, y: rtc.y, z: rtc.z }, hasRtc: rtc.needsShift };
      if (prePass.unitRefused) yield { type: 'unitRefused' };

      const buildingRotation = prePass.buildingRotation ?? undefined;
      if (!prePass.jobs || prePass.totalJobs === 0) {
        const coordinateInfo = withBuildingRotation(
          this.coordinateHandler.getFinalCoordinateInfo(),
          buildingRotation,
        );
        yield { type: 'complete', totalMeshes: 0, coordinateInfo, ...omitted };
        return;
      }

      const batchSize = getStreamingBatchSize(buffer, batchConfig);
      // Cap at ~30 batches max to avoid excessive per-batch overhead
      const maxBatches = 30;
      const effectiveBatchSize = Math.max(batchSize, Math.ceil(prePass.totalJobs / maxBatches));
      let totalMeshes = 0;

      const gpApi = api as { setGpuParametricEnabled?: (enabled: boolean) => void };
      for (let startJob = 0; startJob < prePass.totalJobs; startJob += effectiveBatchSize) {
        const endJob = Math.min(startJob + effectiveBatchSize, prePass.totalJobs);
        const jobSlice = prePass.jobs.slice(startJob * 3, endJob * 3);
        let collection: ReturnType<typeof api.processGeometryBatch>;
        // Scope the shared-api IFGP toggle strictly to the synchronous batch call so
        // no concurrent consumer running across `yield` / `yieldForPaint` observes it.
        if (this.gpuParametric === true) gpApi.setGpuParametricEnabled?.(true);
        try {
          collection = api.processGeometryBatch(
            buffer, jobSlice, prePass.unitScale, rtc.x, rtc.y, rtc.z, rtc.needsShift,
            prePass.voidKeys, prePass.voidCounts, prePass.voidValues, prePass.styleIds, prePass.styleColors,
            prePass.planeAngleToRadians, prePass.materialElementIds, prePass.materialColorCounts, prePass.materialColors,
          );
        } finally {
          if (this.gpuParametric === true) gpApi.setGpuParametricEnabled?.(false);
        }
        const gp = extractCollectionGpuParametric(collection);
        const batch = convertMeshCollectionToBatch(collection);
        if (batch.length === 0 && !gp.gpuParametricBlobs) { await yieldForPaint(); continue; }
        this.coordinateHandler.processMeshesIncremental(batch);
        totalMeshes += batch.length + (gp.gpuParametricItems ?? 0);
        const currentCoordinateInfo = this.coordinateHandler.getCurrentCoordinateInfo();
        const coordinateInfo = currentCoordinateInfo ? withBuildingRotation(currentCoordinateInfo, buildingRotation) : null;
        yield { type: 'batch', meshes: batch, totalSoFar: totalMeshes, coordinateInfo: coordinateInfo || undefined, ...gp };
        await yieldForPaint();
      }

      const coordinateInfo = withBuildingRotation(
        this.coordinateHandler.getFinalCoordinateInfo(),
        buildingRotation,
      );
      yield { type: 'complete', totalMeshes, coordinateInfo, ...omitted };
    } finally {
      api.clearPrePassCache?.();
    }
  }

  /**
   * Process IFC file with streaming output for progressive rendering
   * Uses native Rust in Tauri, WASM in browser
   * @param buffer IFC file buffer
   * @param entityIndex Optional entity index for priority-based loading
   * @param batchConfig Dynamic batch configuration or fixed batch size
   */
  async *processStreaming(
    buffer: Uint8Array,
    _entityIndex?: Map<number, any>,
    batchConfig: number | DynamicBatchConfig = 25,
    sharedRtcOffset?: { x: number; y: number; z: number },
  ): AsyncGenerator<StreamingGeometryEvent> {
    const releaseWasmOperation = this.isNative
      ? null
      : acquireWasmStreamingOperation('processStreaming');

    try {
      yield* this.processStreamingUnlocked(buffer, _entityIndex, batchConfig, sharedRtcOffset);
    } finally {
      releaseWasmOperation?.();
    }
  }

  private async *processStreamingUnlocked(
    buffer: Uint8Array,
    _entityIndex?: Map<number, any>,
    batchConfig: number | DynamicBatchConfig = 25,
    sharedRtcOffset?: { x: number; y: number; z: number },
  ): AsyncGenerator<StreamingGeometryEvent> {
    // Initialize if needed
    if (this.isNative) {
      if (!this.platformBridge) {
        await this.init();
      }
    } else if (!this.bridge?.isInitialized()) {
      await this.init();
    }

    // Reset coordinate handler for new file
    this.coordinateHandler.reset();

    if (this.isNative && this.platformBridge) {
      // NATIVE PATH — Tauri streaming. This used to carry its own near-identical
      // copy of the drain loop, which meant the stream-failure handling in
      // `streamNativeGeometry` (hang on a bare rejection, `complete` for a
      // stream that reported `onError`, a post-completion teardown rejection
      // retro-failing a finished load) had to be fixed and tested twice — and
      // only the copy in `geometry-native.ts` had tests. The two differed on
      // exactly two axes, both now explicit options; the loop itself is shared,
      // so one test covers every native route.
      console.time('[GeometryProcessor] native-streaming');
      try {
        yield* streamNativeGeometry(
          (options) => this.platformBridge!.processGeometryStreaming(buffer, options),
          buffer.length / 1000,
          this.coordinateHandler,
          (stats) => { this.lastNativeStats = stats; },
          {
            coalesce: false,
            processMeshes: (meshes) => this.coordinateHandler.processMeshesIncremental(meshes),
          },
        );
      } finally {
        // In a `finally` because the loop can now throw: leaving the timer open
        // makes the next load's `console.time` warn about a duplicate label.
        console.timeEnd('[GeometryProcessor] native-streaming');
      }
    } else {
      // Yield start event FIRST so UI can update before heavy processing
      // (the native branch above emits its own `start` / `model-open` pair).
      yield { type: 'start', totalEstimate: buffer.length / 1000 };

      // Yield to main thread before heavy processing begins
      await yieldForPaint();

      // WASM PATH — single-threaded fallback (no SAB / Worker). Route ALL
      // sizes through the Family-A pre-pass + job-batch streamer; the old
      // 256 MB gate (above which we already used `processStreamingBytes`)
      // is gone, so there is one byte-based streaming implementation and
      // the legacy whole-file `IfcLiteMeshCollector` is no longer used.
      if (!this.bridge) {
        throw new Error('WASM bridge not initialized');
      }

      yield* this.processStreamingBytes(buffer, batchConfig, sharedRtcOffset);
    }
  }

  /**
   * Stream geometry directly from a filesystem path in native desktop hosts.
   * This avoids copying very large IFC files through JS and Tauri IPC.
   */
  async *processStreamingPath(
    path: string,
    estimatedBytes: number = 0,
    cacheKey?: string,
  ): AsyncGenerator<StreamingGeometryEvent> {
    if (!this.isNative) {
      throw new Error('File-path geometry streaming is only available in native desktop builds');
    }
    if (!this.platformBridge) {
      await this.init();
    }
    if (!this.platformBridge?.processGeometryStreamingPath) {
      throw new Error('Native platform bridge does not support file-path streaming');
    }

    yield* streamNativeGeometry(
      (options) => this.platformBridge!.processGeometryStreamingPath!(path, options, cacheKey),
      estimatedBytes > 0 ? estimatedBytes / 1000 : 0,
      this.coordinateHandler,
      (stats) => { this.lastNativeStats = stats; },
    );
  }

  async *processStreamingCache(
    cacheKey: string
  ): AsyncGenerator<StreamingGeometryEvent> {
    if (!this.isNative) {
      throw new Error('Native cached geometry streaming is only available in native desktop builds');
    }
    if (!this.platformBridge) {
      await this.init();
    }
    if (!this.platformBridge?.processGeometryStreamingCache) {
      throw new Error('Native platform bridge does not support cached geometry streaming');
    }

    yield* streamNativeGeometry(
      (options) => this.platformBridge!.processGeometryStreamingCache!(cacheKey, options),
      0,
      this.coordinateHandler,
      (stats) => { this.lastNativeStats = stats; },
    );
  }

  /**
   * Process IFC file in parallel using Web Workers.
   * Each worker gets its own WASM instance and processes a disjoint slice
   * of the geometry entity list. Batches are yielded as they arrive from
   * any worker, enabling progressive rendering while utilizing multiple cores.
   *
   * @param buffer IFC file buffer
   */
  async *processParallel(
    buffer: Uint8Array,
    sharedRtcOffset?: { x: number; y: number; z: number },
    /** Reuse a SAB the caller has already shared with another worker. */
    existingSab?: SharedArrayBuffer,
    /** Callback fired when the streaming pre-pass exports its entity index. */
    onEntityIndex?: (
      ids: Uint32Array,
      starts: Uint32Array,
      lengths: Uint32Array, oversizedIdCount?: number, // #3395 refused records
      malformedRecordCount?: number, // #3790 scan stopped: 0 or 1
    ) => void,
    /**
     * Explicit wasm asset URL forwarded to the worker pool. See
     * `ProcessParallelOptions.wasmUrls` in `geometry-parallel.ts` for
     * the full rationale — needed only for bundlers that can't transform
     * `new URL('ifc-lite_bg.wasm', import.meta.url)` inside the worker
     * dist (or deployments that serve wasm from a separate origin).
     * Vite + webpack 5 consumers leave this undefined.
     */
    wasmUrls?: { wasm?: string },
    /**
     * Explicit geometry-worker count for A/B tuning (the viewer's
     * `?geomWorkers=N` knob). Overrides the cores-tier heuristic but stays
     * clamped to the memory budget. Geometry output is unaffected (workers
     * process disjoint, deterministic element slices). Undefined ⇒ heuristic.
     */
    workerCountOverride?: number,
    sourceFingerprint?: SharedArrayBuffer,
    /** Terminates the worker pool and ends the stream (#4884). */
    signal?: AbortSignal,
    /** Opt in to hung-call recovery; see `ProcessParallelOptions.hungJobTimeoutMs` (#4884). */
    hungJobTimeoutMs?: number,
    /** See `ProcessParallelOptions.stallPhaseHandle` (#4902). */
    stallPhaseHandle?: StallPhaseHandle, trace?: ProcessParallelOptions['trace'], // #6956
  ): AsyncGenerator<StreamingGeometryEvent> {
    // Initialize main-thread bridge unless caller explicitly opted into deferring it.
    if (!this.deferMainThreadInit && !this.bridge?.isInitialized()) await this.init();
    yield* processParallel(buffer, this.coordinateHandler, sharedRtcOffset, existingSab, {
      onEntityIndex,
      sourceFingerprint,
      signal,
      hungJobTimeoutMs,
      stallPhaseHandle, trace, outOfCore: this.outOfCore, onOutOfCoreDecision: this.onOutOfCoreDecision,
      // Every pool worker meshes with this processor's settings (#540, #924, #976, #1286; meshing-settings.ts).
      ...this.meshingSettings(),
      compactCellSize: this.compactCellSize, globalInstancing: this.globalInstancing, onGlobalInstancingDecision: this.onGlobalInstancingDecision,
      wasmUrls, workerCountOverride,
    });
  }

  /**
   * Adaptive processing: load small files in one batch and stream larger files for a fast first frame.
   * @param buffer IFC file buffer
   * @param options Configuration options
   * @param options.sizeThreshold File size threshold in bytes (default: 2MB)
   * @param options.batchSize Number of meshes per batch for streaming (default: 25)
   * @param options.entityIndex Optional entity index for priority-based loading
   * @yields StreamingGeometryEvent with 'batch' events containing MeshData[].
   *   Multiple meshes may share the same expressId (one per material/part).
   *   Consumers should group by expressId for per-element rendering or picking.
   */
  async *processAdaptive(
    buffer: Uint8Array,
    options: {
      sizeThreshold?: number;
      batchSize?: number | DynamicBatchConfig;
      entityIndex?: Map<number, any>;
      /** Shared RTC offset from first federated model (IFC Z-up coords).
       *  Overrides per-model RTC detection for federation alignment. */
      sharedRtcOffset?: { x: number; y: number; z: number };
      /** Reuse a SAB already populated by the caller (parser worker, etc.). */
      existingSab?: SharedArrayBuffer;
      /** Fresh per-load prepass fingerprint cell; optional optimization only. */
      sourceFingerprint?: SharedArrayBuffer;
      /**
       * Callback fired when the streaming pre-pass exports its entity
       * index. Enables a peer worker (e.g. parser) to skip its own scan.
       * Only fires on the parallel-streaming path.
       */
      onEntityIndex?: (
        ids: Uint32Array,
        starts: Uint32Array,
        lengths: Uint32Array, oversizedIdCount?: number, // #3395 refused records
        malformedRecordCount?: number, // #3790 scan stopped: 0 or 1
      ) => void;
      /** Explicit wasm asset URL forwarded to the worker pool.
       * See `processParallel(...).wasmUrls` for rationale. */
      wasmUrls?: { wasm?: string };
      /**
       * Explicit geometry-worker count for A/B tuning (viewer `?geomWorkers=N`).
       * Forwarded to the parallel path; clamped to the memory budget there.
       * Geometry output is unaffected by the count.
       */
      workerCountOverride?: number;
      /** Terminates the parallel worker pool; see `ProcessParallelOptions.signal` (#4884). */
      signal?: AbortSignal;
      /** Opt in to hung-call recovery on the parallel path (#4884). */
      hungJobTimeoutMs?: number;
      /** See `ProcessParallelOptions.stallPhaseHandle` (#4902); parallel path only. */
      stallPhaseHandle?: StallPhaseHandle;
      trace?: ProcessParallelOptions['trace']; // parallel spans (#6956) and adaptive route markers
    } = {}
  ): AsyncGenerator<StreamingGeometryEvent> {
    const sizeThreshold = options.sizeThreshold ?? 2 * 1024 * 1024; // Default 2MB
    const batchConfig = options.batchSize ?? 25;
    const useParallel = buffer.length >= sizeThreshold && canRunWorkerPool();

    // Initialize main-thread bridge unless delegating straight to workers with deferMainThreadInit.
    if (this.isNative) {
      if (!this.platformBridge) await this.init();
    } else if (!(useParallel && this.deferMainThreadInit) && !this.bridge?.isInitialized()) {
      await this.init();
    }

    // Reset coordinate handler for new file
    this.coordinateHandler.reset();

    // Small files: Load all at once (sync)
    if (buffer.length < sizeThreshold) {
      options.trace?.milestone('geometry.noWorkerPool');
      yield { type: 'start', totalEstimate: buffer.length / 1000 };

      yield { type: 'model-open', modelID: 0 };

      let allMeshes: MeshData[];
      let buildingRotation: number | undefined;
      let omittedTypeRecords: number | undefined;

      if (this.isNative && this.platformBridge) {
        // NATIVE PATH - single batch processing
        console.time('[GeometryProcessor] native-adaptive-sync');
        const result = await this.platformBridge.processGeometry(buffer);
        allMeshes = result.meshes;
        console.timeEnd('[GeometryProcessor] native-adaptive-sync');
      } else {
        // WASM PATH — Family-A pre-pass + job batches (SAB-safe, bytes in).
        ({ meshes: allMeshes, buildingRotation, omittedTypeRecords } = this.collectMeshesViaPrePass(buffer, options.sharedRtcOffset));
      }

      // Process coordinate shifts
      this.coordinateHandler.processMeshesIncremental(allMeshes);
      const coordinateInfo = withBuildingRotation(
        this.coordinateHandler.getFinalCoordinateInfo(),
        buildingRotation,
      );

      // Emit as single batch for immediate rendering
      yield {
        type: 'batch',
        meshes: allMeshes,
        totalSoFar: allMeshes.length,
        coordinateInfo: coordinateInfo || undefined,
      };

      yield { type: 'complete', totalMeshes: allMeshes.length, coordinateInfo, ...omittedTypeRecordsField(omittedTypeRecords) };
    } else {
      // Large files: parallel or streaming
      if (!useParallel) options.trace?.milestone('geometry.noWorkerPool');
      if (useParallel) {
        yield* this.processParallel(
          buffer,
          options.sharedRtcOffset,
          options.existingSab,
          options.onEntityIndex,
          options.wasmUrls,
          options.workerCountOverride,
          options.sourceFingerprint,
          options.signal,
          options.hungJobTimeoutMs,
          options.stallPhaseHandle, options.trace,
        );
      } else {
        yield* this.processStreaming(buffer, options.entityIndex, batchConfig, options.sharedRtcOffset);
      }
    }
  }

  /** The settings this processor meshes with; see meshing-settings.ts. */
  meshingSettings(): GeometryMeshingSettings {
    return {
      mergeLayers: this.mergeLayers,
      enableInstancing: this.enableInstancing,
      tessellationQuality: this.tessellationQuality,
      skipSmallCuts: this.skipSmallCuts,
      skipVoids: this.skipVoids,
      geometryHashTolerance: this.bridge?.getComputeGeometryHashes() ?? null,
      gpuParametric: this.gpuParametric === true,
    };
  }

  /**
   * Enable per-entity geometry fingerprinting on the WASM mesh pass
   * (issue #924). Once on, every `processGeometryBatch` populates
   * `MeshCollection.geometryHashValues`, which `convertMeshCollectionToBatch`
   * attaches to each `MeshData.geometryHash`. RTC-invariant + tolerance-
   * quantized; default tolerance is {@link DEFAULT_GEOM_HASH_TOLERANCE} (1 mm).
   *
   * The same switch also populates `MeshCollection.geometryAabbValues`, which
   * lands on `MeshData.geometryAabb` (#1891) — the absolute world box that lets
   * a consumer tell a move from a reshape instead of reading one changed-hash
   * bit — and `MeshCollection.geometryVolumeValues`, which lands on
   * `MeshData.geometryVolume` (#1993), the proved enclosed volume the diff
   * engine's split/merge detector weighs one element against several. Nothing
   * is computed while this is off.
   *
   * Safe to call before `init()` — the bridge caches the value and replays
   * it on the freshly-built IfcAPI. No-op on the native/desktop path (the
   * Tauri pipeline does not emit hashes yet). Pass `null` to disable.
   */
  enableGeometryHashes(tolerance: number | null = DEFAULT_GEOM_HASH_TOLERANCE): void {
    this.bridge?.setComputeGeometryHashes(tolerance);
  }

  /**
   * Select the tessellation detail level for curved geometry (issue #976).
   * Equivalent to the `tessellationQuality` constructor option; `null`
   * restores the engine default (`'medium'` — output identical to the
   * pre-quality pipeline). Applies to geometry processed AFTER the call
   * (set before `process*` — already-emitted meshes are not regenerated).
   *
   * Safe to call before `init()` — the bridge caches the value and replays
   * it on the freshly-built IfcAPI. No-op on the native/desktop path (the
   * Tauri pipeline does not consume the level yet).
   */
  setTessellationQuality(level: TessellationQuality | null): void {
    this.tessellationQuality = level;
    this.bridge?.setTessellationQuality(level);
  }

  /** Read back the active tessellation quality (null = engine default). */
  getTessellationQuality(): TessellationQuality | null {
    return this.tessellationQuality;
  }

  /**
   * Get the WASM API instance for advanced operations (e.g., entity scanning)
   */
  getApi() {
    if (!this.bridge || !this.bridge.isInitialized()) {
      return null;
    }
    return this.bridge.getApi();
  }

  getLastNativeStats(): PlatformGeometryStats | null {
    return this.lastNativeStats;
  }

  // enqueueNativeStreamingEvent and streamNativeGeometry have been
  // extracted to ./geometry-native.ts

  /**
   * Parse symbolic representations (Plan, Annotation, FootPrint) from IFC content
   * These are pre-authored 2D curves for architectural drawings (door swings, window cuts, etc.)
   * @param buffer IFC file buffer
   * @returns Collection of symbolic polylines and circles
   */
  parseSymbolicRepresentations(
    buffer: Uint8Array,
    frame?: RtcFrame,
  ): import('@ifc-lite/wasm').SymbolicRepresentationCollection | null {
    if (!this.bridge || !this.bridge.isInitialized()) {
      return null;
    }
    // SAB-safe: caller may pass a SharedArrayBuffer-backed view, which
    // both Firefox and Chromium reject in raw `TextDecoder.decode`.
    const content = safeUtf8Decode(buffer);
    return this.bridge.parseSymbolicRepresentations(content, frame);
  }

  /**
   * Parse IfcAlignment directrix curves into a flat Float32Array of 3D
   * line-list vertices `[x0,y0,z0, x1,y1,z1, …]` in renderer Y-up world space
   * (RTC-subtracted, metres). Rendered as thin lines (not a ribbon mesh) to
   * match IfcGrid / IfcAnnotation. Feed straight to `renderer.setLineOverlay('alignment', …)`.
   * @param buffer IFC file buffer
   * @returns Flat line-list vertices, or null if not initialized
   */
  parseAlignmentLines(buffer: Uint8Array, frame?: RtcFrame): Float32Array | null {
    if (!this.bridge || !this.bridge.isInitialized()) {
      return null;
    }
    // SAB-safe: caller may pass a SharedArrayBuffer-backed view, which
    // both Firefox and Chromium reject in raw `TextDecoder.decode`.
    const content = safeUtf8Decode(buffer);
    return this.bridge.parseAlignmentLines(content, frame);
  }

  /**
   * Parse `IfcGrid` / `IfcGridAxis` into a flat Float32Array of 3D line-list
   * vertices `[x0,y0,z0, x1,y1,z1, …]` (one segment per axis) in renderer Y-up
   * world space (RTC-subtracted, metres) — the same frame the streamed meshes
   * render in, so grids overlay the model by construction (issue #945). Feed to
   * `setLineOverlay('grid', …)`, NOT `'annotation'` (it expands bounds, #967).
   * @param buffer IFC file buffer
   * @returns Flat line-list vertices, or null if not initialized
   */
  parseGridLines(buffer: Uint8Array, frame?: RtcFrame): Float32Array | null {
    if (!this.bridge || !this.bridge.isInitialized()) {
      return null;
    }
    const content = safeUtf8Decode(buffer);
    return this.bridge.parseGridLines(content, frame);
  }

  /**
   * Parse `IfcGrid` / `IfcGridAxis` into structured per-axis data (tag +
   * endpoints) in renderer Y-up world space (RTC-subtracted, metres). Use when
   * you also need the axis tags to render grid bubbles / labels (issue #945).
   *
   * Returns plain {@link GridAxis} objects (the underlying zero-copy WASM
   * collection is consumed internally), or null if not initialized.
   * @param buffer IFC file buffer
   */
  parseGridAxes(buffer: Uint8Array, frame?: RtcFrame): GridAxis[] | null {
    if (!this.bridge || !this.bridge.isInitialized()) {
      return null;
    }
    const content = safeUtf8Decode(buffer);
    // GridAxisCollection and each GridAxisJs from getAxis are wasm-bindgen
    // handles owning WASM memory — free them deterministically (AGENTS.md §7).
    const collection = this.bridge.parseGridAxes(content, frame);
    try {
      const axes: GridAxis[] = [];
      for (let i = 0; i < collection.length; i++) {
        const a = collection.getAxis(i);
        if (!a) continue;
        try {
          const start = a.start;
          const end = a.end;
          axes.push({
            gridId: a.gridId,
            axisId: a.axisId,
            tag: a.tag,
            start: [start[0], start[1], start[2]],
            end: [end[0], end[1], end[2]],
          });
        } finally {
          a.free();
        }
      }
      return axes;
    } finally {
      collection.free();
    }
  }

  /** IFC Z-up swept-disk curves in metres; omitted IDs select all, empty IDs none; null until init. */
  extractSweptDiskDescriptions(buffer: Uint8Array, ids?: Uint32Array): SweptDiskDescriptions | null {
    return this.bridge?.isInitialized() ? this.bridge.extractSweptDiskDescriptions(buffer, ids) : null;
  }

  /** Exact extrusion sources in file units and world-metre uses; omitted IDs select all, empty IDs none; null until init. */
  extractExtrusionDefinitions(buffer: Uint8Array, ids?: Uint32Array): ExtrusionDefinitions | null {
    return this.bridge?.isInitialized() ? this.bridge.extractExtrusionDefinitions(buffer, ids) : null;
  }

  /** Extract IfcExtrudedAreaSolid profiles and transforms for 2D projection.
   * `modelIndex` is the federation index; null until initialized. */
  extractProfiles(buffer: Uint8Array, modelIndex: number = 0): import('@ifc-lite/wasm').ProfileCollection | null {
    if (!this.bridge?.isInitialized()) return null;
    // SAB-safe: caller may pass a SharedArrayBuffer-backed view, which
    // both Firefox and Chromium reject in raw `TextDecoder.decode`.
    const content = safeUtf8Decode(buffer);
    return this.bridge.extractProfiles(content, modelIndex);
  }

  /** Rust domain exporters return bytes to avoid V8 string-size limits; decode
   * text with TextDecoder. They return null before init(). `isolated`:
   * undefined selects all; an empty array hides every mesh. Keep distinct.
   * No written mesh throws `NO_RENDER_GEOMETRY`, as `exportGlb` does. */
  exportObj(
    buffer: Uint8Array,
    includeNormals = true,
    hidden: Uint32Array = new Uint32Array(),
    isolated: Uint32Array | undefined = undefined,
  ): Uint8Array | null {
    if (!this.bridge?.isInitialized()) return null;
    return this.bridge.exportObj(buffer, includeNormals, hidden, isolated);
  }

  /**
   * Export render geometry as a binary GLB. Fails closed: a model whose visible
   * mesh set is empty throws the typed `NO_RENDER_GEOMETRY` error (match with
   * `isNoRenderGeometryError`) instead of returning a valid but empty GLB.
   *
   * `nameByGlobalId` (default `false`) makes each element one top-level node
   * named by its IFC `GlobalId`, with its mesh parts as children, so tools
   * that identify objects by node name can map them back to the element
   * (#9011). Placement, geometry and materials are unchanged.
   */
  exportGlb(
    buffer: Uint8Array,
    includeMetadata = false,
    hidden: Uint32Array = new Uint32Array(),
    isolated: Uint32Array | undefined = undefined,
    hiddenTypesCsv = '',
    lit = true,
    emissive = false,
    nameByGlobalId = false,
  ): Uint8Array | null {
    if (!this.bridge?.isInitialized()) return null;
    return this.bridge.exportGlb(buffer, includeMetadata, hidden, isolated, hiddenTypesCsv, lit, emissive, nameByGlobalId);
  }

  diagnoseGeometry(buffer: Uint8Array): import('./diagnostics.js').GeometryDiagnostics | undefined {
    return this.bridge?.isInitialized() ? this.bridge.diagnoseGeometry(buffer) : undefined;
  }

  /** Read the hosted door graph or a route in its known connections as JSON. Requires the WASM bridge. */
  doorTopology(buffer: Uint8Array, from?: number, to?: number, spatial = false): string {
    if (this.isNative) throw new Error('Door topology requires the WASM bridge.');
    if (!this.bridge?.isInitialized()) throw new Error('IFC-Lite not initialized. Call init() first.');
    return this.bridge.doorTopology(buffer, from, to, spatial);
  }

  exportCsv(
    buffer: Uint8Array,
    mode: 'entities' | 'properties' | 'quantities' | 'spatial' = 'entities',
    delimiter = ',',
    includeProperties = false,
  ): Uint8Array | null {
    if (!this.bridge?.isInitialized()) return null;
    return this.bridge.exportCsv(buffer, mode, delimiter, includeProperties);
  }

  exportJson(
    buffer: Uint8Array,
    pretty = false,
    includeProperties = true,
    includeQuantities = true,
  ): Uint8Array | null {
    if (!this.bridge?.isInitialized()) return null;
    return this.bridge.exportJson(buffer, pretty, includeProperties, includeQuantities);
  }

  exportJsonld(
    buffer: Uint8Array,
    context = '',
    includeProperties = true,
    includeQuantities = false,
    pretty = false,
    included: Uint32Array | undefined = undefined,
  ): Uint8Array | null {
    if (!this.bridge?.isInitialized()) return null;
    return this.bridge.exportJsonld(buffer, context, includeProperties, includeQuantities, pretty, included);
  }
  /** Canonical Rust export plans; unsupported platforms refuse explicitly. */
  planSectionExport(buffer: Uint8Array, planes: string, trim: boolean): string { return planSectionExport(this.bridge, this.platformBridge, buffer, planes, trim); }
  planMapConversionNormalization(buffer: Uint8Array): string { return planMapConversionNormalization(this.bridge, this.platformBridge, buffer); }
  exportStep(
    buffer: Uint8Array,
    schema = '',
    included: Uint32Array | undefined = undefined,
    mutationsJson = '',
  ): Uint8Array | null {
    if (!this.bridge?.isInitialized()) return null;
    return this.bridge.exportStep(buffer, schema, included, mutationsJson);
  }

  exportIfcx(buffer: Uint8Array, onlyKnownProperties = true, pretty = false): Uint8Array | null {
    if (!this.bridge?.isInitialized()) return null;
    return this.bridge.exportIfcx(buffer, onlyKnownProperties, pretty);
  }

  /** Export OpenUSD (`.usda` ASCII) — a real Z-up USD stage (geometry-backed).
   * No render geometry throws `NO_RENDER_GEOMETRY`, as `exportGlb` does. */
  exportUsd(buffer: Uint8Array): Uint8Array | null {
    if (!this.bridge?.isInitialized()) return null;
    return this.bridge.exportUsd(buffer);
  }

  /** Merge several IFC models (raw byte buffers) into one STEP/IFC UTF-8 byte buffer. */
  exportMerged(buffers: Uint8Array[], schema = ''): Uint8Array | null {
    return exportMerged(this.bridge, buffers, schema);
  }

  /**
   * Assemble a GLB from already-produced meshes (no re-meshing) — the viewer path.
   * Flattens `MeshData[]` into the wasm binding's parallel arrays. The caller passes
   * exactly the meshes it wants emitted (its own visibility filtering). `lit` emits
   * standard PBR materials that shade from normals; `false` ⇒ flat
   * `KHR_materials_unlit` (the historical look — #1321). `emissive` self-illuminates
   * each material at its base colour (core glTF `emissiveFactor`) so renderers with
   * no ambient/IBL — Google Earth — don't render it near-black (#1427). `worldMatrix` =
   * `renderFrameWorldMatrix(coordinateInfo)`: restored on the GLB root (#7734). */
  exportGlbFromMeshes(meshes: MeshData[], includeMetadata = false, lit = true, emissive = false, worldMatrix?: ArrayLike<number>): Uint8Array | null {
    if (!this.bridge?.isInitialized()) return null;
    let totalV = 0;
    let totalI = 0;
    for (const m of meshes) {
      totalV += m.positions.length;
      totalI += m.indices.length;
    }
    const positions = new Float32Array(totalV);
    const normals = new Float32Array(totalV);
    const indices = new Uint32Array(totalI);
    const vertexCounts = new Uint32Array(meshes.length);
    const indexCounts = new Uint32Array(meshes.length);
    const colors = new Float32Array(meshes.length * 4);
    const origins = new Float64Array(meshes.length * 3);
    const expressIds = new Uint32Array(meshes.length);
    let vo = 0;
    let io = 0;
    for (let i = 0; i < meshes.length; i++) {
      const m = meshes[i];
      positions.set(m.positions, vo);
      if (m.normals && m.normals.length === m.positions.length) normals.set(m.normals, vo);
      indices.set(m.indices, io);
      vertexCounts[i] = m.positions.length / 3;
      indexCounts[i] = m.indices.length;
      const c = m.color ?? [0.8, 0.8, 0.8, 1];
      colors[i * 4] = c[0]; colors[i * 4 + 1] = c[1]; colors[i * 4 + 2] = c[2]; colors[i * 4 + 3] = c[3];
      const o = m.origin ?? [0, 0, 0];
      origins[i * 3] = o[0]; origins[i * 3 + 1] = o[1]; origins[i * 3 + 2] = o[2];
      expressIds[i] = m.expressId ?? 0;
      vo += m.positions.length;
      io += m.indices.length;
    }
    return this.bridge.exportGlbFromMeshes(
      positions, normals, indices, vertexCounts, indexCounts, colors, origins, expressIds, includeMetadata, lit, emissive, worldMatrix,
    );
  }

  /**
   * Demesher: simplify already-produced element meshes at per-element levels
   * (1-4 = cavity removal + clustering at 0.5/0.25/0.10/0.03 triangle ratio,
   * 5 = bounding box). Pass ALL of the target elements' MeshData records
   * (per-material submeshes included); non-occurrence records (type-library
   * shapes) are ignored. Returns replacement meshes (swap into the scene via
   * `removeMeshesForEntities` + `addMeshes`) plus each element's geometry in
   * its IFC object-placement frame in file units, for `applySimplifiedGeometry`.
   *
   * `originShift` is `coordinateInfo.originShift` (IFC Z-up metres);
   * `unitScale` is metres per project length unit (defaults to 1 = metres).
   * Returns null if the wasm bridge is not initialized.
   */
  simplifyMeshes(
    meshes: MeshData[],
    levels: ReadonlyMap<number, number>,
    options: { originShift?: { x: number; y: number; z: number }; unitScale?: number } = {},
  ): SimplifyMeshesResult | null {
    if (!this.bridge?.isInitialized()) return null;
    const records = meshes.filter(
      (m) => geometryClassOf(m) === GEOM_CLASS_OCCURRENCE && levels.has(m.expressId) && m.indices.length >= 3,
    );
    const requested = new Set(levels.keys());
    const covered = new Set(records.map((m) => m.expressId));
    const result: SimplifyMeshesResult = { elements: [], skipped: [] };
    for (const id of requested) {
      if (!covered.has(id)) result.skipped.push({ expressId: id, reason: 'no-records' });
    }
    if (records.length === 0) return result;

    let totalV = 0;
    let totalI = 0;
    for (const m of records) {
      totalV += m.positions.length;
      totalI += m.indices.length;
    }
    const positions = new Float32Array(totalV);
    const normals = new Float32Array(totalV);
    const indices = new Uint32Array(totalI);
    const vertexCounts = new Uint32Array(records.length);
    const indexCounts = new Uint32Array(records.length);
    const origins = new Float64Array(records.length * 3);
    const l2w = new Float64Array(records.length * 16);
    const l2wPresent = new Uint8Array(records.length);
    const expressIds = new Uint32Array(records.length);
    const recordLevels = new Uint8Array(records.length);
    let vo = 0;
    let io = 0;
    for (let i = 0; i < records.length; i++) {
      const m = records[i];
      positions.set(m.positions, vo);
      if (m.normals && m.normals.length === m.positions.length) normals.set(m.normals, vo);
      indices.set(m.indices, io);
      vertexCounts[i] = m.positions.length / 3;
      indexCounts[i] = m.indices.length;
      const o = m.origin ?? [0, 0, 0];
      origins[i * 3] = o[0]; origins[i * 3 + 1] = o[1]; origins[i * 3 + 2] = o[2];
      if (m.localToWorld && m.localToWorld.length === 16) {
        l2w.set(m.localToWorld, i * 16);
        l2wPresent[i] = 1;
      }
      expressIds[i] = m.expressId;
      const level = levels.get(m.expressId) ?? 1;
      // Non-finite levels clamp to 1 (NaN would silently become 0 in the
      // Uint8Array and select an undefined wasm-side level).
      recordLevels[i] = Number.isFinite(level) ? Math.min(5, Math.max(1, Math.round(level))) : 1;
      vo += m.positions.length;
      io += m.indices.length;
    }

    const shift = options.originShift ?? { x: 0, y: 0, z: 0 };
    const out = this.bridge.simplifyMeshes(
      expressIds, recordLevels, positions, normals, indices, vertexCounts, indexCounts,
      origins, l2w, l2wPresent, shift.x, shift.y, shift.z, options.unitScale ?? 1, true,
    );

    // EVERYTHING after the wasm call runs inside the try so `out.free()` in
    // the finally covers every exception path (WASM handles must be freed
    // deterministically). Getters copy into fresh JS-owned arrays.
    try {
      // Element metadata (type/color) carried from the element's DOMINANT
      // source record — the per-material submesh with the most triangles
      // (deterministic: ties keep the first-seen record). The first record
      // is arbitrary submesh order; a small trim strip must not color the
      // whole simplified element.
      const metaRecord = new Map<number, MeshData>();
      for (const m of records) {
        const cur = metaRecord.get(m.expressId);
        if (!cur || m.indices.length > cur.indices.length) metaRecord.set(m.expressId, m);
      }
      const outIds: Uint32Array = out.elementIds;
      const outLevels: Uint8Array = out.levels;
      const outVertexCounts: Uint32Array = out.vertexCounts;
      const outIndexCounts: Uint32Array = out.indexCounts;
      const renderPositions: Float32Array = out.renderPositions;
      const renderNormals: Float32Array = out.renderNormals;
      const renderIndices: Uint32Array = out.renderIndices;
      const renderOrigins: Float64Array = out.renderOrigins;
      const localPositions: Float64Array = out.localPositions;
      const localIndices: Uint32Array = out.localIndices;
      const trisBefore: Uint32Array = out.trisBefore;
      const trisAfter: Uint32Array = out.trisAfter;
      const cavitiesDropped: Uint32Array = out.cavitiesDropped;

      let rvo = 0, rio = 0;
      for (let i = 0; i < outIds.length; i++) {
        const vCount = outVertexCounts[i] * 3;
        const iCount = outIndexCounts[i];
        const src = metaRecord.get(outIds[i]);
        const render: MeshData = {
          expressId: outIds[i],
          ifcType: src?.ifcType ?? 'IfcBuildingElementProxy',
          positions: renderPositions.slice(rvo, rvo + vCount),
          normals: renderNormals.slice(rvo, rvo + vCount),
          indices: renderIndices.slice(rio, rio + iCount),
          color: src?.color ?? [0.8, 0.8, 0.8, 1],
          origin: [renderOrigins[i * 3], renderOrigins[i * 3 + 1], renderOrigins[i * 3 + 2]],
          geometryClass: 0,
          ...(src?.localToWorld ? { localToWorld: src.localToWorld } : {}),
          ...(src?.material ? { material: src.material } : {}), // #5582
        };
        result.elements.push({
          expressId: outIds[i],
          level: outLevels[i],
          render,
          localPositions: localPositions.slice(rvo, rvo + vCount),
          localIndices: localIndices.slice(rio, rio + iCount),
          trisBefore: trisBefore[i],
          trisAfter: trisAfter[i],
          cavitiesDropped: cavitiesDropped[i],
        });
        rvo += vCount;
        rio += iCount;
      }

      const skippedIds: Uint32Array = out.skippedIds;
      const skippedReasons: string[] = out.skippedReasons;
      for (let i = 0; i < skippedIds.length; i++) {
        result.skipped.push({ expressId: skippedIds[i], reason: String(skippedReasons[i] ?? 'unknown') });
      }
      return result;
    } finally {
      out.free();
    }
  }

  /**
   * Build a Google-Earth-ready KMZ from already-produced meshes (no re-meshing) —
   * the working KMZ path (#1427). The model is embedded as COLLADA (`model.dae`),
   * the only `<Model>` format Google Earth loads (a GLB raises "Unsupported element:
   * Model"), with emission-lit double-sided materials.
   * Flattens `MeshData[]` into the wasm binding's parallel arrays.
   * `xAxisAbscissa`/`xAxisOrdinate` are the `IfcMapConversion` grid-north components
   * (pass `undefined` for heading 0). `altitudeMode` selects the KML vertical
   * placement (`'clampToGround'` default rests on the terrain and ignores `altitude`;
   * `'absolute'` places the origin at `altitude` metres MSL). Returns null if not
   * initialized.
   */
  exportKmzFromMeshes(
    meshes: MeshData[],
    latitude: number,
    longitude: number,
    altitude: number,
    xAxisAbscissa: number | undefined,
    xAxisOrdinate: number | undefined,
    name = 'IFC Model',
    altitudeMode?: KmzAltitudeMode,
  ): Uint8Array | null {
    if (!this.bridge?.isInitialized()) return null;
    let totalV = 0;
    let totalI = 0;
    for (const m of meshes) {
      totalV += m.positions.length;
      totalI += m.indices.length;
    }
    const positions = new Float32Array(totalV);
    const normals = new Float32Array(totalV);
    const indices = new Uint32Array(totalI);
    const vertexCounts = new Uint32Array(meshes.length);
    const indexCounts = new Uint32Array(meshes.length);
    const colors = new Float32Array(meshes.length * 4);
    const origins = new Float64Array(meshes.length * 3);
    let vo = 0;
    let io = 0;
    for (let i = 0; i < meshes.length; i++) {
      const m = meshes[i];
      positions.set(m.positions, vo);
      if (m.normals && m.normals.length === m.positions.length) normals.set(m.normals, vo);
      indices.set(m.indices, io);
      vertexCounts[i] = m.positions.length / 3;
      indexCounts[i] = m.indices.length;
      const c = m.color ?? [0.8, 0.8, 0.8, 1];
      colors[i * 4] = c[0]; colors[i * 4 + 1] = c[1]; colors[i * 4 + 2] = c[2]; colors[i * 4 + 3] = c[3];
      const o = m.origin ?? [0, 0, 0];
      origins[i * 3] = o[0]; origins[i * 3 + 1] = o[1]; origins[i * 3 + 2] = o[2];
      vo += m.positions.length;
      io += m.indices.length;
    }
    return this.bridge.exportKmzFromMeshes(
      positions, normals, indices, vertexCounts, indexCounts, colors, origins,
      latitude, longitude, altitude, xAxisAbscissa, xAxisOrdinate, name, altitudeMode,
    );
  }

  /** Export the `IfcSpace` volumes in `buffer` as Honeybee HBJSON. Null if not initialized. */
  exportHbjson(buffer: Uint8Array, name: string): Uint8Array | null {
    return this.bridge?.isInitialized() ? this.bridge.exportHbjson(buffer, name) : null;
  }

  /** Export terrain products (express ids) as LandXML 1.2. Null if not initialized; a refusal throws `TERRAIN_REFUSED:`. */
  exportLandXmlTerrain(buffer: Uint8Array, productIds: Uint32Array, options: LandXmlTerrainExportOptions = {}): LandXmlTerrainExport | null {
    return this.bridge?.isInitialized() ? this.bridge.exportLandXmlTerrain(buffer, productIds, options) : null;
  }

  /** Like {@link exportHbjson}; also returns `HbjsonStats`. Null if not initialized. */
  exportHbjsonWithStats(buffer: Uint8Array, name: string): { content: Uint8Array; stats: HbjsonStats } | null {
    return this.bridge?.isInitialized() ? this.bridge.exportHbjsonWithStats(buffer, name) : null;
  }

  /**
   * Export the `IfcSpace` volumes in `buffer` as a Dragonfly DFJSON string
   * (Ladybug Tools energy model — extruded `Room2D` plates). Returns null if
   * not initialized.
   *
   * WASM path only, deliberately: like {@link exportHbjson} and the other
   * analytic readers here (`extractProfiles`, `parseGridLines`,
   * `parseSymbolicRepresentations`, …) this reads `this.bridge` and so returns
   * null under `isNative`. That is not an oversight specific to DFJSON —
   * `IPlatformBridge` declares no energy export at all, and the native path
   * needs a Tauri host (`isTauri()` requires `window.__TAURI_INTERNALS__`),
   * which no longer ships: the desktop app is decommissioned and the repo
   * carries no `src-tauri`. Giving DFJSON a native route alone would single out
   * one of eight methods for a constraint the whole family shares.
   *
   * @param buffer IFC file buffer
   * @param name Model identifier / display name
   */
  exportDfjson(buffer: Uint8Array, name: string): string | null {
    if (!this.bridge || !this.bridge.isInitialized()) {
      return null;
    }
    return this.bridge.exportDfjson(buffer, name);
  }

  /**
   * Cleanup resources: frees the underlying WASM `IfcAPI` handle
   * deterministically (AGENTS.md "Free every WASM handle deterministically").
   * `IfcLiteBridge.dispose()` also frees whatever the pre-pass / batch caches
   * were still holding on the handle (see the poisoned-mutex recovery note
   * on the Rust `IfcAPI` struct) — meshes and pre-pass results are already
   * freed as they're extracted (`.free()` right after copying into JS
   * arrays plus `clearPrePassCache()` in every load path's `finally`), so
   * this only needs to release the long-lived `IfcAPI` handle itself.
   *
   * The native (Tauri) path has no WASM handle; its platform bridge is
   * disposed, and an `init()` still in flight rejects instead of installing it.
   *
   * Idempotent: `IfcLiteBridge.dispose()` nulls its handle after freeing,
   * so calling this more than once (e.g. an explicit call after a `using`
   * declaration already ran `[Symbol.dispose]()`) is a no-op, not a
   * double-free. On the WASM path an `init()` still in flight rejects
   * instead of rebuilding the handle; a later `init()` rebuilds it.
   */
  dispose(): void {
    this.bridge?.dispose();
    this.nativeLifetime.dispose();
    this.platformBridge = null;
  }

  /**
   * `using processor = new GeometryProcessor(...)` support (TS 5.2+ /
   * ES2022 target): frees the WASM handle deterministically at scope exit.
   */
  [Symbol.dispose](): void {
    this.dispose();
  }
}
