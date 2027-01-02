/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Streaming, native-path, worker-pool, and adaptive execution layer for
 * `GeometryProcessor`, layered on top of `GeometryProcessorCore`.
 */

import { yieldForPaint } from '@ifc-lite/data';
import { CoordinateHandler } from './coordinate-handler.js';
import type { GeometryDiagnostics } from './diagnostics.js';
import { withBuildingRotation } from './geometry-coordinate.js';
import { streamNativeGeometry } from './geometry-native.js';
import { processParallel, type ProcessParallelOptions } from './geometry-parallel.js';
import { GeometryProcessorCore } from './geometry-processor-core.js';
import type { DynamicBatchConfig, StreamingGeometryEvent } from './geometry-processor-events.js';
import type { ProcessAdaptiveOptions } from './geometry-processor-options.js';
import { adaptiveRefusalEvents, processStreamingBytes } from './geometry-wasm-streaming.js';
import { snapshotWorkerWasm } from './geometry-worker-init.js';
import { initMainThreadEngine } from './main-engine-init.js';
import { omittedTypeRecordsField } from './omitted-type-records.js';
import type { StallPhaseHandle } from './stall-phase.js';
import type { MeshData } from './types.js';
import { acquireWasmStreamingOperation } from './wasm-streaming-guard.js';
import { DEFAULT_PARALLEL_THRESHOLD } from './geometry-route-warning.js';
import { canRunWorkerPool, hasWorkerMemory } from './worker-count.js';

export abstract class GeometryProcessorStreaming extends GeometryProcessorCore {
  private async *processStreamingBytes(
    buffer: Uint8Array,
    coordinates: CoordinateHandler,
    batchConfig: number | DynamicBatchConfig,
    // Federation RTC origin, overriding the pre-pass's per-model detection so
    // every model shares one coordinate space — mirrors `geometry-parallel.ts`.
    sharedRtcOffset?: { x: number; y: number; z: number },
  ): AsyncGenerator<StreamingGeometryEvent> {
    yield* processStreamingBytes(
      this.bridge,
      coordinates,
      this.gpuParametric ? this.gpuParametricClassMask ?? true : false,
      buffer,
      batchConfig,
      sharedRtcOffset,
    );
  }

  /**
   * Process IFC file with streaming output for progressive rendering.
   * This async generator starts meshing when consumed. In a browser it runs on the main thread. Under Tauri it uses the native bridge.
   * Construct `new GeometryProcessor({ enableInstancing: false })` when you read only event.meshes. Draw placed parts only (isPlacedGeometryClass), without rooms, openings and virtual elements.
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
      : acquireWasmStreamingOperation('processStreaming', this.bridge);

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

    // This load's own coordinate state: another load must not change its frame (#15632).
    const coordinates = new CoordinateHandler();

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
          coordinates,
          (stats) => { this.lastNativeStats = stats; },
          {
            coalesce: false,
            processMeshes: (meshes) => coordinates.processMeshesIncremental(meshes),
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
      this.warnRoute(buffer.length, 'main');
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

      yield* this.processStreamingBytes(buffer, coordinates, batchConfig, sharedRtcOffset);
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
      new CoordinateHandler(),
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
      new CoordinateHandler(),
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
    if (!signal?.aborted) this.warnRoute(buffer.byteLength || fileOptions?.file?.size || 0, 'pool');
    yield* processParallel(buffer, new CoordinateHandler(), sharedRtcOffset, existingSab, {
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
   * Construct `new GeometryProcessor({ enableInstancing: false })` when you read only event.meshes. Draw placed parts only (isPlacedGeometryClass), without rooms, openings and virtual elements.
   * @param buffer IFC file buffer
   * @param options Configuration options
   * @param options.sizeThreshold File size threshold in bytes (default: 2MB)
   * @param options.batchSize Number of meshes per batch for streaming (default: 25)
   * @param options.entityIndex Optional entity index for priority-based loading
   * @yields Load events in order. Geometry arrives in `batch` events, and one element can
   *   contribute several entries that all carry its `expressId`.
   */
  async *processAdaptive(
    buffer: Uint8Array,
    options: ProcessAdaptiveOptions = {}
  ): AsyncGenerator<StreamingGeometryEvent> {
    const sizeThreshold = options.sizeThreshold ?? DEFAULT_PARALLEL_THRESHOLD;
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

    // This load's own coordinate state: another load must not change its frame (#15632).
    const coordinates = new CoordinateHandler();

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
      let diagnostics: GeometryDiagnostics | undefined;

      if (this.isNative && this.platformBridge) {
        // NATIVE PATH - single batch processing
        console.time('[GeometryProcessor] native-adaptive-sync');
        const result = await this.platformBridge.processGeometry(syncBuffer);
        allMeshes = result.meshes;
        console.timeEnd('[GeometryProcessor] native-adaptive-sync');
      } else {
        // WASM PATH — Family-A pre-pass + job batches (SAB-safe, bytes in).
        this.warnRoute(effectiveBytes, 'main');
        const result = await this.collectMeshesViaPrePassAsync(syncBuffer, coordinates, options.sharedRtcOffset);
        ({ meshes: allMeshes, buildingRotation, omittedTypeRecords, diagnostics } = result);
        if (yield* adaptiveRefusalEvents(result, coordinates)) return;
      }

      // Process coordinate shifts
      coordinates.processMeshesIncremental(allMeshes);
      const coordinateInfo = withBuildingRotation(
        coordinates.getFinalCoordinateInfo(),
        buildingRotation,
      );

      // Emit as single batch for immediate rendering
      yield {
        type: 'batch',
        meshes: allMeshes,
        totalSoFar: allMeshes.length,
        coordinateInfo: coordinateInfo || undefined,
      };

      yield {
        type: 'complete',
        totalMeshes: allMeshes.length,
        coordinateInfo,
        ...omittedTypeRecordsField(omittedTypeRecords),
        ...(diagnostics ? { diagnostics } : {}),
      };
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
}
