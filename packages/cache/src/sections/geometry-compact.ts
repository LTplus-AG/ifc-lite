/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * v29 compact rows of a geometry chunk.
 *
 * A compact mesh (`MeshData.compact`, `@ifc-lite/geometry` compact-geometry.ts) keeps its triangles
 * only as the renderer's 12-byte quantized records and mesh-local u16 indices. The cache stores them
 * as they are: its mesh record carries no vertex or index (reading the f32 arrays of a compact mesh
 * would decode it), and the chunk's mesh records are followed by this block, which holds the rows of
 * the chunk's compact meshes. A reopen gets compact meshes back, so the renderer pages them as on the
 * load that wrote them, and nothing decodes them on the way.
 *
 * Layout, after the mesh records of a chunk flagged `GeometryChunkFlags.CompactRows` (only a chunk with a
 * compact mesh is; every other chunk is byte-identical to v28). Every array is a plain little-endian copy:
 *   payloadCount: u32
 *   per payload (rows that share the same optional columns):
 *     flags u32                           // COMPACT_* below
 *     rowCount u32, vertexCount u32, indexCount u32
 *     records    u8[vertexCount * 12]
 *     indices    u16[indexCount]
 *     table      u32[rowCount * 7]        // column 0: the mesh's index IN THIS CHUNK; starts re-based
 *     windows    f64[rowCount * 3]
 *     bounds     f64[rowCount * 6]
 *     cells      i32[rowCount * 3]
 *     anchors    f64[rowCount * 3]        // COMPACT_ANCHORS
 *     lodNormals f32[vertexCount * 3]     // COMPACT_LOD_NORMALS
 */

import type { MeshData } from '@ifc-lite/geometry';
import {
  adoptCompactMeshes,
  COMPACT_RECORD_BYTES,
  compactMeshBounds,
  compactRow,
  copyMeshShell,
  loadCompactGeometry,
  materializeCompactMesh,
  type CompactPayload,
} from '@ifc-lite/geometry/compact';
import type { BufferReader, BufferWriter } from '../utils/buffer-utils.js';

/** u32 columns per table row (`COMPACT_TABLE_STRIDE` in @ifc-lite/geometry). */
const STRIDE = 7;
const COMPACT_NORMAL_MODES = 1;
const COMPACT_ANCHORS = 2;
const COMPACT_LOD_NORMALS = 4;
const KNOWN_FLAGS = COMPACT_NORMAL_MODES | COMPACT_ANCHORS | COMPACT_LOD_NORMALS;
/** A row's vertices are page-local u16 nodes: at most 65,536 (the encoder refuses a larger mesh). */
const MAX_ROW_VERTICES = 0x10000;

function flagsOf(payload: CompactPayload): number {
  return (payload.normalModes ? COMPACT_NORMAL_MODES : 0) | (payload.anchors ? COMPACT_ANCHORS : 0) | (payload.lodNormals ? COMPACT_LOD_NORMALS : 0);
}

/** Bytes a compact mesh's row adds to its chunk's block: the soft chunk cap budgets them with its record. */
export function compactRowByteLength(mesh: MeshData): number {
  const ref = mesh.compact;
  if (!ref) return 0;
  const { vertexCount, indexCount } = compactRow(ref);
  const lod = ref.payload.lodNormals ? vertexCount * 12 : 0;
  return vertexCount * COMPACT_RECORD_BYTES + indexCount * 2 + STRIDE * 4 + 12 * 8 + 12 + (ref.payload.anchors ? 24 : 0) + lod;
}

/** A compact mesh's vertex and triangle counts, read from its row (its f32 arrays would decode it). */
export function compactCounts(mesh: MeshData): { vertices: number; triangles: number } | null {
  if (!mesh.compact) return null;
  const { vertexCount, indexCount } = compactRow(mesh.compact);
  return { vertices: vertexCount, triangles: indexCount / 3 };
}

/** A compact mesh's anchor for spatial chunking (its first source vertex, as the f32 path takes it), else null. */
export function compactAnchor(mesh: MeshData): [number, number, number] | null {
  const ref = mesh.compact;
  if (!ref) return null;
  const a = ref.payload.anchors;
  const box = compactMeshBounds(mesh)!;
  if (!a) return [box[0], box[1], box[2]];
  // The anchor is in the frame the records were adopted under: a mesh moved since shifts it as its box.
  const r = ref.row * 3, shift = (axis: number) => (mesh.origin?.[axis] ?? 0) - (ref.origin?.[axis] ?? 0);
  return [a[r] + shift(0), a[r + 1] + shift(1), a[r + 2] + shift(2)];
}

/** A compact mesh's world box `[min, max]`, without decoding it; null for an f32 mesh. */
export function compactWorldBounds(mesh: MeshData): { min: [number, number, number]; max: [number, number, number] } | null {
  const box = compactMeshBounds(mesh);
  return box && { min: [box[0], box[1], box[2]], max: [box[3], box[4], box[5]] };
}

function moved(mesh: MeshData): boolean {
  const now = mesh.origin, then = mesh.compact?.origin;
  return !!mesh.compact && [0, 1, 2].some((axis) => (now?.[axis] ?? 0) !== (then?.[axis] ?? 0));
}

/**
 * The meshes as stored: a compact mesh moved since its records were adopted (its `origin` changed) is stored as
 * an f32 copy, since its records, windows and bounds stay in the frame they were adopted in. The live mesh is untouched.
 */
export function storableMeshes(meshes: MeshData[]): MeshData[] {
  if (!meshes.some(moved)) return meshes;
  return meshes.map((mesh) => {
    if (!moved(mesh)) return mesh;
    const copy = copyMeshShell(mesh);
    materializeCompactMesh(copy);
    delete copy.appearanceSource; // the decode is re-welded: no provenance maps onto it (the live mesh keeps its own)
    return copy;
  });
}

/** Write the block for `chunk` (its meshes in record order). */
export function writeCompactBlock(writer: BufferWriter, chunk: readonly MeshData[]): void {
  const groups = new Map<number, number[]>();
  chunk.forEach((mesh, index) => {
    if (!mesh.compact) return;
    const flags = flagsOf(mesh.compact.payload);
    const list = groups.get(flags);
    if (list) list.push(index); else groups.set(flags, [index]);
  });
  writer.writeUint32(groups.size);
  for (const [flags, members] of groups) {
    const rows = members.map((index) => ({ index, ref: chunk[index].compact!, row: compactRow(chunk[index].compact!) }));
    const vertexCount = rows.reduce((sum, r) => sum + r.row.vertexCount, 0);
    const indexCount = rows.reduce((sum, r) => sum + r.row.indexCount, 0);
    writer.writeUint32(flags);
    writer.writeUint32(rows.length);
    writer.writeUint32(vertexCount);
    writer.writeUint32(indexCount);
    for (const { ref, row } of rows) {
      writer.writeBytes(ref.payload.records.subarray(row.vertexStart * COMPACT_RECORD_BYTES, (row.vertexStart + row.vertexCount) * COMPACT_RECORD_BYTES));
    }
    for (const { ref, row } of rows) writer.writeTypedArray(ref.payload.indices.subarray(row.indexStart, row.indexStart + row.indexCount));
    let vertexStart = 0, indexStart = 0;
    for (const { index, row } of rows) {
      for (const value of [index, vertexStart, row.vertexCount, indexStart, row.indexCount, row.level, row.sourceVertexCount]) writer.writeUint32(value);
      vertexStart += row.vertexCount;
      indexStart += row.indexCount;
    }
    const column = (pick: (ref: (typeof rows)[number]['ref']) => ArrayLike<number> | undefined, width: number, write: (value: number) => void) => {
      for (const { ref } of rows) {
        const values = pick(ref)!;
        for (let k = 0; k < width; k++) write(values[ref.row * width + k]);
      }
    };
    column((ref) => ref.payload.windows, 3, (v) => writer.writeFloat64(v));
    column((ref) => ref.payload.bounds, 6, (v) => writer.writeFloat64(v));
    column((ref) => ref.payload.cells, 3, (v) => writer.writeInt32(v));
    if (flags & COMPACT_ANCHORS) column((ref) => ref.payload.anchors, 3, (v) => writer.writeFloat64(v));
    if (flags & COMPACT_LOD_NORMALS) {
      for (const { ref, row } of rows) writer.writeTypedArray(ref.payload.lodNormals!.subarray(row.vertexStart * 3, (row.vertexStart + row.vertexCount) * 3));
    }
  }
}

const invalid = (why: string) => new Error(`Invalid cache: compact rows ${why}; rebuild this cache.`);

/**
 * Read the block after `meshes` (the chunk's mesh records) and tag each compact mesh with its row,
 * as a geometry worker tags a batch (`CompactWireRef`). Returns the payloads, empty for none.
 */
export function readCompactBlock(reader: BufferReader, meshes: readonly MeshData[]): CompactPayload[] {
  const payloadCount = reader.readUint32();
  if (payloadCount === 0 || payloadCount > meshes.length) throw invalid(`claim ${payloadCount} payloads for ${meshes.length} meshes`);
  const payloads: CompactPayload[] = [];
  const tagged = new Uint8Array(meshes.length);
  for (let p = 0; p < payloadCount; p++) {
    const flags = reader.readUint32();
    if (flags & ~KNOWN_FLAGS) throw invalid(`have unknown flags 0x${flags.toString(16)}`);
    const rowCount = reader.readUint32();
    const vertexCount = reader.readUint32();
    const indexCount = reader.readUint32();
    if (rowCount === 0 || rowCount > meshes.length || vertexCount > rowCount * MAX_ROW_VERTICES || indexCount % 3 !== 0) {
      throw invalid(`claim ${rowCount} rows, ${vertexCount} vertices, ${indexCount} indices`);
    }
    const records = reader.readUint8Array(vertexCount * COMPACT_RECORD_BYTES);
    const indices = reader.readUint16Array(indexCount);
    const table = reader.readUint32Array(rowCount * STRIDE);
    const windows = reader.readFloat64Array(rowCount * 3);
    const bounds = reader.readFloat64Array(rowCount * 6);
    const cells = reader.readInt32Array(rowCount * 3);
    const anchors = flags & COMPACT_ANCHORS ? reader.readFloat64Array(rowCount * 3) : undefined;
    const lodNormals = flags & COMPACT_LOD_NORMALS ? reader.readFloat32Array(vertexCount * 3) : undefined;
    for (const values of [windows, bounds, anchors ?? []]) {
      for (let i = 0; i < values.length; i++) if (!Number.isFinite(values[i])) throw invalid('hold a non-finite value');
    }
    // The encoder seeds each LOD normal with +Infinity and keeps it where no triangle names the vertex: only NaN is foreign.
    if (lodNormals) for (let i = 0; i < lodNormals.length; i++) if (Number.isNaN(lodNormals[i])) throw invalid('hold a NaN normal');
    for (let row = 0; row < rowCount; row++) {
      const t = row * STRIDE;
      const [index, vStart, vCount, iStart, iCount, level, sourceVertices] = table.subarray(t, t + STRIDE);
      const mesh = meshes[index];
      if (!mesh || tagged[index] || mesh.positions.length !== 0 || mesh.indices.length !== 0) throw invalid(`name mesh ${index} twice, or one with f32 geometry`);
      if (vCount === 0 || vCount > MAX_ROW_VERTICES || vStart + vCount > vertexCount || iCount % 3 !== 0 || iStart + iCount > indexCount
        || level > 31 || sourceVertices === 0) throw invalid(`row ${row} is out of range`);
      for (let i = iStart; i < iStart + iCount; i++) if (indices[i] >= vCount) throw invalid(`row ${row} indexes past its vertices`);
      tagged[index] = 1;
      (mesh as { compact?: unknown }).compact = { batch: payloads.length, row };
    }
    const payload: CompactPayload = { records, indices, table, windows, bounds, cells };
    if (flags & COMPACT_NORMAL_MODES) payload.normalModes = true;
    if (anchors) payload.anchors = anchors;
    if (lodNormals) payload.lodNormals = lodNormals;
    payloads.push(payload);
  }
  return payloads;
}

/** Turn the tagged meshes into compact shells over `payloads` (loads the record code on first use). */
export async function adoptCompactRows(meshes: readonly MeshData[], payloads: readonly CompactPayload[]): Promise<void> {
  if (payloads.length === 0) return;
  await loadCompactGeometry();
  adoptCompactMeshes(meshes, payloads);
}
