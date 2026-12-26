/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { buildGeometrySectionV13, FORMAT_VERSION, openGeometryChunksV13 } from '@ifc-lite/cache';
import { yieldToTask } from '@ifc-lite/data';
import type { CoordinateInfo, MeshData } from '@ifc-lite/geometry';
import { meshVertexCount } from '@ifc-lite/geometry/compact';
import type { StoredReadOptions } from './opfs-analysis-backing.js';
import {
  OPFS_SNAPSHOT_FORMAT_VERSION,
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
  if (openGeometryChunksV13(geometry, 0, FORMAT_VERSION).meshCount !== meshes.length || ordered.length !== meshes.length) {
    throw new Error('Cannot cache an incomplete CPU geometry section');
  }
  const packer = new PayloadPacker();
  packer.place(new Uint8Array(geometry));
  const entityIds: Array<[number, PayloadRef]> = [];
  for (let i = 0; i < ordered.length; i++) {
    const ids = ordered[i].entityIds;
    if (!ids || ids.length === 0) continue;
    const expectedVerts = meshVertexCount(ordered[i]);
    if (ids.length !== expectedVerts) {
      throw new Error(`Cannot cache mesh ${ordered[i].expressId}: entityIds length (${ids.length}) does not match vertex count (${expectedVerts})`);
    }
    entityIds.push([i, packer.place(ids)]);
  }
  return packFramedSection(
    CPU_MESH_MAGIC,
    OPFS_SNAPSHOT_FORMAT_VERSION,
    { geometryVersion: FORMAT_VERSION, ...(entityIds.length > 0 ? { entityIds } : {}) },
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
  if (decoded.table.entityIds !== undefined) {
    if (!Array.isArray(decoded.table.entityIds)) throw new Error('Invalid OPFS CPU entityIds table');
    const geometryEnd = section.chunks.reduce(
      (max, chunk) => Math.max(max, chunk.byteOffset + chunk.byteLength),
      4 + section.headLength,
    );
    const seen = new Set<number>();
    for (const entry of decoded.table.entityIds) {
      if (!Array.isArray(entry) || entry.length !== 2) throw new Error('Invalid OPFS CPU entityIds entry');
      const [index, ref] = entry;
      if (!Number.isInteger(index) || index < 0 || index >= meshes.length || seen.has(index)
        || !validPayloadRef(ref, decoded.payloadBytes, 4) || ref[1] === 0 || ref[0] < geometryEnd) {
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
  return meshes;
}
