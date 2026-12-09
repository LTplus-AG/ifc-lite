/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Zero-copy binary wire codec for `source.bin` inside OPFS.
 *
 * `encodeOpfsSource` frames whichever `IfcSourceTransfer` representation the
 * caller supplies:
 * - `'contiguous'` transfers are stored verbatim (`mode = 'raw'`) for ~1 ms
 *   reads with zero decompression.
 * - `'blocked'` transfers (64 KiB deflated random-access `BlockStore` blocks)
 *   are stored as `mode = 'blocked'`.
 *
 * `OPFS_RAW_SOURCE_MAX_BYTES` (`8 MiB`) is the shared size threshold exported
 * for async cold-snapshot writers (`opfsSnapshotWrite.ts`) to block-compress
 * larger sources off-thread before calling `encodeOpfsSource`.
 */

import {
  contiguousSourceBytes,
  sourceBytesFromTransferable,
  type IfcSourceBytes,
  type IfcSourceTransfer,
} from '@ifc-lite/parser';
import {
  OPFS_SNAPSHOT_FORMAT_VERSION,
  PayloadPacker,
  SRC_MAGIC,
  packFramedSection,
  unpackFramedSection,
  validPayloadRef,
  type PayloadRef,
} from './opfs-format.js';

/** Raw threshold (8 MiB): smaller files store uncompressed; larger files store as deflated blocks. */
export const OPFS_RAW_SOURCE_MAX_BYTES = 8 * 1024 * 1024;

interface RawSourceTable {
  mode: 'raw';
  contentKey: string | null;
  bytes: PayloadRef;
  payloadBytes: number;
}

interface BlockedSourceTable {
  mode: 'blocked';
  contentKey: string;
  blockSize: number;
  totalLength: number;
  blocks: PayloadRef;
  index: PayloadRef;
  storedMask: PayloadRef;
  payloadBytes: number;
}

type SourceTable = RawSourceTable | BlockedSourceTable;

/** Encode an `IfcSourceTransfer` (either contiguous or already block-compressed) into `source.bin`. */
export function encodeOpfsSource(transfer: IfcSourceTransfer): ArrayBuffer {
  const packer = new PayloadPacker();
  if (transfer.kind === 'contiguous') {
    const bytes = packer.place(transfer.bytes);
    return packFramedSection(SRC_MAGIC, OPFS_SNAPSHOT_FORMAT_VERSION, {
      mode: 'raw',
      contentKey: transfer.contentKey,
      bytes,
    }, packer);
  }
  const blocks = packer.place(transfer.blocks);
  const index = packer.place(transfer.index);
  const storedMask = packer.place(transfer.storedMask);
  return packFramedSection(SRC_MAGIC, OPFS_SNAPSHOT_FORMAT_VERSION, {
    mode: 'blocked',
    contentKey: transfer.contentKey,
    blockSize: transfer.blockSize,
    totalLength: transfer.totalLength,
    blocks,
    index,
    storedMask,
  }, packer);
}

/** Decode `source.bin` into a zero-copy `IfcSourceBytes`, or null on any corruption/version mismatch. */
export function decodeOpfsSource(buffer: ArrayBuffer, verifyPayload = true): IfcSourceBytes | null {
  const unpacked = unpackFramedSection<SourceTable>(buffer, SRC_MAGIC, OPFS_SNAPSHOT_FORMAT_VERSION, verifyPayload);
  if (!unpacked) return null;
  const { table, payloadStart, payloadBytes } = unpacked;
  if (table.mode === 'raw') {
    if (!validPayloadRef(table.bytes, payloadBytes, 1)) return null;
    const view = new Uint8Array(buffer, payloadStart + table.bytes[0], table.bytes[1]);
    return contiguousSourceBytes(view, table.contentKey ?? undefined);
  }
  if (table.mode === 'blocked') {
    if (
      typeof table.contentKey !== 'string' || !table.contentKey
      || !Number.isInteger(table.blockSize) || table.blockSize <= 0
      || !Number.isInteger(table.totalLength) || table.totalLength < 0
      || !validPayloadRef(table.blocks, payloadBytes, 1)
      || !validPayloadRef(table.index, payloadBytes, 4)
      || !validPayloadRef(table.storedMask, payloadBytes, 1)
    ) return null;
    try {
      return sourceBytesFromTransferable({
        kind: 'blocked',
        contentKey: table.contentKey,
        blockSize: table.blockSize,
        totalLength: table.totalLength,
        blocks: new Uint8Array(buffer, payloadStart + table.blocks[0], table.blocks[1]),
        index: new Uint32Array(buffer, payloadStart + table.index[0], table.index[1] / 4),
        storedMask: new Uint8Array(buffer, payloadStart + table.storedMask[0], table.storedMask[1]),
      });
    } catch {
      // swallow-ok: corrupt block index/counts fall back to cache miss / fresh parse
      return null;
    }
  }
  return null;
}
