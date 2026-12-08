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
 *   2. Deflates each 64 KiB block with `fflate.deflateSync(level: 1)` to build
 *      the shared block-compressed source (~21% of raw size on real IFCs).
 *   3. Computes 1 MiB SHA-256 chunk digests for exact `placement-sha256-1m-v1`
 *      identity (eliminating a second 1 GB read by `source-identity.worker`).
 */

import { compressLz4Block, createLz4CompressScratch } from './lz4-block.js';
import {
  SHARD_WINDOW_MARGIN_BYTES,
  SHARD_WINDOW_MAX_MARGIN_BYTES,
  isWindowScanComplete,
  rebaseShardColumns,
  type ShardScanApi,
  type ShardScanColumns,
} from './shard-window-scan.js';

/** Align shard splits to 1 MiB — exact multiple of 64 KiB blocks and 1 MiB SHA chunks. */
export const FILE_SHARD_ALIGN_BYTES = 1024 * 1024;
/** 16 MiB sub-window caps peak WASM linear memory per worker during shard scan. */
export const FILE_SHARD_SUB_WINDOW_BYTES = 16 * 1024 * 1024;
/** 64 KiB block size matching `@ifc-lite/parser` `BlockStore`. */
export const FILE_SHARD_BLOCK_SIZE = 64 * 1024;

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

/** Partition `[0, fileSize)` into `count` ranges aligned to 1 MiB boundaries. */
export function alignFileShardRanges(fileSize: number, count: number): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  let prev = 0;
  for (let i = 0; i < count; i++) {
    const rawEnd = i + 1 === count
      ? fileSize
      : Math.round(((i + 1) * fileSize) / count / FILE_SHARD_ALIGN_BYTES) * FILE_SHARD_ALIGN_BYTES;
    const end = i + 1 === count ? fileSize : Math.max(prev, Math.min(fileSize, rawEnd));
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
  const digest = await crypto.subtle.digest('SHA-256', view);
  return bytesToHex(digest);
}

/** Concatenate contiguous, non-overlapping sub-window scans into one shard result. */
export function mergeSubWindowShards(
  subShards: ShardScanColumns[],
  finalHandoff: number,
): ShardScanColumns {
  if (subShards.length === 1) {
    return { ...subShards[0], handoff: finalHandoff };
  }
  let total = 0;
  let totalRefusals = 0;
  let malformedStart: number | undefined;
  let hasAllTypes = subShards.length > 0;
  for (const s of subShards) {
    total += s.ids.length;
    totalRefusals += s.oversizedIdStarts?.length ?? 0;
    if (malformedStart === undefined && s.malformedStart !== undefined) {
      malformedStart = s.malformedStart;
    }
    if (!s.typeIndices || !s.typeStrings || s.typeIndices.length !== s.ids.length) {
      hasAllTypes = false;
    }
  }
  const ids = new Uint32Array(total);
  const starts = new Uint32Array(total);
  const lengths = new Uint32Array(total);
  const classes = new Uint8Array(total);
  const oversizedIdStarts = new Uint32Array(totalRefusals);
  let typeIndices: Uint16Array | undefined;
  let typeStrings: string[] | undefined;

  if (hasAllTypes) {
    const strMap = new Map<string, number>();
    const names: string[] = [];
    const remaps: Uint16Array[] = [];
    let overflow = false;
    for (const s of subShards) {
      const strs = s.typeStrings!;
      const remap = new Uint16Array(strs.length);
      for (let k = 0; k < strs.length; k++) {
        const name = strs[k];
        let idx = strMap.get(name);
        if (idx === undefined) {
          idx = names.length;
          if (idx > 0xffff) { overflow = true; break; }
          names.push(name);
          strMap.set(name, idx);
        }
        remap[k] = idx;
      }
      if (overflow) break;
      remaps.push(remap);
    }
    if (!overflow) {
      typeIndices = new Uint16Array(total);
      typeStrings = names;
      let o = 0;
      for (let i = 0; i < subShards.length; i++) {
        const src = subShards[i].typeIndices!;
        const remap = remaps[i];
        for (let k = 0; k < src.length; k++) typeIndices[o++] = remap[src[k]];
      }
    }
  }

  let o = 0;
  let ro = 0;
  for (const s of subShards) {
    ids.set(s.ids, o);
    starts.set(s.starts, o);
    lengths.set(s.lengths, o);
    classes.set(s.classes, o);
    o += s.ids.length;
    if (s.oversizedIdStarts && s.oversizedIdStarts.length > 0) {
      oversizedIdStarts.set(s.oversizedIdStarts, ro);
      ro += s.oversizedIdStarts.length;
    }
  }
  return {
    ids,
    starts,
    lengths,
    classes,
    handoff: finalHandoff,
    oversizedIdStarts,
    malformedStart,
    ...(typeIndices && typeStrings ? { typeIndices, typeStrings } : {}),
  };
}

/**
 * Scan, block-compress (64 KiB level-1 deflate), and SHA-256-hash (1 MiB chunks)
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
