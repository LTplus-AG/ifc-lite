/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// v29 compact rows: a compact mesh (GPU records + u16 indices) is written as its records and read back
// as a compact mesh, so a reopen pages it as the load that wrote it did, and neither side decodes it.
import { beforeAll, describe, expect, it } from 'vitest';
import type { CoordinateInfo, MeshData } from '@ifc-lite/geometry';
import { adoptCompactMeshes, compactHydrationStats, compactRow, loadCompactGeometry, COMPACT_RECORD_BYTES, type CompactPayload } from '@ifc-lite/geometry/compact';
import { buildGeometrySectionV13, openGeometryChunksV13 } from './geometry-chunks.js';
import { FORMAT_VERSION, GeometryChunkFlags } from '../types.js';

const coordInfo: CoordinateInfo = {
  originShift: { x: 0, y: 0, z: 0 },
  originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 100, y: 100, z: 100 } },
  shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 100, y: 100, z: 100 } },
  hasLargeCoordinates: false,
};

const STRIDE = 7;

/** A payload in the encoder's layout (level 10): `count` unit boxes of 8 welded corners and 12 triangles each, box i at x = x0 + step·i. */
function boxPayload(count: number, firstId: number, extras: { anchors?: boolean; lodNormals?: boolean; normalModes?: boolean }, x0 = 0, step = 2): CompactPayload {
  const scale = 1024;
  const payload: CompactPayload = {
    records: new Uint8Array(count * 8 * COMPACT_RECORD_BYTES), indices: new Uint16Array(count * 36),
    table: new Uint32Array(count * STRIDE), windows: new Float64Array(count * 3), bounds: new Float64Array(count * 6), cells: new Int32Array(count * 3),
  };
  if (extras.anchors) payload.anchors = new Float64Array(count * 3);
  if (extras.lodNormals) payload.lodNormals = new Float32Array(count * 8 * 3);
  if (extras.normalModes) payload.normalModes = true;
  const view = new DataView(payload.records.buffer);
  const tris = [[0, 2, 1], [1, 2, 3], [4, 5, 6], [5, 7, 6], [0, 1, 4], [1, 5, 4], [2, 6, 3], [3, 6, 7], [0, 4, 2], [2, 4, 6], [1, 3, 5], [3, 7, 5]];
  for (let row = 0; row < count; row++) {
    const min = [x0 + step * row, 0.5, 1], window = min.map((v) => Math.floor(v * scale) - scale);
    payload.table.set([row, row * 8, 8, row * 36, 36, 10, 24], row * STRIDE);
    payload.windows.set(window, row * 3);
    payload.bounds.set([...min, min[0] + 1, min[1] + 1, min[2] + 1], row * 6);
    payload.cells.set(window.map((w) => Math.floor(w / (32 * 1024))), row * 3);
    payload.anchors?.set(min, row * 3);
    for (let c = 0; c < 8; c++) {
      const at = (row * 8 + c) * COMPACT_RECORD_BYTES, bit = [c & 1, (c >> 1) & 1, (c >> 2) & 1];
      for (let a = 0; a < 3; a++) view.setUint16(at + a * 2, Math.round((min[a] + bit[a]) * scale) - window[a], true);
      view.setUint16(at + 6, ((c * 37) & 0xff) << 8 | ((c * 91) & 0xfe), true);
      view.setUint32(at + 8, (firstId + row) & 0xffffff, true);
      payload.lodNormals?.set([bit[0] * 2 - 1, bit[1] * 2 - 1, bit[2] * 2 - 1], (row * 8 + c) * 3);
    }
    tris.forEach((t, i) => payload.indices.set(t, row * 36 + i * 3));
  }
  return payload;
}

/** Compact shells over `payload`, as the viewer receives them from a geometry worker. */
function compactMeshes(payload: CompactPayload, firstId: number, origin?: [number, number, number]): MeshData[] {
  const rows = payload.table.length / STRIDE;
  const meshes = Array.from({ length: rows }, (_, row) => ({
    expressId: firstId + row, positions: new Float32Array(0), normals: new Float32Array(0), indices: new Uint32Array(0),
    color: [0.2, 0.4, 0.6, 1], ifcType: 'IfcWall', ...(origin ? { origin } : {}), compact: { batch: 0, row },
  }) as unknown as MeshData);
  adoptCompactMeshes(meshes, [payload]);
  return meshes;
}

function f32Mesh(expressId: number, x: number): MeshData {
  return { expressId, positions: Float32Array.of(x, 0, 0, x + 1, 0, 0, x, 1, 0), normals: Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1),
    indices: Uint32Array.of(0, 1, 2), color: [1, 0, 0, 1], ifcType: 'IfcSlab' };
}

function rowRecords(mesh: MeshData): number[] {
  const ref = mesh.compact!, row = compactRow(ref);
  return [...ref.payload.records.subarray(row.vertexStart * COMPACT_RECORD_BYTES, (row.vertexStart + row.vertexCount) * COMPACT_RECORD_BYTES)];
}

function rowIndices(mesh: MeshData): number[] {
  const ref = mesh.compact!, row = compactRow(ref);
  return [...ref.payload.indices.subarray(row.indexStart, row.indexStart + row.indexCount)];
}

async function roundTrip(meshes: MeshData[], compress: boolean) {
  const section = await buildGeometrySectionV13(meshes, coordInfo, { compress });
  const open = openGeometryChunksV13(section, 0, FORMAT_VERSION);
  const decoded = (await Promise.all(open.chunks.map((_, i) => open.readChunk(i)))).flat();
  return { open, decoded, byId: new Map(decoded.map((m) => [m.expressId, m])) };
}

beforeAll(() => loadCompactGeometry());

describe('v29 compact rows', () => {
  it.each([false, true])('round-trips compact meshes as compact meshes, records unchanged, without decoding either side (compress %s)', async (compress) => {
    const modesPayload = boxPayload(3, 100, { anchors: true, lodNormals: true, normalModes: true });
    modesPayload.lodNormals!.fill(Infinity, 3, 6); // the encoder's sentinel for a vertex no triangle names
    const withModes = compactMeshes(modesPayload, 100, [10, 0, 0]);
    const legacy = compactMeshes(boxPayload(2, 200, {}), 200);
    const flat = [{ ...f32Mesh(1, 0), appearanceStyleId: 476 }, f32Mesh(2, 5)];
    withModes[0].appearanceStyleId = 678;
    const before = compactHydrationStats().meshes;
    const { open, byId } = await roundTrip([flat[0], ...withModes, flat[1], ...legacy], compress);
    expect(compactHydrationStats().meshes, 'neither the write nor the read decoded a compact mesh').toBe(before);
    expect(byId.get(1)?.appearanceStyleId).toBe(476); // #12436
    expect(byId.get(100)?.appearanceStyleId).toBe(678);
    expect(byId.get(101)?.appearanceStyleId).toBeUndefined();
    expect(open.totalVertices).toBe(5 * 8 + 6);
    expect(open.totalTriangles).toBe(5 * 12 + 2);
    for (const source of [...withModes, ...legacy]) {
      const read = byId.get(source.expressId)!;
      expect(read.compact, `#${source.expressId} is compact again`).toBeDefined();
      expect(compactRow(read.compact!)).toEqual(compactRow(source.compact!));
      expect(rowRecords(read)).toEqual(rowRecords(source));
      expect(rowIndices(read)).toEqual(rowIndices(source));
      const p = read.compact!.payload, s = source.compact!.payload, r = read.compact!.row, q = source.compact!.row;
      expect([...p.windows.subarray(r * 3, r * 3 + 3)]).toEqual([...s.windows.subarray(q * 3, q * 3 + 3)]);
      expect([...p.bounds.subarray(r * 6, r * 6 + 6)]).toEqual([...s.bounds.subarray(q * 6, q * 6 + 6)]);
      expect([...p.cells.subarray(r * 3, r * 3 + 3)]).toEqual([...s.cells.subarray(q * 3, q * 3 + 3)]);
      expect(p.normalModes).toBe(s.normalModes);
      expect(p.anchors && [...p.anchors.subarray(r * 3, r * 3 + 3)]).toEqual(s.anchors && [...s.anchors.subarray(q * 3, q * 3 + 3)]);
      const row = compactRow(read.compact!);
      expect(p.lodNormals && [...p.lodNormals.subarray(row.vertexStart * 3, (row.vertexStart + row.vertexCount) * 3)])
        .toEqual(s.lodNormals && [...s.lodNormals.subarray(compactRow(source.compact!).vertexStart * 3, (compactRow(source.compact!).vertexStart + 8) * 3)]);
      expect(read.origin).toEqual(source.origin);
      expect(read.compact!.origin).toEqual(source.compact!.origin);
    }
    // Decoded on demand, a reopened compact mesh is the same f32 geometry the written one decodes to.
    for (const source of [...withModes, ...legacy]) {
      const read = byId.get(source.expressId)!;
      expect([...read.positions]).toEqual([...source.positions]);
      expect([...read.normals]).toEqual([...source.normals]);
      expect([...read.indices]).toEqual([...source.indices]);
    }
    for (const mesh of flat) expect([...byId.get(mesh.expressId)!.positions]).toEqual([...mesh.positions]);
  });

  it('stores a compact mesh moved since adoption as f32 where it is now, and leaves the live mesh compact', async () => {
    const [mesh] = compactMeshes(boxPayload(1, 600, { anchors: true }), 600, [10, 0, 0]);
    const adopted = [...mesh.positions];
    (mesh as { origin?: [number, number, number] }).origin = [110, 0, 0]; // e.g. a model moved before the delayed write
    let order: readonly MeshData[] = [];
    await buildGeometrySectionV13([mesh], coordInfo, { compress: false, onOrder: (meshes) => { order = meshes; } });
    expect(order, 'the stored order names the live mesh, not its f32 copy (the snapshot matches by identity)').toEqual([mesh]);
    expect(order[0]).toBe(mesh);
    const { byId } = await roundTrip([mesh], false);
    const read = byId.get(600)!;
    expect(read.compact, 'its records would reopen it in the adopted frame').toBeUndefined();
    expect(read.origin).toEqual([110, 0, 0]);
    expect([...read.positions]).toEqual(adopted);
    expect(mesh.compact, 'the live mesh is not materialized by the write').toBeDefined();
  });

  it('writes no appearance provenance for a compact mesh, whose record has no indices to map it onto', async () => {
    const [mesh] = compactMeshes(boxPayload(1, 700, {}), 700);
    // Adoption drops it; a caller attaching one afterwards must not make the entry unreadable.
    mesh.appearanceSource = { kind: 'canonical-item', indices: new Uint32Array(36), sourceIndices: new Uint32Array(36) };
    const { byId } = await roundTrip([mesh], false);
    expect(byId.get(700)!.compact).toBeDefined();
    expect(byId.get(700)!.appearanceSource).toBeUndefined();
  });

  it('a chunk large enough to deflate keeps its compact rows flag beside DeflateRaw, and reads back compact', async () => {
    // 400 boxes in one place (one cell, one chunk): ~110 KiB uncompressed, past the 64 KiB deflate threshold.
    const meshes = compactMeshes(boxPayload(400, 1000, { lodNormals: true }, 0, 0), 1000);
    const { open, decoded } = await roundTrip(meshes, true);
    expect(open.chunks).toHaveLength(1);
    expect(open.chunks[0].flags).toBe(GeometryChunkFlags.DeflateRaw | GeometryChunkFlags.CompactRows);
    expect(decoded.every((mesh) => mesh.compact !== undefined)).toBe(true);
    expect(decoded.map((mesh) => rowRecords(mesh))).toEqual(meshes.map((mesh) => rowRecords(mesh)));
  });

  it('flags only the chunks that hold a compact mesh; a chunk of f32 meshes is laid out as in v28', async () => {
    // Far apart (the compact box sits at x = 5000 in its own records): different spatial cells, so different chunks.
    const flat = [f32Mesh(1, 0), f32Mesh(2, 1)];
    const compact = compactMeshes(boxPayload(1, 300, { anchors: true }, 5000), 300);
    const { open } = await roundTrip([...flat, ...compact], false);
    expect(open.chunks.map((c) => (c.flags & GeometryChunkFlags.CompactRows) !== 0).sort()).toEqual([false, true]);
    const f32Only = await roundTrip(flat, false);
    expect(f32Only.open.chunks.every((c) => c.flags === GeometryChunkFlags.None)).toBe(true);
  });

  it('refuses a corrupt block: an index past its row, a mesh named twice, a flag on a v28 chunk, a NaN normal', async () => {
    const corrupt = async (edit: (payload: CompactPayload) => void, version = FORMAT_VERSION) => {
      const payload = boxPayload(2, 400, {});
      const meshes = compactMeshes(payload, 400);
      edit(payload);
      const section = await buildGeometrySectionV13(meshes, coordInfo, { compress: false });
      const open = openGeometryChunksV13(section, 0, version);
      return Promise.all(open.chunks.map((_, i) => open.readChunk(i)));
    };
    await expect(corrupt((p) => { p.indices[5] = 8; })).rejects.toThrow(/indexes past its vertices/);
    await expect(corrupt(() => {}, 28)).rejects.toThrow(/claims compact rows/);
    const nanNormal = boxPayload(1, 450, { lodNormals: true });
    const nanMeshes = compactMeshes(nanNormal, 450);
    nanNormal.lodNormals![4] = NaN;
    const nanOpen = openGeometryChunksV13(await buildGeometrySectionV13(nanMeshes, coordInfo, { compress: false }), 0, FORMAT_VERSION);
    await expect(nanOpen.readChunk(0)).rejects.toThrow(/NaN normal/);
    // Both rows naming the first mesh: the writer re-bases column 0 from the chunk, so forge it after the write.
    const payload = boxPayload(2, 500, {});
    const section = new Uint8Array(await buildGeometrySectionV13(compactMeshes(payload, 500), coordInfo, { compress: false }));
    const table = findTable(section, 2);
    new DataView(section.buffer).setUint32(table + STRIDE * 4, 0, true);
    const open = openGeometryChunksV13(section.buffer, 0, FORMAT_VERSION);
    await expect(open.readChunk(0)).rejects.toThrow(/name mesh 0 twice/);
  });
});

/** Byte offset of the first compact table with `rows` rows whose column 0 runs 0..rows-1 (test-only locator). */
function findTable(bytes: Uint8Array, rows: number): number {
  const view = new DataView(bytes.buffer);
  for (let at = 0; at + rows * STRIDE * 4 <= bytes.length; at += 1) {
    let ok = true;
    for (let r = 0; r < rows && ok; r++) ok = view.getUint32(at + r * STRIDE * 4, true) === r && view.getUint32(at + r * STRIDE * 4 + 8, true) === 8
      && view.getUint32(at + r * STRIDE * 4 + 16, true) === 36 && view.getUint32(at + r * STRIDE * 4 + 20, true) === 10;
    if (ok) return at;
  }
  throw new Error('table not found');
}
