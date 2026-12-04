/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Cold-storage geometry provider (issue #1682, phase 3b).
 *
 * Bridges the renderer's cold residency tier to the v13 cache entry: given a
 * world AABB, decode every cache chunk that intersects it and return the
 * meshes. Reads are PARTIAL — `Blob.slice` on the (disk-backed) IndexedDB
 * blob fetches only the chunk records needed, so restoring one corner of an
 * 800 MB model does not re-read the whole entry. A small LRU keeps the most
 * recently decoded chunks hot, since adjacent buckets restore together
 * during a camera gesture.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { compactDecodedArrays } from '@ifc-lite/geometry/compact';
import type { ColdGeometryProvider } from '@ifc-lite/renderer';
import { decodeGeometryChunk, type GeometryChunkInfo } from '@ifc-lite/cache';

/** Byte source: disk-backed Blob preferred; ArrayBuffer fallback (legacy). */
type ByteSource = Blob | ArrayBuffer;

const DECODED_LRU_MAX = 4;
const DECODED_LRU_BYTES = 32 * 1024 * 1024;

/** Count backing allocations, including shared arenas and appearance topology.
 * A small view still pins its entire buffer. Identity deduplication also covers
 * source-index pools shared by meshes in different chunks. */
function heldBytes(lists: Iterable<readonly MeshData[]>): number {
  const buffers = new Set<ArrayBufferLike>();
  for (const meshes of lists) for (const mesh of meshes) {
    const source = mesh.appearanceSource;
    // A compact mesh (cache v29) holds its payload (records, indices, per-row arrays) and any decode a read left on its shell;
    // reading its f32 arrays here would decode it.
    const p = mesh.compact?.payload;
    const geometry = p ? [p.records, p.indices, p.table, p.windows, p.bounds, p.cells, p.anchors, p.lodNormals, ...compactDecodedArrays(mesh)]
      : [mesh.positions, mesh.normals, mesh.indices];
    for (const view of [...geometry, mesh.entityIds,
      mesh.uvs, mesh.texture?.rgba, source?.indices, source?.sourceIndices, source?.cornerIndices]) {
      if (view) buffers.add(view.buffer);
    }
  }
  let bytes = 0;
  for (const buffer of buffers) bytes += buffer.byteLength;
  return bytes;
}

async function readRange(source: ByteSource, start: number, end: number): Promise<Uint8Array> {
  if (source instanceof Blob) {
    return new Uint8Array(await source.slice(start, end).arrayBuffer());
  }
  return new Uint8Array(source, start, end - start).slice();
}

function intersects(
  info: GeometryChunkInfo,
  min: [number, number, number],
  max: [number, number, number],
): boolean {
  return (
    info.aabbMin[0] <= max[0] && info.aabbMax[0] >= min[0] &&
    info.aabbMin[1] <= max[1] && info.aabbMax[1] >= min[1] &&
    info.aabbMin[2] <= max[2] && info.aabbMax[2] >= min[2]
  );
}

export function makeColdGeometryProvider(input: {
  source: ByteSource;
  /** Absolute offset of the Geometry section (from the cache section table). */
  geometrySectionOffset: number;
  /** Chunk directory parsed at load time (small; retained instead of re-read). */
  chunks: GeometryChunkInfo[];
  version: number;
  /** Retained decoded buffers only; excludes in-flight reads and caller-owned
   * results. Oversized chunks are returned without entering the LRU. */
  decodedCacheBytes?: number;
}): ColdGeometryProvider {
  const { source, geometrySectionOffset, chunks, version } = input;
  const budget = input.decodedCacheBytes ?? DECODED_LRU_BYTES;
  if (!Number.isSafeInteger(budget) || budget < 0) {
    throw new RangeError('Decoded geometry cache byte budget must be a non-negative safe integer');
  }
  // Tiny decoded-chunk LRU keyed by chunk index.
  const lru = new Map<number, MeshData[]>();
  /** Evict oldest-first to the count and byte bounds. Re-measured on every access, not only on insertion: a cached
   *  compact mesh grows after it entered when a caller decodes it or a copy (cold restore), and `heldBytes` sees that
   *  through `compactDecodedArrays` without reading a getter. A chunk alone over budget is evicted too (still returned). */
  function trim(): void {
    while (lru.size > DECODED_LRU_MAX || (lru.size > 0 && heldBytes(lru.values()) > budget)) lru.delete(lru.keys().next().value as number);
  }

  async function loadChunk(index: number): Promise<MeshData[]> {
    const hit = lru.get(index);
    if (hit) {
      // Refresh recency
      lru.delete(index);
      lru.set(index, hit);
      trim();
      return hit;
    }
    const info = chunks[index];
    const start = geometrySectionOffset + info.byteOffset;
    const stored = await readRange(source, start, start + info.byteLength);
    const meshes = await decodeGeometryChunk(stored, info, version, { sharedArena: true });
    // Do not evict useful neighbours for a chunk that cannot itself be retained; the cache is still re-measured,
    // since a cached compact chunk may have grown past the budget by a decode since its last access.
    if (budget === 0 || heldBytes([meshes]) > budget) { trim(); return meshes; }
    lru.set(index, meshes);
    trim();
    return meshes;
  }

  return {
    async loadMeshesInBounds(min, max) {
      const out: MeshData[] = [];
      for (let i = 0; i < chunks.length; i++) {
        if (!intersects(chunks[i], min, max)) continue;
        out.push(...await loadChunk(i));
      }
      return out;
    },
  };
}
