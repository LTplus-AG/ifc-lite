// SPDX-License-Identifier: MPL-2.0
// #13916: the browser clones messages and transfers job slices, even on a non-isolated page.
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canRunWorkerPool, GeometryProcessor, planLoadWorkerCount, type StallPhaseHandle, type StreamingGeometryEvent } from './index.js';
import type { GeometryWorkerRequest } from './geometry-worker-protocol.js';

const sharedConstructor = globalThis.SharedArrayBuffer;

class PoolWorker extends EventTarget implements Worker {
  onmessage: Worker['onmessage'] = null;
  onmessageerror: Worker['onmessageerror'] = null;
  onerror: Worker['onerror'] = null;
  terminate = vi.fn();
  received: GeometryWorkerRequest[] = [];
  constructor(readonly role: 'geometry' | 'prepass') { super(); }

  postMessage(message: GeometryWorkerRequest, options?: Transferable[] | StructuredSerializeOptions) {
    const data = structuredClone(message, Array.isArray(options) ? { transfer: options } : options);
    this.received.push(data);
    const reply = (value: unknown) => this.onmessage?.(new MessageEvent('message', { data: value }));
    if (data.type === 'prepass-streaming') {
      queueMicrotask(() => {
        const emit = (event: object) => reply({ type: 'prepass-stream', event });
        emit({ type: 'meta', rtcOffset: new Float64Array(3), needsShift: false, unitScale: 1 });
        emit({ type: 'entity-index', ids: Uint32Array.of(1, 2), starts: Uint32Array.of(0, 13), lengths: Uint32Array.of(13, 13) });
        emit({ type: 'styles', styleIds: Uint32Array.of(1), styleColors: Uint8Array.of(1, 2, 3, 255),
          voidKeys: new Uint32Array(), voidCounts: new Uint32Array(), voidValues: new Uint32Array() });
        emit({ type: 'jobs', jobs: Uint32Array.of(1, 0, 13, 2, 13, 26) });
        emit({ type: 'complete', totalJobs: 2 });
      });
    }
    if (data.type === 'stream-end') queueMicrotask(() => reply({ type: 'complete', totalMeshes: 0 }));
  }
}

const wasm = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
const workers: PoolWorker[] = [];
function factory(role: 'geometry' | 'prepass') {
  const worker = new PoolWorker(role);
  workers.push(worker);
  return worker;
}
async function drain(stream: AsyncGenerator<StreamingGeometryEvent>) {
  const events = [];
  for await (const event of stream) events.push(event);
  return events.at(-1);
}

beforeEach(() => {
  workers.length = 0;
  vi.stubGlobal('SharedArrayBuffer', undefined);
  vi.stubGlobal('Worker', undefined);
  vi.stubGlobal('navigator', { hardwareConcurrency: 16, deviceMemory: 4 });
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('unexpected network request'); }));
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('portable worker pool (#13916)', () => {
  it('explains private copies without claiming that the pool is unavailable (#16104)', async () => {
    vi.stubGlobal('document', { documentElement: { hasAttribute: () => false } });
    vi.stubGlobal('crossOriginIsolated', false);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const processor = new GeometryProcessor({ preferNative: false, enableInstancing: true, deferMainThreadInit: true, workerFactory: factory, workerWasm: wasm });
    try {
      await drain(processor.processAdaptive(new Uint8Array(2 * 1024 ** 2)));
      expect(workers.length).toBeGreaterThan(1);
      expect(warn.mock.calls.map(String).filter(line => line.includes('ifclite.dev')))
        .toEqual([expect.stringMatching(/workers.*private cop.*cross-origin isolation.*https:/i)]);

      // A cross-origin isolated pool shares the buffer and stays quiet.
      warn.mockClear();
      vi.stubGlobal('SharedArrayBuffer', sharedConstructor);
      vi.stubGlobal('crossOriginIsolated', true);
      await drain(processor.processAdaptive(new Uint8Array(2 * 1024 ** 2)));
      expect(warn.mock.calls.map(String).filter(line => line.includes('ifclite.dev'))).toEqual([]);
    } finally {
      processor.dispose();
      warn.mockRestore();
    }
  });

  it('accounts for private sources and the pre-pass even on many cores with a forced count', () => {
    expect(canRunWorkerPool()).toBe(false);
    expect(canRunWorkerPool(8 * 1024 ** 2, factory)).toBe(true);
    expect(planLoadWorkerCount(8, 8).count).toBe(8);
    expect(planLoadWorkerCount(300, 8, true)).toMatchObject({ count: 2, reason: 'memory' });
    vi.stubGlobal('navigator', { hardwareConcurrency: 16, deviceMemory: 2 });
    // At 136 MiB the pre-pass and one geometry worker just fit. At 137 they do not.
    expect(planLoadWorkerCount(136, 8).count).toBe(1);
    expect(planLoadWorkerCount(137, 8)).toMatchObject({ count: 0, reason: 'memory' });
    expect(planLoadWorkerCount(1024, 8, true)).toMatchObject({ count: 0, reason: 'memory' });
    expect(canRunWorkerPool(1024 ** 3, factory)).toBe(false);
    vi.stubGlobal('SharedArrayBuffer', sharedConstructor);
    vi.stubGlobal('crossOriginIsolated', true);
    expect(planLoadWorkerCount(1024, 8, true).count).toBeGreaterThan(0);
    vi.stubGlobal('Worker', PoolWorker);
    expect(canRunWorkerPool()).toBe(true);
  });

  it('streams a 1 GiB File on a 2 GiB device before starting even a forced private pool', async () => {
    vi.stubGlobal('navigator', { hardwareConcurrency: 16, deviceMemory: 2 });
    const processor = new GeometryProcessor({ workerFactory: factory, deferMainThreadInit: true });
    // Exercise File-based admission without allocating a GiB in the test process.
    const file = new File(['#1=IFCWALL();'], 'large.ifc');
    Object.defineProperty(file, 'size', { value: 1024 ** 3 });
    const read = vi.spyOn(file, 'arrayBuffer');
    const index = new Map([[1, {}]]);
    const rtc = { x: 1000, y: 2, z: 3 };
    const { signal } = new AbortController();
    const stream = vi.spyOn(processor, 'processStreaming').mockImplementation(async function* (source) {
      yield { type: 'start', totalEstimate: source.byteLength / 1000 };
    });
    try {
      await drain(processor.processAdaptive(new Uint8Array(), {
        file, workerCountOverride: 8, entityIndex: index, batchSize: 7, sharedRtcOffset: rtc, signal,
      }));
      expect(stream).toHaveBeenCalledExactlyOnceWith(new TextEncoder().encode('#1=IFCWALL();'), index, 7, rtc, signal);
      expect(read).toHaveBeenCalledTimes(1);
      expect(workers).toHaveLength(0);
    } finally {
      processor.dispose();
    }
  });

  it('direct processParallel streams the original view when headroom leaves no private worker slot', async () => {
    vi.stubGlobal('navigator', { hardwareConcurrency: 16, deviceMemory: 1 });
    const source = Uint8Array.of(99, 1, 2, 3, 99).subarray(1, -1);
    const processor = new GeometryProcessor({ workerFactory: factory, deferMainThreadInit: true });
    const stream = vi.spyOn(processor, 'processStreaming').mockImplementation(async function* (bytes) {
      yield { type: 'start', totalEstimate: bytes.byteLength / 1000 };
    });
    try {
      await drain(processor.processParallel(source));
      expect(stream.mock.calls[0]?.[0]).toBe(source);
      expect(workers).toHaveLength(0);
    } finally {
      processor.dispose();
    }
  });

  it('clones the exact view, initializes all roles offline and partitions one scan without detaching the caller', async () => {
    const bytes = new Uint8Array(32770).fill(99);
    const source = bytes.subarray(1, -1);
    source.set(new TextEncoder().encode('#1=IFCWALL();#2=IFCBEAM();'));
    const processor = new GeometryProcessor({ workerFactory: factory, workerWasm: wasm });
    const index = vi.fn();
    const last = await drain(processor.processAdaptive(source, { sizeThreshold: 0, workerCountOverride: 2, onEntityIndex: index }));
    expect(last?.type).toBe('complete');
    expect(fetch).not.toHaveBeenCalled();
    expect(workers.map(w => w.role)).toEqual(['geometry', 'geometry', 'prepass']);
    const buffers: ArrayBufferLike[] = [];
    const jobs: number[] = [];
    for (const worker of workers) {
      expect(worker.received[0]).toEqual({ type: 'init', wasmModule: wasm });
      expect(worker.terminate).toHaveBeenCalled();
      for (const m of worker.received) {
        if (m.type === 'prepass-streaming' || m.type === 'stream-start') {
          expect(m.sharedBuffer).toBeInstanceOf(ArrayBuffer);
          buffers.push(m.sharedBuffer!);
        }
        if (m.type === 'stream-chunk') jobs.push(...m.jobsFlat);
      }
      if (worker.role === 'geometry') {
        const types = worker.received.map(m => m.type);
        expect(types).toContain('set-entity-index');
        expect(types).toContain('set-styles');
        expect(types.indexOf('stream-chunk')).toBeGreaterThan(types.indexOf('set-styles'));
      }
    }
    expect(jobs).toEqual([1, 0, 13, 2, 13, 26]);
    expect(index).toHaveBeenCalledTimes(1);
    expect(new Set(buffers).size).toBe(3);
    expect(source.byteLength).toBe(32768);
    for (const b of buffers) {
      expect(b.byteLength).toBe(source.byteLength);
      expect(new Uint8Array(b, 0, 26)).toEqual(source.subarray(0, 26));
    }
    processor.dispose();
  });

  it('keeps the original WASM bytes when a host reuses a buffer from another realm', async () => {
    const foreign: ArrayBuffer = runInNewContext('new ArrayBuffer(size)', { size: wasm.length });
    expect(foreign).not.toBeInstanceOf(ArrayBuffer);
    new Uint8Array(foreign).set(wasm);
    const processor = new GeometryProcessor({ workerWasm: foreign, workerFactory(role) {
      new Uint8Array(foreign).fill(0);
      return factory(role);
    } });
    try {
      await drain(processor.processParallel(new Uint8Array(128)));
      expect(workers.length).toBeGreaterThan(1);
      for (const worker of workers) {
        expect(worker.received[0]).toEqual({ type: 'init', wasmModule: wasm.buffer });
      }
    } finally {
      processor.dispose();
    }
  });

  it('passes a compiled module with a File and terminates all workers on consumer abandonment', async () => {
    const processor = new GeometryProcessor({ workerFactory: factory, workerWasm: await WebAssembly.compile(wasm) });
    const file = new File(['#1=IFCWALL();#2=IFCBEAM();'], 'tiny.ifc');
    const stream = processor.processAdaptive(new Uint8Array(), { file, sizeThreshold: 0 });
    for await (const event of stream) if (event.type === 'rtcOffset') break;
    expect(workers).toHaveLength(2);
    for (const worker of workers) {
      expect(worker.received[0]).toMatchObject({ wasmModule: expect.any(WebAssembly.Module) });
      expect(worker.terminate).toHaveBeenCalled();
    }
    const scan = workers[1].received.find(m => m.type === 'prepass-streaming');
    expect(new TextDecoder().decode(scan?.sharedBuffer)).toBe(await file.text());
    processor.dispose();
  });

  it('uses copies when a shared constructor exists but isolation is off, including for a binary buffer', async () => {
    vi.stubGlobal('SharedArrayBuffer', sharedConstructor);
    vi.stubGlobal('crossOriginIsolated', false);
    const binary = wasm.slice().buffer;
    const processor = new GeometryProcessor({ workerFactory: factory, workerWasm: binary });
    try {
      await drain(processor.processParallel(new Uint8Array(128)));
      for (const worker of workers) {
        expect(worker.received[0]).toEqual({ type: 'init', wasmModule: binary });
        const source = worker.received.find(m => m.type === 'prepass-streaming' || m.type === 'stream-start');
        expect(source?.sharedBuffer).toBeInstanceOf(ArrayBuffer);
      }
      expect(binary.byteLength).toBe(wasm.length);
    } finally {
      processor.dispose();
    }
  });

  it.each(['set-entity-index', 'set-styles'])('fails before meshing if %s cannot be cloned', async type => {
    const processor = new GeometryProcessor({ workerWasm: wasm, workerFactory(role) {
      const worker = factory(role);
      const send = worker.postMessage.bind(worker);
      worker.postMessage = (message, options) => {
        if (message.type === type) throw new DOMException('clone refused', 'DataCloneError');
        send(message, options);
      };
      return worker;
    } });
    await expect(drain(processor.processParallel(new Uint8Array(100)))).rejects.toThrow('clone refused');
    for (const worker of workers) {
      expect(worker.received.some(message => message.type === 'stream-chunk')).toBe(false);
      expect(worker.terminate).toHaveBeenCalled();
    }
    processor.dispose();
  });

  it('tears down earlier workers when the pre-pass factory throws', async () => {
    const processor = new GeometryProcessor({ workerWasm: wasm, workerFactory(role) {
      if (role === 'prepass') throw new Error('no pre-pass worker');
      return factory(role);
    } });
    await expect(drain(processor.processParallel(new Uint8Array(100)))).rejects.toThrow('no pre-pass worker');
    expect(workers[0].terminate).toHaveBeenCalled();
    processor.dispose();
  });

  it('freezes the active pre-pass handle when the private file read fails', async () => {
    const processor = new GeometryProcessor({ workerFactory: factory, workerWasm: wasm });
    const file = new File(['#1=IFCWALL();'], 'unreadable.ifc');
    const phase: StallPhaseHandle = {};
    let live: StallPhaseHandle['getStallPhase'];
    const read = vi.spyOn(file, 'arrayBuffer').mockImplementation(async () => {
      live = phase.getStallPhase;
      throw new Error('file unavailable');
    });
    try {
      await expect(drain(processor.processAdaptive(new Uint8Array(), {
        file, sizeThreshold: 0, stallPhaseHandle: phase,
      }))).rejects.toThrow('file unavailable');
      expect(live?.()).toBe('prepass');
      expect(phase.getStallPhase).not.toBe(live);
      expect(phase.getStallPhase?.()).toBe('prepass');
      expect(workers).toHaveLength(0);
    } finally {
      read.mockRestore();
      processor.dispose();
    }
  });

  it('stops a private File load during the snapshot without starting a pool', async () => {
    const processor = new GeometryProcessor({ workerFactory: factory, workerWasm: wasm });
    const controller = new AbortController();
    const file = new File(['#1=IFCWALL();'], 'cancelled.ifc');
    const phase: StallPhaseHandle = {};
    const read = vi.spyOn(file, 'arrayBuffer').mockImplementation(async () => {
      controller.abort();
      return new ArrayBuffer(file.size);
    });
    try {
      const last = await drain(processor.processAdaptive(new Uint8Array(), {
        file, sizeThreshold: 0, signal: controller.signal, stallPhaseHandle: phase,
      }));
      expect(last?.type).toBe('model-open');
      expect(phase.getStallPhase?.()).toBe('prepass');
      expect(workers).toHaveLength(0);
    } finally {
      read.mockRestore();
      processor.dispose();
    }
  });
});
