/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Block-compressed shared source backing for out-of-core geometry workers and
 * the sparse pre-pass. Structurally identical to `@ifc-lite/parser`'s
 * `IfcSourceTransfer` `blocked` arm so one SAB-backed compressed payload feeds
 * the parser worker, the sparse pre-pass, and every geometry worker without
 * ever allocating a contiguous 1+ GB source buffer.
 */

import { inflateSync } from 'fflate';
import { decompressLz4Block } from './lz4-block.js';
import { sabByteSource, type OutOfCoreByteSource } from './out-of-core.js';

export interface BlockedSourceTransfer {
  kind: 'blocked';
  blocks: Uint8Array;
  index: Uint32Array;
  storedMask: Uint8Array;
  blockSize: number;
  totalLength: number;
  contentKey: string;
}

export type SharedSourceBacking = SharedArrayBuffer | BlockedSourceTransfer;

export function isBlockedSourceTransfer(value: unknown): value is BlockedSourceTransfer {
  return typeof value === 'object'
    && value !== null
    && (value as Partial<BlockedSourceTransfer>).kind === 'blocked'
    && (value as Partial<BlockedSourceTransfer>).blocks instanceof Uint8Array
    && (value as Partial<BlockedSourceTransfer>).index instanceof Uint32Array;
}

export function sharedSourceByteLength(source: SharedSourceBacking): number {
  return isBlockedSourceTransfer(source) ? source.totalLength : source.byteLength;
}

const DEFAULT_WORKER_BLOCK_CACHE_BYTES = 48 * 1024 * 1024;
const MAX_POOLED_BUFFERS = 128;

/**
 * Random-access `OutOfCoreByteSource` over a shared block-compressed payload
 * with a bounded LRU cache of inflated 64 KiB blocks and zero-alloc `readInto`.
 */
export function blockStoreByteSource(
  payload: BlockedSourceTransfer,
  cacheBytes: number = DEFAULT_WORKER_BLOCK_CACHE_BYTES,
): OutOfCoreByteSource {
  const { blocks, index, storedMask, blockSize, totalLength } = payload;
  const maxCachedBlocks = Math.max(1, Math.floor(cacheBytes / blockSize));
  const cache = new Map<number, Uint8Array>();
  const pool: Uint8Array[] = [];
  let lastIdx = -1;
  let lastBlock: Uint8Array | null = null;

  const blockLength = (i: number): number => Math.min(blockSize, totalLength - i * blockSize);

  const takeExact = (length: number): Uint8Array | null => {
    for (let i = pool.length - 1; i >= 0; i--) {
      if (pool[i].byteLength === length) {
        const buf = pool[i];
        pool.splice(i, 1);
        return buf;
      }
    }
    return null;
  };

  const getBlock = (i: number): Uint8Array => {
    if (i === lastIdx && lastBlock !== null) return lastBlock;
    const cached = cache.get(i);
    if (cached !== undefined) {
      if (cache.size >= maxCachedBlocks) {
        cache.delete(i);
        cache.set(i, cached);
      }
      lastIdx = i;
      lastBlock = cached;
      return cached;
    }
    const compressed = blocks.subarray(index[i], index[i + 1]);
    const length = blockLength(i);
    let out: Uint8Array;
    const mode = storedMask[i];
    if (mode === 1) {
      out = takeExact(length) ?? new Uint8Array(length);
      out.set(compressed.subarray(0, length));
    } else if (mode === 2) {
      out = takeExact(length) ?? new Uint8Array(length);
      decompressLz4Block(compressed, out);
    } else {
      const reused = takeExact(length);
      out = reused !== null ? inflateSync(compressed, { out: reused }) : inflateSync(compressed);
    }
    cache.set(i, out);
    while (cache.size > maxCachedBlocks) {
      const oldest = cache.keys().next().value as number;
      const evicted = cache.get(oldest);
      cache.delete(oldest);
      if (oldest === lastIdx) { lastIdx = -1; lastBlock = null; }
      if (evicted !== undefined && pool.length < MAX_POOLED_BUFFERS) pool.push(evicted);
    }
    lastIdx = i;
    lastBlock = out;
    return out;
  };

  const readInto = (offset: number, length: number, dst: Uint8Array, dstOffset: number): number => {
    if (length <= 0) return 0;
    const end = Math.min(totalLength, offset + length);
    if (end <= offset) return 0;
    const first = Math.floor(offset / blockSize);
    const last = Math.floor((end - 1) / blockSize);
    if (first === last) {
      const block = getBlock(first);
      const from = offset - first * blockSize;
      const len = end - offset;
      if (len <= 128) {
        for (let k = 0; k < len; k++) dst[dstOffset + k] = block[from + k];
      } else {
        dst.set(block.subarray(from, from + len), dstOffset);
      }
      return len;
    }
    let written = 0;
    for (let i = first; i <= last; i++) {
      const block = getBlock(i);
      const blockStart = i * blockSize;
      const from = Math.max(offset, blockStart) - blockStart;
      const to = Math.min(end, blockStart + blockLength(i)) - blockStart;
      if (to > from) {
        dst.set(block.subarray(from, to), dstOffset + written);
        written += to - from;
      }
    }
    return written;
  };

  return {
    size: totalLength,
    read(offset: number, length: number): Uint8Array {
      if (length <= 0) return new Uint8Array(0);
      const end = Math.min(totalLength, offset + length);
      if (end <= offset) return new Uint8Array(0);
      const first = Math.floor(offset / blockSize);
      const last = Math.floor((end - 1) / blockSize);
      if (first === last) {
        const block = getBlock(first);
        const startInBlock = offset - first * blockSize;
        return block.subarray(startInBlock, startInBlock + (end - offset));
      }
      const out = new Uint8Array(end - offset);
      readInto(offset, end - offset, out, 0);
      return out;
    },
    readInto,
  };
}

export function byteSourceFromBacking(
  source: SharedSourceBacking,
  cacheBytes: number = DEFAULT_WORKER_BLOCK_CACHE_BYTES,
): OutOfCoreByteSource {
  return isBlockedSourceTransfer(source)
    ? blockStoreByteSource(source, cacheBytes)
    : sabByteSource(source);
}
