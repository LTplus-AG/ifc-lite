/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import type { CoordinateInfo, MeshData } from '@ifc-lite/geometry';
import { BinaryCacheReader } from './reader.js';
import { FORMAT_VERSION, GeometryChunkFlags, MAGIC, SchemaVersion, SectionFlags, SectionType } from './types.js';
import { BufferReader, BufferWriter } from './utils/buffer-utils.js';
import { writeHeader } from './sections/header.js';
import { readStrings } from './sections/strings.js';
import { readMeshRecord, writeMeshRecord } from './sections/geometry.js';
import { readCoordinateInfo, writeCoordinateInfo } from './sections/coordinate-info.js';
import { buildGeometrySectionV13, decodeGeometryChunk, deflateRaw, inflateRaw, openGeometryChunksV13 } from './sections/geometry-chunks.js';
import { handleCompressionRequest } from './workers/geometry-compression-handler.js';
import { loadGLBToMeshData, parseGLB, parseGLBToMeshData } from './glb.js';

const baseCoord = (): CoordinateInfo => ({
  originShift: { x: 0, y: 0, z: 0 }, hasLargeCoordinates: false,
  originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
  shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
});
const baseMesh = (over: Partial<MeshData> = {}): MeshData => ({
  expressId: 1, ifcType: 'IfcWall', color: [0.5, 0.5, 0.5, 1],
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
  indices: new Uint32Array([0, 1, 2]), ...over,
});
const packGlb = (jsonText: string, bin: Uint8Array = new Uint8Array(0)): Uint8Array => {
  const jb = new TextEncoder().encode(jsonText);
  const jPad = (4 - (jb.length % 4)) % 4, bPad = (4 - (bin.length % 4)) % 4;
  const total = 12 + 8 + jb.length + jPad + (bin.length ? 8 + bin.length + bPad : 0);
  const out = new Uint8Array(total), dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, total, true);
  dv.setUint32(12, jb.length + jPad, true); dv.setUint32(16, 0x4e4f534a, true);
  out.set(jb, 20); out.fill(0x20, 20 + jb.length, 20 + jb.length + jPad);
  if (bin.length) {
    const o = 20 + jb.length + jPad;
    dv.setUint32(o, bin.length + bPad, true); dv.setUint32(o + 4, 0x004e4942, true); out.set(bin, o + 8);
  }
  return out;
};

describe('cache resilience hardening (F5)', () => {
  it('aborts deflate-raw bombs in inflateRaw, decodeGeometryChunk, and worker handler', async () => {
    const bomb = await deflateRaw(new Uint8Array(1 << 20));
    await expect(inflateRaw(bomb, 16)).rejects.toThrow(/exceeds limit/);
    const info = { aabbMin: [0, 0, 0] as [number, number, number], aabbMax: [1, 1, 1] as [number, number, number], byteOffset: 0, byteLength: bomb.byteLength, uncompressedLength: 0x20000000, meshCount: 1, flags: GeometryChunkFlags.DeflateRaw };
    await expect(decodeGeometryChunk(bomb, info, FORMAT_VERSION)).rejects.toThrow(/exceeds limit/);
    let replyError: string | undefined;
    await handleCompressionRequest({ id: 1, op: 'inflate', buffer: bomb.slice().buffer, rawLength: 16 }, (r) => { if ('error' in r) replyError = r.error; });
    expect(replyError).toMatch(/exceeds limit/);
  });

  it.each([
    ['oob index', baseMesh({ indices: new Uint32Array([0, 1, 999]) })],
    ['non-triangle indexCount', baseMesh({ indices: new Uint32Array([0, 1]) })],
    ['zero-vertex with indices', baseMesh({ positions: new Float32Array(0), normals: new Float32Array(0), indices: new Uint32Array([0, 1, 2]) })],
  ])('readMeshRecord rejects %s', (_, mesh) => {
    const w = new BufferWriter(); writeMeshRecord(w, mesh);
    expect(() => readMeshRecord(new BufferReader(w.build()), FORMAT_VERSION)).toThrow(/Invalid cache/);
  });

  it.each([
    ['all-NaN origin', { origin: [Number.NaN, Number.NaN, Number.NaN] as [number, number, number] }],
    ['partial NaN origin', { origin: [Number.NaN, 1, 0] as [number, number, number] }],
    ['NaN color', { color: [Number.NaN, 0, 0, 1] as [number, number, number, number] }],
    ['Inf shadingColor', { shadingColor: [Number.POSITIVE_INFINITY, 0, 0, 1] as [number, number, number, number] }],
    ['NaN localBounds', { localBounds: { min: [Number.NaN, 0, 0] as [number, number, number], max: [1, 1, 1] as [number, number, number] } }],
    ['NaN localToWorld', { localToWorld: [Number.NaN, ...new Array<number>(15).fill(0)] }],
  ])('readMeshRecord rejects non-finite %s', (_, patch) => {
    const w = new BufferWriter(); writeMeshRecord(w, baseMesh(patch));
    expect(() => readMeshRecord(new BufferReader(w.build()), FORMAT_VERSION)).toThrow(/non-finite/);
  });

  it('readCoordinateInfo rejects non-finite scalars, non-positive lengthUnitScale, and invalid bool flags', () => {
    const encode = (ci: CoordinateInfo) => { const w = new BufferWriter(); writeCoordinateInfo(w, ci); return w.build(); };
    expect(() => readCoordinateInfo(new BufferReader(encode({ ...baseCoord(), originShift: { x: Number.NaN, y: 0, z: 0 } })), FORMAT_VERSION)).toThrow(/finite/);
    expect(() => readCoordinateInfo(new BufferReader(encode({ ...baseCoord(), lengthUnitScale: 0 })), FORMAT_VERSION)).toThrow(/positive/);
    const raw = new Uint8Array(encode(baseCoord())); raw[120] = 0xff;
    expect(() => readCoordinateInfo(new BufferReader(raw.buffer), FORMAT_VERSION)).toThrow(/hasLargeCoordinates/);
  });

  it('hardens BufferReader bounds, truncated headers, section bounds/flags, and StringTable slot 0', async () => {
    const br = new BufferReader(new ArrayBuffer(16));
    expect(() => br.readBytes(-5)).toThrow();
    expect(() => br.skip(100)).toThrow();
    expect(() => { br.position = -1; }).toThrow();
    const hdr = new BufferWriter();
    writeHeader(hdr, { magic: MAGIC, version: FORMAT_VERSION, flags: 0, sourceHash: 0n, schema: SchemaVersion.IFC4, entityCount: 0, totalVertices: 0, totalTriangles: 0, sectionCount: 0 }, []);
    expect(() => new BinaryCacheReader().readHeader(hdr.build().slice(0, 31))).toThrow(/past end/);
    const badSec = new BufferWriter();
    writeHeader(badSec, { magic: MAGIC, version: FORMAT_VERSION, flags: 0, sourceHash: 0n, schema: SchemaVersion.IFC4, entityCount: 0, totalVertices: 0, totalTriangles: 0, sectionCount: 1 }, [
      { type: SectionType.Strings, flags: SectionFlags.Compressed, offset: 80, size: 0, compressedSize: 0 },
    ]);
    await expect(new BinaryCacheReader().read(badSec.build())).rejects.toThrow(/unsupported section flags/);
    const stBuf = new ArrayBuffer(14), stDv = new DataView(stBuf);
    stDv.setUint32(0, 1, true); stDv.setUint32(4, 0, true); stDv.setUint32(8, 2, true);
    expect(() => readStrings(new BufferReader(stBuf))).toThrow(/slot 0 must be empty/);
  });

  it('rejects malformed GLB JSON, prototype material lookup, memory amplification, and transform overflow', () => {
    expect(() => parseGLB(packGlb('123'))).toThrow(/must be an object/);
    const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const bin = new Uint8Array(pos.buffer);
    const baseAcc = [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' as const }];
    const baseBv = [{ buffer: 0, byteOffset: 0, byteLength: bin.byteLength }];
    for (const bad of [
      { asset: { version: '2.0' }, extensionsRequired: 123 },
      { asset: { version: '2.0' }, nodes: [null], meshes: [] },
      { asset: { version: '2.0' }, materials: [null], nodes: [], meshes: [] },
      { asset: { version: '2.0' }, nodes: [{ mesh: 0 }], meshes: [{ primitives: null }] },
      { asset: { version: '2.0' }, nodes: [{ translation: 'abc' }], meshes: [] },
      { asset: { version: '2.0' }, accessors: baseAcc, bufferViews: baseBv, materials: [], nodes: [{ mesh: 0 }], meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 'constructor' }] }] },
    ]) {
      expect(() => loadGLBToMeshData(packGlb(JSON.stringify(bad), bin))).toThrow(/^GLB:/);
    }
    const bigPos = new Float32Array(2997), bigBin = new Uint8Array(bigPos.buffer);
    const bombDoc = { asset: { version: '2.0' }, bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: bigBin.byteLength }], accessors: [{ bufferView: 0, componentType: 5126, count: 999, type: 'VEC3' as const }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }], nodes: Array.from({ length: 25_000 }, () => ({ mesh: 0 })) };
    expect(() => parseGLBToMeshData(bombDoc, bigBin)).toThrow(/memory budget/);
    const hugePos = new Float32Array([0, 0, 0, 1e20, 0, 0, 0, 1e20, 0]), hugeBin = new Uint8Array(hugePos.buffer);
    const flat = parseGLBToMeshData({ asset: { version: '2.0' }, bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: hugeBin.byteLength }], accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }], nodes: [{ mesh: 0 }] }, hugeBin);
    expect(flat[0].normals.every(Number.isFinite)).toBe(true);
    const wPos = new Float32Array([0, 0, 0, 20, 0, 0, 0, 20, 0, 0, 0, 1, 1, 0, 0]), wIdx = new Uint32Array([0, 1, 2, 0, 3, 4]);
    const wBin = new Uint8Array(wPos.byteLength + wIdx.byteLength); wBin.set(new Uint8Array(wPos.buffer), 0); wBin.set(new Uint8Array(wIdx.buffer), wPos.byteLength);
    const weighted = parseGLBToMeshData({ asset: { version: '2.0' }, bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: wPos.byteLength }, { buffer: 0, byteOffset: wPos.byteLength, byteLength: wIdx.byteLength }], accessors: [{ bufferView: 0, componentType: 5126, count: 5, type: 'VEC3' }, { bufferView: 1, componentType: 5125, count: 6, type: 'SCALAR' }], meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }], nodes: [{ mesh: 0 }] }, wBin);
    expect(weighted[0].normals[2]).toBeGreaterThan(0.999); expect(weighted[0].normals[1]).toBeLessThan(0.01);
    expect(() => parseGLBToMeshData({ asset: { version: '2.0' }, bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: hugeBin.byteLength }], accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }], nodes: [{ mesh: 0, scale: [1e30, 1e30, 1e30] }] }, hugeBin)).toThrow(/non-finite/);
    expect(() => parseGLBToMeshData({ asset: { version: '2.0' }, bufferViews: baseBv, accessors: baseAcc, meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }], nodes: [{ translation: [1e308, 0, 0], children: [1] }, { translation: [1e308, 0, 0], mesh: 0 }] }, bin)).toThrow(/non-finite/);
  });

  it('rejects unknown GeometryChunkFlags, non-finite chunk AABBs, and head.meshCount mismatch', async () => {
    const section = await buildGeometrySectionV13([baseMesh()], baseCoord(), { compress: false });
    const head = openGeometryChunksV13(section, 0, FORMAT_VERSION);
    const entryStart = 4 + head.headLength - 44;
    const badFlags = section.slice(0); new DataView(badFlags).setUint32(entryStart + 40, 0xdead0004, true);
    expect(() => openGeometryChunksV13(badFlags, 0, FORMAT_VERSION)).toThrow(/unknown flags/);
    const badCount = section.slice(0); new DataView(badCount).setUint32(4, 99, true);
    expect(() => openGeometryChunksV13(badCount, 0, FORMAT_VERSION)).toThrow(/chunks sum to/);
    const badAabb = section.slice(0); new DataView(badAabb).setFloat32(entryStart, Number.NaN, true);
    expect(() => openGeometryChunksV13(badAabb, 0, FORMAT_VERSION)).toThrow(/non-finite AABB/);
  });
});
