/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Parity and deterministic work/allocation regression tests for large-model
 * TypeScript streaming, compact bounds/decode, and instanced shard codecs.
 *
 * Imports strictly from public `origin/main` package entry points so the
 * revert oracle can verify both behavioral parity and work reductions.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BufferBuilder,
  CoordinateHandler,
  decodeInstancedShard,
  encodeInstancedShard,
  type InstancedShardInstanceInput,
  type InstancedShardTemplateInput,
  type MeshData,
} from './index.js';
import {
  COMPACT_RECORD_BYTES,
  compactHydrationStats,
  compactMeshBounds,
  loadCompactGeometry,
  meshTriangleCount,
  meshVertexCount,
  type CompactPayload,
} from './compact.js';
import {
  absorbCompactExactBounds,
  adoptCompactMeshes,
  boundsView,
  decodeCompactMesh,
  decodeCompactPositionsIndices,
  decodeCompactPositionsIndicesInto,
  processBatchBounds,
  type CompactDecodeArena,
} from './compact-shell.js';

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
const TABLE_STRIDE = 7;
const FLAT_NORMAL_BIT = 1;
const IFNS_MAGIC = 0x4946_4e53;

function octEncode(n: readonly [number, number, number]): number {
  const l1 = Math.abs(n[0]) + Math.abs(n[1]) + Math.abs(n[2]) || 1;
  let ox = n[0] / l1;
  let oy = n[1] / l1;
  if (n[2] < 0) {
    const tx = (1 - Math.abs(oy)) * (ox >= 0 ? 1 : -1);
    const ty = (1 - Math.abs(ox)) * (oy >= 0 ? 1 : -1);
    ox = tx;
    oy = ty;
  }
  const q = (v: number) => Math.max(0, Math.min(255, Math.round((v * 0.5 + 0.5) * 255)));
  return (q(ox) << 8) | q(oy);
}

interface GridSpec {
  expressId: number;
  offset: readonly [number, number, number];
  gridN: number;
  flat?: boolean;
}

function buildCompactGridPayload(specs: readonly GridSpec[], normalModes: boolean): CompactPayload {
  const level = 10;
  const scale = 2 ** level;
  let vertexTotal = 0;
  let indexTotal = 0;
  for (const s of specs) {
    vertexTotal += (s.gridN + 1) * (s.gridN + 1);
    indexTotal += s.gridN * s.gridN * 6;
  }
  const payload: CompactPayload = {
    records: new Uint8Array(vertexTotal * COMPACT_RECORD_BYTES),
    indices: new Uint16Array(indexTotal),
    table: new Uint32Array(specs.length * TABLE_STRIDE),
    windows: new Float64Array(specs.length * 3),
    bounds: new Float64Array(specs.length * 6),
    cells: new Int32Array(specs.length * 3),
    ...(normalModes ? { normalModes: true as const } : {}),
  };
  const view = new DataView(payload.records.buffer);
  let vCursor = 0;
  let iCursor = 0;
  for (let row = 0; row < specs.length; row++) {
    const { expressId, offset, gridN, flat = false } = specs[row];
    const side = gridN + 1;
    const vCount = side * side;
    const iCount = gridN * gridN * 6;
    const wx = Math.floor(offset[0] * scale) - scale;
    const wy = Math.floor(offset[1] * scale) - scale;
    const wz = Math.floor(offset[2] * scale) - scale;
    payload.table.set([row, vCursor, vCount, iCursor, iCount, level, vCount], row * TABLE_STRIDE);
    payload.windows.set([wx, wy, wz], row * 3);
    payload.bounds.set(
      [offset[0], offset[1], offset[2], offset[0] + gridN, offset[1] + gridN, offset[2] + 1],
      row * 6,
    );
    payload.cells.set([Math.floor(wx / 32768), Math.floor(wy / 32768), Math.floor(wz / 32768)], row * 3);

    for (let gy = 0; gy < side; gy++) {
      for (let gx = 0; gx < side; gx++) {
        const idx = gy * side + gx;
        const at = (vCursor + idx) * COMPACT_RECORD_BYTES;
        const px = offset[0] + gx;
        const py = offset[1] + gy;
        const pz = offset[2] + ((gx + gy) & 1);
        view.setUint16(at, Math.round(px * scale) - wx, true);
        view.setUint16(at + 2, Math.round(py * scale) - wy, true);
        view.setUint16(at + 4, Math.round(pz * scale) - wz, true);
        const oct = octEncode([gx * 0.05, gy * 0.05, 1]);
        view.setUint16(at + 6, flat ? oct | FLAT_NORMAL_BIT : oct & ~FLAT_NORMAL_BIT, true);
        view.setUint32(at + 8, expressId & 0x00ff_ffff, true);
      }
    }
    let k = iCursor;
    for (let gy = 0; gy < gridN; gy++) {
      for (let gx = 0; gx < gridN; gx++) {
        const a = gy * side + gx;
        const b = a + 1;
        const c = a + side;
        const d = c + 1;
        payload.indices[k++] = a;
        payload.indices[k++] = b;
        payload.indices[k++] = c;
        payload.indices[k++] = b;
        payload.indices[k++] = d;
        payload.indices[k++] = c;
      }
    }
    vCursor += vCount;
    iCursor += iCount;
  }
  return payload;
}

function makeWireCompactMeshes(specs: readonly GridSpec[], normalModes = true): { meshes: MeshData[]; payload: CompactPayload } {
  const payload = buildCompactGridPayload(specs, normalModes);
  const meshes: MeshData[] = specs.map((spec, row): MeshData => ({
    expressId: spec.expressId,
    positions: new Float32Array(0),
    normals: new Float32Array(0),
    indices: new Uint32Array(0),
    color: [0.6, 0.7, 0.8, 1],
    compact: { batch: 0, row } as unknown as MeshData['compact'],
  }));
  adoptCompactMeshes(meshes, [payload]);
  return { meshes, payload };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('instanced shard codec fast path parity and zero-DataView reads/writes', () => {
  const templates: InstancedShardTemplateInput[] = [
    {
      positions: new Float32Array([0, 0, 0, 2, 0, 0, 0, 3, 1]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2]),
      origin: [125.5, -48.25, 1_000_000.125],
      key: [0x1234_5678, 0x9abc_def0],
    },
    {
      positions: new Float32Array([1, 1, 0, 4, 1, 0, 1, 5, 2]),
      normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2]),
      origin: [-10.75, 22.5, 3.5],
      key: [0, 0],
    },
  ];

  const baseInstances = (count: number): InstancedShardInstanceInput[] =>
    Array.from({ length: count }, (_, i): InstancedShardInstanceInput => ({
      templateIndex: i % 2,
      entityId: 1000 + i,
      color: [(i % 10) * 0.1, 0.25, 0.75, 1],
      transform: new Float32Array([
        1, 0, 0, i * 2.5,
        0, 1, 0, -i * 1.25,
        0, 0, 1, (i % 7) * 3,
        0, 0, 0, 1,
      ]),
    }));

  it.each([
    {
      label: 'v1 base records',
      version: 1,
      stride: 88,
      strideWord: 0,
      carriesItemIds: false,
      carriesFinishes: false,
      makeInstances: () => baseInstances(32),
    },
    {
      label: 'v2 itemId records',
      version: 2,
      stride: 92,
      strideWord: 92,
      carriesItemIds: true,
      carriesFinishes: false,
      makeInstances: () =>
        baseInstances(32).map((inst, i) => ({ ...inst, itemId: i % 3 === 0 ? 0 : 500 + i })),
    },
    {
      label: 'v3 finish records',
      version: 3,
      stride: 100,
      strideWord: 100,
      carriesItemIds: true,
      carriesFinishes: true,
      makeInstances: () =>
        baseInstances(32).map((inst, i) => ({
          ...inst,
          itemId: i % 3 === 0 ? 0 : 500 + i,
          metallic: i % 5 === 0 ? 0.5 : undefined,
          roughness: i % 6 === 0 ? 0 : undefined,
        })),
    },
    {
      label: 'v4 appearanceStyleId records',
      version: 4,
      stride: 104,
      strideWord: 104,
      carriesItemIds: true,
      carriesFinishes: true,
      makeInstances: () =>
        baseInstances(64).map((inst, i) => ({
          ...inst,
          itemId: i % 3 === 0 ? 0 : 500 + i,
          metallic: i % 5 === 0 ? 0.5 : undefined,
          roughness: i % 6 === 0 ? 0 : undefined,
          appearanceStyleId: i % 4 === 0 ? 700 + i : undefined,
        })),
    },
  ])('round-trips $label with exact wire bytes, omitted unstyled keys, and zero DataView calls', (spec) => {
    const instances = spec.makeInstances();
    const getF32Spy = vi.spyOn(DataView.prototype, 'getFloat32');
    const setF32Spy = vi.spyOn(DataView.prototype, 'setFloat32');

    const shardBytes = encodeInstancedShard(templates, instances, { ownOrder: true });
    const decoded = decodeInstancedShard(shardBytes);

    if (IS_LITTLE_ENDIAN) {
      expect(setF32Spy).toHaveBeenCalledTimes(0);
      expect(getF32Spy).toHaveBeenCalledTimes(0);
    }

    // Verify exact raw wire header words and total length (header 32 + templates 2*48 + instances*stride + pools 42*4 + IFNL 24 + IFNO 8).
    const header = new Uint32Array(shardBytes, 0, 8);
    expect(Array.from(header)).toEqual([
      IFNS_MAGIC, spec.version, 2, instances.length, 18, 18, 6, spec.strideWord,
    ]);
    const expectedTotalBytes = 32 + 2 * 48 + instances.length * spec.stride + (18 + 18 + 6) * 4 + (8 + 2 * 8) + 8;
    expect(shardBytes.byteLength).toBe(expectedTotalBytes);

    // Spot-check raw wire instance bytes independently using DataView after restoring spies.
    vi.restoreAllMocks();
    const rawView = new DataView(shardBytes);
    const rec0 = 32 + 2 * 48;
    expect(rawView.getUint32(rec0, true)).toBe(instances[0].templateIndex);
    expect(rawView.getUint32(rec0 + 4, true)).toBe(instances[0].entityId);
    expect(rawView.getFloat32(rec0 + 24 + 3 * 4, true)).toBe(instances[0].transform[3]);
    if (spec.version >= 4) {
      expect(rawView.getUint32(rec0 + 100, true)).toBe(instances[0].appearanceStyleId ?? 0);
    }

    expect(decoded.ownOrder).toBe(true);
    expect(decoded.carriesItemIds).toBe(spec.carriesItemIds);
    expect(decoded.carriesFinishes).toBe(spec.carriesFinishes);
    expect(decoded.templateKeys).toEqual([`${0x1234_5678}:${0x9abc_def0}`, '']);
    expect(decoded.templates[0].origin).toEqual([125.5, -48.25, 1_000_000.125]);
    expect(decoded.templates[1].origin).toEqual([-10.75, 22.5, 3.5]);
    expect(decoded.instances).toHaveLength(instances.length);

    for (let i = 0; i < decoded.instances.length; i++) {
      const got = decoded.instances[i];
      const exp = instances[i];
      const expectStyled = exp.appearanceStyleId !== undefined && exp.appearanceStyleId !== 0;
      expect('appearanceStyleId' in got).toBe(expectStyled);
      expect(got.templateIndex).toBe(exp.templateIndex);
      expect(got.entityId).toBe(exp.entityId);
      expect(got.color[0]).toBeCloseTo(exp.color[0], 6);
      expect(got.color[1]).toBeCloseTo(exp.color[1], 6);
      expect(got.color[2]).toBeCloseTo(exp.color[2], 6);
      expect(got.color[3]).toBeCloseTo(exp.color[3], 6);
      expect(Array.from(got.transform)).toEqual(Array.from(exp.transform));
      expect(got.itemId).toBe(exp.itemId === 0 ? undefined : exp.itemId);
      expect(got.appearanceStyleId).toBe(expectStyled ? exp.appearanceStyleId : undefined);
      expect(got.metallic).toBe(exp.metallic);
      expect(got.roughness).toBe(exp.roughness);
    }

    // Mutating a decoded transform must not corrupt the source shard buffer.
    const originalX = decoded.instances[1].transform[3];
    decoded.instances[1].transform[3] = 99999;
    expect(decodeInstancedShard(shardBytes).instances[1].transform[3]).toBe(originalX);
  });
});

describe('compact bounds and decode zero-allocation fast paths', () => {
  it('scans large compact batches on CoordinateHandler without subarray allocations or hydration', async () => {
    await loadCompactGeometry();
    const specs: GridSpec[] = Array.from({ length: 200 }, (_, i): GridSpec => ({
      expressId: i + 1,
      offset: [i * 3, 10 + (i % 5), i * 0.5],
      gridN: 2,
    }));
    const { meshes, payload } = makeWireCompactMeshes(specs, true);
    const plain: MeshData = {
      expressId: 9999,
      positions: new Float32Array([-5, -20, -3, 2, 4, 6, 0, 0, 0]),
      normals: new Float32Array(9),
      indices: new Uint32Array([0, 1, 2]),
      color: [1, 1, 1, 1],
    };
    const batch = [plain, ...meshes];

    const subarraySpy = vi.spyOn(payload.bounds, 'subarray');
    const beforeHydration = compactHydrationStats();

    const handler = new CoordinateHandler();
    handler.setWasmMetadata(1, null);
    processBatchBounds(handler, batch);

    // Zero stand-in bounds.subarray() allocations and zero compact hydrations.
    expect(subarraySpy).toHaveBeenCalledTimes(0);
    expect(compactHydrationStats()).toEqual(beforeHydration);

    const info = handler.getFinalCoordinateInfo();
    expect(info.originalBounds.min).toEqual({ x: -5, y: -20, z: -3 });
    expect(info.originalBounds.max).toEqual({ x: 199 * 3 + 2, y: 10 + 4 + 2, z: 199 * 0.5 + 1 });
    expect(meshTriangleCount(meshes[0])).toBe(8);
    expect(meshVertexCount(meshes[0])).toBe(9);
    expect(Array.from(compactMeshBounds(meshes[0])!)).toEqual([0, 10, 0, 2, 12, 1]);
  });

  it('matches boundsView numerical rounding (min = -1, max = 2^-25) and 100 km threshold crossing bit-for-bit', async () => {
    await loadCompactGeometry();
    // Case 1: min = -1, max = 2^-25 => min + Math.fround(max - min) === 0 (not 2^-25).
    const { meshes: subUlpMeshes, payload: subUlpPayload } = makeWireCompactMeshes([
      { expressId: 1, offset: [-1, -1, -1], gridN: 1 },
    ], true);
    subUlpPayload.bounds.set([-1, -1, -1, 2 ** -25, 2 ** -25, 2 ** -25], 0);

    const fastHandler = new CoordinateHandler();
    fastHandler.setWasmMetadata(1, null);
    const subarraySpy = vi.spyOn(subUlpPayload.bounds, 'subarray');
    processBatchBounds(fastHandler, subUlpMeshes);
    expect(subarraySpy).toHaveBeenCalledTimes(0);

    const refHandler = new CoordinateHandler();
    refHandler.setWasmMetadata(1, null);
    refHandler.processMeshesIncremental(boundsView(subUlpMeshes, refHandler.boundsLimits()));
    expect(fastHandler.getFinalCoordinateInfo().originalBounds).toEqual(
      refHandler.getFinalCoordinateInfo().originalBounds,
    );
    expect(fastHandler.getFinalCoordinateInfo().originalBounds.max.x).toBe(0);

    // Case 2: mesh straddling the 100 km RTC local limit under wasmRtcApplied = true.
    const { meshes: crossingMeshes } = makeWireCompactMeshes([
      { expressId: 2, offset: [99_999, 0, 0], gridN: 3 },
    ], true);
    const fastCross = new CoordinateHandler();
    fastCross.setWasmMetadata(1, { x: 2_600_000, y: 1_200_000, z: 0 });
    processBatchBounds(fastCross, crossingMeshes);

    const refCross = new CoordinateHandler();
    refCross.setWasmMetadata(1, { x: 2_600_000, y: 1_200_000, z: 0 });
    refCross.processMeshesIncremental(boundsView(crossingMeshes, refCross.boundsLimits()));
    expect(fastCross.getFinalCoordinateInfo().shiftedBounds).toEqual(
      refCross.getFinalCoordinateInfo().shiftedBounds,
    );
    expect(fastCross.getFinalCoordinateInfo().originalBounds).toEqual(
      refCross.getFinalCoordinateInfo().originalBounds,
    );
  });

  it('adds the relative +0 corner to negative-zero compact minima (#13918)', async () => {
    await loadCompactGeometry();
    const { meshes } = makeWireCompactMeshes([{ expressId: 1, offset: [-0, -0, -0], gridN: 1 }]);
    const handler = new CoordinateHandler();
    handler.setWasmMetadata(1, null);
    processBatchBounds(handler, meshes);
    const { min } = handler.getFinalCoordinateInfo().originalBounds;
    for (const value of [min.x, min.y, min.z]) expect(Object.is(value, +0)).toBe(true);
  });

  it.each([
    { origin: NaN, crossing: false, expectedMax: 150_001 },
    { origin: Infinity, crossing: false, expectedMax: 150_001 },
    { origin: -Infinity, crossing: false, expectedMax: 150_001 },
    { origin: NaN, crossing: true, expectedMax: 6 },
  ])('matches boundsView majority with origin $origin and crossing=$crossing (#13918)', async ({
    origin, crossing, expectedMax,
  }) => {
    await loadCompactGeometry();
    const { meshes, payload } = makeWireCompactMeshes([
      { expressId: 1, offset: [0, 0, 0], gridN: 1 },
      { expressId: 2, offset: [5, 0, 0], gridN: 1 },
      { expressId: 3, offset: [150_000, 0, 0], gridN: 1 },
      { expressId: 4, offset: [0, crossing ? 99_999 : 0, 0], gridN: 2 },
    ]);
    payload.bounds[3 * 6] = origin;
    payload.bounds[3 * 6 + 3] = origin;
    // Two local votes and one distant vote. A finite relative corner ties the vote,
    // retaining the distant mesh. A crossing row with no finite relative vertex abstains.
    const fast = new CoordinateHandler();
    const reference = new CoordinateHandler();
    for (const batch of [meshes.slice(0, 2), meshes.slice(2)]) {
      reference.processMeshesIncremental(boundsView(batch, reference.boundsLimits()));
      processBatchBounds(fast, batch);
    }
    const bounds = fast.getFinalCoordinateInfo().originalBounds;
    expect(bounds.max.x).toBe(expectedMax);
    expect(bounds).toEqual(reference.getFinalCoordinateInfo().originalBounds);
  });

  it('preserves the float32 bits of the leading flat normal at every corner (#13918)', () => {
    const payload = buildCompactGridPayload([{ expressId: 1, offset: [0, 0, 0], gridN: 1, flat: true }], true);
    // The triangles share two records but have different leads. The folded octahedral
    // pair (255, 63) gives (42, -0, -43) up to scale, and (170, 153) gives (5, 3, 7).
    const view = new DataView(payload.records.buffer);
    view.setUint16(6, 0xff3f, true);
    view.setUint16(COMPACT_RECORD_BYTES + 6, 0xaa99, true);
    const { normals, indices } = decodeCompactMesh({ payload, row: 0 });
    const bits = new Uint32Array(normals.buffer, normals.byteOffset, normals.length);
    expect(indices).toHaveLength(6);
    for (const [triangle, normal] of [[42, -0, -43], [5, 3, 7]].entries()) {
      const length = Math.hypot(...normal);
      const expected = new Uint32Array(Float32Array.from(normal, (v) => v / length).buffer);
      for (let corner = 0; corner < 3; corner++) {
        const at = indices[triangle * 3 + corner] * 3;
        expect(bits.subarray(at, at + 3)).toEqual(expected);
      }
    }
  });

  it('decodes smooth and flat normal-mode compact meshes without DataView and rejects truncated or untrusted payloads', () => {
    const smoothSpec: GridSpec = { expressId: 10, offset: [5, -2, 1], gridN: 10, flat: false };
    const flatSpec: GridSpec = { expressId: 11, offset: [5, -2, 1], gridN: 10, flat: true };
    const smoothPayload = buildCompactGridPayload([smoothSpec], true);
    const flatPayload = buildCompactGridPayload([flatSpec], true);
    const legacyPayload = buildCompactGridPayload([smoothSpec], false);

    const getU16Spy = vi.spyOn(DataView.prototype, 'getUint16');
    const hypotSpy = vi.spyOn(Math, 'hypot');

    // Smooth 10x10 grid: 200 triangles (600 corners), 121 unique welded vertices.
    const smooth = decodeCompactMesh({ payload: smoothPayload, row: 0 }, [5, -2, 1]);
    expect(smooth.indices.length).toBe(600);
    expect(smooth.positions.length).toBe(121 * 3);
    expect(smooth.normals.length).toBe(121 * 3);
    expect(getU16Spy).toHaveBeenCalledTimes(0);
    expect(hypotSpy).toHaveBeenCalledTimes(121);

    // Flat 10x10 grid: 200 triangles => 1 normal normalization per triangle (200, not 600).
    hypotSpy.mockClear();
    const flat = decodeCompactMesh({ payload: flatPayload, row: 0 }, [5, -2, 1]);
    expect(flat.indices.length).toBe(600);
    expect(getU16Spy).toHaveBeenCalledTimes(0);
    expect(hypotSpy).toHaveBeenCalledTimes(200);
    for (let t = 0; t < flat.indices.length; t += 3) {
      const lead = flat.indices[t] * 3;
      for (let k = 1; k < 3; k++) {
        const cur = flat.indices[t + k] * 3;
        expect(flat.normals[cur]).toBe(flat.normals[lead]);
        expect(flat.normals[cur + 1]).toBe(flat.normals[lead + 1]);
        expect(flat.normals[cur + 2]).toBe(flat.normals[lead + 2]);
      }
    }

    // Legacy (no normalModes) also decodes with zero DataView calls and exact unit face normals.
    const legacy = decodeCompactMesh({ payload: legacyPayload, row: 0 }, [5, -2, 1]);
    expect(legacy.indices.length).toBe(600);
    expect(legacy.positions.length).toBe(600 * 3);
    expect(getU16Spy).toHaveBeenCalledTimes(0);

    // Truncated records, untrusted huge vertexCount, and OOB indices must throw RangeError.
    expect(() => decodeCompactMesh({
      payload: { ...smoothPayload, records: smoothPayload.records.subarray(0, smoothPayload.records.byteLength - 1) },
      row: 0,
    })).toThrow(RangeError);
    expect(() => decodeCompactMesh({
      payload: { ...legacyPayload, records: legacyPayload.records.subarray(0, 12) },
      row: 0,
    })).toThrow(RangeError);
    const hugeCountTable = new Uint32Array(smoothPayload.table);
    hugeCountTable[2] = 0x7fff_ffff;
    expect(() => decodeCompactMesh({
      payload: { ...smoothPayload, table: hugeCountTable },
      row: 0,
    })).toThrow(RangeError);
    const oobIndices = new Uint16Array(smoothPayload.indices);
    oobIndices[0] = 500;
    expect(() => decodeCompactMesh({
      payload: { ...smoothPayload, indices: oobIndices },
      row: 0,
    })).toThrow(RangeError);

    // Transient positions/indices decode + exact bounds also avoid DataView completely.
    const arena: CompactDecodeArena = { positions: new Float32Array(0), posLen: 0, indices: new Uint32Array(0), idxLen: 0 };
    const verts = decodeCompactPositionsIndicesInto({ payload: smoothPayload, row: 0 }, [5, -2, 1], [5, -2, 1], arena, 0);
    expect(verts).toBe(121);
    const single = decodeCompactPositionsIndices({ payload: smoothPayload, row: 0 }, [5, -2, 1], [5, -2, 1]);
    expect(Array.from(arena.positions.subarray(0, arena.posLen))).toEqual(Array.from(single.positions));
    expect(Array.from(arena.indices.subarray(0, arena.idxLen))).toEqual(Array.from(single.indices));

    const acc = new Float64Array([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
    absorbCompactExactBounds({ payload: smoothPayload, row: 0 }, [5, -2, 1], [5, -2, 1], acc);
    expect(Array.from(acc)).toEqual([5, -2, 1, 15, 8, 2]);
    expect(getU16Spy).toHaveBeenCalledTimes(0);
  });
});

describe('CoordinateHandler instanced shard bounds, signed-zero parity & BufferBuilder', () => {
  it('computes exact bounds for rotated, mirrored, and axis-aligned instanced shards', () => {
    const positions = new Float32Array([0, 1, 1, 4, 0, 1, 3, 3, 0, 1, 2, 5, 2, 1, 4, 1, 0, 2]);
    const origin: [number, number, number] = [10, -5, 2];
    const transforms = [
      [1, 0, 0, 50, 0, 1, 0, -20, 0, 0, 1, 7, 0, 0, 0, 1],
      [-2, 0, 0, -30, 0, 0.5, 0, 40, 0, 0, 3, -12, 0, 0, 0, 1],
      [Math.cos(0.7), -Math.sin(0.7), 0, 15, Math.sin(0.7), Math.cos(0.7), 0, -35, 0, 0, 1, 9, 0, 0, 0, 1],
    ];
    const shard = encodeInstancedShard(
      [{ positions, normals: new Float32Array(positions.length), indices: new Uint32Array([0, 1, 2, 3, 4, 5]), origin }],
      transforms.map((transform, i) => ({
        templateIndex: 0,
        entityId: 500 + i,
        color: [1, 1, 1, 1] as const,
        transform,
      })),
    );

    const handler = new CoordinateHandler();
    handler.setWasmMetadata(1, null);
    handler.processInstancedShards([shard]);
    const got = handler.getFinalCoordinateInfo().originalBounds;

    // Exact per-vertex reference in Y-up (x, z, -y).
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const raw of transforms) {
      const m = new Float32Array(raw);
      for (let i = 0; i < positions.length; i += 3) {
        const px = positions[i] + origin[0];
        const py = positions[i + 1] + origin[1];
        const pz = positions[i + 2] + origin[2];
        const x = m[0] * px + m[1] * py + m[2] * pz + m[3];
        const z = 0 - (m[4] * px + m[5] * py + m[6] * pz + m[7]);
        const y = m[8] * px + m[9] * py + m[10] * pz + m[11];
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      }
    }
    expect(got).toEqual({
      min: { x: minX, y: minY, z: minZ },
      max: { x: maxX, y: maxY, z: maxZ },
    });
  });

  it('preserves signed-zero semantics in instanced shard affine AABB projection and shiftPositions', () => {
    // Box [0, 1] x [-1, 1] x {-1}, zero origin, first row [-1, +0, +0, -0] must retain -0 for max.x.
    const shard = encodeInstancedShard(
      [{
        positions: new Float32Array([0, -1, -1, 1, 1, -1, 0, 1, -1]),
        normals: new Float32Array(9),
        indices: new Uint32Array([0, 1, 2]),
        origin: [0, 0, 0],
      }],
      [{
        templateIndex: 0,
        entityId: 1,
        color: [1, 1, 1, 1],
        transform: [-1, +0, +0, -0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      }],
    );
    const handler = new CoordinateHandler();
    handler.setWasmMetadata(1, null);
    handler.processInstancedShards([shard]);
    const bounds = handler.getFinalCoordinateInfo().originalBounds;
    expect(Object.is(bounds.max.x, -0)).toBe(true);

    // Shifting -0 by -0 produces +0 (`-0 - (-0) === +0`), whereas shifting -0 by +0 preserves -0.
    const negZeroByNegZero = new Float32Array([-0, -0, -0]);
    handler.shiftPositions(negZeroByNegZero, { x: -0, y: -0, z: -0 });
    expect(Object.is(negZeroByNegZero[0], 0)).toBe(true);
    expect(Object.is(negZeroByNegZero[1], 0)).toBe(true);
    expect(Object.is(negZeroByNegZero[2], 0)).toBe(true);

    const negZeroByPosZero = new Float32Array([-0, -0, -0]);
    handler.shiftPositions(negZeroByPosZero, { x: 0, y: 0, z: 0 });
    expect(Object.is(negZeroByPosZero[0], -0)).toBe(true);
    expect(Object.is(negZeroByPosZero[1], -0)).toBe(true);
    expect(Object.is(negZeroByPosZero[2], -0)).toBe(true);
  });

  it('interleaves positions and normals identically in BufferBuilder', () => {
    const mesh: MeshData = {
      expressId: 42,
      positions: new Float32Array([1, 2, 3, 4, 5, 6, 7, 8, 9]),
      normals: new Float32Array([0, 1, 0, 0, 0, 1, 1, 0, 0]),
      indices: new Uint32Array([0, 1, 2]),
      color: [1, 1, 1, 1],
    };
    const builder = new BufferBuilder();
    expect(Array.from(builder.buildInterleavedBuffer(mesh))).toEqual([
      1, 2, 3, 0, 1, 0,
      4, 5, 6, 0, 0, 1,
      7, 8, 9, 1, 0, 0,
    ]);
    expect(builder.processMeshes([mesh])).toEqual({
      meshes: [mesh],
      totalTriangles: 1,
      totalVertices: 3,
    });
  });
});
