/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Worker-side file-backed shard scanner for 200 MiB+ IFC files.
 *
 * Reads a worker's aligned `[rangeStart, rangeEnd)` slice directly from a
 * `File` in 16 MiB sub-windows via `FileReaderSync` (no contiguous 1 GB
 * SharedArrayBuffer on the host), and in that single pass:
 *   1. Runs `scanEntityIndexShard` on each 16 MiB sub-window (capping worker
 *      WASM linear memory at ~24–32 MiB instead of full shard/file size).
 *   2. Compresses each 64 KiB block with raw LZ4 (`compressLz4Block`,
 *      `storedMask = 2`, verbatim `1` if incompressible) to build the shared
 *      block-compressed source.
 *   3. Computes 1 MiB SHA-256 chunk digests for exact `placement-sha256-1m-v1`
 *      identity (eliminating a second 1 GB read by `source-identity.worker`).
 */

import { compressLz4Block, createLz4CompressScratch } from './lz4-block.js';
import {
  SHARD_WINDOW_MARGIN_BYTES,
  SHARD_WINDOW_MAX_MARGIN_BYTES,
  isWindowScanComplete,
  mergeSubWindowShards,
  rebaseShardColumns,
  type ShardScanApi,
  type ShardScanColumns,
} from './shard-window-scan.js';

export { mergeSubWindowShards };

/** Align shard splits to 1 MiB — exact multiple of 64 KiB blocks and 1 MiB SHA chunks. */
export const FILE_SHARD_ALIGN_BYTES = 1024 * 1024;
/** 16 MiB sub-window caps peak WASM linear memory per worker during shard scan. */
export const FILE_SHARD_SUB_WINDOW_BYTES = 16 * 1024 * 1024;
/** 64 KiB block size matching `@ifc-lite/parser` `BlockStore`. */
export const FILE_SHARD_BLOCK_SIZE = 64 * 1024;
/** Maximum file size whose record start offsets fit in `Uint32Array` (exact 4 GiB has max offset `0xffff_ffff`). */
const MAX_U32_INDEXED_FILE_BYTES = 0x1_0000_0000;

export interface GeometryWorkerScanFileShardMessage {
  type: 'scan-file-shard';
  file: File;
  shardIndex: number;
  rangeStart: number;
  rangeEnd: number;
}

export interface FileShardScanResult extends ShardScanColumns {
  compressedBlocks: Uint8Array;
  blockSizes: Uint32Array;
  storedMask: Uint8Array;
  sha256ChunkHexes: string[];
}

/** Partition `[0, fileSize)` into non-empty ranges aligned to 1 MiB boundaries. */
export function alignFileShardRanges(fileSize: number, count: number): Array<[number, number]> {
  if (fileSize <= 0) return [[0, 0]];
  const fullUnits = Math.floor(fileSize / FILE_SHARD_ALIGN_BYTES);
  const req = Number.isFinite(count) ? Math.floor(count) : 1;
  const effCount = Math.max(1, Math.min(req, Math.max(1, fullUnits)));
  if (effCount === 1) return [[0, fileSize]];
  const ranges: Array<[number, number]> = [];
  let prev = 0;
  for (let i = 0; i < effCount; i++) {
    const end = i + 1 === effCount
      ? fileSize
      : Math.floor(((i + 1) * fullUnits) / effCount) * FILE_SHARD_ALIGN_BYTES;
    ranges.push([prev, end]);
    prev = end;
  }
  return ranges;
}

function bytesToHex(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    out += (b < 16 ? '0' : '') + b.toString(16);
  }
  return out;
}

async function sha256ChunkHex(bytes: Uint8Array): Promise<string | null> {
  if (typeof crypto === 'undefined' || !crypto.subtle) return null;
  const view = bytes.buffer instanceof ArrayBuffer
    ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    : bytes.slice();
  try {
    const digest = await crypto.subtle.digest('SHA-256', view);
    return bytesToHex(digest);
  } catch (err) {
    console.warn('[shard-file-scan] SHA-256 chunk digest failed; degrading placement identity:', err);
    return null;
  }
}

/**
 * Scan, block-compress (64 KiB raw LZ4), and SHA-256-hash (1 MiB chunks)
 * a worker's aligned `[rangeStart, rangeEnd)` slice of `file`.
 * Returns `null` if any sub-window cannot be confirmed within the 64 MiB margin cap.
 */
interface WorkerFileReaderSync {
  readAsArrayBuffer(blob: Blob): ArrayBuffer;
}

export async function scanFileShard(
  api: ShardScanApi,
  file: File,
  rangeStart: number,
  rangeEnd: number,
): Promise<FileShardScanResult | null> {
  const FileReaderSyncCtor = (globalThis as { FileReaderSync?: new () => WorkerFileReaderSync }).FileReaderSync;
  const reader = FileReaderSyncCtor ? new FileReaderSyncCtor() : null;
  const readRange = async (from: number, to: number): Promise<Uint8Array> => {
    const slice = file.slice(from, to);
    if (reader) return new Uint8Array(reader.readAsArrayBuffer(slice));
    return new Uint8Array(await slice.arrayBuffer());
  };

  const fileSize = file.size;
  if (!Number.isInteger(fileSize) || fileSize < 0 || fileSize > MAX_U32_INDEXED_FILE_BYTES) {
    throw new RangeError(`scanFileShard: file size (${fileSize} B) exceeds 4 GiB u32 index limit`);
  }
  if (!Number.isInteger(rangeStart) || !Number.isInteger(rangeEnd) || rangeStart < 0 || rangeEnd < rangeStart || rangeEnd > fileSize) {
    throw new RangeError(`scanFileShard: invalid range [${rangeStart}, ${rangeEnd}) for fileSize=${fileSize}`);
  }
  if (rangeStart % FILE_SHARD_ALIGN_BYTES !== 0) {
    throw new RangeError(`scanFileShard: rangeStart (${rangeStart}) must be a multiple of ${FILE_SHARD_ALIGN_BYTES}`);
  }
  if (rangeEnd < fileSize && rangeEnd % FILE_SHARD_ALIGN_BYTES !== 0) {
    throw new RangeError(`scanFileShard: non-final rangeEnd (${rangeEnd}) must be a multiple of ${FILE_SHARD_ALIGN_BYTES}`);
  }
  const lz4Scratch = createLz4CompressScratch(FILE_SHARD_BLOCK_SIZE);
  const subShards: ShardScanColumns[] = [];
  const SLAB_BYTES = 4 * 1024 * 1024;
  const slabs: Array<{ buf: Uint8Array; len: number } | null> = [];
  let activeSlab = new Uint8Array(SLAB_BYTES);
  let activePos = 0;
  let compressedTotal = 0;
  const appendCompressed = (src: Uint8Array, len: number): void => {
    if (activePos + len > activeSlab.byteLength) {
      if (activePos > 0) slabs.push({ buf: activeSlab, len: activePos });
      activeSlab = new Uint8Array(Math.max(SLAB_BYTES, len));
      activePos = 0;
    }
    activeSlab.set(src.subarray(0, len), activePos);
    activePos += len;
    compressedTotal += len;
  };
  const blockSizes: number[] = [];
  const storedMask: number[] = [];
  const sha256ChunkHexes: string[] = [];
  let shaAvailable = true;

  let scanCursor = rangeStart;
  let scanDone = rangeStart >= rangeEnd;
  let finalHandoff = -1;

  for (let blockPos = rangeStart; blockPos < rangeEnd; blockPos += FILE_SHARD_SUB_WINDOW_BYTES) {
    const blockEnd = Math.min(rangeEnd, blockPos + FILE_SHARD_SUB_WINDOW_BYTES);
    const readFrom = blockPos > 0 ? blockPos - 1 : 0;
    const readTo = Math.min(fileSize, blockEnd + SHARD_WINDOW_MARGIN_BYTES);
    const raw = await readRange(readFrom, readTo);
    const chunkBytes = raw.subarray(blockPos - readFrom, blockEnd - readFrom);

    // 1. Kick off async WebCrypto SHA-256 on each 1 MiB chunk while CPU compresses & scans.
    const shaPromises: Promise<string | null>[] = [];
    if (shaAvailable) {
      for (let m = 0; m < chunkBytes.byteLength; m += FILE_SHARD_ALIGN_BYTES) {
        const mEnd = Math.min(chunkBytes.byteLength, m + FILE_SHARD_ALIGN_BYTES);
        shaPromises.push(sha256ChunkHex(chunkBytes.subarray(m, mEnd)));
      }
    }

    // 2. LZ4-compress each 64 KiB block (storedMask = 2; verbatim = 1 if incompressible).
    for (let b = 0; b < chunkBytes.byteLength; b += FILE_SHARD_BLOCK_SIZE) {
      const bEnd = Math.min(chunkBytes.byteLength, b + FILE_SHARD_BLOCK_SIZE);
      const block = chunkBytes.subarray(b, bEnd);
      const compressedLen = compressLz4Block(block, lz4Scratch);
      if (compressedLen < block.byteLength) {
        appendCompressed(lz4Scratch.out, compressedLen);
        blockSizes.push(compressedLen);
        storedMask.push(2);
      } else {
        appendCompressed(block, block.byteLength);
        blockSizes.push(block.byteLength);
        storedMask.push(1);
      }
    }

    // 3. Scan STEP records in `[scanCursor, blockEnd)` via bounded 16 MiB window.
    if (!scanDone && scanCursor < blockEnd) {
      const scanFrom = scanCursor > 0 ? scanCursor - 1 : 0;
      let confirmed: ShardScanColumns | null = null;
      if (scanFrom >= readFrom) {
        const win = raw.subarray(scanFrom - readFrom, readTo - readFrom);
        const shard = api.scanEntityIndexShard(win, scanCursor - scanFrom, blockEnd - scanFrom);
        if (readTo === fileSize || isWindowScanComplete(win, shard, scanCursor - scanFrom)) {
          confirmed = rebaseShardColumns(shard, scanFrom);
        }
      }
      if (!confirmed) {
        for (
          let margin = SHARD_WINDOW_MARGIN_BYTES * 8;
          ;
          margin = Math.min(margin * 8, SHARD_WINDOW_MAX_MARGIN_BYTES)
        ) {
          const retryTo = Math.min(fileSize, blockEnd + margin);
          const win = await readRange(scanFrom, retryTo);
          const shard = api.scanEntityIndexShard(win, scanCursor - scanFrom, blockEnd - scanFrom);
          if (retryTo === fileSize || isWindowScanComplete(win, shard, scanCursor - scanFrom)) {
            confirmed = rebaseShardColumns(shard, scanFrom);
            break;
          }
          if (margin >= SHARD_WINDOW_MAX_MARGIN_BYTES) return null;
        }
      }
      subShards.push(confirmed);
      if (confirmed.handoff < 0) {
        finalHandoff = -1;
        scanDone = true;
      } else {
        scanCursor = confirmed.handoff;
        finalHandoff = confirmed.handoff;
        if (scanCursor >= rangeEnd) scanDone = true;
      }
    }

    // Wait for this 16 MiB chunk's SHA-256 digests before releasing `raw`.
    if (shaPromises.length > 0) {
      const hashes = await Promise.all(shaPromises);
      for (const h of hashes) {
        if (h === null) { shaAvailable = false; sha256ChunkHexes.length = 0; break; }
        sha256ChunkHexes.push(h);
      }
    }
  }

  if (activePos > 0) slabs.push({ buf: activeSlab, len: activePos });
  const merged = mergeSubWindowShards(subShards, finalHandoff);
  subShards.length = 0;
  const compressedBlocks = new Uint8Array(compressedTotal);
  let offset = 0;
  for (let i = 0; i < slabs.length; i++) {
    const slab = slabs[i];
    if (!slab) continue;
    compressedBlocks.set(slab.buf.subarray(0, slab.len), offset);
    offset += slab.len;
    slabs[i] = null;
  }

  return {
    ...merged,
    compressedBlocks,
    blockSizes: Uint32Array.from(blockSizes),
    storedMask: Uint8Array.from(storedMask),
    sha256ChunkHexes,
  };
}
