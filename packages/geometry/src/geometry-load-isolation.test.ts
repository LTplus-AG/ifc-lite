/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One load per engine (#15632), and what a trap in a main-thread load leaves
 * behind (#15636). The engine is mocked: this pins the wrapper's bookkeeping.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const wasm = vi.hoisted(() => {
  /** Per engine, in the order they were built. */
  const engines: Array<{ calls: string[]; freed: number }> = [];
  const batch = vi.fn();
  const control = { brokenAfterTrap: false };
  class MockIfcAPI {
    state = { calls: [] as string[], freed: 0 };
    constructor() { engines.push(this.state); }
    /** The first byte of a file is its RTC offset in units of 100 km. */
    buildPrePassOnce(data: Uint8Array) {
      this.state.calls.push('prepass');
      return {
        jobs: new Uint32Array([11, 0, 42]), totalJobs: 1, unitScale: 1,
        rtcOffset: new Float64Array([data[0] * 100_000, 0, 0]), needsShift: true,
        voidKeys: new Uint32Array(), voidCounts: new Uint32Array(), voidValues: new Uint32Array(),
        styleIds: new Uint32Array(), styleColors: new Uint8Array(),
      };
    }
    processGeometryBatch(data: Uint8Array) { this.state.calls.push('batch'); return batch(data); }
    setGpuParametricEnabled(on: boolean) {
      this.state.calls.push(`gpu:${on}`);
      if (!on && control.brokenAfterTrap) throw new Error('recursive use of an object detected');
    }
    clearPrePassCache() {
      this.state.calls.push('clear');
      if (this.state.freed > 0) throw new Error('null pointer passed to rust');
    }
    free() { this.state.freed++; }
  }
  return { engines, batch, control, init: vi.fn(async () => undefined), MockIfcAPI };
});

vi.mock('@ifc-lite/wasm', () => ({ ENGINE_BINARY_URL: null, default: wasm.init, IfcAPI: wasm.MockIfcAPI }));

import { GeometryProcessor, type StreamingGeometryEvent } from './index.js';

const FILE_A = Uint8Array.of(1);
const FILE_B = Uint8Array.of(3);

/** A batch of one wall as wide as the first byte of its file. */
function wall(data: Uint8Array, extra: object = {}) {
  return {
    length: 1,
    get: () => ({
      expressId: 11, ifcType: 'IfcWall', free: vi.fn(),
      positions: new Float32Array([0, 0, 0, data[0], 0, 0, 0, 1, 0]),
      normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]), color: new Float32Array([1, 0, 0, 1]),
    }),
    free: vi.fn(), ...extra,
  };
}

async function drain(stream: AsyncGenerator<StreamingGeometryEvent>): Promise<StreamingGeometryEvent[]> {
  const events: StreamingGeometryEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

function frameOf(events: StreamingGeometryEvent[]) {
  const end = events.at(-1);
  if (end?.type !== 'complete') throw new Error(`the load ended with ${end?.type}`);
  return { rtc: end.coordinateInfo.wasmRtcOffset?.x, width: end.coordinateInfo.shiftedBounds.max.x };
}

/** Pull `stream` up to and including its batch. */
async function pauseAtBatch(stream: AsyncGenerator<StreamingGeometryEvent>): Promise<void> {
  for (;;) {
    const next = await stream.next();
    if (next.done) throw new Error('the stream ended before its batch');
    if (next.value.type === 'batch') return;
  }
}

beforeEach(() => {
  wasm.engines.length = 0;
  wasm.control.brokenAfterTrap = false;
  wasm.batch.mockReset();
  wasm.batch.mockImplementation((data: Uint8Array) => wall(data));
});

describe('a load while a stream is paused (#15632)', () => {
  it.each(['processAdaptive', 'process'] as const)('%s on the same processor is refused, and the stream keeps its own frame', async (path) => {
    const processor = new GeometryProcessor({ preferNative: false });
    try {
      const a = processor.processStreaming(FILE_A);
      await pauseAtBatch(a);
      const b = path === 'process' ? processor.process(FILE_B) : drain(processor.processAdaptive(FILE_B));
      await expect(b).rejects.toThrow('cannot start while processStreaming is still running on the same processor');
      expect(wasm.engines[0].calls).toEqual(['prepass', 'batch']);
      expect(frameOf(await drain(a))).toEqual({ rtc: 100_000, width: 1 });

      // Once the stream has ended, the same processor loads again.
      expect(frameOf(await drain(processor.processAdaptive(FILE_B)))).toEqual({ rtc: 300_000, width: 3 });
    } finally {
      processor.dispose();
    }
  });

  it('another processor loads meanwhile, and neither changes the other', async () => {
    const first = new GeometryProcessor({ preferNative: false });
    const second = new GeometryProcessor({ preferNative: false });
    try {
      const a = first.processStreaming(FILE_A);
      await pauseAtBatch(a);
      expect(frameOf(await drain(second.processAdaptive(FILE_B)))).toEqual({ rtc: 300_000, width: 3 });
      expect((await second.process(FILE_B)).coordinateInfo.wasmRtcOffset?.x).toBe(300_000);
      expect(frameOf(await drain(a))).toEqual({ rtc: 100_000, width: 1 });
    } finally {
      first.dispose();
      second.dispose();
    }
  });
});

describe('a trap in a main-thread load (#15636)', () => {
  const trap = () => new WebAssembly.RuntimeError('unreachable');

  it('frees the collection and the engine when the GPU-parametric read traps', async () => {
    const failure = trap();
    const collection = wall(FILE_A, { takeGpuParametric: () => { throw failure; } });
    wasm.batch.mockReturnValueOnce(collection);
    const processor = new GeometryProcessor({ preferNative: false, gpuParametric: true });
    try {
      await expect(drain(processor.processStreaming(FILE_A))).rejects.toBe(failure);
      expect(collection.free).toHaveBeenCalledTimes(1);
      expect(wasm.engines[0].freed).toBe(1);
      expect(wasm.engines[0].calls).not.toContain('clear');

      expect(frameOf(await drain(processor.processStreaming(FILE_B)))).toEqual({ rtc: 300_000, width: 3 });
      expect(wasm.engines).toHaveLength(2);
    } finally {
      processor.dispose();
    }
  });

  it('frees the collection and keeps the engine after an ordinary error in that read', async () => {
    const collection = wall(FILE_A, { takeGpuParametric: () => { throw new RangeError('allocation failed'); } });
    wasm.batch.mockReturnValueOnce(collection);
    const processor = new GeometryProcessor({ preferNative: false, gpuParametric: true });
    try {
      await expect(drain(processor.processStreaming(FILE_A))).rejects.toThrow('allocation failed');
      expect(collection.free).toHaveBeenCalledTimes(1);
      expect(wasm.engines[0].freed).toBe(0);
      expect(wasm.engines[0].calls.at(-1)).toBe('clear');
    } finally {
      processor.dispose();
    }
  });

  it('reports the trap of the batch call, not the switch that fails after it', async () => {
    const failure = trap();
    wasm.batch.mockImplementationOnce(() => { wasm.control.brokenAfterTrap = true; throw failure; });
    const processor = new GeometryProcessor({ preferNative: false, gpuParametric: true });
    try {
      await expect(drain(processor.processStreaming(FILE_A))).rejects.toBe(failure);
      expect(wasm.engines[0].freed).toBe(1);
    } finally {
      processor.dispose();
    }
  });

  it('retires the engine of a synchronous load too', async () => {
    const failure = trap();
    wasm.batch.mockImplementationOnce(() => { throw failure; });
    const processor = new GeometryProcessor({ preferNative: false });
    try {
      await expect(processor.process(FILE_A)).rejects.toBe(failure);
      expect(wasm.engines[0].freed).toBe(1);
      expect((await processor.process(FILE_B)).meshes).toHaveLength(1);
      expect(wasm.engines).toHaveLength(2);
    } finally {
      processor.dispose();
    }
  });
});
