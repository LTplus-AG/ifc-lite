/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * v13 chunked geometry section (issue #1682, phase 4).
 *
 * Layout (all offsets little-endian, relative to the geometry SECTION start):
 *   headLength: u32                      // byte length of everything below
 *                                        // up to (not incl.) the first chunk
 *   meshCount: u32
 *   totalVertices: u32
 *   totalTriangles: u32
 *   coordinateInfo                       // unchanged, variable length
 *   sourceIndexPool (v19+)              // count + length-prefixed u32 arrays
 *   chunkCount: u32
 *   directory: chunkCount × 44 bytes {
 *     aabbMin f32×3, aabbMax f32×3,      // world AABB of the chunk
 *     byteOffset u32,                    // chunk record, rel. section start
 *     byteLength u32,                    // STORED length (compressed if so)
 *     uncompressedLength u32,
 *     meshCount u32,
 *     flags u32                          // GeometryChunkFlags
 *   }
 *   ...chunk records at their byteOffsets
 *
 * A chunk record is a plain concatenation of per-mesh records (identical
 * versioned layout — see geometry.ts writeMeshRecord), followed (v29+, flag
 * `CompactRows`) by the compact rows of its compact meshes (geometry-compact.ts),
 * optionally deflate-raw compressed. Chunks are spatially coherent (grid cell of origin + first
 * vertex, soft byte cap; a mesh never splits), so a streamed reader paints
 * coherent regions and a future evict-to-disk residency layer can re-read
 * one chunk without touching the rest.
 */

import { FORMAT_VERSION } from '../types.js';
import { collectSourcePool, writeSourcePool, readSourcePool } from './appearance-provenance.js';
import type { MeshData, CoordinateInfo } from '@ifc-lite/geometry';
import { ArrayArena, BufferWriter, BufferReader } from '../utils/buffer-utils.js';
import {
  GEOMETRY_CHUNK_COMPRESS_MIN_BYTES,
  GeometryChunkFlags,
  type GeometryChunkInfo,
} from '../types.js';
import {
  validateMeshes,
  writeMeshRecord,
  readMeshRecord,
} from './geometry.js';
import { readCoordinateInfo, writeCoordinateInfo } from './coordinate-info.js';
import { validateGeometryDirectory } from './geometry-directory.js';
import { adoptCompactRows, readCompactBlock, storableMeshes, writeCompactBlock } from './geometry-compact.js';
import { chunkAabb, groupMeshesIntoChunks } from './geometry-chunk-layout.js';
export { groupMeshesIntoChunks } from './geometry-chunk-layout.js';

// 6×f32 AABB (24) + 5×u32 (offset, length, uncompressed, meshCount, flags).
const DIRECTORY_ENTRY_BYTES = 44;

/** Parsed head of a v13 geometry section. */
export interface GeometryHead {
  /** Byte length of the head that FOLLOWS the `headLength` field itself. The
   *  first chunk record therefore starts at `4 + headLength`, which is the
   *  only external anchor available for chunk 0's declared offset — a
   *  consistent-with-predecessor loop cannot anchor element 0. */
  headLength: number;
  meshCount: number;
  totalVertices: number;
  totalTriangles: number;
  coordinateInfo: CoordinateInfo;
  chunks: GeometryChunkInfo[];
}

import { chooseStoredGeometryChunk, inflateRaw, MAX_UNCOMPRESSED_CHUNK_BYTES } from './geometry-codec.js';
import { GeometryCompressionSession } from '../workers/geometry-compression-client.js';
export { deflateRaw, inflateRaw } from './geometry-codec.js';

const KNOWN_CHUNK_FLAGS = GeometryChunkFlags.DeflateRaw | GeometryChunkFlags.CompactRows;

// ─── write ────────────────────────────────────────────────────────────────

/**
 * Build the complete v13 geometry section buffer. Async because per-chunk
 * compression uses the (browser/Node-native) CompressionStream.
 */
export async function buildGeometrySectionV13(
  meshes: MeshData[],
  coordinateInfo: CoordinateInfo,
  options: { compress?: boolean; compressInWorker?: boolean; onOrder?: (meshes: readonly MeshData[]) => void } = {}
): Promise<ArrayBuffer> {
  const compress = options.compress ?? true;
  const stored = storableMeshes(meshes);
  const { validMeshes, actualTotalVertices, actualTotalTriangles } = validateMeshes(stored);
  const pool = collectSourcePool(validMeshes);
  const groups = groupMeshesIntoChunks(validMeshes, undefined, pool);
  // The order names the caller's meshes: a moved compact mesh's stored f32 copy reports as the live mesh it stands for.
  const live = stored === meshes ? null : new Map(stored.map((mesh, i) => [mesh, meshes[i]]));
  options.onOrder?.(live ? groups.flat().map((mesh) => live.get(mesh)!) : groups.flat());

  // Serialize (and optionally compress) every chunk record. Concurrency is
  // BOUNDED: a large model produces hundreds of chunks, and an unbounded
  // Promise.all would hold every raw + compressed buffer plus a
  // CompressionStream alive simultaneously — a needless memory spike during
  // the (background) cache write.
  const CHUNK_BUILD_CONCURRENCY = 4;
  type BuiltRecord = {
    bytes: Uint8Array;
    uncompressedLength: number;
    meshCount: number;
    flags: GeometryChunkFlags;
    aabb: { min: [number, number, number]; max: [number, number, number] };
  };
  const session = options.compressInWorker ? new GeometryCompressionSession() : undefined;
  const buildRecord = async (group: MeshData[]): Promise<BuiltRecord> => {
    const w = new BufferWriter(64 * 1024);
    for (const mesh of group) writeMeshRecord(w, mesh, pool);
    const compactRows = group.some((mesh) => mesh.compact !== undefined);
    if (compactRows) writeCompactBlock(w, group); // v29: the rows of the group's compact meshes
    const raw = new Uint8Array(w.build());
    // Worker compression transfers raw.buffer; save this before detachment.
    const uncompressedLength = raw.byteLength;
    let bytes: Uint8Array<ArrayBufferLike> = raw;
    let flags = compactRows ? GeometryChunkFlags.CompactRows : GeometryChunkFlags.None;
    if (compress && uncompressedLength >= GEOMETRY_CHUNK_COMPRESS_MIN_BYTES && uncompressedLength <= MAX_UNCOMPRESSED_CHUNK_BYTES) {
      const stored = await (session ? session.compress(raw) : chooseStoredGeometryChunk(raw));
      bytes = stored.bytes;
      if (stored.compressed) flags |= GeometryChunkFlags.DeflateRaw;
    }
    return {
      bytes,
      uncompressedLength,
      meshCount: group.length,
      flags,
      aabb: chunkAabb(group),
    };
  };
  const records: BuiltRecord[] = new Array(groups.length);
  try {
    for (let i = 0; i < groups.length; i += CHUNK_BUILD_CONCURRENCY) {
      const slice = groups.slice(i, i + CHUNK_BUILD_CONCURRENCY);
      const built = await Promise.all(slice.map(buildRecord));
      for (let j = 0; j < built.length; j++) records[i + j] = built[j];
    }
  } finally {
    session?.close();
  }

  // Head: counts + coordinateInfo + directory. Directory offsets need the
  // head length, which needs the coordinateInfo length — write the variable
  // part once to measure it.
  const headBody = new BufferWriter(16 * 1024);
  headBody.writeUint32(validMeshes.length);
  headBody.writeUint32(actualTotalVertices);
  headBody.writeUint32(actualTotalTriangles);
  writeCoordinateInfo(headBody, coordinateInfo);
  writeSourcePool(headBody, pool);
  headBody.writeUint32(records.length);
  const headLength = headBody.position + records.length * DIRECTORY_ENTRY_BYTES;

  let offset = 4 + headLength; // headLength field itself + head
  const finalWriter = new BufferWriter(offset + records.reduce((s, r) => s + r.bytes.byteLength, 0));
  finalWriter.writeUint32(headLength);
  finalWriter.writeBytes(new Uint8Array(headBody.build()));
  for (const r of records) {
    finalWriter.writeFloat32(r.aabb.min[0]);
    finalWriter.writeFloat32(r.aabb.min[1]);
    finalWriter.writeFloat32(r.aabb.min[2]);
    finalWriter.writeFloat32(r.aabb.max[0]);
    finalWriter.writeFloat32(r.aabb.max[1]);
    finalWriter.writeFloat32(r.aabb.max[2]);
    finalWriter.writeUint32(offset);
    finalWriter.writeUint32(r.bytes.byteLength);
    finalWriter.writeUint32(r.uncompressedLength);
    finalWriter.writeUint32(r.meshCount);
    finalWriter.writeUint32(r.flags);
    offset += r.bytes.byteLength;
  }
  for (const r of records) {
    finalWriter.writeBytes(r.bytes);
  }
  return finalWriter.build();
}

// ─── read ─────────────────────────────────────────────────────────────────

/** Parse the v13 geometry head; `reader` must be positioned at the geometry
 *  section start. Cheap: never touches chunk records. */
export function readGeometryHeadV13(reader: BufferReader, version: number = FORMAT_VERSION): GeometryHead {
  const start = reader.position;
  const headLength = reader.readUint32();
  const meshCount = reader.readUint32();
  const totalVertices = reader.readUint32();
  const totalTriangles = reader.readUint32();
  const coordinateInfo = readCoordinateInfo(reader, version);
  const appearanceSources = version >= 19 ? readSourcePool(reader, meshCount, start + 4 + headLength) : undefined;
  const chunkCount = reader.readUint32();
  const chunks: GeometryChunkInfo[] = [];
  for (let i = 0; i < chunkCount; i++) {
    chunks.push({
      ...(appearanceSources ? { appearanceSources } : {}),
      aabbMin: [reader.readFloat32(), reader.readFloat32(), reader.readFloat32()],
      aabbMax: [reader.readFloat32(), reader.readFloat32(), reader.readFloat32()],
      byteOffset: reader.readUint32(),
      byteLength: reader.readUint32(),
      uncompressedLength: reader.readUint32(),
      meshCount: reader.readUint32(),
      flags: reader.readUint32(),
    });
  }
  return { headLength, meshCount, totalVertices, totalTriangles, coordinateInfo, chunks };
}

/** Inflates a stored deflate-raw chunk to its `rawLength`-byte record; the default runs on the calling thread. */
export type ChunkInflate = (stored: Uint8Array, rawLength: number) => Promise<Uint8Array>;
const inflateHere: ChunkInflate = (stored, rawLength) => inflateRaw(stored, rawLength);

/** How a chunk decode inflates and allocates the meshes' arrays. */
export interface ChunkDecodeOptions {
  /** Where compressed chunks inflate, e.g. a worker pool on a cache hit (`ChunkInflatePool`). Default: this thread. */
  inflate?: ChunkInflate;
  /**
   * Copy mesh `positions`, `normals` and `indices` into shared, aligned blocks of up to ~1 MiB (`ArrayArena`),
   * one allocation per block. Default `false`: every array owns its buffer. With `true`, an array is a VIEW
   * into a block other meshes of the chunk share: read it through the view; never transfer or reinterpret its
   * `.buffer` (that detaches or exposes the other meshes); copy (`array.slice()`) to hand one mesh's arrays on.
   */
  sharedArena?: boolean;
}

/**
 * Decode one chunk record's stored bytes into meshes. Arrays own their buffers unless `sharedArena`.
 * The fourth argument is the options, or (as before) just the inflate function.
 */
export async function decodeGeometryChunk(
  stored: Uint8Array,
  info: GeometryChunkInfo,
  version: number,
  how: ChunkDecodeOptions | ChunkInflate = {},
): Promise<MeshData[]> {
  if (info.flags & ~KNOWN_CHUNK_FLAGS) {
    throw new Error(`Invalid cache: geometry chunk has unknown flags 0x${info.flags.toString(16)}`);
  }
  if ((info.flags & GeometryChunkFlags.CompactRows) && version < 29) {
    throw new Error(`Invalid cache: a v${version} chunk claims compact rows (v29+)`);
  }
  const isCompressed = (info.flags & GeometryChunkFlags.DeflateRaw) !== 0;
  if (!Number.isSafeInteger(info.uncompressedLength) || info.uncompressedLength < 0 || (isCompressed && info.uncompressedLength > MAX_UNCOMPRESSED_CHUNK_BYTES)) {
    throw new Error(`Invalid cache: chunk uncompressedLength ${info.uncompressedLength} exceeds limit ${MAX_UNCOMPRESSED_CHUNK_BYTES}`);
  }
  const options: ChunkDecodeOptions = typeof how === 'function' ? { inflate: how } : how;
  const inflate = options.inflate ?? inflateHere;
  const raw = isCompressed ? await inflate(stored, info.uncompressedLength) : stored;
  if (raw.byteLength !== info.uncompressedLength) {
    throw new Error(`Invalid cache: chunk decoded to ${raw.byteLength} bytes, directory says ${info.uncompressedLength}`);
  }
  // BufferReader wants an exact ArrayBuffer; raw may be a view.
  const buffer = raw.byteOffset === 0 && raw.byteLength === raw.buffer.byteLength
    ? raw.buffer
    : raw.slice().buffer;
  const reader = new BufferReader(buffer as ArrayBuffer);
  // Opt-in: mesh arrays share arena blocks (one allocation per ~1 MiB, not three per mesh).
  if (options.sharedArena) reader.arena = new ArrayArena(raw.byteLength); // blocks no larger than the chunk's arrays
  const meshes: MeshData[] = [];
  for (let i = 0; i < info.meshCount; i++) {
    meshes.push(readMeshRecord(reader, version, i, info.appearanceSources));
  }
  const compactPayloads = info.flags & GeometryChunkFlags.CompactRows ? readCompactBlock(reader, meshes) : [];
  // `meshCount` and `uncompressedLength` are two independently-corruptible
  // directory fields; a lying pair (meshCount inflated, uncompressedLength
  // adjusted to match a byteLength that swallowed a NEIGHBOURING chunk's
  // bytes — see readChunk's bounds check) would otherwise let this loop
  // silently decode the next chunk's real mesh records as if they belonged
  // to this one, duplicating that geometry under two chunks with no error.
  // Requiring the reader to land exactly on `raw`'s end closes that: valid
  // records always consume the whole (decompressed) chunk record exactly.
  if (reader.position !== raw.byteLength) {
    throw new Error(
      `Invalid cache: chunk claims ${info.meshCount} mesh record(s) but consumed ${reader.position} of ${raw.byteLength} bytes`,
    );
  }
  await adoptCompactRows(meshes, compactPayloads); // compact shells: the renderer pages them; nothing decodes them here
  return meshes;
}

/**
 * Incremental access to a v13 geometry section inside a fully loaded cache
 * buffer. `sectionOffset` is the Geometry section's absolute offset (from
 * the section table). A future evict-to-disk layer swaps the buffer for a
 * Blob and turns the subarray into a slice() read — the head/chunk contract
 * is already shaped for that.
 */
export function openGeometryChunksV13(
  buffer: ArrayBuffer,
  sectionOffset: number,
  version: number,
  /** Where compressed chunks inflate and how `readChunk` allocates mesh arrays (see `ChunkDecodeOptions`; default: this thread, owned buffers). */
  options: ChunkDecodeOptions = {},
  sectionSize?: number,
): GeometryHead & { readChunk(index: number): Promise<MeshData[]> } {
  const reader = sectionSize !== undefined
    ? new BufferReader(buffer, sectionOffset, sectionSize)
    : new BufferReader(buffer);
  if (sectionSize === undefined) reader.position = sectionOffset;
  const head = readGeometryHeadV13(reader, version);
  // `reader.position` here is a STRUCTURAL fact: it's where the parse of
  // meshCount/totalVertices/totalTriangles/coordinateInfo/chunkCount/
  // directory actually landed, none of which depend on `head.headLength`.
  // `head.headLength` itself is just an on-disk declared field, read but
  // never used to seek — so it can disagree with the true head size without
  // the parse above ever noticing.
  const actualHeadEnd = sectionSize !== undefined ? reader.position : reader.position - sectionOffset;
  const bytes = new Uint8Array(buffer);
  const sectionEnd = sectionSize !== undefined ? sectionOffset + sectionSize : bytes.length;

  validateGeometryDirectory(head, actualHeadEnd, version, sectionSize);

  return {
    ...head,
    readChunk(index: number): Promise<MeshData[]> {
      const info = head.chunks[index];
      if (!info) return Promise.reject(new Error(`chunk index ${index} out of range (${head.chunks.length})`));
      const start = sectionOffset + info.byteOffset;
      const end = start + info.byteLength;
      // `Uint8Array.subarray` SATURATES instead of throwing when a range
      // runs past the buffer, so a corrupt/truncated directory entry would
      // otherwise silently hand `decodeGeometryChunk` fewer bytes than
      // declared instead of failing loudly — the same shape as the
      // packed-geometry pool and LAS strided-read bugs.
      if (end > sectionEnd) {
        return Promise.reject(new Error(
          `Invalid cache: geometry chunk ${index} range [${start}, ${end}) exceeds buffer length ${sectionEnd}`,
        ));
      }
      return decodeGeometryChunk(bytes.subarray(start, end), info, version, options);
    },
  };
}

/** Full sequential decode of a v13 geometry section (the legacy-shaped result). */
export async function readGeometryV13(
  buffer: ArrayBuffer,
  sectionOffset: number,
  version: number,
  options: ChunkDecodeOptions = {},
  sectionSize?: number,
): Promise<{ meshes: MeshData[]; totalVertices: number; totalTriangles: number; coordinateInfo: CoordinateInfo }> {
  const open = openGeometryChunksV13(buffer, sectionOffset, version, options, sectionSize);
  const meshes: MeshData[] = [];
  for (let i = 0; i < open.chunks.length; i++) {
    meshes.push(...await open.readChunk(i));
  }
  return {
    meshes,
    totalVertices: open.totalVertices,
    totalTriangles: open.totalTriangles,
    coordinateInfo: open.coordinateInfo,
  };
}
