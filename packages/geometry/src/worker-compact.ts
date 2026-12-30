/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The geometry worker's side of compact geometry (`compact-geometry.ts`): the
 * cell size the host asked for, and the payloads each processing session has
 * encoded since its last batch post.
 */

import {
  compactPayloadByteLength,
  encodeCompactCollection,
  isCompactCellSize,
  pushCompactPayloadTransfers,
  type CompactPayload,
  type CompactWireRef,
} from './compact-geometry.js';

/** Turn the compact encoder on at this cell size (metres) for the worker's loads; `null` turns it off. */
export interface GeometryWorkerSetCompactGeometryMessage {
  type: 'set-compact-geometry';
  cellSize: number | null;
}

let cellSize: number | null = null;
const pending = new WeakMap<object, CompactPayload[]>();

export function setCompactCellSize(size: number | null): void {
  cellSize = isCompactCellSize(size) ? size : null;
}

/**
 * Encode `collection`'s eligible meshes, before its meshes are read. Returns
 * mesh index -> wire ref, or `undefined` when the encoder is off or took none.
 */
export function encodeSessionCompact(session: { cumulativeMeshBytes: number }, collection: object): Map<number, CompactWireRef> | undefined {
  if (cellSize === null) return undefined;
  let payloads = pending.get(session);
  if (!payloads) pending.set(session, payloads = []);
  const before = payloads.length;
  const rows = encodeCompactCollection(collection, cellSize, payloads);
  // The records are this batch's geometry bytes: the encoded meshes' own arrays are empty.
  for (let i = before; i < payloads.length; i++) {
    session.cumulativeMeshBytes += compactPayloadByteLength(payloads[i]);
  }
  return rows;
}

/** Tag the mesh read from collection index `index` with its row, when it was encoded. */
export function tagCompactMesh(meshData: object, rows: Map<number, CompactWireRef> | undefined, index: number): void {
  const wire = rows?.get(index);
  if (wire) (meshData as { compact?: CompactWireRef }).compact = wire;
}

/**
 * Move what `attempt` encoded to `session`. Returns how many payloads the session
 * already held: the attempt's wire refs count from there (see `shiftCompactRefs`).
 */
export function commitSessionCompact(attempt: object, session: object): number {
  const staged = pending.get(attempt);
  const held = pending.get(session);
  if (!staged || staged.length === 0) return held?.length ?? 0;
  pending.delete(attempt);
  if (!held) { pending.set(session, staged); return 0; }
  const base = held.length;
  for (const payload of staged) held.push(payload);
  return base;
}

/** Re-number the wire refs of an attempt's meshes after `commitSessionCompact`. */
export function shiftCompactRefs(meshes: readonly object[], base: number): void {
  if (base === 0) return;
  for (const mesh of meshes) {
    const wire = (mesh as { compact?: CompactWireRef }).compact;
    if (wire) wire.batch += base;
  }
}

/** The session's payloads for the batch message being posted, their buffers queued on `transfers`. */
export function takeSessionCompact(session: object, transfers: ArrayBuffer[]): { compactBatches?: CompactPayload[] } {
  const payloads = pending.get(session);
  if (!payloads || payloads.length === 0) return {};
  pending.delete(session);
  for (let i = 0; i < payloads.length; i++) pushCompactPayloadTransfers(payloads[i], transfers);
  return { compactBatches: payloads };
}
