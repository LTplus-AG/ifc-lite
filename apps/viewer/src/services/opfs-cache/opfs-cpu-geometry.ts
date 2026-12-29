/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { decodeGeometryChunk, buildGeometrySectionV13, FORMAT_VERSION, openGeometryChunksV13 } from '@ifc-lite/cache';
import { yieldToTask } from '@ifc-lite/data';
import type { CoordinateInfo, MeshData } from '@ifc-lite/geometry';
import { meshVertexCount } from '@ifc-lite/geometry/compact';
import { isOutOfMemory } from './out-of-memory.js';
import type { StoredReadOptions } from './opfs-analysis-backing.js';
import {
  OPFS_SNAPSHOT_FORMAT_VERSION,
  checksumPayload, HEADER_BYTES, unpackFrameTable, OPFS_CACHE_ROOT_DIR,
  packFramedSection,
  PayloadPacker,
  type PayloadRef,
  unpackFramedSection,
  validPayloadRef,
} from './opfs-format.js';

const CPU_MESH_MAGIC = 0x4d434649; // IFCM

interface CpuGeometryTable {
  payloadBytes: number;
  geometryVersion: number;
  owners: PayloadRef;
  ownersChecksum: number;
  headBytes: number;
  headChecksum: number;
  chunkChecksums: number[];
  /** Per-vertex entity ownership for colour-merged or tagged meshes, indexed in chunk-emitted mesh order. */
  entityIds?: Array<[meshIndex: number, ref: PayloadRef]>;
}

/** The normal compact-aware geometry codec, read only by tools that need CPU triangles. */
export async function encodeOpfsCpuGeometry(meshes: readonly MeshData[], coordinateInfo: CoordinateInfo): Promise<ArrayBuffer> {
  let ordered: readonly MeshData[] = meshes;
  const geometry = await buildGeometrySectionV13([...meshes], coordinateInfo, {
    compressInWorker: true,
    onOrder: (emitted) => { ordered = emitted; },
  });
  const section = openGeometryChunksV13(geometry, 0, FORMAT_VERSION);
  if (section.meshCount !== meshes.length || ordered.length !== meshes.length) {
    throw new Error('Cannot cache an incomplete CPU geometry section');
  }
  const packer = new PayloadPacker();
  packer.place(new Uint8Array(geometry));
  // Spatial chunking can reorder even the pieces of a single owner. Record
  // the input ordinal alongside the local id in emitted order.
  // Repeated references still represent distinct input slots.
  const ordinals = new Map<MeshData, number | number[]>();
  for (let i = meshes.length - 1; i >= 0; i--) {
    const previous = ordinals.get(meshes[i]);
    if (Array.isArray(previous)) previous.push(i);
    else ordinals.set(meshes[i], previous === undefined ? i : [previous, i]);
  }
  const owners = new Uint32Array(ordered.length * 2);
  const entityIds: Array<[number, PayloadRef]> = [];
  for (let i = 0; i < ordered.length; i++) {
    owners[2 * i] = ordered[i].expressId;
    const ordinal = ordinals.get(ordered[i]);
    const slot = Array.isArray(ordinal) ? ordinal.pop() : ordinal;
    if (slot === undefined) throw new Error('Missing OPFS CPU mesh ordinal');
    owners[2 * i + 1] = slot;
    const ids = ordered[i].entityIds;
    if (!ids || ids.length === 0) continue;
    const expectedVerts = meshVertexCount(ordered[i]);
    if (ids.length !== expectedVerts) {
      throw new Error(`Cannot cache mesh ${ordered[i].expressId}: entityIds length (${ids.length}) does not match vertex count (${expectedVerts})`);
    }
    entityIds.push([i, packer.place(ids)]);
  }
  const headBytes = 4 + section.headLength;
  return packFramedSection(
    CPU_MESH_MAGIC,
    OPFS_SNAPSHOT_FORMAT_VERSION,
    {
      geometryVersion: FORMAT_VERSION, ...(entityIds.length > 0 ? { entityIds } : {}),
      owners: packer.place(owners), ownersChecksum: checksumPayload(owners.buffer, 0, owners.byteLength),
      headBytes, headChecksum: checksumPayload(geometry, 0, headBytes),
      chunkChecksums: section.chunks.map(chunk => checksumPayload(geometry, chunk.byteOffset, chunk.byteLength)),
    },
    packer,
  );
}

/** How long decoding may hold the main thread before the page, and a cancel, get a turn. */
const DECODE_SLICE_MS = 40;

/** The worker verifies the payload checksum before transferring the buffer. */
export async function decodeOpfsCpuGeometry(buffer: ArrayBuffer, meshCount: number, { signal, onProgress }: StoredReadOptions = {}): Promise<MeshData[]> {
  signal?.throwIfAborted();
  const decoded = unpackFramedSection<CpuGeometryTable>(
    buffer, CPU_MESH_MAGIC, OPFS_SNAPSHOT_FORMAT_VERSION, false,
  );
  if (!decoded || decoded.table.geometryVersion !== FORMAT_VERSION) throw new Error('Invalid OPFS CPU geometry frame');
  const section = openGeometryChunksV13(buffer, decoded.payloadStart, FORMAT_VERSION, { sharedArena: true });
  if (section.meshCount !== meshCount) throw new Error('Incomplete OPFS CPU geometry section');
  const meshes: MeshData[] = [];
  let sliceStart = performance.now();
  for (let i = 0; i < section.chunks.length; i++) {
    for (const mesh of await section.readChunk(i)) meshes.push(mesh);
    onProgress?.((i + 1) / section.chunks.length);
    if (performance.now() - sliceStart > DECODE_SLICE_MS) {
      await yieldToTask();
      sliceStart = performance.now();
    }
    signal?.throwIfAborted();
  }
  if (meshes.length !== meshCount) throw new Error('Incomplete OPFS CPU mesh list');
  const geometryEnd = section.chunks.reduce(
    (max, chunk) => Math.max(max, chunk.byteOffset + chunk.byteLength),
    4 + section.headLength,
  );
  const { owners, ownersChecksum } = decoded.table;
  if (!validPayloadRef(owners, decoded.payloadBytes, 4) || owners[0] < geometryEnd || owners[1] !== meshCount * 8 ||
      checksumPayload(buffer, decoded.payloadStart + owners[0], owners[1]) !== ownersChecksum) {
    throw new Error('Invalid OPFS CPU owner directory');
  }
  if (decoded.table.entityIds !== undefined) {
    if (!Array.isArray(decoded.table.entityIds)) throw new Error('Invalid OPFS CPU entityIds table');
    const seen = new Set<number>();
    for (const entry of decoded.table.entityIds) {
      if (!Array.isArray(entry) || entry.length !== 2) throw new Error('Invalid OPFS CPU entityIds entry');
      const [index, ref] = entry;
      if (!Number.isInteger(index) || index < 0 || index >= meshes.length || seen.has(index)
        || !validPayloadRef(ref, decoded.payloadBytes, 4) || ref[1] === 0 || ref[0] < geometryEnd || ref[0] + ref[1] > owners[0]) {
        throw new Error('Invalid OPFS CPU entityIds payload ref');
      }
      seen.add(index);
      const start = decoded.payloadStart + ref[0];
      const ids = new Uint32Array(buffer.slice(start, start + ref[1]));
      const expectedVerts = meshVertexCount(meshes[index]);
      if (ids.length !== expectedVerts) {
        throw new Error(`Invalid OPFS CPU entityIds length for mesh ${meshes[index].expressId}`);
      }
      meshes[index].entityIds = ids;
    }
  }
  // entityIds above are indexed by emitted slot. Only now restore the
  // original order used by fresh scans and the bounded owner reader.
  const directory = new Uint32Array(buffer, decoded.payloadStart + owners[0], meshCount * 2);
  const original = new Array<MeshData>(meshCount);
  for (let slot = 0; slot < meshCount; slot++) {
    const ordinal = directory[2 * slot + 1];
    if (directory[2 * slot] !== meshes[slot].expressId || ordinal >= meshCount || original[ordinal] !== undefined) {
      throw new Error('Invalid OPFS CPU mesh order');
    }
    original[ordinal] = meshes[slot];
  }
  return original;
}

export class CorruptOwnerGeometry extends Error {
  constructor(cause?: unknown) {
    super('Cannot verify the cached IFC surface. Reopen the IFC to rebuild it.', { cause });
  }
}

function ownerLimit() {
  return new Error('The cached IFC surface exceeds the scan read limit. Choose a smaller object.');
}

// Only classify failures inside the binary parser. Storage and permission
// errors from the asynchronous range reads must leave the generation intact.
function corruptData(error: unknown): never {
  if (isOutOfMemory(error) || (error instanceof DOMException && error.name !== 'DataError')) throw error;
  throw new CorruptOwnerGeometry(error);
}

// The caller reserves rawLength from the shared 64 MiB budget first.
// Feed small slices so a highly compressible record cannot expand the whole
// file into the decompressor's output queue before we see the first byte.
async function inflateOwnerChunk(stored: Uint8Array, rawLength: number): Promise<Uint8Array> {
  const output = new Uint8Array(rawLength);
  let offset = 0;
  const input = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      if (offset === stored.length) return controller.close();
      const part = stored.slice(offset, offset + 4096);
      offset += part.length;
      controller.enqueue(part);
    },
  });
  const reader = input.pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  let written = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return output.subarray(0, written);
      if (value.length > rawLength - written) {
        await reader.cancel();
        throw new Error('Inflated owner chunk exceeds its declared length');
      }
      output.set(value, written);
      written += value.length;
    }
  } finally {
    reader.releaseLock();
  }
}

// A snapshot directory has a unique generation UUID. Keep one immutable File
// throughout the read. Deletion/replacement invalidates its outstanding slices.
export async function readOpfsOwner(dirName: string, meshCount: number, owner: number): Promise<MeshData[]> {
  const root = await (await navigator.storage.getDirectory()).getDirectoryHandle(OPFS_CACHE_ROOT_DIR);
  const dir = await root.getDirectoryHandle(dirName);
  const file = await (await dir.getFileHandle('cpu.bin')).getFile();
  return decodeOpfsOwner(file, meshCount, owner);
}

/** Only the selected owner's chunks leave storage. Never fall back to reading
 * the entire CPU file. Bound metadata, compressed bytes and decoded work. */
export async function decodeOpfsOwner(file: {
  size: number;
  slice(start: number, end: number): { arrayBuffer(): Promise<ArrayBuffer> };
}, meshCount: number, owner: number): Promise<MeshData[]> {
  const invalid = () => new CorruptOwnerGeometry();
  let bytesLeft = 64 * 1024 * 1024;
  async function read(offset: number, size: number, checksum?: number) {
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(size) || size <= 0 ||
        offset + size > file.size) throw invalid();
    if (size > bytesLeft) throw ownerLimit();
    bytesLeft -= size;
    const bytes = await file.slice(offset, offset + size).arrayBuffer();
    if (bytes.byteLength !== size || (checksum !== undefined && checksumPayload(bytes, 0, size) !== checksum)) throw invalid();
    return bytes;
  }
  const prefix = new DataView(await read(0, HEADER_BYTES));
  const tableSize = prefix.getUint32(8, true);
  if (prefix.getUint32(0, true) !== CPU_MESH_MAGIC || prefix.getUint32(4, true) !== OPFS_SNAPSHOT_FORMAT_VERSION ||
      tableSize + HEADER_BYTES > file.size) throw invalid();
  if (tableSize > 8 * 1024 * 1024) throw ownerLimit();
  const frame = unpackFrameTable<CpuGeometryTable>(await read(0, HEADER_BYTES + tableSize), file.size,
    CPU_MESH_MAGIC, OPFS_SNAPSHOT_FORMAT_VERSION);
  if (!frame || frame.table.geometryVersion !== FORMAT_VERSION) throw invalid();
  const { table, payloadStart } = frame;
  if (!validPayloadRef(table.owners, table.payloadBytes, 4) || table.owners[1] !== meshCount * 8 ||
      !Number.isInteger(table.ownersChecksum) || !Number.isInteger(table.headChecksum)) throw invalid();
  const owners = new Uint32Array(await read(payloadStart + table.owners[0], table.owners[1], table.ownersChecksum));
  const seen = new Uint8Array(meshCount);
  for (let slot = 0; slot < meshCount; slot++) {
    const ordinal = owners[2 * slot + 1];
    if (ordinal >= meshCount || seen[ordinal]) throw invalid();
    seen[ordinal] = 1;
  }
  const header = await read(payloadStart, table.headBytes, table.headChecksum);
  let head: ReturnType<typeof openGeometryChunksV13>;
  try {
    head = openGeometryChunksV13(header, 0, FORMAT_VERSION);
  } catch (error) {
    corruptData(error);
  }
  if (head.meshCount !== meshCount || head.headLength + 4 !== table.headBytes ||
      !Array.isArray(table.chunkChecksums) || head.chunks.length !== table.chunkChecksums.length) throw invalid();
  const geometryEnd = head.chunks.reduce(
    (end, chunk) => Math.max(end, chunk.byteOffset + chunk.byteLength), table.headBytes,
  );
  if (geometryEnd > table.owners[0]) throw invalid();
  const tagged = new Set<number>();
  if (table.entityIds !== undefined && !Array.isArray(table.entityIds)) throw invalid();
  for (const entry of table.entityIds ?? []) {
    if (!Array.isArray(entry) || entry.length !== 2) throw invalid();
    const [slot, ref] = entry;
    if (!Number.isInteger(slot) || slot < 0 || slot >= meshCount || tagged.has(slot) ||
        !validPayloadRef(ref, table.payloadBytes, 4) || !ref[1] ||
        ref[0] < geometryEnd || ref[0] + ref[1] > table.owners[0]) throw invalid();
    tagged.add(slot);
  }
  let first = 0, rawLeft = 64 * 1024 * 1024, chunksLeft = 64;
  const pieces: { ordinal: number; mesh: MeshData }[] = [];
  for (const [index, chunk] of head.chunks.entries()) {
    const end = first + chunk.meshCount;
    if (end > meshCount) throw invalid();
    let decoded: MeshData[] | undefined;
    for (let slot = first; slot < end; slot++) {
      if (owners[2 * slot] !== owner) continue;
      if (tagged.has(slot)) throw new Error('Choose an IFC surface without per-vertex ownership.');
      if (!decoded) {
        rawLeft -= chunk.uncompressedLength;
        if (!Number.isInteger(table.chunkChecksums[index])) throw invalid();
        if (rawLeft < 0 || --chunksLeft < 0) throw ownerLimit();
        const bytes = await read(payloadStart + chunk.byteOffset, chunk.byteLength, table.chunkChecksums[index]);
        decoded = await decodeGeometryChunk(new Uint8Array(bytes), chunk, FORMAT_VERSION, {
          inflate: inflateOwnerChunk,
        }).catch(corruptData);
        // A mislabeled sibling can hide a piece and renumber the remaining
        // landmarks. Check even the slots skipped before selecting this chunk.
        if (decoded.length !== chunk.meshCount) throw invalid();
        for (let i = 0; i < decoded.length; i++) {
          if (decoded[i].expressId !== owners[2 * (first + i)]) throw invalid();
        }
      }
      const mesh = decoded[slot - first];
      pieces.push({ ordinal: owners[2 * slot + 1], mesh });
    }
    first = end;
  }
  if (first !== meshCount) throw invalid();
  if (!pieces.length) throw new Error('The picked surface changed. Pick again.');
  return pieces.sort((a, b) => a.ordinal - b.ordinal).map(({ mesh }) => mesh);
}
