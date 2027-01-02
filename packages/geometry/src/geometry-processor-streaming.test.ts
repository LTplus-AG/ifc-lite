/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const wasmMocks = vi.hoisted(() => {
  const buildPrePassOnce = vi.fn();
  const processGeometryBatch = vi.fn();

  class MockIfcAPI {
    free = vi.fn();
    setMergeLayers = vi.fn();
    buildPrePassOnce(data: Uint8Array) {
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
  }

  return {
    init: vi.fn(async () => undefined),
    buildPrePassOnce,
    processGeometryBatch,
    MockIfcAPI,
  };
});

vi.mock('@ifc-lite/wasm', () => ({
  ENGINE_BINARY_URL: null,
  default: wasmMocks.init,
  IfcAPI: wasmMocks.MockIfcAPI,
}));

import { GeometryProcessor, type GeometryDiagnostics, type StreamingGeometryEvent } from './index.js';

function makeDiagnostics(overrides: Partial<GeometryDiagnostics> = {}): GeometryDiagnostics {
  return {
    schemaVersion: 7,
    totalCsgFailures: 0,
    productsWithFailures: 0,
    hostsWithOpenings: 0,
    classification: { rectangular: 0, diagonal: 0, nonRectangular: 0, total: 0 },
    failuresByReason: [],
    silentNoOps: 0,
    rectFast: {
      fired: 0,
      openingsCut: 0,
      deferHostNotBox: 0,
      deferNotThrough: 0,
      deferOffFace: 0,
      deferNearEdge: 0,
      deferNoOpenings: 0,
      deferTooManyOpenings: 0,
    },
    worstHosts: [],
    ...overrides,
  };
}

function makeWallMesh(expressId: number, free: () => void = vi.fn()) {
  return {
    expressId,
    ifcType: 'IfcWall',
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    color: new Float32Array([1, 0, 0, 1]),
    free,
  };
}

// `processStreaming()` always runs the byte-based prepass/batch path — it is
// not gated by file size (there is no "small file" alternative streaming
// path to fall back from). This suite mocks the WASM bridge and exercises
// `processStreaming()` directly to pin that behaviour: the byte prepass and
// batch-processing calls it makes, the event sequence it yields, and its
// WASM-handle `.free()` / re-entrancy discipline. It does NOT depend on
// `GeometryProcessor`'s private `largeFileByteStreamingThreshold` static
// (`index.ts`) — that field is never read by production code (see
// `processAdaptive`'s separate, locally-scoped `sizeThreshold`, which is the
// actual small/large-file gate, and only applies to `processAdaptive`, not
// `processStreaming`).
describe('GeometryProcessor byte streaming (processStreaming, mocked WASM)', () => {
  beforeEach(() => {
    wasmMocks.init.mockClear();
    wasmMocks.buildPrePassOnce.mockReset();
    wasmMocks.processGeometryBatch.mockReset();
  });

  it('uses byte-based prepass and batch processing', async () => {
    wasmMocks.buildPrePassOnce.mockReturnValue({
      jobs: new Uint32Array([11, 0, 42]),
      totalJobs: 1,
      unitScale: 1,
      rtcOffset: new Float64Array([10, 20, 30]),
      needsShift: true,
      buildingRotation: 0.5,
      voidKeys: new Uint32Array(),
      voidCounts: new Uint32Array(),
      voidValues: new Uint32Array(),
      styleIds: new Uint32Array([7]),
      styleColors: new Uint8Array([255, 0, 0, 255]),
    });

    const meshFree = vi.fn();
    const collectionFree = vi.fn();

    wasmMocks.processGeometryBatch.mockReturnValue({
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
    });

    const geometry = new GeometryProcessor();
    const buffer = new Uint8Array([65, 66, 67]);
    const events: Array<{ type: string; [key: string]: unknown }> = [];

    for await (const event of geometry.processStreaming(buffer)) {
      events.push(event as { type: string; [key: string]: unknown });
    }

    expect(wasmMocks.buildPrePassOnce).toHaveBeenCalledWith(buffer);
    expect(wasmMocks.processGeometryBatch).toHaveBeenCalledTimes(1);
    expect(meshFree).toHaveBeenCalledTimes(1);
    expect(collectionFree).toHaveBeenCalledTimes(1);

    expect(events.map((event) => event.type)).toEqual([
      'start',
      'model-open',
      'rtcOffset',
      'batch',
      'complete',
    ]);

    const batchEvent = events.find((event) => event.type === 'batch');
    expect(batchEvent?.totalSoFar).toBe(1);
    expect(batchEvent?.coordinateInfo).toMatchObject({
      originShift: { x: 0, y: 0, z: 0 },
      wasmRtcOffset: { x: 10, y: 20, z: 30 },
      buildingRotation: 0.5,
    });

    const completeEvent = events.find((event) => event.type === 'complete');
    expect((completeEvent?.coordinateInfo as { buildingRotation?: number })?.buildingRotation).toBe(0.5);
  });

  // Federation alignment (issue: shared RTC origin not threaded through the
  // single-threaded WASM streaming fallback). `processAdaptive` reaches
  // `processStreaming` — and, via it, the byte-based prepass/batch path
  // exercised here — whenever `useParallel` is false: no `SharedArrayBuffer`/
  // `Worker`, or `navigator.hardwareConcurrency <= 1` (e.g. Safari without
  // cross-origin isolation headers, or a single-core sandbox). A federated
  // model that lands here must render in the SAME coordinate space as the
  // rest of the federation, so a caller-supplied `sharedRtcOffset` MUST
  // override the pre-pass's own per-model RTC detection — exactly like
  // `processParallel`'s `sendStreamStartIfReady` already does (see
  // `geometry-parallel.ts`'s `useSharedRtc`).
  it('overrides the pre-pass RTC offset with a caller-supplied sharedRtcOffset', async () => {
    wasmMocks.buildPrePassOnce.mockReturnValue({
      jobs: new Uint32Array([11, 0, 42]),
      totalJobs: 1,
      unitScale: 1,
      // This model's OWN detected offset — must NOT reach processGeometryBatch
      // or the emitted `rtcOffset` event once a shared offset is supplied.
      rtcOffset: new Float64Array([10, 20, 30]),
      needsShift: true,
      buildingRotation: 0.5,
      voidKeys: new Uint32Array(),
      voidCounts: new Uint32Array(),
      voidValues: new Uint32Array(),
      styleIds: new Uint32Array([7]),
      styleColors: new Uint8Array([255, 0, 0, 255]),
    });

    wasmMocks.processGeometryBatch.mockReturnValue({
      length: 0,
      get() { return undefined; },
      free: vi.fn(),
    });

    const geometry = new GeometryProcessor();
    const buffer = new Uint8Array([65, 66, 67]);
    const sharedRtcOffset = { x: 1000, y: 2000, z: 300 };
    const events: Array<{ type: string; [key: string]: unknown }> = [];

    for await (const event of geometry.processStreaming(buffer, undefined, 25, sharedRtcOffset)) {
      events.push(event as { type: string; [key: string]: unknown });
    }

    // The batch call must carry the SHARED offset, not the pre-pass's own.
    expect(wasmMocks.processGeometryBatch).toHaveBeenCalledWith(
      buffer,
      expect.anything(),
      1,
      sharedRtcOffset.x,
      sharedRtcOffset.y,
      sharedRtcOffset.z,
      true,
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );

    const rtcEvent = events.find((event) => event.type === 'rtcOffset');
    expect(rtcEvent?.rtcOffset).toEqual(sharedRtcOffset);
  });

  // #7678: the pre-pass wire sends `unitRefused: true` (unitScale NaN) for an
  // unusable length unit. The stream must say so, not complete empty and silent.
  it('keeps the zero-job refusal on the stream but not the small adaptive path (#7678, #16104)', async () => {
    wasmMocks.buildPrePassOnce.mockReturnValue({
      jobs: new Uint32Array(), totalJobs: 0, unitScale: NaN, unitRefused: true,
      rtcOffset: new Float64Array(3), needsShift: false,
    });
    const processor = new GeometryProcessor();
    const input = new TextEncoder().encode('ISO-10303-21;HEADER;ENDSEC;DATA;#1=IFCPROJECT();ENDSEC;END-ISO-10303-21;');
    try {
      const streamed = [];
      for await (const event of processor.processStreaming(input)) streamed.push(event.type);
      expect(streamed).toEqual(['start', 'model-open', 'rtcOffset', 'unitRefused', 'complete']);

      const adaptive = [];
      for await (const event of processor.processAdaptive(input)) adaptive.push(event.type);
      expect(adaptive).toEqual(['start', 'model-open', 'batch', 'complete']);
    } finally {
      processor.dispose();
    }
  });

  it('announces a refused length unit instead of completing empty and silent', async () => {
    wasmMocks.buildPrePassOnce.mockReturnValue({
      jobs: Uint32Array.of(1, 0, 1),
      totalJobs: 1,
      unitScale: Number.NaN,
      unitRefused: true,
      rtcOffset: new Float64Array(3),
      needsShift: false,
      voidKeys: new Uint32Array(),
      voidCounts: new Uint32Array(),
      voidValues: new Uint32Array(),
      styleIds: new Uint32Array(),
      styleColors: new Uint8Array(),
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const events: Array<{ type: string }> = [];
    for await (const event of new GeometryProcessor().processStreaming(new Uint8Array([65]))) {
      events.push(event as { type: string });
    }
    expect(events.map((event) => event.type)).toEqual([
      'start', 'model-open', 'rtcOffset', 'unitRefused', 'complete',
    ]);
    expect(warn.mock.calls.map(String)).toEqual([expect.stringMatching(/length unit.*no geometry/i)]);
    warn.mockRestore();
  });

  it('reports a total refusal identically above and below the adaptive threshold (#16104)', async () => {
    wasmMocks.buildPrePassOnce.mockReturnValue({
      jobs: Uint32Array.of(1, 0, 1), totalJobs: 1, unitScale: NaN, unitRefused: true, buildingRotation: 0.75,
      rtcOffset: new Float64Array(3), needsShift: false,
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const processor = new GeometryProcessor();
    const input = new TextEncoder().encode('ISO-10303-21;HEADER;ENDSEC;DATA;#1=IFCPROJECT();ENDSEC;END-ISO-10303-21;');
    try {
      const frames = [];
      for (const sizeThreshold of [1024, 0]) {
        const events = [];
        for await (const event of processor.processAdaptive(input, { sizeThreshold })) {
          events.push(event.type);
          if (event.type === 'unitRefused') expect(event.partial).toBeUndefined();
          if (event.type === 'complete') frames.push(event.coordinateInfo);
        }
        expect(events).toEqual(['start', 'model-open', 'rtcOffset', 'unitRefused', 'complete']);
      }
      expect(frames[0]).toMatchObject({ buildingRotation: 0.75 });
      expect(frames[1]).toEqual(frames[0]);
      expect((await processor.process(input)).meshes).toEqual([]);
      expect(warn).toHaveBeenCalledTimes(3);
    } finally {
      processor.dispose();
      warn.mockRestore();
    }
  });

  it('preserves buildingRotation across adaptive thresholds when a partial refusal leaves zero meshes (#16104)', async () => {
    wasmMocks.buildPrePassOnce.mockReturnValue({
      jobs: Uint32Array.of(20, 0, 1), totalJobs: 1, unitScale: 1, unitRefused: false, buildingRotation: 0.75,
      projectUnits: {
        jobIds: Uint32Array.of(20),
        jobClasses: Uint32Array.of(1),
        lengthScales: Float64Array.of(1.0, Number.NaN),
        planeAngles: Float64Array.of(1.0, 1.0),
      },
      rtcOffset: new Float64Array(3), needsShift: false,
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const processor = new GeometryProcessor();
    const input = new TextEncoder().encode('ISO-10303-21;HEADER;ENDSEC;DATA;#1=IFCPROJECT();ENDSEC;END-ISO-10303-21;');
    try {
      const frames = [];
      for (const sizeThreshold of [1024, 0]) {
        const events = [];
        for await (const event of processor.processAdaptive(input, { sizeThreshold })) {
          events.push(event.type);
          if (event.type === 'unitRefused') expect(event.partial).toBe(true);
          if (event.type === 'complete') frames.push(event.coordinateInfo);
        }
        expect(events).toEqual(['start', 'model-open', 'rtcOffset', 'unitRefused', 'complete']);
      }
      expect(wasmMocks.processGeometryBatch).not.toHaveBeenCalled();
      expect(frames[0]).toMatchObject({ buildingRotation: 0.75 });
      expect(frames[1]).toEqual(frames[0]);
    } finally {
      processor.dispose();
      warn.mockRestore();
    }
  });

  it('warns once per large main-thread load and stays quiet for Node and small files (#16104)', async () => {
    const input = new Uint8Array(2 * 1024 ** 2);
    input.set(new TextEncoder().encode('ISO-10303-21;HEADER;ENDSEC;DATA;ENDSEC;END-ISO-10303-21;'));
    wasmMocks.buildPrePassOnce.mockReturnValue({
      jobs: new Uint32Array(), totalJobs: 0, unitScale: 1, rtcOffset: new Float64Array(3), needsShift: false,
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const processor = new GeometryProcessor();
    const drain = async (events: AsyncIterable<unknown>) => {
      for await (const _ of events) { /* include completion */ }
    };
    try {
      vi.stubGlobal('Worker', undefined);
      await drain(processor.processAdaptive(input));
      vi.stubGlobal('document', {});
      await drain(processor.processAdaptive(input.subarray(0, 100)));
      const messages = () => warn.mock.calls.map(String).filter(line => line.includes('ifclite.dev'));
      expect(messages()).toEqual([]);
      await drain(processor.processAdaptive(input));
      await drain(processor.processStreaming(input));
      await processor.process(input);
      expect(messages()).toEqual(Array(3).fill(
        expect.stringMatching(/main thread.*workers.*https:\/\/ifclite\.dev\/docs\/guide\/geometry/i)));
    } finally {
      processor.dispose();
      warn.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('rejects overlapping WASM streaming runs before re-entering the processor', async () => {
    const firstGeometry = new GeometryProcessor();
    const secondGeometry = new GeometryProcessor();
    const buffer = new Uint8Array([65, 66, 67]);

    const firstStream = firstGeometry.processStreaming(buffer);
    await expect(firstStream.next()).resolves.toMatchObject({
      value: { type: 'start' },
      done: false,
    });

    const overlappingStream = secondGeometry.processStreaming(buffer);
    await expect(overlappingStream.next()).rejects.toThrow(
      'GeometryProcessor processStreaming cannot start while processStreaming is still running.',
    );
    expect(wasmMocks.buildPrePassOnce).not.toHaveBeenCalled();

    await firstStream.return?.(undefined);

    const retryStream = secondGeometry.processStreaming(buffer);
    await expect(retryStream.next()).resolves.toMatchObject({
      value: { type: 'start' },
      done: false,
    });
    await retryStream.return?.(undefined);
  });

  it('merges collection.diagnostics across multi-batch processStreaming including a 0-mesh batch (#16102)', async () => {
    wasmMocks.buildPrePassOnce.mockReturnValue({
      jobs: new Uint32Array([100, 0, 42, 200, 42, 84]),
      totalJobs: 2,
      unitScale: 1,
      rtcOffset: new Float64Array(3),
      needsShift: false,
      voidKeys: new Uint32Array(),
      voidCounts: new Uint32Array(),
      voidValues: new Uint32Array(),
      styleIds: new Uint32Array(),
      styleColors: new Uint8Array(),
    });

    const diag1 = makeDiagnostics({
      totalCsgFailures: 1,
      productsWithFailures: 1,
      failuresByReason: [{ reason: 'void-miss', count: 1 }],
      totalUnsupportedItems: 1,
      unsupportedItemsByType: [{ reason: 'IfcRightCircularCylinder', count: 1 }],
    });
    const diag2 = makeDiagnostics({
      totalCsgFailures: 2,
      productsWithFailures: 1,
      failuresByReason: [{ reason: 'void-miss', count: 2 }],
      totalUnsupportedItems: 2,
      unsupportedItemsByType: [
        { reason: 'IfcRightCircularCylinder', count: 1 },
        { reason: 'IfcSphere', count: 1 },
      ],
    });

    wasmMocks.processGeometryBatch
      .mockReturnValueOnce({
        length: 1,
        get: (i: number) => (i === 0 ? makeWallMesh(100) : undefined),
        diagnostics: diag1,
        free: vi.fn(),
      })
      .mockReturnValueOnce({
        length: 0,
        get: () => undefined,
        diagnostics: diag2,
        free: vi.fn(),
      });

    const processor = new GeometryProcessor();
    try {
      const events: StreamingGeometryEvent[] = [];
      for await (const event of processor.processStreaming(new Uint8Array([65, 66]), undefined, 1)) {
        events.push(event);
      }

      expect(wasmMocks.processGeometryBatch).toHaveBeenCalledTimes(2);
      expect(events.filter((e) => e.type === 'batch')).toHaveLength(1);
      const complete = events.find(
        (e): e is Extract<StreamingGeometryEvent, { type: 'complete' }> => e.type === 'complete',
      );
      expect(complete?.diagnostics).toMatchObject({
        totalCsgFailures: 3,
        productsWithFailures: 2,
        failuresByReason: [{ reason: 'void-miss', count: 3 }],
        totalUnsupportedItems: 3,
        unsupportedItemsByType: [
          { reason: 'IfcRightCircularCylinder', count: 2 },
          { reason: 'IfcSphere', count: 1 },
        ],
      });
    } finally {
      processor.dispose();
    }
  });

  it('merges collection.diagnostics across project-unit batches in small-file processAdaptive (#16102)', async () => {
    wasmMocks.buildPrePassOnce.mockReturnValue({
      jobs: new Uint32Array([10, 0, 40, 20, 40, 80]),
      totalJobs: 2,
      unitScale: 1,
      unitRefused: false,
      projectUnits: {
        jobIds: Uint32Array.of(10, 20),
        jobClasses: Uint32Array.of(0, 1),
        lengthScales: Float64Array.of(1.0, 0.001),
        planeAngles: Float64Array.of(1.0, 1.0),
      },
      rtcOffset: new Float64Array(3),
      needsShift: false,
      voidKeys: new Uint32Array(),
      voidCounts: new Uint32Array(),
      voidValues: new Uint32Array(),
      styleIds: new Uint32Array(),
      styleColors: new Uint8Array(),
    });

    const diagA = makeDiagnostics({
      totalUnsupportedItems: 1,
      unsupportedItemsByType: [{ reason: 'IfcRightCircularCylinder', count: 1 }],
    });
    const diagB = makeDiagnostics({
      totalUnsupportedItems: 2,
      unsupportedItemsByType: [{ reason: 'IfcBlock', count: 2 }],
    });

    wasmMocks.processGeometryBatch
      .mockReturnValueOnce({
        length: 1,
        get: (i: number) => (i === 0 ? makeWallMesh(10) : undefined),
        diagnostics: diagA,
        free: vi.fn(),
      })
      .mockReturnValueOnce({
        length: 1,
        get: (i: number) => (i === 0 ? makeWallMesh(20) : undefined),
        diagnostics: diagB,
        free: vi.fn(),
      });

    const processor = new GeometryProcessor();
    try {
      const events: StreamingGeometryEvent[] = [];
      for await (const event of processor.processAdaptive(new Uint8Array([65, 66]), { sizeThreshold: 1024 })) {
        events.push(event);
      }

      expect(wasmMocks.processGeometryBatch).toHaveBeenCalledTimes(2);
      const complete = events.find(
        (e): e is Extract<StreamingGeometryEvent, { type: 'complete' }> => e.type === 'complete',
      );
      expect(complete?.totalMeshes).toBe(2);
      expect(complete?.diagnostics).toMatchObject({
        totalUnsupportedItems: 3,
        unsupportedItemsByType: [
          { reason: 'IfcBlock', count: 2 },
          { reason: 'IfcRightCircularCylinder', count: 1 },
        ],
      });
    } finally {
      processor.dispose();
    }
  });

  it('forwards diagnostics on small-file processAdaptive zero-mesh complete after partial refusal (#16102)', async () => {
    wasmMocks.buildPrePassOnce.mockReturnValue({
      jobs: new Uint32Array([10, 0, 40, 20, 40, 80]),
      totalJobs: 2,
      unitScale: 1,
      unitRefused: false,
      projectUnits: {
        jobIds: Uint32Array.of(10, 20),
        jobClasses: Uint32Array.of(0, 1),
        lengthScales: Float64Array.of(1.0, Number.NaN),
        planeAngles: Float64Array.of(1.0, 1.0),
      },
      rtcOffset: new Float64Array(3),
      needsShift: false,
      voidKeys: new Uint32Array(),
      voidCounts: new Uint32Array(),
      voidValues: new Uint32Array(),
      styleIds: new Uint32Array(),
      styleColors: new Uint8Array(),
    });

    const diag = makeDiagnostics({
      totalUnsupportedItems: 1,
      unsupportedItemsByType: [{ reason: 'IfcRightCircularCylinder', count: 1 }],
    });
    wasmMocks.processGeometryBatch.mockReturnValueOnce({
      length: 0,
      get: () => undefined,
      diagnostics: diag,
      free: vi.fn(),
    });

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const processor = new GeometryProcessor();
    try {
      const events: StreamingGeometryEvent[] = [];
      for await (const event of processor.processAdaptive(new Uint8Array([65, 66]), { sizeThreshold: 1024 })) {
        events.push(event);
      }

      expect(events.map((e) => e.type)).toEqual([
        'start', 'model-open', 'rtcOffset', 'unitRefused', 'complete',
      ]);
      const complete = events.find(
        (e): e is Extract<StreamingGeometryEvent, { type: 'complete' }> => e.type === 'complete',
      );
      expect(complete?.totalMeshes).toBe(0);
      expect(complete?.diagnostics).toMatchObject({
        totalUnsupportedItems: 1,
        unsupportedItemsByType: [{ reason: 'IfcRightCircularCylinder', count: 1 }],
      });
    } finally {
      processor.dispose();
      warn.mockRestore();
    }
  });

  it('frees the collection handle when reading collection.diagnostics throws (#16102)', async () => {
    const prePass = {
      jobs: new Uint32Array([11, 0, 42]),
      totalJobs: 1,
      unitScale: 1,
      rtcOffset: new Float64Array(3),
      needsShift: false,
      voidKeys: new Uint32Array(),
      voidCounts: new Uint32Array(),
      voidValues: new Uint32Array(),
      styleIds: new Uint32Array(),
      styleColors: new Uint8Array(),
    };

    const streamingFree = vi.fn();
    wasmMocks.buildPrePassOnce.mockReturnValue(prePass);
    wasmMocks.processGeometryBatch.mockReturnValueOnce({
      length: 1,
      get: (i: number) => (i === 0 ? makeWallMesh(11) : undefined),
      get diagnostics(): GeometryDiagnostics {
        throw new Error('diagnostics read boom');
      },
      free: streamingFree,
    });

    const processor = new GeometryProcessor();
    try {
      await expect(async () => {
        for await (const _event of processor.processStreaming(new Uint8Array([65]))) {
          // drain
        }
      }).rejects.toThrow('diagnostics read boom');
      expect(streamingFree).toHaveBeenCalledTimes(1);

      const adaptiveFree = vi.fn();
      wasmMocks.processGeometryBatch.mockReturnValueOnce({
        length: 1,
        get: (i: number) => (i === 0 ? makeWallMesh(11) : undefined),
        get diagnostics(): GeometryDiagnostics {
          throw new Error('adaptive diagnostics boom');
        },
        free: adaptiveFree,
      });

      await expect(async () => {
        for await (const _event of processor.processAdaptive(new Uint8Array([65]), { sizeThreshold: 1024 })) {
          // drain
        }
      }).rejects.toThrow('adaptive diagnostics boom');
      expect(adaptiveFree).toHaveBeenCalledTimes(1);
    } finally {
      processor.dispose();
    }
  });

  it('leaves complete.diagnostics undefined on clean batches where collection.diagnostics is undefined (#16102)', async () => {
    wasmMocks.buildPrePassOnce.mockReturnValue({
      jobs: new Uint32Array([11, 0, 42]),
      totalJobs: 1,
      unitScale: 1,
      rtcOffset: new Float64Array(3),
      needsShift: false,
      voidKeys: new Uint32Array(),
      voidCounts: new Uint32Array(),
      voidValues: new Uint32Array(),
      styleIds: new Uint32Array(),
      styleColors: new Uint8Array(),
    });
    wasmMocks.processGeometryBatch.mockImplementation(() => ({
      length: 1,
      get: (i: number) => (i === 0 ? makeWallMesh(11) : undefined),
      diagnostics: undefined,
      free: vi.fn(),
    }));

    const processor = new GeometryProcessor();
    try {
      for (const stream of [
        processor.processStreaming(new Uint8Array([65])),
        processor.processAdaptive(new Uint8Array([65]), { sizeThreshold: 1024 }),
      ]) {
        const events: StreamingGeometryEvent[] = [];
        for await (const event of stream) events.push(event);
        const complete = events.find(
          (e): e is Extract<StreamingGeometryEvent, { type: 'complete' }> => e.type === 'complete',
        );
        expect(complete).toBeDefined();
        expect(complete?.diagnostics).toBeUndefined();
        expect('diagnostics' in (complete ?? {})).toBe(false);
      }
    } finally {
      processor.dispose();
    }
  });
});
