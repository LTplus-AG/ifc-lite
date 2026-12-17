// SPDX-License-Identifier: MPL-2.0
// #13916: a file:// pool client has no engine URL when the load has to stream.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GeometryProcessor } from './index.js';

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
