/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The finished flat scene as bytes: the batches finalize produced, so a reopen
 * can draw the complete model without merging or uploading anything twice.
 *
 * Layout: a 16-byte header (magic, revision, table length, table CRC-32), a
 * JSON table, then 16-byte-aligned payloads the table addresses relative to
 * the payload start. Decoding returns views into the caller's buffer.
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { MeshFinish } from './types.js';
import type { SpatialChunkingConfig } from './chunk-grid.js';
import { BATCH_CONSTANTS } from './constants.js';
import { LOD_MIN_TRIANGLES } from './lod-simplify.js';
import type { SceneSnapshotCompactPage } from './scene-snapshot-compact-pages.js';

export type { CompactSnapshotSource, SceneSnapshotCompactPage } from './scene-snapshot-compact-pages.js';

/**
 * Bump on ANY change to what a batch's bytes mean: vertex layout, quantization,
 * the merge or LOD builders, id lanes, this format. A stale snapshot is not
 * rejected by anything else and would draw garbage.
 */
export const SCENE_SNAPSHOT_REVISION = 6; // 2: per-batch lattice collapse guard (#9068); 3: batch laneIds (#10653); 4: piece index counts, paged identities; 5: lattice edge distortion guard (#12879); 6: optional compact GPU pages

export const SCENE_SNAPSHOT_MAGIC = 0x53534649; // "IFSS"
export const SCENE_SNAPSHOT_HEADER_BYTES = 16;
export const SCENE_SNAPSHOT_PAYLOAD_ALIGN = 16;

type Vec3 = [number, number, number];

export interface SceneSnapshotBatch {
  key: string;
  color: [number, number, number, number];
  finish?: MeshFinish;
  origin?: Vec3;
  bounds?: { min: Vec3; max: Vec3 };
  quantized?: { min: Vec3; step: number };
  /** The batch's model when its pieces carry one; absent pieces stay unscoped. */
  modelIndex?: number;
  /** Accumulated CPU vertex bytes of the bucket, which routes later pieces. */
  vertexBytes: number;
  expressIds: Uint32Array;
  /** `BatchedMesh.laneIds`; absent when the batch has none (#10653). */
  laneIds?: Uint32Array;
  /** Position of each piece in the load's queue order, parallel to `expressIds`. */
  ordinals: Uint32Array;
  /** Each piece's index count, parallel to `expressIds`: with its entity, what a reopen's piece must match. */
  pieceIndexCounts: Uint32Array;
  vertexData: Uint8Array;
  indices: Uint32Array;
  lod1Indices?: Uint32Array;
}

export interface SceneSnapshot {
  /** Every setting the batch bytes depend on; see {@link sceneSnapshotPolicy}. */
  policy: string;
  pieceCount: number;
  /** The compact meshes the capture left on their pages, as sorted `[expressId, vertexCount, indexCount]` triples
   *  ({@link pagedIdentities}): a hydrating reopen's compact meshes must give the same triples. Empty when none. */
  paged: Uint32Array;
  nextSplitId: number;
  sharedFrameOrigins: [number, Vec3][];
  activeBuckets: [string, string][];
  batches: SceneSnapshotBatch[];
  /** Optional trimmed 12-byte compact GPU pages for frame-1 draw & pick without chunk decode. */
  compactPages?: SceneSnapshotCompactPage[];
  /** The host's own JSON-safe state, stored and returned as is. */
  hostData?: unknown;
}

/**
 * Why an armed capture produced no snapshot: the flat scene was cleared after
 * its first piece, the stream went ephemeral, another capture replaced it, or
 * the finished scene was not exactly the queued pieces merged once.
 */
export type SceneCaptureDrop = 'cleared' | 'ephemeral' | 'replaced' | 'not-exact' | 'failed';

/**
 * The finished scene at the finalize swap, the mesh each piece was queued
 * from (by ordinal), and a check that the flat scene is still that scene: no
 * bucket dirty and every captured bucket still drawing the batch it was
 * captured from. An edit that moves, removes or re-buckets a piece fails it.
 */
export type SceneCaptureCallback = (snapshot: SceneSnapshot, sources: readonly MeshData[], sceneUnchanged: () => boolean) => void;

/** Everything outside the source geometry that decides a batch's bytes. */
export function sceneSnapshotPolicy(quantized: boolean, lod: boolean, chunking: SpatialChunkingConfig | null): string {
  return [SCENE_SNAPSHOT_REVISION, BATCH_CONSTANTS.BYTES_PER_VERTEX, quantized ? 'q' : 'f',
    lod ? `lod${LOD_MIN_TRIANGLES}` : 'nolod', chunking ? chunking.cellSize : 'nochunk'].join('|');
}

/**
 * True when `stored` can be drawn cleanly under `current`: exact match, or an
 * f32 snapshot (`f`) adopted on a quantized-enabled renderer (`q`), since f32
 * batches always render through the standard f32 pipeline.
 */
export function sceneSnapshotPolicyCompatible(stored: string, current: string): boolean {
  if (stored === current) return true;
  const a = stored.split('|');
  const b = current.split('|');
  return a.length === 5 && b.length === 5
    && a[0] === b[0] && a[1] === b[1] && a[2] === 'f' && b[2] === 'q' && a[3] === b[3] && a[4] === b[4];
}

let crcTable: Uint32Array | undefined;

export function snapshotCrc32(bytes: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export type PayloadRef = [offset: number, length: number];

interface BatchTableRow extends Omit<SceneSnapshotBatch, 'expressIds' | 'laneIds' | 'ordinals' | 'pieceIndexCounts' | 'vertexData' | 'indices' | 'lod1Indices'> {
  expressIds: PayloadRef;
  laneIds?: PayloadRef;
  ordinals: PayloadRef;
  pieceIndexCounts: PayloadRef;
  vertexData: PayloadRef;
  indices: PayloadRef;
  lod1Indices?: PayloadRef;
}

interface CompactPageTableRow extends Omit<SceneSnapshotCompactPage, 'expressIds' | 'vertexData' | 'indices' | 'lod1Indices' | 'lod1VertexData'> {
  expressIds: PayloadRef;
  vertexData: PayloadRef;
  indices: PayloadRef;
  lod1Indices?: PayloadRef;
  lod1VertexData?: PayloadRef;
}

export interface SnapshotTable extends Omit<SceneSnapshot, 'batches' | 'paged' | 'compactPages'> {
  payloadBytes: number;
  paged: PayloadRef;
  batches: BatchTableRow[];
  compactPages?: CompactPageTableRow[];
}

export { encodeSceneSnapshot, encodeSceneSnapshotInSlices } from './scene-snapshot-encode.js';

const isVec3 = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);

/** The snapshot in `input` (ArrayBuffer or 16-byte-aligned Uint8Array view), or null for anything this build must not draw. */
export function decodeSceneSnapshot(input: ArrayBuffer | Uint8Array): SceneSnapshot | null {
  const buffer = input instanceof Uint8Array ? input.buffer : input;
  const baseOffset = input instanceof Uint8Array ? input.byteOffset : 0;
  const byteLength = input.byteLength;
  if (byteLength < SCENE_SNAPSHOT_HEADER_BYTES || (baseOffset & (SCENE_SNAPSHOT_PAYLOAD_ALIGN - 1)) !== 0) return null;
  const header = new DataView(buffer, baseOffset, SCENE_SNAPSHOT_HEADER_BYTES);
  const tableBytes = header.getUint32(8, true);
  if (header.getUint32(0, true) !== SCENE_SNAPSHOT_MAGIC || header.getUint32(4, true) !== SCENE_SNAPSHOT_REVISION
    || SCENE_SNAPSHOT_HEADER_BYTES + tableBytes > byteLength) return null;
  const tableView = new Uint8Array(buffer, baseOffset + SCENE_SNAPSHOT_HEADER_BYTES, tableBytes);
  if (snapshotCrc32(tableView) !== header.getUint32(12, true)) return null;
  let table: SnapshotTable;
  try {
    table = JSON.parse(new TextDecoder().decode(tableView)) as SnapshotTable;
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
    console.warn('[Scene] snapshot table did not parse', err);
    return null;
  }
  const relStart = (SCENE_SNAPSHOT_HEADER_BYTES + tableBytes + SCENE_SNAPSHOT_PAYLOAD_ALIGN - 1) & -SCENE_SNAPSHOT_PAYLOAD_ALIGN;
  if (!table || typeof table !== 'object' || relStart + table.payloadBytes !== byteLength || !Array.isArray(table.batches)) return null;
  const start = baseOffset + relStart;
  const isRef = (v: unknown): v is PayloadRef => Array.isArray(v) && v.length === 2 && Number.isInteger(v[0]) && Number.isInteger(v[1]);
  const isLodPart = (v: unknown, lod0Len: number, lod1Len: number, hasLod1Verts: boolean): boolean => {
    if (!v || typeof v !== 'object') return false;
    const p = v as Record<string, unknown>, b = p.bounds as Record<string, unknown> | undefined;
    if (!b || typeof b !== 'object' || !isVec3(b.min) || !isVec3(b.max)
      || !Number.isInteger(p.lod0Start) || (p.lod0Start as number) < 0 || !Number.isInteger(p.lod0Count) || (p.lod0Count as number) < 0
      || typeof p.lod1 !== 'boolean'
      || !Number.isInteger(p.lod1Start) || (p.lod1Start as number) < 0 || !Number.isInteger(p.lod1Count) || (p.lod1Count as number) < 0) return false;
    return (p.lod0Start as number) + (p.lod0Count as number) <= lod0Len
      && (!p.lod1 || ((p.lod1Start as number) + (p.lod1Count as number) <= lod1Len && ((p.lod1Count as number) === 0 || hasLod1Verts)));
  };
  const inRange = (ref: unknown, width: number): ref is PayloadRef => isRef(ref) && ref[0] >= 0 && ref[1] >= 0
    && ref[0] % SCENE_SNAPSHOT_PAYLOAD_ALIGN === 0 && ref[1] % width === 0 && ref[0] + ref[1] <= table.payloadBytes;
  const u32 = ([offset, length]: PayloadRef) => new Uint32Array(buffer, start + offset, length / 4);
  const batches: SceneSnapshotBatch[] = [];
  if (!inRange(table.paged, 12)) return null;
  for (const entry of table.batches) {
    if (!entry || typeof entry !== 'object') return null;
    const { expressIds, laneIds, ordinals, pieceIndexCounts, vertexData, indices, lod1Indices, ...row } = entry;
    if (!inRange(expressIds, 4) || !inRange(ordinals, 4) || !inRange(vertexData, 1) || !inRange(indices, 4)
      || !inRange(pieceIndexCounts, 4) || pieceIndexCounts[1] !== ordinals[1]
      || (lod1Indices !== undefined && !inRange(lod1Indices, 4)) || (laneIds !== undefined && !inRange(laneIds, 4)) || expressIds[1] !== ordinals[1]
      || (row.origin !== undefined && !isVec3(row.origin))) return null;
    batches.push({ ...row, expressIds: u32(expressIds), ...(laneIds ? { laneIds: u32(laneIds) } : {}), ordinals: u32(ordinals), pieceIndexCounts: u32(pieceIndexCounts),
      vertexData: new Uint8Array(buffer, start + vertexData[0], vertexData[1]),
      indices: u32(indices), ...(lod1Indices ? { lod1Indices: u32(lod1Indices) } : {}) });
  }
  let compactPages: SceneSnapshotCompactPage[] | undefined;
  if (table.compactPages !== undefined) {
    if (!Array.isArray(table.compactPages)) return null;
    compactPages = [];
    for (const entry of table.compactPages) {
      if (!entry || typeof entry !== 'object') return null;
      const { expressIds, vertexData, indices, lod1Indices, lod1VertexData, ...row } = entry;
      if (!inRange(expressIds, 4) || !inRange(vertexData, 12) || !inRange(indices, 2) || (indices[1] & 3) !== 0
        || (lod1Indices !== undefined) !== (lod1VertexData !== undefined)
        || (lod1Indices !== undefined && (!inRange(lod1Indices, 2) || (lod1Indices[1] & 3) !== 0))
        || (lod1VertexData !== undefined && !inRange(lod1VertexData, 12))
        || (row.lodParts !== undefined && (!Array.isArray(row.lodParts) || !row.lodParts.every((p) => isLodPart(p, indices[1] / 2, lod1Indices ? lod1Indices[1] / 2 : 0, !!lod1VertexData && lod1VertexData[1] > 0))))
        || !isVec3(row.origin) || !row.bounds || !isVec3(row.bounds.min) || !isVec3(row.bounds.max)
        || !row.quantized || !isVec3(row.quantized.min) || !Number.isFinite(row.quantized.step) || row.quantized.step <= 0) return null;
      compactPages.push({
        ...row,
        expressIds: u32(expressIds),
        vertexData: new Uint8Array(buffer, start + vertexData[0], vertexData[1]),
        indices: new Uint16Array(buffer, start + indices[0], indices[1] / 2),
        ...(lod1Indices ? { lod1Indices: new Uint16Array(buffer, start + lod1Indices[0], lod1Indices[1] / 2) } : {}),
        ...(lod1VertexData ? { lod1VertexData: new Uint8Array(buffer, start + lod1VertexData[0], lod1VertexData[1]) } : {}),
      });
    }
  }
  return { policy: table.policy, pieceCount: table.pieceCount, paged: u32(table.paged), nextSplitId: table.nextSplitId,
    sharedFrameOrigins: table.sharedFrameOrigins, activeBuckets: table.activeBuckets, batches,
    ...(compactPages ? { compactPages } : {}), hostData: table.hostData };
}
