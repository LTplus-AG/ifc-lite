/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MeshData } from './types.js';

const wasmMocks = vi.hoisted(() => {
  const simplifyMeshes = vi.fn();
  const exportKmzFromMeshes = vi.fn();
  const free = vi.fn();

  class MockIfcAPI {
    simplifyMeshes = simplifyMeshes;
    exportKmzFromMeshes = exportKmzFromMeshes;
    free = free;
  }

  return {
    init: vi.fn(async () => undefined),
    simplifyMeshes,
    exportKmzFromMeshes,
    free,
    MockIfcAPI,
  };
});

vi.mock('./node-wasm-bytes.js', () => ({
  readNodeWasmBytes: async () => undefined,
}));

vi.mock('@ifc-lite/wasm', () => ({
  ENGINE_BINARY_URL: null,
  default: wasmMocks.init,
  IfcAPI: wasmMocks.MockIfcAPI,
}));

import { GeometryProcessor } from './index.js';

function makeMesh(expressId: number, overrides: Partial<MeshData> = {}): MeshData {
  return {
    expressId,
    ifcType: 'IfcWall',
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    color: [0.25, 0.5, 0.75, 1],
    ...overrides,
  };
}

describe('GeometryProcessor simplifyMeshes & exportKmzFromMeshes', () => {
  beforeEach(() => {
    wasmMocks.init.mockClear();
    wasmMocks.simplifyMeshes.mockReset();
    wasmMocks.exportKmzFromMeshes.mockReset();
    wasmMocks.free.mockReset();
  });

  it('clamps levels, picks dominant submesh metadata, reports missing ids, and frees WASM output', async () => {
    const outFree = vi.fn();
    wasmMocks.simplifyMeshes.mockReturnValue({
      elementIds: new Uint32Array([10]),
      levels: new Uint8Array([5]),
      vertexCounts: new Uint32Array([3]),
      indexCounts: new Uint32Array([3]),
      renderPositions: new Float32Array([1, 2, 3, 4, 5, 6, 7, 8, 9]),
      renderNormals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]),
      renderIndices: new Uint32Array([0, 1, 2]),
      renderOrigins: new Float64Array([100, 200, 300]),
      localPositions: new Float64Array([1, 2, 3, 4, 5, 6, 7, 8, 9]),
      localIndices: new Uint32Array([0, 1, 2]),
      trisBefore: new Uint32Array([3]),
      trisAfter: new Uint32Array([1]),
      cavitiesDropped: new Uint32Array([1]),
      skippedIds: new Uint32Array([]),
      skippedReasons: [],
      free: outFree,
    });

    const processor = new GeometryProcessor();
    expect(processor.simplifyMeshes([], new Map([[10, 2]]))).toBeNull();
    await processor.init();

    const trimSubmesh = makeMesh(10, {
      ifcType: 'IfcTrim',
      color: [1, 0, 0, 1],
      indices: new Uint32Array([0, 1, 2]),
    });
    const dominantSubmesh = makeMesh(10, {
      ifcType: 'IfcWall',
      color: [0, 0.5, 1, 1],
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      material: { metallic: 0.25, roughness: 0.5 },
    });
    const nonFiniteMesh = makeMesh(20, { origin: [5, 6, 7] });
    const typeLibraryMesh = makeMesh(30, { geometryClass: 1 });

    const res = processor.simplifyMeshes(
      [trimSubmesh, dominantSubmesh, nonFiniteMesh, typeLibraryMesh],
      new Map([
        [10, 99],
        [20, Number.NaN],
        [30, 3],
      ]),
      { originShift: { x: 1, y: 2, z: 3 }, unitScale: 0.001 },
    );

    expect(outFree).toHaveBeenCalledTimes(1);
    expect(wasmMocks.simplifyMeshes).toHaveBeenCalledTimes(1);
    const [expressIds, recordLevels] = wasmMocks.simplifyMeshes.mock.calls[0] as [Uint32Array, Uint8Array];
    expect(Array.from(expressIds)).toEqual([10, 10, 20]);
    expect(Array.from(recordLevels)).toEqual([5, 5, 1]);

    expect(res?.skipped).toEqual([{ expressId: 30, reason: 'no-records' }]);
    expect(res?.elements).toHaveLength(1);
    expect(res?.elements[0].render.ifcType).toBe('IfcWall');
    expect(res?.elements[0].render.color).toEqual([0, 0.5, 1, 1]);
    expect(res?.elements[0].render.material).toEqual({ metallic: 0.25, roughness: 0.5 });
    expect(res?.elements[0].render.origin).toEqual([100, 200, 300]);
  });

  it('still frees the WASM output handle when reading simplified fields throws', async () => {
    const outFree = vi.fn();
    wasmMocks.simplifyMeshes.mockReturnValue({
      get elementIds(): Uint32Array {
        throw new Error('simulated WASM getter failure');
      },
      free: outFree,
    });

    const processor = new GeometryProcessor();
    await processor.init();

    expect(() => processor.simplifyMeshes([makeMesh(1)], new Map([[1, 2]]))).toThrow(
      'simulated WASM getter failure',
    );
    expect(outFree).toHaveBeenCalledTimes(1);
  });

  it('packs mesh buffers and forwards geo-placement arguments in exportKmzFromMeshes', async () => {
    const fakeKmz = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);
    wasmMocks.exportKmzFromMeshes.mockReturnValue(fakeKmz);

    const processor = new GeometryProcessor();
    expect(processor.exportKmzFromMeshes([], 47.37, 8.54, 408, undefined, undefined)).toBeNull();
    await processor.init();

    const meshA = makeMesh(1, {
      positions: new Float32Array([1, 2, 3, 4, 5, 6, 7, 8, 9]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2]),
      color: [0.25, 0.5, 0.75, 1],
      origin: [10, 20, 30],
    });
    const meshB = makeMesh(2, {
      positions: new Float32Array([10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21]),
      normals: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, -1, -1, 0, 0]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      color: [1, 0, 0, 0.5],
    });

    const result = processor.exportKmzFromMeshes(
      [meshA, meshB],
      47.37,
      8.54,
      408,
      1,
      0,
      'Building A',
      'absolute',
    );

    expect(result).toBe(fakeKmz);
    expect(wasmMocks.exportKmzFromMeshes).toHaveBeenCalledTimes(1);
    const call = wasmMocks.exportKmzFromMeshes.mock.calls[0];
    expect(Array.from(call[0] as Float32Array)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9,
      10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21,
    ]);
    expect(Array.from(call[1] as Float32Array)).toEqual([
      0, 0, 1, 0, 0, 1, 0, 0, 1,
      1, 0, 0, 0, 1, 0, 0, 0, -1, -1, 0, 0,
    ]);
    expect(Array.from(call[2] as Uint32Array)).toEqual([0, 1, 2, 0, 1, 2, 0, 2, 3]);
    expect(Array.from(call[3] as Uint32Array)).toEqual([3, 4]);
    expect(Array.from(call[4] as Uint32Array)).toEqual([3, 6]);
    expect(Array.from(call[5] as Float32Array)).toEqual([0.25, 0.5, 0.75, 1, 1, 0, 0, 0.5]);
    expect(Array.from(call[6] as Float64Array)).toEqual([10, 20, 30, 0, 0, 0]);
    expect(call.slice(7)).toEqual([47.37, 8.54, 408, 1, 0, 'Building A', 'absolute']);
  });
});
