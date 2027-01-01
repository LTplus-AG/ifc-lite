/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const wasmMocks = vi.hoisted(() => {
  const calls: string[] = [];
  const buildPrePassOnce = vi.fn();
  const processGeometryBatch = vi.fn();
  const clearPrePassCache = vi.fn(() => {
    calls.push('clearPrePassCache');
  });
  const setGpuParametricEnabled = vi.fn((enabled: boolean) => {
    calls.push(`setGpuParametricEnabled:${String(enabled)}`);
  });
  const parseGridAxes = vi.fn();
  const apiFree = vi.fn();

  class MockIfcAPI {
    buildPrePassOnce(data: Uint8Array) {
      calls.push('buildPrePassOnce');
      return buildPrePassOnce(data);
    }

    processGeometryBatch(
      data: Uint8Array,
      jobsFlat: Uint32Array,
      unitScale: number,
      rtcX: number,
      rtcY: number,
      rtcZ: number,
      needsShift: boolean,
      voidKeys: Uint32Array,
      voidCounts: Uint32Array,
      voidValues: Uint32Array,
      styleIds: Uint32Array,
      styleColors: Uint8Array,
    ) {
      calls.push('processGeometryBatch');
      return processGeometryBatch(
        data,
        jobsFlat,
        unitScale,
        rtcX,
        rtcY,
        rtcZ,
        needsShift,
        voidKeys,
        voidCounts,
        voidValues,
        styleIds,
        styleColors,
      );
    }

    clearPrePassCache() {
      clearPrePassCache();
    }

    setGpuParametricEnabled(enabled: boolean) {
      setGpuParametricEnabled(enabled);
    }

    parseGridAxes(content: string) {
      calls.push('parseGridAxes');
      return parseGridAxes(content);
    }

    free() {
      apiFree();
    }
  }

  return {
    init: vi.fn(async () => undefined),
    calls,
    buildPrePassOnce,
    processGeometryBatch,
    clearPrePassCache,
    setGpuParametricEnabled,
    parseGridAxes,
    apiFree,
    MockIfcAPI,
  };
});

vi.mock('@ifc-lite/wasm', () => ({
  ENGINE_BINARY_URL: null,
  default: wasmMocks.init,
  IfcAPI: wasmMocks.MockIfcAPI,
}));

import { GeometryProcessor } from './index.js';

function makePrePass(totalJobs = 1) {
  return {
    jobs: totalJobs > 0 ? new Uint32Array([11, 0, 42]) : new Uint32Array(),
    totalJobs,
    unitScale: 1,
    rtcOffset: new Float64Array([10, 20, 30]),
    needsShift: true,
    buildingRotation: 0.25,
    voidKeys: new Uint32Array(),
    voidCounts: new Uint32Array(),
    voidValues: new Uint32Array(),
    styleIds: new Uint32Array([7]),
    styleColors: new Uint8Array([255, 0, 0, 255]),
  };
}

function makeBatchCollection(meshFree: () => void, collectionFree: () => void) {
  return {
    length: 1,
    get(index: number) {
      if (index !== 0) return undefined;
      return {
        expressId: 11,
        ifcType: 'IfcWall',
        positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        indices: new Uint32Array([0, 1, 2]),
        color: new Float32Array([1, 0, 0, 1]),
        free: meshFree,
      };
    },
    free: collectionFree,
  };
}

describe('GeometryProcessor main-thread WASM streaming and axis decoding', () => {
  beforeEach(() => {
    wasmMocks.calls.length = 0;
    wasmMocks.init.mockClear();
    wasmMocks.buildPrePassOnce.mockReset();
    wasmMocks.processGeometryBatch.mockReset();
    wasmMocks.clearPrePassCache.mockClear();
    wasmMocks.setGpuParametricEnabled.mockClear();
    wasmMocks.parseGridAxes.mockReset();
    wasmMocks.apiFree.mockClear();
  });

  it('clears the pre-pass cache on synchronous process() success and error', async () => {
    wasmMocks.buildPrePassOnce.mockImplementation(() => makePrePass(1));
    const meshFree = vi.fn();
    const collectionFree = vi.fn();
    wasmMocks.processGeometryBatch.mockImplementationOnce(() => makeBatchCollection(meshFree, collectionFree));

    const processor = new GeometryProcessor({ preferNative: false });
    try {
      const ok = await processor.process(new Uint8Array([65, 66, 67]));
      expect(ok.meshes).toHaveLength(1);
      expect(ok.coordinateInfo.buildingRotation).toBe(0.25);
      expect(meshFree).toHaveBeenCalledTimes(1);
      expect(collectionFree).toHaveBeenCalledTimes(1);
      expect(wasmMocks.clearPrePassCache).toHaveBeenCalledTimes(1);

      wasmMocks.clearPrePassCache.mockClear();
      wasmMocks.processGeometryBatch.mockImplementationOnce(() => {
        throw new Error('batch failure');
      });
      await expect(processor.process(new Uint8Array([65, 66, 67]))).rejects.toThrow('batch failure');
      expect(wasmMocks.clearPrePassCache).toHaveBeenCalledTimes(1);
    } finally {
      processor.dispose();
    }
  });

  it.each([
    [new Uint8Array(), /empty/i],
    [new TextEncoder().encode('<html>not a model</html>'), /IFC.*STEP/],
    [Uint8Array.of(80, 75, 3, 4), /IFCZIP.*unwrap/i],
  ] as const)('warns once about a wrong container after an empty scan on every local route (#16104) %s', async (bytes, reason) => {
    wasmMocks.buildPrePassOnce.mockImplementation(() => makePrePass(0));
    const processor = new GeometryProcessor({ preferNative: false });
    const drain = async (events: AsyncIterable<unknown>) => {
      for await (const _ of events) { /* consume through completion */ }
    };
    await processor.init();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect((await processor.process(bytes)).meshes).toEqual([]);
      await drain(processor.processStreaming(bytes));
      for (const sizeThreshold of [1024, 0]) await drain(processor.processAdaptive(bytes, { sizeThreshold }));
      expect(warn.mock.calls.map(String)).toEqual(Array(4).fill(expect.stringMatching(reason)));
    } finally {
      warn.mockRestore();
      processor.dispose();
    }
  });

  it('clears the pre-pass cache on processStreaming() early return and abandonment', async () => {
    wasmMocks.buildPrePassOnce.mockImplementation(() => makePrePass(0));

    const processor = new GeometryProcessor({ preferNative: false });
    try {
      const zeroEvents: string[] = [];
      for await (const event of processor.processStreaming(new TextEncoder().encode('ISO-10303-21;HEADER;ENDSEC;DATA;ENDSEC;END-ISO-10303-21;'))) {
        zeroEvents.push(event.type);
      }
      expect(zeroEvents).toEqual(['start', 'model-open', 'rtcOffset', 'complete']);
      expect(wasmMocks.clearPrePassCache).toHaveBeenCalledTimes(1);

      wasmMocks.clearPrePassCache.mockClear();
      wasmMocks.buildPrePassOnce.mockImplementation(() => makePrePass(1));
      const stream = processor.processStreaming(new Uint8Array([65, 66]));
      const first = await stream.next();
      expect(first.value).toMatchObject({ type: 'start' });
      const second = await stream.next();
      expect(second.value).toMatchObject({ type: 'model-open', modelID: 0 });
      await stream.return(undefined);
      expect(wasmMocks.processGeometryBatch).not.toHaveBeenCalled();
      expect(wasmMocks.clearPrePassCache).toHaveBeenCalledTimes(1);
    } finally {
      processor.dispose();
    }
  });

  it('skips the fallback pre-pass on abort during the paint after start (#13916)', async () => {
    vi.stubGlobal('SharedArrayBuffer', undefined);
    vi.stubGlobal('navigator', { deviceMemory: 1, hardwareConcurrency: 8 });
    const controller = new AbortController();
    const processor = new GeometryProcessor({ preferNative: false });
    const stream = processor.processParallel(
      Uint8Array.of(65), undefined, undefined, undefined, undefined, 8, undefined, controller.signal,
    );
    try {
      expect(await stream.next()).toMatchObject({ done: false, value: { type: 'start' } });
      const pending = stream.next();
      controller.abort();
      expect((await pending).done).toBe(true);
      expect(wasmMocks.buildPrePassOnce).not.toHaveBeenCalled();
      expect(wasmMocks.processGeometryBatch).not.toHaveBeenCalled();
    } finally {
      await stream.return(undefined);
      processor.dispose();
      vi.unstubAllGlobals();
    }
  });

  it.each(['adaptive', 'parallel'])('closes a paused %s fallback on abort before meshing the next batch (#13916)', async route => {
    vi.stubGlobal('SharedArrayBuffer', undefined);
    vi.stubGlobal('navigator', { deviceMemory: 1, hardwareConcurrency: 8 });
    const controller = new AbortController();
    const processor = new GeometryProcessor({
      preferNative: false,
      workerFactory: () => { throw new Error('private pool exceeds memory budget'); },
    });
    // Both routes use 25 jobs per batch. Leave a real second slice pending.
    const source = Uint8Array.of(65, 66);
    wasmMocks.buildPrePassOnce.mockReturnValue({
      ...makePrePass(26), jobs: Uint32Array.from({ length: 26 * 3 }, (_, i) => i + 1),
    });
    const meshFree = vi.fn();
    const collectionFree = vi.fn();
    wasmMocks.processGeometryBatch.mockImplementation(() => makeBatchCollection(meshFree, collectionFree));
    const stream = route === 'adaptive'
      ? processor.processAdaptive(source, { sizeThreshold: 0, signal: controller.signal })
      : processor.processParallel(source, undefined, undefined, undefined, undefined, 8, undefined, controller.signal);
    try {
      for (const type of ['start', 'model-open', 'rtcOffset', 'batch']) {
        expect(await stream.next()).toMatchObject({ done: false, value: { type } });
      }
      expect(wasmMocks.clearPrePassCache).not.toHaveBeenCalled();
      controller.abort();
      // No further next()/return() from the consumer is needed for cleanup.
      await vi.waitFor(() => expect(wasmMocks.clearPrePassCache).toHaveBeenCalledOnce());
      const replacement = processor.processStreaming(source);
      try {
        expect(await replacement.next()).toMatchObject({ done: false, value: { type: 'start' } });
      } finally {
        await replacement.return(undefined);
      }
      expect((await stream.next()).done).toBe(true);
      expect(wasmMocks.processGeometryBatch).toHaveBeenCalledOnce();
      expect(meshFree).toHaveBeenCalledOnce();
      expect(collectionFree).toHaveBeenCalledOnce();
      expect(wasmMocks.clearPrePassCache).toHaveBeenCalledOnce();
    } finally {
      await stream.return(undefined);
      processor.dispose();
      vi.unstubAllGlobals();
    }
  });

  it('drops a fallback batch if aborted during the pending pull (#13916)', async () => {
    const controller = new AbortController();
    const processor = new GeometryProcessor({ preferNative: false });
    vi.stubGlobal('Worker', undefined);
    wasmMocks.buildPrePassOnce.mockReturnValue(makePrePass());
    wasmMocks.processGeometryBatch.mockImplementationOnce(() => {
      controller.abort();
      return makeBatchCollection(vi.fn(), vi.fn());
    });
    try {
      const events: string[] = [];
      for await (const event of processor.processAdaptive(Uint8Array.of(65), {
        sizeThreshold: 0, signal: controller.signal,
      })) events.push(event.type);
      expect(events).toEqual(['start', 'model-open', 'rtcOffset']);
      expect(wasmMocks.processGeometryBatch).toHaveBeenCalledOnce();
      expect(wasmMocks.clearPrePassCache).toHaveBeenCalledOnce();
    } finally {
      processor.dispose();
      vi.unstubAllGlobals();
    }
  });

  it('scopes setGpuParametricEnabled strictly around processGeometryBatch even on throws', async () => {
    wasmMocks.buildPrePassOnce.mockImplementation(() => makePrePass(1));
    wasmMocks.processGeometryBatch.mockImplementationOnce(() => makeBatchCollection(vi.fn(), vi.fn()));

    const processor = new GeometryProcessor({ preferNative: false, gpuParametric: true });
    try {
      const okEvents: string[] = [];
      for await (const event of processor.processStreaming(new Uint8Array([65, 66]))) {
        okEvents.push(event.type);
      }
      expect(okEvents).toEqual(['start', 'model-open', 'rtcOffset', 'batch', 'complete']);
      expect(wasmMocks.calls).toEqual([
        'buildPrePassOnce',
        'setGpuParametricEnabled:true',
        'processGeometryBatch',
        'setGpuParametricEnabled:false',
        'clearPrePassCache',
      ]);

      wasmMocks.calls.length = 0;
      wasmMocks.processGeometryBatch.mockImplementationOnce(() => {
        throw new Error('ifgp batch throw');
      });
      await expect(async () => {
        for await (const _event of processor.processStreaming(new Uint8Array([65, 66]))) {
          // drain until error
        }
      }).rejects.toThrow('ifgp batch throw');
      expect(wasmMocks.calls).toEqual([
        'buildPrePassOnce',
        'setGpuParametricEnabled:true',
        'processGeometryBatch',
        'setGpuParametricEnabled:false',
        'clearPrePassCache',
      ]);
    } finally {
      processor.dispose();
    }
  });

  it('moves GPU-parametric items with the walls when it shifts the model (#14861)', async () => {
    wasmMocks.buildPrePassOnce.mockReturnValue({ ...makePrePass(1), rtcOffset: new Float64Array(3), needsShift: false });
    const far = 20_000;
    // A wall at the start of the model and one far away along x, each with an item at its first corner (IFC Z-up).
    const walls = [0, far].map((x, i) => ({ ...makeBatchCollection(vi.fn(), vi.fn()).get(0)!, expressId: i + 1,
      positions: new Float32Array([x, 2, -7, x + 4, 2, -7, x, 5, -7]) }));
    const items = new DataView(new ArrayBuffer(12 + 2 * 124));
    [0x5047_4649, 1, 2].forEach((word, i) => items.setUint32(i * 4, word, true));
    [0, far].forEach((x, i) => [1, 0, 0, x, 0, 1, 0, 7, 0, 0, 1, 2]
      .forEach((value, k) => items.setFloat64(12 + i * 124 + 24 + k * 8, value, true)));
    wasmMocks.processGeometryBatch.mockReturnValueOnce({ length: 2, get: (i: number) => walls[i], free: vi.fn(),
      takeGpuParametric: () => new Uint8Array(items.buffer) });

    const processor = new GeometryProcessor({ preferNative: false, gpuParametric: true });
    try {
      const corners: number[][] = [], placed: number[][] = [];
      for await (const event of processor.processStreaming(new Uint8Array([65, 66]))) {
        if (event.type !== 'batch') continue;
        for (const { positions } of event.meshes) corners.push(Array.from(positions.subarray(0, 3)));
        for (const view of (event.gpuParametricBlobs ?? []).map((blob) => new DataView(blob))) for (const item of [12, 12 + 124]) {
          const [x, y, z] = [3, 7, 11].map((k) => view.getFloat64(item + 24 + k * 8, true));
          placed.push([x, z, 0 - y]);
        }
      }
      expect(corners).toEqual([[-10_002, -1.5, 0], [9_998, -1.5, 0]]);
      expect(placed).toEqual(corners);
    } finally {
      processor.dispose();
    }
  });

  it('decodes parseGridAxes and frees every axis and collection handle on success and throws', async () => {
    const processor = new GeometryProcessor({ preferNative: false });
    try {
      expect(processor.parseGridAxes(new Uint8Array([65]))).toBeNull();
      await processor.init();

      const axis0Free = vi.fn();
      const axis1Free = vi.fn();
      const collectionFree = vi.fn();
      wasmMocks.parseGridAxes.mockReturnValueOnce({
        length: 2,
        getAxis(index: number) {
          if (index === 0) {
            return {
              gridId: 10,
              axisId: 101,
              tag: 'A',
              points: new Float32Array([0, 0, 0, 5, 0, 5, 10, 0, 0]),
              start: new Float32Array([0, 0, 0]),
              end: new Float32Array([10, 0, 0]),
              free: axis0Free,
            };
          }
          return {
            gridId: 10,
            axisId: 102,
            tag: 'B',
            points: new Float32Array([0, 0, 5, 10, 0, 5]),
            start: new Float32Array([0, 0, 5]),
            end: new Float32Array([10, 0, 5]),
            free: axis1Free,
          };
        },
        free: collectionFree,
      });

      const decoded = processor.parseGridAxes(new Uint8Array([73, 70, 67]));
      expect(decoded).toEqual([
        { gridId: 10, axisId: 101, tag: 'A', points: new Float32Array([0, 0, 0, 5, 0, 5, 10, 0, 0]), start: [0, 0, 0], end: [10, 0, 0] },
        { gridId: 10, axisId: 102, tag: 'B', points: new Float32Array([0, 0, 5, 10, 0, 5]), start: [0, 0, 5], end: [10, 0, 5] },
      ]);
      expect(axis0Free).toHaveBeenCalledTimes(1);
      expect(axis1Free).toHaveBeenCalledTimes(1);
      expect(collectionFree).toHaveBeenCalledTimes(1);

      const errAxis0Free = vi.fn();
      const errAxis1Free = vi.fn();
      const errCollectionFree = vi.fn();
      wasmMocks.parseGridAxes.mockReturnValueOnce({
        length: 2,
        getAxis(index: number) {
          if (index === 0) {
            return {
              gridId: 20,
              axisId: 201,
              tag: 'X',
              start: new Float32Array([1, 2, 3]),
              end: new Float32Array([4, 5, 6]),
              free: errAxis0Free,
            };
          }
          return {
            gridId: 20,
            axisId: 202,
            tag: 'Y',
            get start(): Float32Array {
              throw new Error('corrupt grid axis');
            },
            end: new Float32Array([0, 0, 0]),
            free: errAxis1Free,
          };
        },
        free: errCollectionFree,
      });

      expect(() => processor.parseGridAxes(new Uint8Array([73, 70, 67]))).toThrow('corrupt grid axis');
      expect(errAxis0Free).toHaveBeenCalledTimes(1);
      expect(errAxis1Free).toHaveBeenCalledTimes(1);
      expect(errCollectionFree).toHaveBeenCalledTimes(1);
    } finally {
      processor.dispose();
    }
  });

  it('clears the pre-pass cache when metadata setup throws on non-finite sharedRtcOffset', async () => {
    wasmMocks.buildPrePassOnce.mockImplementation(() => makePrePass(1));
    const processor = new GeometryProcessor({ preferNative: false });
    try {
      await expect(async () => {
        for await (const _event of processor.processStreaming(
          new Uint8Array([65, 66]),
          undefined,
          25,
          { x: Number.NaN, y: 0, z: 0 },
        )) {
          // drain until error
        }
      }).rejects.toThrow(/finite coordinates/i);
      expect(wasmMocks.processGeometryBatch).not.toHaveBeenCalled();
      expect(wasmMocks.clearPrePassCache).toHaveBeenCalledTimes(1);

      wasmMocks.clearPrePassCache.mockClear();
      await expect(async () => {
        for await (const _event of processor.processAdaptive(new Uint8Array([65, 66]), {
          sharedRtcOffset: { x: Number.POSITIVE_INFINITY, y: 0, z: 0 },
        })) {
          // drain until error
        }
      }).rejects.toThrow(/finite coordinates/i);
      expect(wasmMocks.processGeometryBatch).not.toHaveBeenCalled();
      expect(wasmMocks.clearPrePassCache).toHaveBeenCalledTimes(1);
    } finally {
      processor.dispose();
    }
  });
});
