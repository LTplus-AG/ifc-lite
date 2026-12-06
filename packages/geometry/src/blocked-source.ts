/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Block-compressed shared source backing for out-of-core geometry workers and
 * the sparse pre-pass. Structurally aligned with `@ifc-lite/parser`'s
 * `IfcSourceTransfer` `blocked` arm (`storedMask`: 0 = deflate, 1 = verbatim,
 * 2 = LZ4; parser `BlockStore` LZ4 decoding lands in the companion parser PR
 * before parser-worker wiring) so one SAB-backed compressed payload feeds every
 * consumer without allocating a contiguous 1+ GB source buffer.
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
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<BlockedSourceTransfer>;
  return candidate.kind === 'blocked'
    && candidate.blocks instanceof Uint8Array
    && candidate.index instanceof Uint32Array
    && candidate.storedMask instanceof Uint8Array
    && typeof candidate.blockSize === 'number'
    && typeof candidate.totalLength === 'number'
    && typeof candidate.contentKey === 'string';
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
  if (!Number.isInteger(blockSize) || blockSize <= 0) {
    throw new RangeError(`BlockedSource invalid blockSize: ${blockSize}`);
  }
  if (!Number.isInteger(totalLength) || totalLength < 0) {
    throw new RangeError(`BlockedSource invalid totalLength: ${totalLength}`);
  }
  const blockCount = Math.ceil(totalLength / blockSize);
  if (index.length !== blockCount + 1) {
    throw new RangeError(`BlockedSource invalid index length: expected ${blockCount + 1}, got ${index.length}`);
  }
  if (storedMask.length !== blockCount) {
    throw new RangeError(`BlockedSource invalid storedMask length: expected ${blockCount}, got ${storedMask.length}`);
  }
  const effectiveCacheBytes = Number.isFinite(cacheBytes) && cacheBytes > 0
    ? cacheBytes
    : DEFAULT_WORKER_BLOCK_CACHE_BYTES;
  const maxCachedBlocks = Math.max(1, Math.floor(effectiveCacheBytes / blockSize));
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
      cache.delete(i);
      cache.set(i, cached);
      lastIdx = i;
      lastBlock = cached;
      return cached;
    }
    const startByte = index[i];
    const endByte = index[i + 1];
    if (endByte < startByte || endByte > blocks.byteLength) {
      throw new Error(`BlockedSource corrupt index range at block ${i}: [${startByte}, ${endByte}) vs ${blocks.byteLength}`);
    }
    const compressed = blocks.subarray(startByte, endByte);
    const length = blockLength(i);
    let out: Uint8Array;
    const mode = storedMask[i];
    if (mode === 1) {
      if (compressed.byteLength !== length) {
        throw new Error(`BlockedSource corrupt verbatim block ${i}: expected ${length}, got ${compressed.byteLength}`);
      }
      out = takeExact(length) ?? new Uint8Array(length);
      out.set(compressed);
    } else if (mode === 2) {
      out = takeExact(length) ?? new Uint8Array(length);
      const decoded = decompressLz4Block(compressed, out);
      if (decoded !== length) {
        throw new Error(`BlockedSource corrupt LZ4 block ${i}: expected ${length}, got ${decoded}`);
      }
    } else if (mode === 0) {
      const reused = takeExact(length);
      out = reused !== null ? inflateSync(compressed, { out: reused }) : inflateSync(compressed);
      if (out.byteLength !== length) {
        throw new Error(`BlockedSource corrupt deflate block ${i}: expected ${length}, got ${out.byteLength}`);
      }
    } else {
      throw new Error(`BlockedSource unsupported block mode ${mode} at block ${i}`);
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
    if (offset < 0 || length <= 0 || offset >= totalLength) return 0;
    const end = Math.min(totalLength, offset + length);
    if (end <= offset) return 0;
    const len = end - offset;
    if (dstOffset < 0 || dstOffset + len > dst.length) {
      throw new RangeError(`BlockedSource readInto destination out of bounds: dstOffset=${dstOffset}, len=${len}, dst=${dst.length}`);
    }
    const first = Math.floor(offset / blockSize);
    const last = Math.floor((end - 1) / blockSize);
    if (first === last) {
      const block = getBlock(first);
      const from = offset - first * blockSize;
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
      if (offset < 0 || length <= 0 || offset >= totalLength) return new Uint8Array(0);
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
