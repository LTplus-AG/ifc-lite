// SPDX-License-Identifier: MPL-2.0
// #13916: a file:// pool client has no engine URL when the load has to stream.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GeometryProcessor } from './index.js';
import { initMainThreadEngine } from './main-engine-init.js';

const engine = vi.hoisted(() => ({
  init: vi.fn(async (_options?: { module_or_path?: unknown }) => undefined),
  free: vi.fn(),
}));
vi.mock('./node-wasm-bytes.js', () => ({ readNodeWasmBytes: async () => null }));
vi.mock('@ifc-lite/wasm', () => ({
  ENGINE_BINARY_URL: null,
  default: engine.init,
  IfcAPI: class { free = engine.free; },
}));

const bytes = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
const workerFactory = () => { throw new Error('No worker fits on this host'); };

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('SharedArrayBuffer', undefined);
  vi.stubGlobal('navigator', { hardwareConcurrency: 16, deviceMemory: 1 });
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('unexpected network request'); }));
});
afterEach(() => { vi.unstubAllGlobals(); });

it.each(['bytes', 'module'])('starts the streaming bridge offline with supplied %s', async kind => {
  const binary = kind === 'bytes' ? bytes : new WebAssembly.Module(bytes);
  const processor = new GeometryProcessor({ workerFactory, workerWasm: binary });
  const stream = processor.processParallel(Uint8Array.of(1));
  try {
    expect(await stream.next()).toMatchObject({ done: false, value: { type: 'start' } });
    const input = engine.init.mock.calls[0]?.[0]?.module_or_path;
    if (kind === 'bytes') {
      expect(input).toEqual(bytes);
      expect(input).not.toBe(bytes);
    } else {
      expect(input).toBe(binary);
    }
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    await stream.return(undefined);
    processor.dispose();
  }
  expect(engine.free).toHaveBeenCalledOnce();
});

it('recovers offline when a concurrent default initialization fails (#13916)', async () => {
  const failure = new Error('No default engine URL');
  engine.init.mockRejectedValueOnce(failure);
  const processor = new GeometryProcessor({ workerFactory, workerWasm: bytes });
  const stream = processor.processParallel(Uint8Array.of(1));
  try {
    const attempt = initMainThreadEngine();
    expect(initMainThreadEngine()).toBe(attempt);
    const [original, offline] = await Promise.allSettled([attempt, stream.next()]);
    expect(original).toEqual({ status: 'rejected', reason: failure });
    expect(offline).toMatchObject({ status: 'fulfilled', value: { done: false, value: { type: 'start' } } });
    expect(engine.init).toHaveBeenNthCalledWith(2, { module_or_path: bytes });
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    await stream.return(undefined);
    processor.dispose();
  }
});

it('serializes offline callers behind one retry after a default failure (#13916)', async () => {
  const unavailable = new Error('No default engine URL');
  engine.init.mockRejectedValueOnce(unavailable);
  const outcomes = await Promise.allSettled([
    initMainThreadEngine(), initMainThreadEngine(bytes), initMainThreadEngine(bytes),
  ]);
  expect(outcomes.map(outcome => outcome.status)).toEqual(['rejected', 'fulfilled', 'fulfilled']);
  expect(engine.init).toHaveBeenCalledTimes(2);
  expect(engine.init).toHaveBeenLastCalledWith({ module_or_path: bytes });
});

it('surfaces a bad binary without looping after a failed default attempt (#13916)', async () => {
  const unavailable = new Error('No default engine URL');
  const invalid = new WebAssembly.CompileError('Invalid offline binary');
  engine.init.mockRejectedValueOnce(unavailable).mockRejectedValueOnce(invalid);
  const attempt = initMainThreadEngine();
  const retry = initMainThreadEngine(bytes);
  const outcomes = await Promise.allSettled([attempt, retry]);
  expect(outcomes).toEqual([
    { status: 'rejected', reason: unavailable },
    { status: 'rejected', reason: invalid },
  ]);
  expect(engine.init).toHaveBeenCalledTimes(2);
});

it('stops before reading the File if cancelled during offline init', async () => {
  const controller = new AbortController();
  const file = new File(['#1=IFCWALL();'], 'source.ifc');
  const read = vi.spyOn(file, 'arrayBuffer');
  const processor = new GeometryProcessor({ workerFactory, workerWasm: bytes });
  engine.init.mockImplementationOnce(async () => { controller.abort(); return undefined; });
  try {
    const stream = processor.processAdaptive(new Uint8Array(), { file, sizeThreshold: 0, signal: controller.signal });
    expect((await stream.next()).done).toBe(true);
    expect(engine.init).toHaveBeenCalledExactlyOnceWith({ module_or_path: bytes });
    expect(read).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    processor.dispose();
  }
});
