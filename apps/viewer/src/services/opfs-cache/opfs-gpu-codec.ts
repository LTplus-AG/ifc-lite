/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `gpu.bin` binary codec for OPFS instant snapshots.
 *
 * Wraps the renderer's `SceneSnapshot` (merged flat batches + trimmed 12-byte
 * compact GPU pages + optional LOD1 part buffers + camera fit + TypeHiddenIndex,
 * 16-byte aligned for zero-copy decode straight into WebGPU buffers) alongside
 * verbatim `IFNS` instanced shards (sliced into owned `ArrayBuffer`s on decode).
 */

import { decodeInstancedShard, type DecodedInstancedShard } from '@ifc-lite/geometry';
import { COMPACT_RECORD_BYTES as RECORD_BYTES, compactRow } from '@ifc-lite/geometry/compact';
import {
  decodeSceneSnapshot,
  type CompactSnapshotSource,
  type SceneSnapshot,
  type SceneSnapshotCompactPage,
} from '@ifc-lite/renderer/core';
import {
  GPU_MAGIC,
  OPFS_SNAPSHOT_FORMAT_VERSION,
  PayloadPacker,
  packFramedSection,
  unpackFramedSection,
  validPayloadRef,
  type PayloadRef,
} from './opfs-format.js';
import { isAbortError } from '../../lib/runs/abort.js';
import { isOutOfMemory } from './out-of-memory.js';

interface GpuTable {
  payloadBytes: number;
  sceneSnapshotKey: string;
  snapshot: PayloadRef;
  instancedShards: PayloadRef[];
}

export interface DecodedOpfsGpuSnapshot {
  sceneSnapshotKey: string;
  snapshot: SceneSnapshot;
  instancedShards: ArrayBuffer[];
  decodedShards: DecodedInstancedShard[];
}

/**
 * Reconstruct every live compact page's exact 12-byte vertex buffer, rebased
 * u16 index buffer, and retained LOD1 part buffers off the critical path
 * (zero GPU readback). Lives in this lazy module so it adds 0 eager bytes.
 */
export function packCompactPages(source: CompactSnapshotSource): SceneSnapshotCompactPage[] | null {
  const out: SceneSnapshotCompactPage[] = [];
  for (const page of source.pages) {
    if (page.vertexCount === 0 || page.indexCount === 0) continue;
    const { batch } = page;
    if (!batch.origin || !batch.bounds || !batch.quantized) return null;
    const paddedIndexCount = (page.indexCount + 1) & ~1;
    const vertexData = new Uint8Array(page.vertexCount * RECORD_BYTES);
    const indices = new Uint16Array(paddedIndexCount);
    for (const mesh of page.meshes) {
      const slot = source.slotOf(mesh);
      const ref = mesh.compact;
      if (!slot || !ref) return null;
      const { vertexStart, vertexCount, indexStart, indexCount } = compactRow(ref);
      const vSrc = vertexStart * RECORD_BYTES;
      vertexData.set(ref.payload.records.subarray(vSrc, vSrc + vertexCount * RECORD_BYTES), slot.base * RECORD_BYTES);
      const srcIdx = ref.payload.indices;
      const base = slot.base;
      const dstBase = slot.indexStart;
      for (let i = 0; i < indexCount; i++) indices[dstBase + i] = srcIdx[indexStart + i] + base;
      for (let i = indexCount; i < slot.indexCount; i++) indices[dstBase + i] = base;
    }
    const lod1 = page.lod?.lod1;
    const hasLod1 = Boolean(batch.lodParts && lod1 && lod1.indices.length > 0 && lod1.records.byteLength > 0);
    const lod1Padded = hasLod1 && lod1 ? ((lod1.indices.length + 1) & ~1) : 0;
    let lod1Indices: Uint16Array | undefined;
    if (hasLod1 && lod1) {
      if (lod1Padded === lod1.indices.length) {
        lod1Indices = lod1.indices;
      } else {
        lod1Indices = new Uint16Array(lod1Padded);
        lod1Indices.set(lod1.indices);
      }
    }
    out.push({
      key: page.key,
      colorKey: batch.colorKey,
      color: [...batch.color] as [number, number, number, number],
      ...(batch.finish ? { finish: batch.finish } : {}),
      origin: [batch.origin[0], batch.origin[1], batch.origin[2]],
      bounds: {
        min: [batch.bounds.min[0], batch.bounds.min[1], batch.bounds.min[2]],
        max: [batch.bounds.max[0], batch.bounds.max[1], batch.bounds.max[2]],
      },
      quantized: {
        min: [batch.quantized.min[0], batch.quantized.min[1], batch.quantized.min[2]],
        step: batch.quantized.step,
      },
      ...(batch.normalModes ? { normalModes: true as const } : {}),
      ...(batch.modelIndices?.[0] !== undefined ? { modelIndex: batch.modelIndices[0] } : {}),
      expressIds: Uint32Array.from(batch.expressIds),
      vertexData,
      indices,
      ...(batch.lodParts ? { lodParts: [...batch.lodParts] } : {}),
      ...(lod1Indices && lod1 ? { lod1Indices, lod1VertexData: lod1.records } : {}),
    });
  }
  return out;
}

/** Pack encoded `SceneSnapshot` bytes + raw `IFNS` instanced shard buffers into `gpu.bin`. */
export function encodeOpfsGpuSnapshot(
  sceneSnapshotKey: string,
  sceneSnapshotBytes: Uint8Array,
  instancedShards: readonly ArrayBuffer[],
): ArrayBuffer {
  const packer = new PayloadPacker();
  const snapshot = packer.place(sceneSnapshotBytes);
  const shardRefs: PayloadRef[] = [];
  for (const shard of instancedShards) {
    shardRefs.push(packer.place(new Uint8Array(shard)));
  }
  return packFramedSection(
    GPU_MAGIC,
    OPFS_SNAPSHOT_FORMAT_VERSION,
    {
      sceneSnapshotKey,
      snapshot,
      instancedShards: shardRefs,
    },
    packer,
  );
}

/** Decode the scene and every instanced shard before a cached load can replace the open model. */
export function decodeOpfsGpuSnapshot(buffer: ArrayBuffer, verifyPayload = true): DecodedOpfsGpuSnapshot | null {
  const unpacked = unpackFramedSection<GpuTable>(buffer, GPU_MAGIC, OPFS_SNAPSHOT_FORMAT_VERSION, verifyPayload);
  if (!unpacked) return null;
  const { table, payloadStart, payloadBytes } = unpacked;
  if (typeof table.sceneSnapshotKey !== 'string' || !validPayloadRef(table.snapshot, payloadBytes, 1)) return null;
  if (!Array.isArray(table.instancedShards)) return null;

  const snapView = new Uint8Array(buffer, payloadStart + table.snapshot[0], table.snapshot[1]);
  const snapshot = decodeSceneSnapshot(snapView);
  if (!snapshot) return null;

  const instancedShards: ArrayBuffer[] = [];
  const decodedShards: DecodedInstancedShard[] = [];
  for (const ref of table.instancedShards) {
    if (!validPayloadRef(ref, payloadBytes, 1)) return null;
    const start = payloadStart + ref[0];
    const bytes = buffer.slice(start, start + ref[1]);
    try {
      decodedShards.push(decodeInstancedShard(bytes));
    } catch (error) {
      if (isAbortError(error) || isOutOfMemory(error)) throw error; // the shard is not known to be damaged (#14787)
      console.warn('[OPFS Cache] Invalid instanced snapshot shard:', error);
      return null;
    }
    instancedShards.push(bytes);
  }
  return { sceneSnapshotKey: table.sceneSnapshotKey, snapshot, instancedShards, decodedShards };
}
