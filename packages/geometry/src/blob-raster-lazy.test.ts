/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  initExtras: vi.fn(async () => {}),
  engineBinaryUrl: null as URL | null,
}));

vi.mock('@ifc-lite/wasm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@ifc-lite/wasm')>();
  return {
    ...actual,
    initExtras: mocks.initExtras,
    get ENGINE_BINARY_URL() {
      return mocks.engineBinaryUrl;
    },
  };
});

import {
  GeometryProcessor,
  WASM_ASSET_UNAVAILABLE_EVENT,
  type StreamingGeometryEvent,
} from './index.js';
import { CoordinateHandler } from './coordinate-handler.js';
import { processParallel } from './geometry-parallel.js';

function fakeCollection() {
  const mesh = {
    expressId: 10,
    ifcType: 'IfcWall',
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    color: new Float32Array([0.8, 0.8, 0.8, 1]),
    origin: new Float32Array([0, 0, 0]),
    free: vi.fn(),
  };
  return {
    length: 1,
    get: () => mesh,
    diagnostics: { totalCsgFailures: 0 },
    free: vi.fn(),
  };
}

function makeMockProcessor(hasBlobTexture: boolean, callOrder: string[]) {
  const api = {
    buildPrePassOnce: vi.fn(() => {
      callOrder.push('prepass');
      return {
        jobs: Uint32Array.of(10, 0, 10),
        totalJobs: 1,
        unitScale: 1,
        planeAngleToRadians: 1,
        rtcOffset: new Float64Array([0, 0, 0]),
        needsShift: false,
        voidKeys: new Uint32Array(),
        voidCounts: new Uint32Array(),
        voidValues: new Uint32Array(),
        styleIds: new Uint32Array(),
        styleColors: new Uint8Array(),
        ...(hasBlobTexture ? { hasBlobTexture: true } : {}),
      };
    }),
    processGeometryBatch: vi.fn(() => {
      callOrder.push('batch');
      return fakeCollection();
    }),
    clearPrePassCache: vi.fn(),
  };
  const processor = new GeometryProcessor({ preferNative: false });
  (processor as unknown as { bridge: unknown }).bridge = {
    isInitialized: () => true,
    getApi: () => api,
    retireTrappedApi: () => false,
    setComputeGeometryHashes: () => {},
    getComputeGeometryHashes: () => null,
    beginStreamingOperation: () => () => {},
    hasActiveStreamingOperation: () => false,
    dispose: () => {},
  };
  return { processor, api };
}

class FakePoolWorker {
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: ErrorEvent) => void) | null = null;
  readonly posted: Array<Record<string, unknown>> = [];
  readonly role: 'geometry' | 'prepass';
  private readonly mode: 'serial' | 'sharded';
  private readonly hasBlob: boolean;

  constructor(role: 'geometry' | 'prepass', mode: 'serial' | 'sharded', hasBlob: boolean) {
    this.role = role;
    this.mode = mode;
    this.hasBlob = hasBlob;
  }

  postMessage(msg: Record<string, unknown>): void {
    this.posted.push(msg);
    if (this.role === 'prepass' && msg.type === 'prepass-streaming') {
      queueMicrotask(() => {
        this.emitPrepass({ type: 'meta', unitScale: 1, rtcOffset: new Float64Array([0, 0, 0]), needsShift: false });
        this.emitPrepass({
          type: 'entity-index',
          ids: Uint32Array.of(10),
          starts: Uint32Array.of(0),
          lengths: Uint32Array.of(10),
          ...(this.hasBlob ? { hasBlobTexture: true } : {}),
        });
        this.emitPrepass({
          type: 'styles',
          styleIds: new Uint32Array(),
          styleColors: new Uint8Array(),
          voidKeys: new Uint32Array(),
          voidCounts: new Uint32Array(),
          voidValues: new Uint32Array(),
          ...(this.hasBlob ? { hasBlobTexture: true } : {}),
        });
        this.emitPrepass({ type: 'jobs', jobs: Uint32Array.of(10, 0, 10) });
        this.emitPrepass({ type: 'complete', totalJobs: 1 });
      });
    } else if (this.role === 'geometry' && this.mode === 'sharded' && msg.type === 'scan-shard') {
      queueMicrotask(() => {
        this.onmessage?.({
          data: {
            type: 'shard-result',
            shardIndex: msg.shardIndex,
            ids: Uint32Array.of(10, 99),
            starts: Uint32Array.of(0, 100),
            lengths: Uint32Array.of(10, 20),
            classes: Uint8Array.of(0x80, this.hasBlob ? 14 : 0),
            handoff: -1,
          },
        } as MessageEvent);
      });
    } else if (this.role === 'prepass' && msg.type === 'prepass-streaming-sharded') {
      queueMicrotask(() => {
        this.emitPrepass({ type: 'meta', unitScale: 1, rtcOffset: new Float64Array([0, 0, 0]), needsShift: false });
        this.emitPrepass({ type: 'jobs', jobs: Uint32Array.of(10, 0, 10) });
        this.emitPrepass({ type: 'complete', totalJobs: 1 });
      });
    } else if (this.role === 'geometry' && msg.type === 'resolve-styles-shard') {
      queueMicrotask(() => {
        this.onmessage?.({
          data: {
            type: 'styles-shard-result',
            sliceIndex: msg.sliceIndex,
            orphanIds: new Uint32Array(),
            orphanColors: new Float32Array(),
            geomIds: new Uint32Array(),
            geomColors: new Float32Array(),
          },
        } as MessageEvent);
      });
    } else if (this.role === 'geometry' && msg.type === 'finalize-styles') {
      queueMicrotask(() => {
        this.onmessage?.({
          data: {
            type: 'styles-final',
            payload: {
              styleIds: new Uint32Array(),
              styleColors: new Uint8Array(),
              voidKeys: new Uint32Array(),
              voidCounts: new Uint32Array(),
              voidValues: new Uint32Array(),
            },
          },
        } as MessageEvent);
      });
    } else if (this.role === 'geometry' && msg.type === 'stream-end') {
      queueMicrotask(() => {
        this.onmessage?.({ data: { type: 'complete', totalMeshes: 0 } } as MessageEvent);
      });
    }
  }

  private emitPrepass(event: Record<string, unknown>): void {
    this.onmessage?.({ data: { type: 'prepass-stream', event } } as MessageEvent);
  }

  terminate(): void {}
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('lazy IfcBlobTexture raster decoder loading', () => {
  it('never calls initExtras for models without IfcBlobTexture on process, processAdaptive, or processStreaming', async () => {
    mocks.initExtras.mockReset();
    mocks.initExtras.mockResolvedValue(undefined);
    const order: string[] = [];
    const { processor } = makeMockProcessor(false, order);
    const bytes = new Uint8Array(64);

    await processor.process(bytes);
    for await (const _ev of processor.processAdaptive(bytes, { sizeThreshold: 1024 })) {
      void _ev;
    }
    for await (const _ev of processor.processStreaming(bytes)) {
      void _ev;
    }
    expect(mocks.initExtras).not.toHaveBeenCalled();
    expect(order).toEqual(['prepass', 'batch', 'prepass', 'batch', 'prepass', 'batch']);
  });

  it('calls initExtras after prepass and before batch when hasBlobTexture is true (graceful fallback without reload event on failure)', async () => {
    // Isolate module-level `loaded` cache via fresh dynamic import.
    vi.resetModules();
    const order: string[] = [];
    const events: string[] = [];
    const onUnavailable = () => events.push('unavailable');
    globalThis.addEventListener?.(WASM_ASSET_UNAVAILABLE_EVENT, onUnavailable);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.initExtras.mockReset();
    mocks.initExtras.mockImplementation(async () => {
      order.push('initExtras-fail');
      throw new Error('404 Not Found fetching ifc-lite-extras.wasm');
    });
    try {
      const { GeometryProcessor: FreshProcessor } = await import('./index.js');
      const api = {
        buildPrePassOnce: vi.fn(() => {
          order.push('prepass');
          return {
            jobs: Uint32Array.of(10, 0, 10),
            totalJobs: 1,
            unitScale: 1,
            planeAngleToRadians: 1,
            rtcOffset: new Float64Array([0, 0, 0]),
            needsShift: false,
            voidKeys: new Uint32Array(),
            voidCounts: new Uint32Array(),
            voidValues: new Uint32Array(),
            styleIds: new Uint32Array(),
            styleColors: new Uint8Array(),
            hasBlobTexture: true,
          };
        }),
        processGeometryBatch: vi.fn(() => {
          order.push('batch');
          return fakeCollection();
        }),
        clearPrePassCache: vi.fn(),
      };
      const processor = new FreshProcessor({ preferNative: false });
      (processor as unknown as { bridge: unknown }).bridge = {
        isInitialized: () => true,
        getApi: () => api,
        retireTrappedApi: () => false,
        setComputeGeometryHashes: () => {},
        getComputeGeometryHashes: () => null,
        beginStreamingOperation: () => () => {},
        hasActiveStreamingOperation: () => false,
        dispose: () => {},
      };

      const res = await processor.process(new Uint8Array(32));
      expect(res.meshes).toHaveLength(1);
      // Initial pre-pass is released before awaiting initExtras(), then re-run synchronously before batching.
      expect(order).toEqual(['prepass', 'initExtras-fail', 'prepass', 'batch']);
      expect(events).toEqual([]);
      expect(warnSpy.mock.calls.some((args) => String(args[0]).includes('IfcBlobTexture decoder could not be loaded'))).toBe(true);

      // Recovery on next load succeeds and caches loaded state.
      mocks.initExtras.mockImplementation(async () => {
        order.push('initExtras-ok');
      });
      const streamed: StreamingGeometryEvent[] = [];
      for await (const ev of processor.processStreaming(new Uint8Array(32))) {
        streamed.push(ev);
      }
      expect(streamed.at(-1)?.type).toBe('complete');
      expect(order.slice(4)).toEqual(['prepass', 'initExtras-ok', 'batch']);
    } finally {
      globalThis.removeEventListener?.(WASM_ASSET_UNAVAILABLE_EVENT, onUnavailable);
    }
  });

  it('broadcasts ensure-blob-raster before stream-chunk in processParallel (serial and sharded), and omits it when absent', async () => {
    for (const hasBlob of [false, true]) {
      const geomWorkers: FakePoolWorker[] = [];
      const gen = processParallel(new Uint8Array(64), new CoordinateHandler(), undefined, undefined, {
        workerCountOverride: 1,
        workerFactory: (role) => {
          const w = new FakePoolWorker(role, 'serial', hasBlob);
          if (role === 'geometry') geomWorkers.push(w);
          return w as unknown as Worker;
        },
        workerWasm: new Uint8Array([0, 0x61, 0x73, 0x6d]),
      });
      for await (const _ev of gen) void _ev;
      const types = geomWorkers[0]!.posted.map((m) => m.type);
      const ensureIdx = types.indexOf('ensure-blob-raster');
      const chunkIdx = types.indexOf('stream-chunk');
      if (hasBlob) {
        expect(ensureIdx).toBeGreaterThanOrEqual(0);
        expect(ensureIdx).toBeLessThan(chunkIdx);
      } else {
        expect(ensureIdx).toBe(-1);
      }
    }
  });

  it('broadcasts ensure-blob-raster before stream-chunk on the sharded parallel path when class 14 is present', async () => {
    const savedSab = globalThis.SharedArrayBuffer;
    const savedCross = globalThis.crossOriginIsolated;
    Object.defineProperty(globalThis, 'crossOriginIsolated', { configurable: true, value: true });
    try {
      if (typeof savedSab !== 'undefined') {
        const shared = new SharedArrayBuffer(8 * 1024 * 1024);
        const geomWorkers: FakePoolWorker[] = [];
        const gen = processParallel(new Uint8Array(shared), new CoordinateHandler(), undefined, shared, {
          workerCountOverride: 2,
          workerFactory: (role) => {
            const w = new FakePoolWorker(role, 'sharded', true);
            if (role === 'geometry') geomWorkers.push(w);
            return w as unknown as Worker;
          },
          workerWasm: new Uint8Array([0, 0x61, 0x73, 0x6d]),
        });
        for await (const _ev of gen) void _ev;
        expect(geomWorkers).toHaveLength(2);
        let chunksSeen = 0;
        for (const w of geomWorkers) {
          const types = w.posted.map((m) => m.type);
          const ensureIdx = types.indexOf('ensure-blob-raster');
          expect(ensureIdx).toBeGreaterThanOrEqual(0);
          const chunkIdx = types.indexOf('stream-chunk');
          if (chunkIdx >= 0) {
            chunksSeen += 1;
            expect(ensureIdx).toBeLessThan(chunkIdx);
          }
        }
        expect(chunksSeen).toBeGreaterThan(0);
      }
    } finally {
      Object.defineProperty(globalThis, 'crossOriginIsolated', { configurable: true, value: savedCross });
    }
  });

  it('keeps each concurrent process() load isolated to its own pre-pass and style finishes when initExtras suspends', async () => {
    vi.resetModules();
    let resolveExtras!: () => void;
    const extrasDeferred = new Promise<void>((resolve) => {
      resolveExtras = resolve;
    });
    mocks.initExtras.mockReset();
    mocks.initExtras.mockImplementation(() => extrasDeferred);

    const bufA = new Uint8Array([1, 1, 1]);
    const bufB = new Uint8Array([2, 2, 2]);
    let installedOwner: number | null = null;
    let installedFinish: number | null = null;
    const batchObservations: Array<{ buf: number; owner: number | null; finish: number | null }> = [];

    const api = {
      buildPrePassOnce: vi.fn((buf: Uint8Array) => {
        const isA = buf[0] === 1;
        installedOwner = buf[0];
        installedFinish = null;
        return {
          jobs: Uint32Array.of(isA ? 101 : 202, 0, 10),
          totalJobs: 1,
          unitScale: 1,
          planeAngleToRadians: 1,
          rtcOffset: new Float64Array([0, 0, 0]),
          needsShift: false,
          voidKeys: new Uint32Array(),
          voidCounts: new Uint32Array(),
          voidValues: new Uint32Array(),
          styleIds: Uint32Array.of(isA ? 101 : 202),
          styleColors: new Uint8Array([128, 128, 128, 255]),
          styleFinishes: Float32Array.of(isA ? 0.9 : 0.2, isA ? 0.1 : 0.8),
          ...(isA ? { hasBlobTexture: true } : {}),
        };
      }),
      setStyleFinishes: vi.fn((_ids: Uint32Array, finishes: Float32Array) => {
        installedFinish = finishes[0] ?? null;
      }),
      processGeometryBatch: vi.fn((buf: Uint8Array) => {
        batchObservations.push({ buf: buf[0], owner: installedOwner, finish: installedFinish });
        const owner = installedOwner ?? -1;
        const finish = installedFinish ?? -1;
        const mesh = {
          expressId: owner === 1 ? 101 : owner === 2 ? 202 : 999,
          ifcType: 'IfcWall',
          positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
          normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
          indices: new Uint32Array([0, 1, 2]),
          color: new Float32Array([finish, 0, 0, 1]),
          origin: new Float32Array([0, 0, 0]),
          free: vi.fn(),
        };
        return { length: 1, get: () => mesh, diagnostics: { totalCsgFailures: 0 }, free: vi.fn() };
      }),
      clearPrePassCache: vi.fn(() => {
        installedOwner = null;
        installedFinish = null;
      }),
    };

    const { GeometryProcessor: FreshProcessor } = await import('./index.js');
    const processor = new FreshProcessor({ preferNative: false });
    (processor as unknown as { bridge: unknown }).bridge = {
      isInitialized: () => true,
      getApi: () => api,
      retireTrappedApi: () => false,
      setComputeGeometryHashes: () => {},
      getComputeGeometryHashes: () => null,
      beginStreamingOperation: () => () => {},
      hasActiveStreamingOperation: () => false,
      dispose: () => {},
    };

    const loadA = processor.process(bufA);
    // Yield microtasks so Load A runs its initial pre-pass and suspends awaiting initExtras().
    await Promise.resolve();
    await Promise.resolve();
    const resB = await processor.process(bufB);
    resolveExtras();
    const resA = await loadA;

    expect(resB.meshes[0].expressId).toBe(202);
    expect(resB.meshes[0].color[0]).toBeCloseTo(0.2);
    expect(resA.meshes[0].expressId).toBe(101);
    expect(resA.meshes[0].color[0]).toBeCloseTo(0.9);
    expect(batchObservations).toEqual([
      { buf: 2, owner: 2, finish: Math.fround(0.2) },
      { buf: 1, owner: 1, finish: Math.fround(0.9) },
    ]);
  });
});
