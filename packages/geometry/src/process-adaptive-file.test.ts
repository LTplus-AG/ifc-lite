/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { CoordinateHandler } from './coordinate-handler.js';
import { GeometryProcessor, type StreamingGeometryEvent } from './index.js';

const g = globalThis as Record<string, unknown>;
const savedWorker = g.Worker;
const savedNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

afterEach(() => {
  if (savedWorker !== undefined) g.Worker = savedWorker;
  else delete g.Worker;
  if (savedNavigator) Object.defineProperty(globalThis, 'navigator', savedNavigator);
  vi.restoreAllMocks();
});

function makeInitializedProcessor() {
  const processor = new GeometryProcessor({ preferNative: false });
  (processor as unknown as { bridge: { isInitialized(): boolean } }).bridge = {
    isInitialized: () => true,
  };
  return processor;
}

describe('GeometryProcessor.processAdaptive with options.file', () => {
  it('materializes options.file on the sync (< sizeThreshold) branch instead of feeding 0 bytes', async () => {
    const processor = makeInitializedProcessor();
    const payload = new TextEncoder().encode('ISO-10303-21;\nDATA;\nENDSEC;\n');
    const file = new File([payload], 'tiny.ifc');
    let seenBytes: Uint8Array | undefined;
    vi.spyOn(
      processor as unknown as { collectMeshesViaPrePass(buf: Uint8Array): { meshes: never[] } },
      'collectMeshesViaPrePass',
    ).mockImplementation((buf) => {
      seenBytes = buf;
      return { meshes: [] };
    });

    const events: StreamingGeometryEvent[] = [];
    for await (const ev of processor.processAdaptive(new Uint8Array(0), {
      file,
      sizeThreshold: 1024 * 1024,
    })) {
      events.push(ev);
    }

    expect(seenBytes).toBeDefined();
    expect(Array.from(seenBytes ?? [])).toEqual(Array.from(payload));
    expect(events.at(-1)?.type).toBe('complete');
  });

  it('materializes options.file on the non-parallel (!canRunWorkerPool) streaming branch', async () => {
    delete g.Worker;
    const processor = makeInitializedProcessor();
    const payload = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const file = new File([payload], 'stream.ifc');
    let seenBytes: Uint8Array | undefined;
    vi.spyOn(processor, 'processStreaming').mockImplementation(async function* (buf) {
      seenBytes = buf;
      yield { type: 'complete', totalMeshes: 0, coordinateInfo: new CoordinateHandler().getFinalCoordinateInfo() };
    });

    const events: StreamingGeometryEvent[] = [];
    for await (const ev of processor.processAdaptive(new Uint8Array(0), {
      file,
      sizeThreshold: 4,
    })) {
      events.push(ev);
    }

    expect(seenBytes).toBeDefined();
    expect(Array.from(seenBytes ?? [])).toEqual(Array.from(payload));
    expect(events.at(-1)?.type).toBe('complete');
  });

  it('forwards options.file and onBlockedSource to processParallel without materializing when worker pool is available', async () => {
    g.Worker = function FakeWorker() {};
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { hardwareConcurrency: 4, deviceMemory: 8 },
    });
    const processor = makeInitializedProcessor();
    const file = new File([new Uint8Array(16)], 'big.ifc');
    const onBlockedSource = vi.fn();
    let seenBuf: Uint8Array | undefined;
    let seenOoc: unknown = null;
    vi.spyOn(processor, 'processParallel').mockImplementation(async function* (
      buf, _rtc, _sab, _idx, _urls, _wc, _fp, _sig, _hung, _stall, _trace, ooc,
    ) {
      seenBuf = buf;
      seenOoc = ooc;
      yield { type: 'complete', totalMeshes: 0, coordinateInfo: new CoordinateHandler().getFinalCoordinateInfo() };
    });

    const events: StreamingGeometryEvent[] = [];
    for await (const ev of processor.processAdaptive(new Uint8Array(0), {
      file,
      onBlockedSource,
      sizeThreshold: 4,
    })) {
      events.push(ev);
    }

    expect((seenBuf as Uint8Array | undefined)?.byteLength).toBe(0);
    expect(seenOoc).toEqual({ file, onBlockedSource });
    expect(events.at(-1)?.type).toBe('complete');
  });
});
