/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Block-compressed backing store for {@link IfcSourceBytes} (#2183).
 *
 * The source is the whole IFC file, resident for the model's lifetime because
 * property and attribute reads slice it synchronously during React render. On
 * a 342 MB model that is 327 MB of the viewer's main-thread heap. Deflating it
 * into fixed-size blocks and inflating on demand trades that for ~67 MB plus a
 * small cache.
 *
 * The numbers this design is built on, measured with fflate 0.8.3 on the real
 * 342.7 MB model rather than assumed:
 *
 *   - 64 KiB blocks at level 6: 342.7 MB -> 67 MB (19.7%), and an inflate costs
 *     0.18 ms p50 / 0.40 ms max. 256 KiB stores 3 MB less but triples the p50
 *     to 0.69 ms, which is the wrong trade for a synchronous read on the render
 *     path. 16 KiB gives back 10 MB for latency nothing needs.
 *   - A full per-entity sweep touches 5161 of 5229 blocks -- essentially each
 *     block exactly once -- because expressId order tracks byte offset in STEP.
 *     It is a sequential scan, not a thrash, so cache CAPACITY barely matters:
 *     32 MB and 256 MB are within 7% of each other. The cache is sized for the
 *     interactive working set, not to chase a hit rate.
 *   - Reusing evicted buffers is worth ~13% on a sweep (1.73 -> 1.53 s). Real
 *     but not load-bearing: inflate itself dominates, so the pool stays small
 *     and simple and is never allowed to justify complexity.
 */

import { safeUtf8Decode } from '@ifc-lite/data';
import { inflateSync } from 'fflate';
import { matchingBloomBlocks, usableRefBloom, type RefBloom } from './block-ref-bloom.js';
import { decompressLz4Block } from './lz4-block.js';

/**
 * Reject a payload that cannot describe a real source.
 *
 * Not defensive noise: `adoptBlocks` builds a store straight from a
 * `postMessage` payload, and the read path's contract is that it never throws.
 */
function assertValidPayload(p: BlockedPayload): void {
  if (!Number.isInteger(p.blockSize) || p.blockSize <= 0) {
    throw new Error(`BlockStore: blockSize must be a positive integer, got ${p.blockSize}`);
  }
  if (!Number.isInteger(p.totalLength) || p.totalLength < 0) {
    throw new Error(`BlockStore: totalLength must be a non-negative integer, got ${p.totalLength}`);
  }
  const blockCount = Math.ceil(p.totalLength / p.blockSize);
  if (p.index.length !== blockCount + 1) {
    throw new Error(
      `BlockStore: index has ${p.index.length} entries, expected ${blockCount + 1} `
      + `for ${p.totalLength} bytes in ${p.blockSize}-byte blocks`,
    );
  }
  if (p.storedMask.length !== blockCount) {
    throw new Error(
      `BlockStore: storedMask has ${p.storedMask.length} entries, expected ${blockCount}`,
    );
  }
  for (let i = 1; i < p.index.length; i++) {
    if (p.index[i] < p.index[i - 1]) {
      throw new Error(`BlockStore: index is not monotonic at ${i}`);
    }
  }
  if (blockCount > 0 && p.index[blockCount] > p.blocks.byteLength) {
    throw new Error(
      `BlockStore: index ends at ${p.index[blockCount]} but blocks hold ${p.blocks.byteLength} bytes`,
    );
  }
  for (let i = 0; i < blockCount; i++) {
    const mode = p.storedMask[i];
    if (mode > 2) {
      throw new Error(`BlockStore: unsupported storedMask mode ${mode} at block ${i}`);
    }
    if (mode === 1) {
      const expectedLen = i === blockCount - 1
        ? p.totalLength - i * p.blockSize
        : p.blockSize;
      const storedLen = p.index[i + 1] - p.index[i];
      if (storedLen !== expectedLen) {
        throw new Error(`BlockStore: verbatim block ${i} length ${storedLen} !== expected ${expectedLen}`);
      }
    }
  }
}

/** Fixed-size blocks. See the header for why 64 KiB and not 256 KiB. */
export const DEFAULT_BLOCK_SIZE = 64 * 1024;

/**
 * Inflated-block cache capacity, in bytes.
 *
 * 32 MB = 512 blocks. Sized from the measured interactive working set: the
 * worst interactive case observed (a 1000-product selection) touches 500
 * blocks. Sweeps are unaffected by capacity, so there is nothing to buy by
 * going larger, and every byte here comes straight off the win.
 */
export const DEFAULT_CACHE_BYTES = 32 * 1024 * 1024;

/** Evicted buffers kept for reuse. Small on purpose: worth ~13%, not more. */
const MAX_POOLED_BUFFERS = 64;

export interface BlockStoreCounters {
  /** Block inflations performed. The number a regression pins. */
  inflates: number;
  /** Reads served entirely from cached blocks. */
  hits: number;
  /** Reads that had to inflate at least one block. */
  misses: number;
  /** Reads spanning a block boundary, which must stitch. */
  boundaryStitches: number;
  /** Inflated bytes produced, cumulative. */
  bytesInflated: number;
  /** Inflations that reused a pooled buffer. */
  poolReuses: number;
  /** Blocks dropped from the cache. */
  evictions: number;
}

/** The wire/consructor shape: compressed blocks plus their offset index. */
export interface BlockedPayload {
  /** All compressed blocks, concatenated. */
  blocks: Uint8Array;
  /**
   * `blocks` offsets, length `blockCount + 1`. Block `i` occupies
   * `[index[i], index[i + 1])`, so the last entry is `blocks.byteLength`.
   */
  index: Uint32Array;
  /**
   * One byte per block: 0 = deflated, 1 = stored verbatim, 2 = LZ4 raw block.
   * Incompressible blocks (already-compressed payloads embedded in a STEP file)
   * stay verbatim so a block store can never grow past the source size.
   */
  storedMask: Uint8Array;
  blockSize: number;
  /** Logical length of the original source. */
  totalLength: number;
  /** Which blocks name which `#id` (#15459). */
  refBloom?: RefBloom;
}

/**
 * Random-access reader over compressed blocks.
 *
 * Deliberately NOT an `IfcSourceBytes`: that interface is the store's public
 * contract and must keep exactly one implementation from the outside. This is
 * the machinery the accessor switches onto in place.
 */
export class BlockStore {
  readonly blockSize: number;
  readonly totalLength: number;
  readonly blockCount: number;

  readonly #blocks: Uint8Array;
  readonly #index: Uint32Array;
  readonly #storedMask: Uint8Array;
  readonly #refBloom: RefBloom | undefined;

  /** Inflated blocks. A `Map` is insertion-ordered, which is the LRU order. */
  readonly #cache = new Map<number, Uint8Array>();
  readonly #pool: Uint8Array[] = [];
  readonly #maxCachedBlocks: number;
  #lastIdx = -1;
  #lastBlock: Uint8Array | null = null;

  readonly counters: BlockStoreCounters = {
    inflates: 0, hits: 0, misses: 0, boundaryStitches: 0,
    bytesInflated: 0, poolReuses: 0, evictions: 0,
  };

  constructor(payload: BlockedPayload, cacheBytes: number = DEFAULT_CACHE_BYTES) {
    // Validated because this is reached from `sourceBytesFromTransferable`,
    // i.e. across a worker boundary, where the payload is whatever the other
    // side sent. `IfcSourceBytes.slice` promises never to throw; a malformed
    // payload would break that promise deep inside a read, far from the cause.
    // Failing loudly at construction keeps the blast radius at the boundary.
    assertValidPayload(payload);
    this.blockSize = payload.blockSize;
    this.totalLength = payload.totalLength;
    this.#blocks = payload.blocks;
    this.#index = payload.index;
    this.#storedMask = payload.storedMask;
    this.blockCount = Math.max(0, payload.index.length - 1);
    this.#refBloom = usableRefBloom(payload.refBloom, this.blockCount);
    // At least one block, or a read on a tiny source could never be served.
    this.#maxCachedBlocks = Math.max(1, Math.floor(cacheBytes / payload.blockSize));
  }

  /** Uncompressed length of block `i`; the last block is short. */
  #blockLength(i: number): number {
    const start = i * this.blockSize;
    return Math.min(this.blockSize, this.totalLength - start);
  }

  /**
   * The inflated block `i`, from cache or by inflating it.
   *
   * The returned view is owned by the cache and is only valid until the block
   * is evicted, which is why every public read copies out of it rather than
   * handing it to a caller.
   */
  #block(i: number): Uint8Array {
    if (i === this.#lastIdx && this.#lastBlock !== null) return this.#lastBlock;
    const cached = this.#cache.get(i);
    if (cached !== undefined) {
      // Refresh recency: delete + re-set moves it to the end of the Map order.
      this.#cache.delete(i);
      this.#cache.set(i, cached);
      this.#lastIdx = i;
      this.#lastBlock = cached;
      return cached;
    }

    const from = this.#index[i];
    const to = this.#index[i + 1];
    const compressed = this.#blocks.subarray(from, to);
    const length = this.#blockLength(i);

    let out: Uint8Array;
    const mode = this.#storedMask[i];
    if (mode === 1) {
      if (compressed.byteLength !== length) throw new Error(`BlockStore corrupt verbatim block ${i}: expected ${length}, got ${compressed.byteLength}`);
      out = this.#take(length);
      out.set(compressed);
    } else if (mode === 2) {
      out = this.#take(length);
      const decoded = decompressLz4Block(compressed, out);
      if (decoded !== length) throw new Error(`BlockStore corrupt LZ4 block ${i}: expected ${length}, got ${decoded}`);
      this.counters.inflates++;
      this.counters.bytesInflated += decoded;
    } else if (mode === 0) {
      const target = this.#take(length + 1);
      out = inflateSync(compressed, { out: target });
      if (out.byteLength !== length) throw new Error(`BlockStore corrupt deflate block ${i}: expected ${length}, got ${out.byteLength}`);
      this.counters.inflates++;
      this.counters.bytesInflated += out.byteLength;
    } else {
      throw new Error(`BlockStore unsupported block mode ${mode} at block ${i}`);
    }
    this.#cache.set(i, out);
    this.#evictIfNeeded();
    this.#lastIdx = i;
    this.#lastBlock = out;
    return out;
  }

  /** A pooled buffer of exactly `length`, or null when none fits. */
  #takeExact(length: number): Uint8Array | null {
    for (let i = this.#pool.length - 1; i >= 0; i--) {
      const buf = this.#pool[i];
      if (buf.byteLength === length || (buf.byteOffset === 0 && buf.buffer.byteLength === length)) {
        this.#pool.splice(i, 1);
        this.counters.poolReuses++;
        return buf.byteLength === length ? buf : new Uint8Array(buf.buffer);
      }
    }
    return null;
  }

  #take(length: number): Uint8Array {
    return this.#takeExact(length) ?? new Uint8Array(length);
  }

  #evictIfNeeded(): void {
    while (this.#cache.size > this.#maxCachedBlocks) {
      const oldest = this.#cache.keys().next().value as number;
      const buf = this.#cache.get(oldest);
      this.#cache.delete(oldest);
      if (oldest === this.#lastIdx) { this.#lastIdx = -1; this.#lastBlock = null; }
      this.counters.evictions++;
      if (buf !== undefined && this.#pool.length < MAX_POOLED_BUFFERS) this.#pool.push(buf);
    }
  }

  #recordRangeCounters(first: number, last: number): void {
    // Counted BEFORE reading, while still knowable (before #block populates #cache).
    let served = true;
    for (let i = first; i <= last; i++) {
      if (!this.#cache.has(i)) { served = false; break; }
    }
    if (served) this.counters.hits++;
    else this.counters.misses++;
    if (first !== last) this.counters.boundaryStitches++;
  }

  #copyBlocks(first: number, last: number, start: number, end: number, dst: Uint8Array, dstOffset: number): number {
    let written = 0;
    for (let i = first; i <= last; i++) {
      const block = this.#block(i);
      const blockStart = i * this.blockSize;
      const from = Math.max(start, blockStart) - blockStart;
      // #blockLength, not block.byteLength: for a malformed payload, trusting byteLength would overflow.
      const to = Math.min(end, blockStart + this.#blockLength(i)) - blockStart;
      if (to > from) {
        dst.set(block.subarray(from, to), dstOffset + written);
        written += to - from;
      }
    }
    return written;
  }

  /** Bytes in `[start, end)`, always copied (never a view into an evictable cache block). */
  read(start: number, end: number): Uint8Array {
    if (end <= start) return new Uint8Array(0);
    const first = Math.floor(start / this.blockSize);
    const last = Math.floor((end - 1) / this.blockSize);
    this.#recordRangeCounters(first, last);
    if (first === last) {
      const block = this.#block(first);
      const offset = start - first * this.blockSize;
      return block.slice(offset, offset + (end - start));
    }
    const out = new Uint8Array(end - start);
    this.#copyBlocks(first, last, start, end, out, 0);
    return out;
  }

  /** Copy `[start, end)` into `dst` at `dstOffset` without allocating a temporary buffer. */
  readInto(start: number, end: number, dst: Uint8Array, dstOffset: number): number {
    if (Number.isNaN(start) || Number.isNaN(end)) {
      throw new RangeError(`BlockStore readInto invalid range: start=${start}, end=${end}`);
    }
    const s = Math.max(0, Math.min(this.totalLength, Math.trunc(start)));
    const e = Math.max(s, Math.min(this.totalLength, Math.trunc(end)));
    if (e <= s) return 0;
    if (!Number.isInteger(dstOffset) || dstOffset < 0 || dstOffset + (e - s) > dst.length) {
      throw new RangeError(`BlockStore readInto destination out of bounds: dstOffset=${dstOffset}, len=${e - s}, dst=${dst.length}`);
    }
    const first = Math.floor(s / this.blockSize);
    const last = Math.floor((e - 1) / this.blockSize);
    this.#recordRangeCounters(first, last);
    return this.#copyBlocks(first, last, s, e, dst, dstOffset);
  }

  /**
   * UTF-8 decode of `[start, end)`.
   *
   * Goes through the same {@link read}, so a multi-byte sequence straddling a
   * block boundary is decoded from stitched bytes and cannot be split.
   */
  decodeUtf8(start: number, end: number): string {
    if (end <= start) return '';
    return safeUtf8Decode(this.read(start, end), 0, end - start);
  }

  /**
   * The whole source, contiguous.
   *
   * Allocates `totalLength` and inflates every block, so it costs roughly a
   * full sweep (~1.8 s and 343 MB on the reference model). It exists because
   * some consumers genuinely need all the bytes; it is not a fallback to reach
   * for casually, and `withMaterialized` on the accessor is the scoped form.
   */
  materialize(): Uint8Array {
    const out = new Uint8Array(this.totalLength);
    for (let i = 0; i < this.blockCount; i++) {
      out.set(this.#block(i), i * this.blockSize);
    }
    return out;
  }

  /** Compressed size, for accounting and the dev counter. */
  get storedBytes(): number {
    return this.#blocks.byteLength;
  }

  /** Inflated bytes currently held by the cache and the pool. */
  get residentBytes(): number {
    let n = 0;
    for (const b of this.#cache.values()) n += b.byteLength;
    for (const b of this.#pool) n += b.byteLength;
    return n;
  }

  /** Drop cached blocks and pooled buffers. */
  clearCache(): void {
    this.#cache.clear();
    this.#pool.length = 0;
    this.#lastIdx = -1;
    this.#lastBlock = null;
  }

  /** Ascending indices of the blocks that may name `targetId`, or null without a usable filter (#15459). */
  candidateRefBlocks(targetId: number): number[] | null {
    return this.#refBloom ? matchingBloomBlocks(this.#refBloom, this.blockCount, targetId) : null;
  }

  /** The payload, for handing this store to a worker without inflating. */
  toPayload(): BlockedPayload {
    return {
      blocks: this.#blocks,
      index: this.#index,
      storedMask: this.#storedMask,
      blockSize: this.blockSize,
      totalLength: this.totalLength,
      ...(this.#refBloom ? { refBloom: this.#refBloom } : {}),
    };
  }
}
