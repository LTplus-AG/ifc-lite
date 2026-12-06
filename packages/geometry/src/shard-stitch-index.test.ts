/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { deflateSync } from 'fflate';
import { blockStoreByteSource } from './blocked-source.js';
import { createSparseLocalityQueue } from './geometry-parallel-ooc-dispatch.js';
import { compressLz4Block, createLz4CompressScratch } from './lz4-block.js';
import { alignFileShardRanges, FILE_SHARD_ALIGN_BYTES, FILE_SHARD_BLOCK_SIZE } from './shard-file-scan.js';
import { assembleBlockedSource, buildSortedSabIndex } from './shard-stitch-index.js';

describe('buildSortedSabIndex', () => {
  it('returns input views zero-copy when ids are already strictly ascending', () => {
    const ids = Uint32Array.from([1, 5, 12, 90]);
    const starts = Uint32Array.from([0, 20, 40, 60]);
    const lengths = Uint32Array.from([19, 19, 19, 19]);
    const types = Uint16Array.from([0, 1, 2, 1]);
    const sorted = buildSortedSabIndex(ids, starts, lengths, types);
    expect(sorted.ids).toBe(ids);
    expect(sorted.starts).toBe(starts);
    expect(sorted.lengths).toBe(lengths);
    expect(sorted.typeIndices).toBe(types);
    expect(sorted.uniqueCount).toBe(4);
  });

  it('deduplicates non-decreasing ids keeping the last occurrence', () => {
    const ids = Uint32Array.from([1, 5, 5, 12]);
    const starts = Uint32Array.from([0, 20, 40, 60]);
    const lengths = Uint32Array.from([10, 11, 12, 13]);
    const types = Uint16Array.from([0, 1, 2, 3]);
    const sorted = buildSortedSabIndex(ids, starts, lengths, types);
    expect([...sorted.ids]).toEqual([1, 5, 12]);
    expect([...sorted.starts]).toEqual([0, 40, 60]);
    expect([...sorted.lengths]).toEqual([10, 12, 13]);
    expect([...sorted.typeIndices!]).toEqual([0, 2, 3]);
  });

  it('radix-sorts unsorted >16-bit ids stably with last-wins deduplication', () => {
    const ids = Uint32Array.from([70000, 10, 70000, 5, 131073]);
    const starts = Uint32Array.from([100, 200, 300, 400, 500]);
    const lengths = Uint32Array.from([10, 20, 30, 40, 50]);
    const types = Uint16Array.from([1, 2, 3, 4, 5]);
    const sorted = buildSortedSabIndex(ids, starts, lengths, types);
    expect([...sorted.ids]).toEqual([5, 10, 70000, 131073]);
    expect([...sorted.starts]).toEqual([400, 200, 300, 500]);
    expect([...sorted.lengths]).toEqual([40, 20, 30, 50]);
    expect([...sorted.typeIndices!]).toEqual([4, 2, 3, 5]);
  });
});

describe('assembleBlockedSource & blockStoreByteSource', () => {
  it('stitches deflate, verbatim, and LZ4 blocks across shard pieces and reads across boundaries', async () => {
    const raw = new Uint8Array(FILE_SHARD_BLOCK_SIZE * 2 + 1234);
    for (let i = 0; i < raw.length; i++) raw[i] = (i * 31 + (i >> 7)) & 0xff;
    // Block 0: LZ4, Block 1: deflate, Block 2: verbatim
    const scratch = createLz4CompressScratch(FILE_SHARD_BLOCK_SIZE);
    const b0Raw = raw.subarray(0, FILE_SHARD_BLOCK_SIZE);
    const b0Len = compressLz4Block(b0Raw, scratch);
    const b0 = scratch.out.slice(0, b0Len);
    const b1 = deflateSync(raw.subarray(FILE_SHARD_BLOCK_SIZE, FILE_SHARD_BLOCK_SIZE * 2), { level: 1 });
    const b2 = raw.subarray(FILE_SHARD_BLOCK_SIZE * 2).slice();

    const p0Blocks = new Uint8Array(b0.length + b1.length);
    p0Blocks.set(b0, 0);
    p0Blocks.set(b1, b0.length);

    const { blockedSource } = await assembleBlockedSource([
      { compressedBlocks: p0Blocks, blockSizes: Uint32Array.from([b0.length, b1.length]), storedMask: Uint8Array.from([2, 0]), sha256ChunkHexes: [] },
      { compressedBlocks: b2, blockSizes: Uint32Array.from([b2.length]), storedMask: Uint8Array.from([1]), sha256ChunkHexes: [] },
    ], raw.length);

    const byteSource = blockStoreByteSource(blockedSource, FILE_SHARD_BLOCK_SIZE * 2);
    expect(byteSource.size).toBe(raw.length);
    // Straddle block 0->1 and block 1->2 boundaries via both read() and readInto().
    const spanStart = FILE_SHARD_BLOCK_SIZE - 500;
    const spanLen = FILE_SHARD_BLOCK_SIZE + 1000;
    expect(byteSource.read(spanStart, spanLen)).toEqual(raw.subarray(spanStart, spanStart + spanLen));

    const dst = new Uint8Array(spanLen + 16);
    const copied = byteSource.readInto!(spanStart, spanLen, dst, 8);
    expect(copied).toBe(spanLen);
    expect(dst.subarray(8, 8 + spanLen)).toEqual(raw.subarray(spanStart, spanStart + spanLen));
  });

  it('aligns shard ranges to 1 MiB boundaries covering the whole file', () => {
    const fileSize = 5 * FILE_SHARD_ALIGN_BYTES + 12345;
    const ranges = alignFileShardRanges(fileSize, 4);
    expect(ranges).toHaveLength(4);
    expect(ranges[0][0]).toBe(0);
    expect(ranges[ranges.length - 1][1]).toBe(fileSize);
    for (let i = 0; i < ranges.length - 1; i++) {
      expect(ranges[i][1]).toBe(ranges[i + 1][0]);
      expect(ranges[i][1] % FILE_SHARD_ALIGN_BYTES).toBe(0);
    }
  });
});

describe('createSparseLocalityQueue', () => {
  it('delivers every job in contiguous slices, steals work from slow workers, and defers stream-end until drained', () => {
    for (const count of [17, 1024, 12_000]) {
      const jobs = new Uint32Array(count * 3);
      for (let i = 0; i < count; i++) {
        jobs[i * 3] = i + 1;
        jobs[i * 3 + 1] = i * 10;
        jobs[i * 3 + 2] = i * 10 + 9;
      }
      const seen = new Set<number>();
      const inFlight = [0, 0, 0, 0];
      const byWorker = [0, 0, 0, 0];
      let drained = 0;
      const queue = createSparseLocalityQueue(
        4,
        (w, sub) => {
          inFlight[w]++;
          for (let i = 0; i < sub.length; i += 3) {
            seen.add(sub[i]);
            byWorker[w]++;
          }
        },
        () => { drained++; },
      );
      queue.enqueue(jobs);
      const deferred = queue.deferStreamEnd();
      if (count > 1024) {
        expect(deferred).toBe(true);
        expect(drained).toBe(0);
      }
      // Simulate worker 0 stalled while workers 1..3 drain the queue.
      while (inFlight[1] + inFlight[2] + inFlight[3] > 0) {
        for (const w of [1, 2, 3]) {
          if (inFlight[w] > 0) {
            inFlight[w]--;
            queue.onSliceDone(w);
          }
        }
      }
      expect(seen.size).toBe(count);
      if (count > 1024) {
        expect(drained).toBe(1);
        expect(byWorker[1]).toBeGreaterThan(byWorker[0]);
      }
    }
  });
});
