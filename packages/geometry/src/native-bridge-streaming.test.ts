/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (event: { payload: unknown }) => void;

const tauri = vi.hoisted(() => ({
  handlers: new Map<string, Set<Handler>>(),
  unlistened: [] as string[],
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, handler: Handler) => {
    let set = tauri.handlers.get(name);
    if (!set) {
      set = new Set();
      tauri.handlers.set(name, set);
    }
    set.add(handler);
    return () => {
      tauri.unlistened.push(name);
      tauri.handlers.get(name)?.delete(handler);
    };
  },
}));

import { NativeBridge } from './native-bridge.js';
import type { GeometryBatch, GeometryStats } from './platform-bridge.js';

const emit = (name: string, payload: unknown) => {
  for (const handler of tauri.handlers.get(name) ?? []) handler({ payload });
};
const listenerCount = () => [...tauri.handlers.values()].reduce((sum, set) => sum + set.size, 0);

function makePackedShard(processed: number, total: number): Uint8Array {
  const header = new Uint32Array([0x49464342, 1, 0, 0, 0, 0, processed, total]);
  return new Uint8Array(header.buffer);
}

function setTauriInvoke(
  invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>,
): void {
  Reflect.set(globalThis, '__TAURI_INTERNALS__', { invoke });
}

beforeEach(() => {
  tauri.handlers.clear();
  tauri.unlistened = [];
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, '__TAURI_INTERNALS__');
});

describe('NativeBridge streaming orchestration', () => {
  it('processGeometryStreamingCache decodes all shards in order, reports totals, and forwards onError on missing manifest', async () => {
    setTauriInvoke(async (cmd, args = {}) => {
      if (cmd === 'get_native_geometry_cache_manifest') {
        if (args.cacheKey === 'cache-ok') {
          return {
            version: 1,
            totalMeshes: 5,
            totalVertices: 15,
            totalTriangles: 5,
            shardCount: 2,
            metadataSnapshotSize: 0,
          };
        }
        return null;
      }
      if (cmd === 'get_native_geometry_cache_packed_shard') {
        return args.shardIndex === 0 ? makePackedShard(2, 5) : makePackedShard(5, 5);
      }
      throw new Error(`unexpected command ${cmd}`);
    });

    const bridge = new NativeBridge();
    const batches: GeometryBatch[] = [];
    let completed: GeometryStats | undefined;

    const result = await bridge.processGeometryStreamingCache('cache-ok', {
      onBatch: (batch) => batches.push(batch),
      onComplete: (stats) => { completed = stats; },
    });

    expect(batches.map((b) => [b.progress.processed, b.progress.total, b.nativeTelemetry?.batchSequence])).toEqual([
      [2, 5, 1],
      [5, 5, 2],
    ]);
    expect(result).toMatchObject({ totalMeshes: 5, totalVertices: 15, totalTriangles: 5 });
    expect(completed).toEqual(result);

    const onError = vi.fn();
    await expect(
      bridge.processGeometryStreamingCache('cache-missing', { onError }),
    ).rejects.toThrow('Native geometry cache manifest missing for cache-missing');
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]?.[0]).toBeInstanceOf(Error);
  });

  it('processGeometryStreamingPath drains ready shards, unregisters native-shard-ready on completion and failure, and maps geometry_diagnostics', async () => {
    const unkeyedBridge = new NativeBridge();
    setTauriInvoke(async () => null);
    await expect(unkeyedBridge.processGeometryStreamingPath('/tmp/model.ifc', {})).rejects.toThrow(
      'Packed shard path streaming requires a cache key',
    );

    const bridge = new NativeBridge();
    let statusCall = 0;
    let shouldFail = false;
    const sampleDiagnostics = { schemaVersion: 6, totalCsgFailures: 2 };
    setTauriInvoke(async (cmd, args = {}) => {
      if (cmd === 'get_geometry_streaming_from_path') {
        expect(args).toMatchObject({ path: '/tmp/model.ifc', cacheKey: 'k1', preferPackedShards: true });
        return {
          totalMeshes: 4,
          totalVertices: 12,
          totalTriangles: 4,
          parseTimeMs: 3,
          geometryTimeMs: 7,
          geometry_diagnostics: sampleDiagnostics,
        };
      }
      if (cmd === 'get_native_geometry_cache_stream_status') {
        if (shouldFail) {
          return { cacheKey: 'k1', totalMeshes: 4, readyShardCount: 0, readyMeshes: 0, done: false, failed: true, errorMessage: 'shard boom' };
        }
        statusCall += 1;
        if (statusCall === 1) {
          setTimeout(() => emit('native-shard-ready', { shardIndex: 1 }), 0);
          return { cacheKey: 'k1', totalMeshes: 4, readyShardCount: 1, readyMeshes: 2, done: false, failed: false };
        }
        return { cacheKey: 'k1', totalMeshes: 4, readyShardCount: 2, readyMeshes: 4, done: true, failed: false };
      }
      if (cmd === 'get_native_geometry_cache_packed_shard') {
        return args.shardIndex === 0 ? makePackedShard(2, 4) : makePackedShard(4, 4);
      }
      throw new Error(`unexpected command ${cmd}`);
    });

    await bridge.init();
    const batches: GeometryBatch[] = [];
    let completed: GeometryStats | undefined;

    const stats = await bridge.processGeometryStreamingPath('/tmp/model.ifc', {
      onBatch: (batch) => batches.push(batch),
      onComplete: (s) => { completed = s; },
    }, 'k1');

    expect(batches.map((b) => b.progress.processed)).toEqual([2, 4]);
    expect(stats.diagnostics).toEqual(sampleDiagnostics);
    expect(completed).toEqual(stats);
    expect(tauri.unlistened).toEqual(['native-shard-ready']);
    expect(listenerCount()).toBe(0);

    shouldFail = true;
    await expect(bridge.processGeometryStreamingPath('/tmp/model.ifc', {}, 'k1')).rejects.toThrow('shard boom');
    expect(listenerCount()).toBe(0);
  });

  it('processGeometryStreaming propagates onBatch errors captured during deferred drain', async () => {
    let finishInvoke!: () => void;
    setTauriInvoke(async (cmd, args = {}) => {
      if (cmd !== 'get_geometry_streaming') throw new Error(`unexpected ${cmd}`);
      return new Promise((resolve) => {
        emit('geometry-batch', {
          jobId: String(args.jobId),
          meshes: [],
          progress: { processed: 1, total: 1, currentType: 'IfcWall' },
        });
        finishInvoke = () => resolve({
          totalMeshes: 1, totalVertices: 3, totalTriangles: 1, parseTimeMs: 1, geometryTimeMs: 1,
        });
      });
    });

    const bridge = new NativeBridge();
    await bridge.init();
    const onError = vi.fn();

    const stream = bridge.processGeometryStreaming(new Uint8Array([1, 2, 3]), {
      onBatch: () => { throw new Error('drain failed'); },
      onError,
    });
    await vi.waitFor(() => expect(finishInvoke).toBeTypeOf('function'));
    finishInvoke();

    await expect(stream).rejects.toThrow('drain failed');
    expect(onError).toHaveBeenCalledTimes(1);
    expect(listenerCount()).toBe(0);
  });

  it('init rejects when __TAURI_INTERNALS__.invoke is absent and succeeds when present', async () => {
    const bridge = new NativeBridge();
    expect(bridge.isInitialized()).toBe(false);
    expect(() => bridge.planMapConversionNormalization(new Uint8Array())).toThrow(
      'Map geometry normalization is not supported',
    );
    await expect(bridge.init()).rejects.toThrow('Tauri API not available');
    expect(bridge.isInitialized()).toBe(false);

    setTauriInvoke(vi.fn(async () => null));
    await bridge.init();
    expect(bridge.isInitialized()).toBe(true);
    expect(bridge.getApi()).toBeNull();
  });
});
