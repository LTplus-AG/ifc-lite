/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Native Bridge Implementation
 *
 * Uses Tauri commands for geometry processing in desktop apps.
 * Provides native Rust performance with multi-threading support.
 */

import type {
  IPlatformBridge,
  GeometryProcessingResult,
  GeometryStats,
  StreamingOptions,
} from './platform-bridge.js';
import type { MeshData } from './types.js';
import {
  convertNativeMesh,
  convertNativeCoordinateInfo,
  type NativeMeshData,
  type NativeCoordinateInfo,
} from './native-bridge-conversion.js';
import {
  runNativeCacheShardStream,
  runNativeEventStream,
  runNativePackedShardPathStream,
  type InvokeFn,
  type ListenFn,
} from './native-bridge-streaming.js';

function isInvokeFn(value: unknown): value is InvokeFn {
  return typeof value === 'function';
}

function readTauriInvoke(): InvokeFn | null {
  if (!('__TAURI_INTERNALS__' in globalThis)) return null;
  const internals: unknown = Reflect.get(globalThis, '__TAURI_INTERNALS__');
  if (typeof internals !== 'object' || internals === null) return null;
  const invoke: unknown = Reflect.get(internals, 'invoke');
  return isInvokeFn(invoke) ? invoke : null;
}

/**
 * Native Tauri bridge for desktop apps
 *
 * This uses Tauri's invoke() to call native Rust commands that use
 * ifc-lite-core and ifc-lite-geometry directly (no WASM overhead).
 */
export class NativeBridge implements IPlatformBridge {
  planMapConversionNormalization(_content: Uint8Array): never {
    throw new Error('Map geometry normalization is not supported by the native platform bridge.');
  }

  private initialized = false;
  private invoke: InvokeFn | null = null;
  private listen: ListenFn | null = null;

  async init(): Promise<void> {
    if (this.initialized) return;

    // Access Tauri internals directly to avoid bundler issues.
    // This is set by Tauri runtime and is always available in Tauri apps.
    const invoke = readTauriInvoke();
    if (!invoke) {
      throw new Error('Tauri API not available - this bridge should only be used in Tauri apps');
    }

    this.invoke = invoke;

    // For event listening, we still need the event module.
    // Use dynamic import with try-catch for better error handling.
    try {
      const event = await import('@tauri-apps/api/event');
      this.listen = event.listen;
    } catch {
      // Event listening is optional - streaming will fall back to non-streaming
      console.warn('[NativeBridge] Event API not available, streaming will be limited');
    }

    this.initialized = true;
  }

  isInitialized(): boolean {
    return this.initialized;
  }

  private async requireInvoke(): Promise<InvokeFn> {
    if (!this.initialized || !this.invoke) {
      await this.init();
    }
    if (!this.invoke) {
      throw new Error('Tauri API not available - this bridge should only be used in Tauri apps');
    }
    return this.invoke;
  }

  private toNativeBuffer(content: string | Uint8Array): number[] {
    if (content instanceof Uint8Array) {
      return Array.from(content);
    }
    const encoder = new TextEncoder();
    return Array.from(encoder.encode(content));
  }

  async processGeometry(content: string | Uint8Array): Promise<GeometryProcessingResult> {
    const invoke = await this.requireInvoke();
    const buffer = this.toNativeBuffer(content);

    // Call native Rust command
    const result = await invoke<{
      meshes: NativeMeshData[];
      totalVertices: number;
      totalTriangles: number;
      coordinateInfo: NativeCoordinateInfo;
    }>('get_geometry', { buffer });

    // Convert native format to TypeScript format
    const meshes: MeshData[] = result.meshes.map(convertNativeMesh);
    const coordinateInfo = convertNativeCoordinateInfo(result.coordinateInfo);

    return {
      meshes,
      totalVertices: result.totalVertices,
      totalTriangles: result.totalTriangles,
      coordinateInfo,
    };
  }

  async processGeometryPath(path: string): Promise<GeometryProcessingResult> {
    const invoke = await this.requireInvoke();

    const result = await invoke<{
      meshes: NativeMeshData[];
      totalVertices: number;
      totalTriangles: number;
      coordinateInfo: NativeCoordinateInfo;
    }>('get_geometry_from_path', { path });

    return {
      meshes: result.meshes.map(convertNativeMesh),
      totalVertices: result.totalVertices,
      totalTriangles: result.totalTriangles,
      coordinateInfo: convertNativeCoordinateInfo(result.coordinateInfo),
    };
  }

  async processGeometryStreaming(
    content: string | Uint8Array,
    options: StreamingOptions,
  ): Promise<GeometryStats> {
    const invoke = await this.requireInvoke();

    // If event API not available, fall back to non-streaming processing
    if (!this.listen) {
      console.warn('[NativeBridge] Event API unavailable, falling back to non-streaming mode');
      const result = await this.processGeometry(content);
      const stats: GeometryStats = {
        totalMeshes: result.meshes.length,
        totalVertices: result.totalVertices,
        totalTriangles: result.totalTriangles,
        parseTimeMs: 0,
        entityScanTimeMs: 0,
        lookupTimeMs: 0,
        preprocessTimeMs: 0,
        geometryTimeMs: 0,
        totalTimeMs: 0,
        firstChunkReadyTimeMs: 0,
        firstChunkPackTimeMs: 0,
        firstChunkEmittedTimeMs: 0,
        firstChunkEmitTimeMs: 0,
      };
      // Emit single batch with all meshes
      options.onBatch?.({
        meshes: result.meshes,
        progress: { processed: result.meshes.length, total: result.meshes.length, currentType: 'complete' },
      });
      options.onComplete?.(stats);
      return stats;
    }

    const buffer = this.toNativeBuffer(content);
    return runNativeEventStream(invoke, this.listen, buffer, options);
  }

  async processGeometryStreamingPath(
    path: string,
    options: StreamingOptions,
    cacheKey?: string,
  ): Promise<GeometryStats> {
    const invoke = await this.requireInvoke();
    const streamStartTime = performance.now();
    if (!cacheKey) {
      throw new Error('Packed shard path streaming requires a cache key');
    }
    return runNativePackedShardPathStream(invoke, this.listen, path, cacheKey, options, streamStartTime);
  }

  async processGeometryStreamingCache(
    cacheKey: string,
    options: StreamingOptions,
  ): Promise<GeometryStats> {
    const invoke = await this.requireInvoke();
    const streamStartTime = performance.now();
    return runNativeCacheShardStream(invoke, cacheKey, options, streamStartTime);
  }

  getApi(): null {
    // Native bridge doesn't expose an API object
    return null;
  }
}
