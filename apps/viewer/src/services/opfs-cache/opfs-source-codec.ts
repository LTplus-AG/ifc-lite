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

import { isAbortError } from '../../lib/runs/abort.js';
import { isOutOfMemory } from './out-of-memory.js';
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
  /** The filter of `refBloomVersion`; a reader with another version leaves it out and scans instead. */
  refBloom?: PayloadRef;
  refBloomBytes?: number;
  refBloomVersion?: number;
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
  const filter = transfer.refBloom;
  return packFramedSection(SRC_MAGIC, OPFS_SNAPSHOT_FORMAT_VERSION, {
    mode: 'blocked',
    contentKey: transfer.contentKey,
    blockSize: transfer.blockSize,
    totalLength: transfer.totalLength,
    blocks,
    index,
    storedMask,
    ...(filter ? { refBloom: packer.place(filter.bytes), refBloomBytes: filter.bytesPerBlock, refBloomVersion: filter.version } : {}),
  }, packer);
}

type BlockedTransfer = Extract<IfcSourceTransfer, { kind: 'blocked' }>;

/** Most blocks stored verbatim for `readableAtReopen` (2 MiB of a 64 KiB-block source). */
const MAX_VERBATIM_BLOCKS = 32;

/**
 * Store the blocks holding `ranges` (records the reopening render reads, such as
 * every storey) verbatim, so that render copies them instead of inflating each.
 * `read` returns uncompressed source bytes. A longer list keeps its first blocks.
 */
export function storeReadableAtReopen(
  transfer: BlockedTransfer,
  ranges: Iterable<{ byteOffset: number; byteLength: number }>,
  read: (start: number, end: number) => Uint8Array,
): BlockedTransfer {
  const { blocks, index, storedMask, blockSize, totalLength } = transfer;
  const wanted = new Set<number>();
  for (const { byteOffset, byteLength } of ranges) {
    if (!(byteLength > 0) || byteOffset < 0 || byteOffset + byteLength > totalLength) continue;
    const last = Math.floor((byteOffset + byteLength - 1) / blockSize);
    for (let i = Math.floor(byteOffset / blockSize); i <= last && wanted.size < MAX_VERBATIM_BLOCKS; i++) if (storedMask[i] !== 1) wanted.add(i);
  }
  if (wanted.size === 0) return transfer;
  const parts: Uint8Array[] = [];
  const nextIndex = new Uint32Array(index.length);
  const nextMask = storedMask.slice();
  for (let i = 0; i < storedMask.length; i++) {
    if (wanted.has(i)) nextMask[i] = 1;
    const part = wanted.has(i) ? read(i * blockSize, Math.min((i + 1) * blockSize, totalLength)) : blocks.subarray(index[i], index[i + 1]);
    parts.push(part);
    nextIndex[i + 1] = nextIndex[i] + part.byteLength;
  }
  const nextBlocks = new Uint8Array(nextIndex[storedMask.length]);
  parts.forEach((part, i) => nextBlocks.set(part, nextIndex[i]));
  return { ...transfer, blocks: nextBlocks, index: nextIndex, storedMask: nextMask };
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
        ...(validPayloadRef(table.refBloom, payloadBytes, 1) ? {
          refBloom: {
            bytes: new Uint8Array(buffer, payloadStart + table.refBloom[0], table.refBloom[1]),
            bytesPerBlock: table.refBloomBytes ?? 0,
            version: table.refBloomVersion ?? 0,
          },
        } : {}),
      });
    } catch (error) {
      if (isAbortError(error) || isOutOfMemory(error)) throw error;
      // Corrupt block index/counts fall back to a fresh parse.
      return null;
    }
  }
  return null;
}
