/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * @ifc-lite/geometry - Geometry processing bridge
 * Now powered by IFC-Lite native Rust WASM (exact-arithmetic CSG kernel)
 */

// IFC-Lite components (recommended - faster)
export { IfcLiteBridge, type SymbolicRepresentationCollection, type SymbolicPolyline, type SymbolicCircle, type ProfileCollection, type ProfileEntryJs } from './ifc-lite-bridge.js';
export { ensureWasmExtras } from './wasm-extras.js';
export { freeWasmInstanceQuietly } from './wasm-instance-free.js';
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
export { canRunWorkerPool, computeWorkerCount, pickWorkerCount, planLoadWorkerCount, type WorkerCountInputs, type WorkerCountResult } from './worker-count.js';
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
export { GEOMETRY_PERF_FLAG_BINDINGS, GLOBAL_INSTANCING_MIN_BYTES, globalInstancingApplies, inSmallFileTier, readGlobalInstancingFlag, readOutOfCoreBudgetBytes } from './perf-flags.js';
export type { BlockedSourceTransfer, SharedSourceBacking } from './blocked-source-types.js';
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
import { createLifetime } from '@ifc-lite/wasm-lifecycle';
import { createPlatformBridge, isTauri, type GeometryStats as PlatformGeometryStats, type IPlatformBridge } from './platform-bridge.js';
import type { GeometryMeshingSettings } from './meshing-settings.js';
import type { GeometryResult, MeshData, CoordinateInfo, GridAxis, TessellationQuality, KmzAltitudeMode, SimplifyMeshesResult } from './types.js';
import type { HbjsonStats } from './hbjson-stats.js';
import type { LandXmlTerrainExport, LandXmlTerrainExportOptions } from './landxml-terrain-export.js';
import { packGlbMeshBuffers } from './glb-mesh-buffers.js';
import { exportKmzFromMeshesViaBridge, simplifyMeshesViaBridge } from './mesh-simplify-kmz.js';

// Extracted sub-modules
import { withBuildingRotation } from './geometry-coordinate.js';
import type { RtcFrame } from './rtc-frame.js';
import { streamNativeGeometry } from './geometry-native.js';
import { processParallel, type ProcessParallelOptions } from './geometry-parallel.js';
import { acquireWasmStreamingOperation } from './wasm-streaming-guard.js';
import { canRunWorkerPool, hasWorkerMemory } from './worker-count.js';
import { initMainThreadEngine } from './main-engine-init.js';
import { snapshotWorkerWasm } from './geometry-worker-init.js';
import type { StallPhaseHandle } from './stall-phase.js';
import { omittedTypeRecordsField } from './omitted-type-records.js';
import {
  DEFAULT_GEOM_HASH_TOLERANCE,
  type DynamicBatchConfig,
  type StreamingGeometryEvent,
} from './geometry-processor-events.js';
import {
  collectMeshesViaPrePass,
  parseGridAxesViaBridge,
  processStreamingBytes,
} from './geometry-wasm-streaming.js';

export { DEFAULT_GEOM_HASH_TOLERANCE, type DynamicBatchConfig, type StreamingGeometryEvent };

export { buildGeometryPrePass, type GeometryPrePass } from './geometry-prepass.js';
import type { GeometryWorkerOptions } from './geometry-worker-options.js';
export type { GeometryWorkerOptions } from './geometry-worker-options.js';
export type { GeometryProcessorOptions } from './geometry-processor-options.js';
import type { GeometryProcessorOptions } from './geometry-processor-options.js';

// QueuedNativeStreamingEvent and the native stream constants
// have been extracted to ./geometry-native.ts

export class GeometryProcessor {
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
  private readonly workerOptions: GeometryWorkerOptions;
  private readonly gpuParametricClassMask?: number;

  constructor(options: GeometryProcessorOptions = {}) {
    this.bufferBuilder = new BufferBuilder();
    this.coordinateHandler = new CoordinateHandler();
    this.isNative = options.preferNative !== false && isTauri();
    this.mergeLayers = options.mergeLayers === true;
    this.enableInstancing = options.enableInstancing !== false;
    this.tessellationQuality = options.tessellationQuality ?? null;
    this.skipSmallCuts = options.skipSmallCuts === true;
    this.skipVoids = options.skipVoids === true;
    this.gpuParametric = options.gpuParametric ?? Boolean(options.gpuParametricClassMask);
    this.gpuParametricClassMask = options.gpuParametricClassMask;
    this.workerOptions = { workerFactory: options.workerFactory, workerWasm: options.workerWasm };
    this.deferMainThreadInit = options.deferMainThreadInit ?? (options.workerWasm !== undefined);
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
    } else if (this.bridge) {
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

  /** Load `@ifc-lite/wasm/extras` before calling exporter/analysis methods. */
  ensureExtras(): Promise<void> {
    return this.bridge ? this.bridge.ensureExtras() : Promise.resolve();
  }

  /**
   * Process IFC file and extract geometry (synchronous, use processStreaming for large files)
   * @param buffer IFC file buffer
   * @param entityIndex Optional entity index for priority-based loading
   */
  async process(buffer: Uint8Array, entityIndex?: ReadonlyMap<number, unknown>): Promise<GeometryResult> {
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
   * path — see `./geometry-wasm-streaming.ts`.
   */
  private collectMeshesViaPrePass(
    buffer: Uint8Array,
    sharedRtcOffset?: { x: number; y: number; z: number },
  ): { meshes: MeshData[]; buildingRotation?: number; omittedTypeRecords?: number } {
    return collectMeshesViaPrePass(this.bridge, this.coordinateHandler, buffer, sharedRtcOffset);
  }

  /**
   * Collect meshes on main thread using IFC-Lite WASM.
   */
  private async collectMeshesMainThread(buffer: Uint8Array, _entityIndex?: ReadonlyMap<number, unknown>): Promise<{ meshes: MeshData[]; buildingRotation?: number }> {
    return this.collectMeshesViaPrePass(buffer);
  }

  private async *processStreamingBytes(
    buffer: Uint8Array,
    batchConfig: number | DynamicBatchConfig,
    // Federation RTC origin, overriding the pre-pass's per-model detection so
    // every model shares one coordinate space — mirrors `geometry-parallel.ts`.
    sharedRtcOffset?: { x: number; y: number; z: number },
  ): AsyncGenerator<StreamingGeometryEvent> {
    yield* processStreamingBytes(
      this.bridge,
      this.coordinateHandler,
      this.gpuParametric ? this.gpuParametricClassMask ?? true : false,
      buffer,
      batchConfig,
      sharedRtcOffset,
    );
  }

  /**
   * Process IFC file with streaming output for progressive rendering
   * Uses native Rust in Tauri, WASM in browser
   * @param buffer IFC file buffer
   * @param entityIndex Optional entity index for priority-based loading
   * @param batchConfig Dynamic batch configuration or fixed batch size
   * @param signal Close the stream on abort, including while paused at a batch.
   */
  async *processStreaming(
    buffer: Uint8Array,
    _entityIndex?: ReadonlyMap<number, unknown>,
    batchConfig: number | DynamicBatchConfig = 25,
    sharedRtcOffset?: { x: number; y: number; z: number },
    signal?: AbortSignal,
  ): AsyncGenerator<StreamingGeometryEvent> {
    if (signal?.aborted) return;
    const stream = this.processStreamingGuarded(buffer, batchConfig, sharedRtcOffset, signal);
    if (!signal) {
      yield* stream;
      return;
    }

    // A consumer can pause at a batch indefinitely. Close the inner stream on
    // abort so its pre-pass cache and single-flight guard are released even
    // if nobody pulls the outer generator again.
    let closing: ReturnType<typeof stream.return> | undefined;
    const onAbort = () => {
      closing = stream.return(undefined);
      void closing.catch(error => console.warn('[GeometryProcessor] Fallback cleanup failed', error));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      while (!signal.aborted) {
        const next = await stream.next();
        if (next.done || signal.aborted) return;
        yield next.value;
      }
    } finally {
      signal.removeEventListener('abort', onAbort);
      await (closing ?? stream.return(undefined));
    }
  }

  private async *processStreamingGuarded(
    buffer: Uint8Array,
    batchConfig: number | DynamicBatchConfig,
    sharedRtcOffset?: { x: number; y: number; z: number },
    signal?: AbortSignal,
  ): AsyncGenerator<StreamingGeometryEvent> {
    const releaseWasmOperation = this.isNative
      ? null
      : acquireWasmStreamingOperation('processStreaming');

    try {
      yield* this.processStreamingUnlocked(buffer, batchConfig, sharedRtcOffset, signal);
    } finally {
      releaseWasmOperation?.();
    }
  }

  private async *processStreamingUnlocked(
    buffer: Uint8Array,
    batchConfig: number | DynamicBatchConfig,
    sharedRtcOffset?: { x: number; y: number; z: number },
    signal?: AbortSignal,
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
      if (signal?.aborted) return;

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

  private async *streamWithoutPool(
    buffer: Uint8Array,
    options: Pick<ProcessParallelOptions, 'file' | 'signal' | 'trace'> & {
      entityIndex?: ReadonlyMap<number, unknown>;
      batchSize?: number | DynamicBatchConfig;
      sharedRtcOffset?: { x: number; y: number; z: number };
    },
  ): AsyncGenerator<StreamingGeometryEvent> {
    options.trace?.milestone('geometry.noWorkerPool');
    if (options.signal?.aborted) return;
    // A file:// caller may have no fetchable engine URL. Seed wasm-bindgen
    // through the same single-flight loader the streaming bridge uses.
    if (this.workerOptions.workerWasm && !this.isNative && !this.bridge?.isInitialized()) {
      await initMainThreadEngine(snapshotWorkerWasm(this.workerOptions.workerWasm));
      if (options.signal?.aborted) return;
    }
    const source = options.file && buffer.length === 0
      ? new Uint8Array(await options.file.arrayBuffer())
      : buffer;
    if (options.signal?.aborted) return;
    yield* this.processStreaming(
      source, options.entityIndex, options.batchSize ?? 25, options.sharedRtcOffset, options.signal,
    );
  }

  /**
   * Process IFC file in parallel using Web Workers. Stream on the main thread
   * if the private pre-pass and one geometry worker cannot both fit.
   * Each worker gets its own WASM instance and processes a disjoint slice
   * of the geometry entity list. Batches are yielded as they arrive from
   * any worker, enabling progressive rendering while utilizing multiple cores.
   *
   * @param buffer IFC file buffer
   */
  async *processParallel(
    buffer: Uint8Array,
    sharedRtcOffset?: { x: number; y: number; z: number },
    existingSab?: SharedArrayBuffer,
    onEntityIndex?: ProcessParallelOptions['onEntityIndex'],
    wasmUrls?: { wasm?: string },
    workerCountOverride?: number,
    sourceFingerprint?: SharedArrayBuffer,
    signal?: AbortSignal,
    hungJobTimeoutMs?: number,
    stallPhaseHandle?: StallPhaseHandle, trace?: ProcessParallelOptions['trace'], // #6956
    fileOptions?: Pick<ProcessParallelOptions, 'file' | 'onBlockedSource'>,
  ): AsyncGenerator<StreamingGeometryEvent> {
    if (!hasWorkerMemory(buffer.byteLength || fileOptions?.file?.size || 0)) {
      yield* this.streamWithoutPool(buffer, { file: fileOptions?.file, sharedRtcOffset, signal, trace });
      return;
    }
    // Initialize main-thread bridge unless caller explicitly opted into deferring it.
    if (!this.deferMainThreadInit && !this.bridge?.isInitialized()) await this.init();
    yield* processParallel(buffer, this.coordinateHandler, sharedRtcOffset, existingSab, {
      onEntityIndex,
      sourceFingerprint,
      signal,
      hungJobTimeoutMs,
      stallPhaseHandle, trace, outOfCore: this.outOfCore, onOutOfCoreDecision: this.onOutOfCoreDecision,
      ...this.meshingSettings(),
      compactCellSize: this.compactCellSize, globalInstancing: this.globalInstancing, onGlobalInstancingDecision: this.onGlobalInstancingDecision,
      ...this.workerOptions, wasmUrls, workerCountOverride,
      ...fileOptions,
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
      entityIndex?: ReadonlyMap<number, unknown>;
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
      onEntityIndex?: ProcessParallelOptions['onEntityIndex'];
      /** Optional `File` backing for zero-whole-file-SAB out-of-core streaming (>= 200 MiB). */
      file?: File;
      /** Fires once file-backed shard scans finish assembling the shared compressed source. */
      onBlockedSource?: ProcessParallelOptions['onBlockedSource'];
      /** Explicit wasm asset URL forwarded to the worker pool.
       * See `processParallel(...).wasmUrls` for rationale. */
      wasmUrls?: { wasm?: string };
      /**
       * Explicit geometry-worker count for A/B tuning (viewer `?geomWorkers=N`).
       * Forwarded to the parallel path; clamped to the memory budget there.
       * Geometry output is unaffected by the count.
       */
      workerCountOverride?: number;
      /** Stops worker processing or closes the fallback stream between batches. */
      signal?: AbortSignal;
      /** Opt in to hung-call recovery on the parallel path (#4884). */
      hungJobTimeoutMs?: number;
      /** See `ProcessParallelOptions.stallPhaseHandle` (#4902); parallel path only. */
      stallPhaseHandle?: StallPhaseHandle;
      trace?: ProcessParallelOptions['trace']; // parallel spans (#6956) and adaptive route markers
    } = {}
  ): AsyncGenerator<StreamingGeometryEvent> {
    const sizeThreshold = options.sizeThreshold ?? 2 * 1024 * 1024; // Default 2MB
    // A streamed File load passes an empty buffer: size it by the file (#13015).
    const effectiveBytes = options.file && buffer.length === 0 ? options.file.size : buffer.length;
    const useParallel = effectiveBytes >= sizeThreshold && canRunWorkerPool(effectiveBytes, this.workerOptions.workerFactory);
    if (effectiveBytes >= sizeThreshold && !useParallel) {
      yield* this.streamWithoutPool(buffer, options);
      return;
    }

    // Initialize main-thread bridge unless delegating straight to workers with deferMainThreadInit.
    if (this.isNative) {
      if (!this.platformBridge) await this.init();
    } else if (!(useParallel && this.deferMainThreadInit) && !this.bridge?.isInitialized()) {
      await this.init();
    }

    // Reset coordinate handler for new file
    this.coordinateHandler.reset();

    // Small files: Load all at once (sync)
    if (effectiveBytes < sizeThreshold) {
      options.trace?.milestone('geometry.noWorkerPool');
      const syncBuffer = options.file && buffer.length === 0
        ? new Uint8Array(await options.file.arrayBuffer())
        : buffer;
      yield { type: 'start', totalEstimate: syncBuffer.length / 1000 };

      yield { type: 'model-open', modelID: 0 };

      let allMeshes: MeshData[];
      let buildingRotation: number | undefined;
      let omittedTypeRecords: number | undefined;

      if (this.isNative && this.platformBridge) {
        // NATIVE PATH - single batch processing
        console.time('[GeometryProcessor] native-adaptive-sync');
        const result = await this.platformBridge.processGeometry(syncBuffer);
        allMeshes = result.meshes;
        console.timeEnd('[GeometryProcessor] native-adaptive-sync');
      } else {
        // WASM PATH — Family-A pre-pass + job batches (SAB-safe, bytes in).
        ({ meshes: allMeshes, buildingRotation, omittedTypeRecords } = this.collectMeshesViaPrePass(syncBuffer, options.sharedRtcOffset));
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
        options.file ? { file: options.file, onBlockedSource: options.onBlockedSource } : undefined,
      );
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
      gpuParametric: this.gpuParametric,
      ...(this.gpuParametric && this.gpuParametricClassMask !== undefined ? { gpuParametricClassMask: this.gpuParametricClassMask } : {}),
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
    return parseGridAxesViaBridge(this.bridge, buffer, frame);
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
    const { positions, normals, indices, vertexCounts, indexCounts, colors, origins, expressIds, finishes } = packGlbMeshBuffers(meshes);
    return this.bridge.exportGlbFromMeshes(
      positions, normals, indices, vertexCounts, indexCounts, colors, origins, expressIds, includeMetadata, lit, emissive, worldMatrix, finishes,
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
    return simplifyMeshesViaBridge(this.bridge, meshes, levels, options);
  }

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
    return exportKmzFromMeshesViaBridge(
      this.bridge, meshes, latitude, longitude, altitude, xAxisAbscissa, xAxisOrdinate, name, altitudeMode,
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
    return this.bridge?.isInitialized() ? this.bridge.exportDfjson(buffer, name) : null;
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
