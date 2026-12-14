/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Tauri streaming event loops and packed geometry shard readers for
 * {@link NativeBridge}.
 */

import type { GeometryBatch, GeometryStats, StreamingOptions } from './platform-bridge.js';
import type { GeometryDiagnostics } from './diagnostics.js';
import { decodePackedGeometryCacheShard } from './packed-geometry-decoder.js';
import { yieldToEventLoop } from '@ifc-lite/data';
import {
  convertNativeBatchTelemetry,
  convertNativeMesh,
  convertPackedNativeBatch,
  type NativeBatchTelemetryPayload,
  type NativeMeshData,
  type NativePackedGeometryBatch,
} from './native-bridge-conversion.js';

export type InvokeFn = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
export type ListenFn = <T>(event: string, handler: (event: { payload: T }) => void) => Promise<() => void>;

interface NativeStreamingProgress { processed: number; total: number; currentType: string; }

interface NativeColorUpdatePayload {
  updates: Array<{ expressId: number; color: [number, number, number, number] }>;
}

interface NativeGeometryCacheManifest {
  version: number; totalMeshes: number; totalVertices: number;
  totalTriangles: number; shardCount: number; metadataSnapshotSize: number;
}

interface NativeGeometryCacheStreamStatus {
  cacheKey: string; totalMeshes: number; readyShardCount: number;
  readyMeshes: number; done: boolean; failed: boolean; errorMessage?: string;
}

export interface NativeStreamingStatsResponse {
  totalMeshes: number; totalVertices: number; totalTriangles: number;
  parseTimeMs: number; entityScanTimeMs?: number; lookupTimeMs?: number;
  preprocessTimeMs?: number; geometryTimeMs: number; totalTimeMs?: number;
  firstChunkReadyTimeMs?: number; firstChunkPackTimeMs?: number;
  firstChunkEmittedTimeMs?: number; firstChunkEmitTimeMs?: number;
  geometryDiagnostics?: GeometryDiagnostics; geometry_diagnostics?: GeometryDiagnostics;
}

type DeferredNativeBatchPayload =
  | {
      type: 'mesh-array';
      meshes: NativeMeshData[];
      progress: NativeStreamingProgress;
      telemetry?: NativeBatchTelemetryPayload;
    }
  | {
      type: 'packed';
      payload: NativePackedGeometryBatch;
    };

const MAX_DEFERRED_BATCHES_PER_DRAIN = 4;
const MAX_DEFERRED_MESHES_PER_DRAIN = 8192;
const MAX_DEFERRED_DRAIN_MS = 10;

/** Normalize a native streaming completion payload into `GeometryStats`. */
export function toGeometryStats(stats: NativeStreamingStatsResponse): GeometryStats {
  return {
    totalMeshes: stats.totalMeshes,
    totalVertices: stats.totalVertices,
    totalTriangles: stats.totalTriangles,
    parseTimeMs: stats.parseTimeMs,
    entityScanTimeMs: stats.entityScanTimeMs,
    lookupTimeMs: stats.lookupTimeMs,
    preprocessTimeMs: stats.preprocessTimeMs,
    geometryTimeMs: stats.geometryTimeMs,
    totalTimeMs: stats.totalTimeMs,
    firstChunkReadyTimeMs: stats.firstChunkReadyTimeMs,
    firstChunkPackTimeMs: stats.firstChunkPackTimeMs,
    firstChunkEmittedTimeMs: stats.firstChunkEmittedTimeMs,
    firstChunkEmitTimeMs: stats.firstChunkEmitTimeMs,
    diagnostics: stats.geometryDiagnostics ?? stats.geometry_diagnostics,
  };
}

async function drainDeferredNativeBatches(
  pendingBatches: DeferredNativeBatchPayload[],
  options: StreamingOptions,
  streamStartTime: number,
): Promise<void> {
  let drainedBatchCount = 0;
  let drainedMeshCount = 0;
  let drainStartedAt = performance.now();
  while (pendingBatches.length > 0) {
    const next = pendingBatches.shift();
    if (!next) break;
    const batch: GeometryBatch =
      next.type === 'mesh-array'
        ? {
            meshes: next.meshes.map(convertNativeMesh),
            progress: { ...next.progress },
            nativeTelemetry: convertNativeBatchTelemetry(next.telemetry, performance.now() - streamStartTime),
          }
        : {
            meshes: convertPackedNativeBatch(next.payload),
            progress: { ...next.payload.progress },
            nativeTelemetry: convertNativeBatchTelemetry(next.payload.telemetry, performance.now() - streamStartTime),
          };
    options.onBatch?.(batch);
    drainedBatchCount += 1;
    drainedMeshCount += batch.meshes.length;
    if (pendingBatches.length > 0) {
      const shouldYield =
        drainedBatchCount >= MAX_DEFERRED_BATCHES_PER_DRAIN ||
        drainedMeshCount >= MAX_DEFERRED_MESHES_PER_DRAIN ||
        performance.now() - drainStartedAt >= MAX_DEFERRED_DRAIN_MS;
      if (shouldYield) {
        await yieldToEventLoop();
        drainedBatchCount = 0;
        drainedMeshCount = 0;
        drainStartedAt = performance.now();
      }
    }
  }
}

/** Stream native geometry batches over Tauri events with per-job isolation and deterministic unlisten cleanup. */
export async function runNativeEventStream(
  invoke: InvokeFn,
  listen: ListenFn,
  buffer: number[],
  options: StreamingOptions,
): Promise<GeometryStats> {
  const streamStartTime = performance.now();
  const pendingBatches: DeferredNativeBatchPayload[] = [];
  let drainPromise: Promise<void> | null = null;
  let drainError: Error | null = null;
  const scheduleDrain = () => {
    if (drainPromise) return;
    drainPromise = (async () => {
      try {
        await drainDeferredNativeBatches(pendingBatches, options, streamStartTime);
      } catch (error) {
        drainError = error instanceof Error ? error : new Error(String(error));
      } finally {
        drainPromise = null;
        if (pendingBatches.length > 0 && !drainError) {
          scheduleDrain();
        }
      }
    })();
  };
  // Tauri event names are app-global: tag this stream so a concurrent one
  // (another load, another bridge, another window) cannot feed it batches.
  // A shell that does not echo `jobId` yet still gets its untagged events.
  const jobId = crypto.randomUUID();
  const forThisJob = <T>(handler: (payload: T) => void) => (event: { payload: T & { jobId?: string } }) => {
    if (event.payload.jobId !== undefined && event.payload.jobId !== jobId) return;
    handler(event.payload);
  };
  // Registered inside the try, so a listen() that rejects releases the
  // listeners already registered instead of leaking them for the app's life.
  const unlisteners: Array<() => void> = [];

  try {
    unlisteners.push(await listen<{
      meshes: NativeMeshData[];
      progress: NativeStreamingProgress;
      telemetry?: NativeBatchTelemetryPayload;
    }>('geometry-batch', forThisJob((payload) => {
      pendingBatches.push({
        type: 'mesh-array',
        meshes: payload.meshes,
        progress: payload.progress,
        telemetry: payload.telemetry,
      });
      scheduleDrain();
    })));
    unlisteners.push(await listen<NativePackedGeometryBatch>('geometry-packed-batch', forThisJob((payload) => {
      pendingBatches.push({ type: 'packed', payload });
      scheduleDrain();
    })));
    unlisteners.push(await listen<NativeColorUpdatePayload>('geometry-color-update', forThisJob((payload) => {
      const updates = new Map<number, [number, number, number, number]>();
      for (const entry of payload.updates) {
        updates.set(entry.expressId, entry.color);
      }
      if (updates.size > 0) {
        options.onColorUpdate?.(updates);
      }
    })));

    // Call native streaming command
    const stats = await invoke<NativeStreamingStatsResponse>('get_geometry_streaming', { buffer, jobId });
    const result = toGeometryStats(stats);

    while (drainPromise) {
      await drainPromise;
    }
    if (drainError) {
      throw drainError;
    }

    options.onComplete?.(result);
    return result;
  } catch (error) {
    options.onError?.(error instanceof Error ? error : new Error(String(error)));
    throw error;
  } finally {
    // Each release on its own: a throwing unlisten must neither skip the
    // rest nor replace the stream's own outcome.
    for (const unlisten of unlisteners) {
      try {
        unlisten();
      } catch (error) {
        console.warn('[NativeBridge] Failed to unlisten a geometry stream event:', error);
      }
    }
  }
}

/** Stream pre-cached packed geometry shards sequentially by cache key. */
export async function runNativeCacheShardStream(
  invoke: InvokeFn,
  cacheKey: string,
  options: StreamingOptions,
  streamStartTime: number,
): Promise<GeometryStats> {
  try {
    const manifest = await invoke<NativeGeometryCacheManifest | null>('get_native_geometry_cache_manifest', { cacheKey });
    if (!manifest) throw new Error(`Native geometry cache manifest missing for ${cacheKey}`);

    let processedMeshes = 0;
    for (let shardIndex = 0; shardIndex < manifest.shardCount; shardIndex += 1) {
      const shardPayload = await invoke<unknown>('get_native_geometry_cache_packed_shard', { cacheKey, shardIndex });
      const batch = decodePackedGeometryCacheShard(shardPayload, performance.now() - streamStartTime, shardIndex + 1);
      processedMeshes = batch.progress.processed;
      options.onBatch?.(batch);
      if (shardIndex + 1 < manifest.shardCount) await yieldToEventLoop();
    }

    const result: GeometryStats = {
      totalMeshes: manifest.totalMeshes,
      totalVertices: manifest.totalVertices,
      totalTriangles: manifest.totalTriangles,
      parseTimeMs: 0,
      entityScanTimeMs: 0,
      lookupTimeMs: 0,
      preprocessTimeMs: 0,
      geometryTimeMs: Math.round(performance.now() - streamStartTime),
      totalTimeMs: Math.round(performance.now() - streamStartTime),
      firstChunkReadyTimeMs: 0,
      firstChunkPackTimeMs: 0,
      firstChunkEmittedTimeMs: 0,
      firstChunkEmitTimeMs: 0,
    };

    if (processedMeshes !== manifest.totalMeshes) {
      console.warn(
        `[NativeBridge] Cached packed shard stream mesh mismatch for ${cacheKey}: received=${processedMeshes} expected=${manifest.totalMeshes}`,
      );
    }

    options.onComplete?.(result);
    return result;
  } catch (error) {
    options.onError?.(error instanceof Error ? error : new Error(String(error)));
    throw error;
  }
}

/** Stream packed geometry shards written for a file path while native Rust processing executes. */
export async function runNativePackedShardPathStream(
  invoke: InvokeFn,
  listen: ListenFn | null,
  path: string,
  cacheKey: string,
  options: StreamingOptions,
  streamStartTime: number,
): Promise<GeometryStats> {
  const statsPromise = invoke<NativeStreamingStatsResponse>('get_geometry_streaming_from_path', {
    path,
    cacheKey,
    preferPackedShards: true,
  });

  let nextShardIndex = 0;
  let lastProgressAt = performance.now();
  let processedMeshes = 0;

  // Event-driven shard notification: Rust emits "native-shard-ready" when
  // a packed shard is written. We resolve immediately instead of sleeping.
  let shardReadyResolve: (() => void) | null = null;
  const unlistenShardReady = listen
    ? await listen<{ shardIndex: number }>('native-shard-ready', () => {
        if (shardReadyResolve) {
          const resolve = shardReadyResolve;
          shardReadyResolve = null;
          resolve();
        }
      })
    : null;

  function waitForShardOrTimeout(timeoutMs: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      shardReadyResolve = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  try {
    while (true) {
      const status = await invoke<NativeGeometryCacheStreamStatus | null>('get_native_geometry_cache_stream_status', { cacheKey });

      if (status?.failed) throw new Error(status.errorMessage ?? `Packed shard stream failed for ${cacheKey}`);

      const readyShardCount = status?.readyShardCount ?? 0;
      // Read ALL ready shards in burst — no yield between reads
      while (nextShardIndex < readyShardCount) {
        const shardPayload = await invoke<unknown>('get_native_geometry_cache_packed_shard', { cacheKey, shardIndex: nextShardIndex });
        const batch = decodePackedGeometryCacheShard(shardPayload, performance.now() - streamStartTime, nextShardIndex + 1);
        processedMeshes = Math.max(processedMeshes, batch.progress.processed);
        lastProgressAt = performance.now();
        options.onBatch?.(batch);
        nextShardIndex += 1;
      }

      if (status?.done && nextShardIndex >= readyShardCount) break;

      if (performance.now() - lastProgressAt > 60_000) {
        throw new Error(
          `Packed shard path stream stalled for ${cacheKey}: shards=${nextShardIndex}/${readyShardCount} processed=${processedMeshes}`,
        );
      }

      // Wait for shard-ready event from Rust (instant notification) with
      // a short timeout fallback in case events are missed.
      await waitForShardOrTimeout(50);
    }
  } finally {
    if (unlistenShardReady) {
      unlistenShardReady();
    }
  }

  const stats = await statsPromise;
  const result = toGeometryStats(stats);

  options.onComplete?.(result);
  return result;
}
