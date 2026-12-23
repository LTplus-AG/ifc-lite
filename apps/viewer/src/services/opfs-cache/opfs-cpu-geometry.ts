/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { buildGeometrySectionV13, FORMAT_VERSION, openGeometryChunksV13 } from '@ifc-lite/cache';
import { yieldToTask } from '@ifc-lite/data';
import type { CoordinateInfo, MeshData } from '@ifc-lite/geometry';
import type { StoredReadOptions } from './opfs-analysis-backing.js';
import { OPFS_SNAPSHOT_FORMAT_VERSION, packFramedSection, PayloadPacker, unpackFramedSection } from './opfs-format.js';

const CPU_MESH_MAGIC = 0x4d434649; // IFCM

/** The normal compact-aware geometry codec, read only by tools that need CPU triangles. */
export async function encodeOpfsCpuGeometry(meshes: readonly MeshData[], coordinateInfo: CoordinateInfo): Promise<ArrayBuffer> {
  const geometry = await buildGeometrySectionV13([...meshes], coordinateInfo, { compressInWorker: true });
  if (openGeometryChunksV13(geometry, 0, FORMAT_VERSION).meshCount !== meshes.length) {
    throw new Error('Cannot cache an incomplete CPU geometry section');
  }
  const packer = new PayloadPacker();
  packer.place(new Uint8Array(geometry));
  return packFramedSection(CPU_MESH_MAGIC, OPFS_SNAPSHOT_FORMAT_VERSION, { geometryVersion: FORMAT_VERSION }, packer);
}

/** How long decoding may hold the main thread before the page, and a cancel, get a turn. */
const DECODE_SLICE_MS = 40;

/** The worker verifies the payload checksum before transferring the buffer. */
export async function decodeOpfsCpuGeometry(buffer: ArrayBuffer, meshCount: number, { signal, onProgress }: StoredReadOptions = {}): Promise<MeshData[]> {
  signal?.throwIfAborted();
  const decoded = unpackFramedSection<{ payloadBytes: number; geometryVersion: number }>(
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
  return meshes;
}
