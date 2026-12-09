/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Binary encoder for finished-scene snapshots (lazy-only consumer: cold/hit
 * snapshot writers). Split from `scene-snapshot.ts` so the viewer's eager
 * bundle does not carry snapshot serialization code.
 */

import {
  SCENE_SNAPSHOT_HEADER_BYTES,
  SCENE_SNAPSHOT_MAGIC,
  SCENE_SNAPSHOT_PAYLOAD_ALIGN,
  SCENE_SNAPSHOT_REVISION,
  snapshotCrc32,
  type PayloadRef,
  type SceneSnapshot,
  type SnapshotTable,
} from './scene-snapshot.js';

/** The encoded snapshot as its head (header, table, padding) and its 16-byte-aligned payload parts. */
function snapshotParts(snapshot: SceneSnapshot): { head: BlobPart[]; payloads: Uint8Array[] } {
  const payloads: Uint8Array[] = [];
  let payloadBytes = 0;
  const place = (view: ArrayBufferView): PayloadRef => {
    const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    const offset = payloadBytes;
    payloads.push(bytes);
    payloadBytes += bytes.byteLength;
    const padding = -payloadBytes & (SCENE_SNAPSHOT_PAYLOAD_ALIGN - 1);
    if (padding) payloads.push(new Uint8Array(padding));
    payloadBytes += padding;
    return [offset, bytes.byteLength];
  };
  const { compactPages, ...snapshotRest } = snapshot;
  const table: SnapshotTable = {
    ...snapshotRest,
    payloadBytes: 0,
    paged: place(snapshot.paged),
    batches: snapshot.batches.map(({ expressIds, laneIds, ordinals, pieceIndexCounts, vertexData, indices, lod1Indices, ...row }) => ({
      ...row,
      expressIds: place(expressIds),
      ...(laneIds ? { laneIds: place(laneIds) } : {}),
      ordinals: place(ordinals),
      pieceIndexCounts: place(pieceIndexCounts),
      vertexData: place(vertexData),
      indices: place(indices),
      ...(lod1Indices ? { lod1Indices: place(lod1Indices) } : {}),
    })),
    ...(compactPages && compactPages.length > 0 ? {
      compactPages: compactPages.map(({ expressIds, vertexData, indices, lod1Indices, lod1VertexData, ...row }) => ({
        ...row,
        expressIds: place(expressIds),
        vertexData: place(vertexData),
        indices: place(indices),
        ...(lod1Indices ? { lod1Indices: place(lod1Indices) } : {}),
        ...(lod1VertexData ? { lod1VertexData: place(lod1VertexData) } : {}),
      })),
    } : {}),
  };
  table.payloadBytes = payloadBytes;
  const tableBytes = new TextEncoder().encode(JSON.stringify(table));
  const header = new DataView(new ArrayBuffer(SCENE_SNAPSHOT_HEADER_BYTES));
  header.setUint32(0, SCENE_SNAPSHOT_MAGIC, true);
  header.setUint32(4, SCENE_SNAPSHOT_REVISION, true);
  header.setUint32(8, tableBytes.byteLength, true);
  header.setUint32(12, snapshotCrc32(tableBytes), true);
  const tablePadding = new Uint8Array(-(SCENE_SNAPSHOT_HEADER_BYTES + tableBytes.byteLength) & (SCENE_SNAPSHOT_PAYLOAD_ALIGN - 1));
  return { head: [header.buffer, tableBytes, tablePadding] as BlobPart[], payloads };
}

export function encodeSceneSnapshot(snapshot: SceneSnapshot): Blob {
  const { head, payloads } = snapshotParts(snapshot);
  return new Blob([...head, ...payloads] as BlobPart[]);
}

/**
 * The same bytes as {@link encodeSceneSnapshot}, copied into the Blob a slice
 * at a time with `yieldToHost` between slices, so a large scene is never one
 * long task. A Blob made of Blobs references them; nothing is copied twice.
 */
export async function encodeSceneSnapshotInSlices(snapshot: SceneSnapshot, yieldToHost: () => Promise<void>, sliceBytes = 4 << 20): Promise<Blob> {
  const { head, payloads } = snapshotParts(snapshot);
  const slices: Blob[] = [];
  let pending: Uint8Array[] = [];
  let pendingBytes = 0;
  for (const part of payloads) {
    pending.push(part);
    pendingBytes += part.byteLength;
    if (pendingBytes < sliceBytes) continue;
    slices.push(new Blob(pending as BlobPart[]));
    pending = [];
    pendingBytes = 0;
    await yieldToHost();
  }
  if (pending.length > 0) slices.push(new Blob(pending as BlobPart[]));
  return new Blob([...head, ...slices]);
}
