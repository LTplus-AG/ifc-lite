/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { deflateSync } from 'fflate';
import * as blockedSource from './blocked-source.js';
import * as lz4Block from './lz4-block.js';
import * as shardFileScan from './shard-file-scan.js';
import * as shardStitchIndex from './shard-stitch-index.js';

const stitch = { ...blockedSource, ...lz4Block, ...shardFileScan, ...shardStitchIndex };

describe('buildSortedSabIndex', () => {
  it('returns input views zero-copy when ids are already strictly ascending', () => {
    expect(stitch.buildSortedSabIndex).toBeDefined();
    const ids = Uint32Array.from([1, 5, 12, 90]);
    const starts = Uint32Array.from([0, 20, 40, 60]);
    const lengths = Uint32Array.from([19, 19, 19, 19]);
    const types = Uint16Array.from([0, 1, 2, 1]);
    const sorted = stitch.buildSortedSabIndex(ids, starts, lengths, types);
    expect(sorted.ids).toBe(ids);
    expect(sorted.starts).toBe(starts);
    expect(sorted.lengths).toBe(lengths);
    expect(sorted.typeIndices).toBe(types);
    expect(sorted.uniqueCount).toBe(4);
  });

  it('deduplicates non-decreasing ids keeping the last occurrence', () => {
    expect(stitch.buildSortedSabIndex).toBeDefined();
    const ids = Uint32Array.from([1, 5, 5, 12]);
    const starts = Uint32Array.from([0, 20, 40, 60]);
    const lengths = Uint32Array.from([10, 11, 12, 13]);
    const types = Uint16Array.from([0, 1, 2, 3]);
    const sorted = stitch.buildSortedSabIndex(ids, starts, lengths, types);
    expect([...sorted.ids]).toEqual([1, 5, 12]);
    expect([...sorted.starts]).toEqual([0, 40, 60]);
    expect([...sorted.lengths]).toEqual([10, 12, 13]);
    expect([...sorted.typeIndices!]).toEqual([0, 2, 3]);
  });

  it('radix-sorts unsorted >16-bit ids stably with last-wins deduplication', () => {
    expect(stitch.buildSortedSabIndex).toBeDefined();
    const ids = Uint32Array.from([70000, 10, 70000, 5, 131073]);
    const starts = Uint32Array.from([100, 200, 300, 400, 500]);
    const lengths = Uint32Array.from([10, 20, 30, 40, 50]);
    const types = Uint16Array.from([1, 2, 3, 4, 5]);
    const sorted = stitch.buildSortedSabIndex(ids, starts, lengths, types);
    expect([...sorted.ids]).toEqual([5, 10, 70000, 131073]);
    expect([...sorted.starts]).toEqual([400, 200, 300, 500]);
    expect([...sorted.lengths]).toEqual([40, 20, 30, 50]);
    expect([...sorted.typeIndices!]).toEqual([4, 2, 3, 5]);
  });

  it('handles empty inputs and unsigned >= 0x8000_0000 u32 IDs cleanly', () => {
    expect(stitch.buildSortedSabIndex).toBeDefined();
    const empty = stitch.buildSortedSabIndex(new Uint32Array(0), new Uint32Array(0), new Uint32Array(0));
    expect(empty.uniqueCount).toBe(0);
    expect(empty.ids.length).toBe(0);

    const ids = Uint32Array.from([0xffff_fffe, 0x8000_0001, 5, 0x8000_0001]);
    const starts = Uint32Array.from([10, 20, 30, 40]);
    const lengths = Uint32Array.from([1, 2, 3, 4]);
    const sorted = stitch.buildSortedSabIndex(ids, starts, lengths);
    expect([...sorted.ids]).toEqual([5, 0x8000_0001, 0xffff_fffe]);
    expect([...sorted.starts]).toEqual([30, 40, 10]);
    expect([...sorted.lengths]).toEqual([3, 4, 1]);
  });
});

describe('assembleBlockedSource & blockStoreByteSource', () => {
  it('stitches deflate, verbatim, and LZ4 blocks across shard pieces and reads across boundaries', async () => {
    expect(stitch.assembleBlockedSource).toBeDefined();
    expect(stitch.blockStoreByteSource).toBeDefined();
    const blockSize = stitch.FILE_SHARD_BLOCK_SIZE;
    const raw = new Uint8Array(blockSize * 2 + 1234);
    for (let i = 0; i < raw.length; i++) {
      const blockNo = Math.floor(i / blockSize);
      raw[i] = (i * 31 + (i >> 7) + blockNo * 73) & 0xff;
    }
    // Block 0: LZ4, Block 1: deflate, Block 2: verbatim
    const scratch = stitch.createLz4CompressScratch(blockSize);
    const b0Raw = raw.subarray(0, blockSize);
    const b0Len = stitch.compressLz4Block(b0Raw, scratch);
    const b0 = scratch.out.slice(0, b0Len);
    const b1 = deflateSync(raw.subarray(blockSize, blockSize * 2), { level: 1 });
    const b2 = raw.subarray(blockSize * 2).slice();

    const p0Blocks = new Uint8Array(b0.length + b1.length);
    p0Blocks.set(b0, 0);
    p0Blocks.set(b1, b0.length);

    // Compute real SHA-256 of the single <1 MiB chunk to verify placement-sha256-1m-v1 assembly.
    const toHex = (ab: ArrayBuffer) => Array.from(new Uint8Array(ab), (b) => b.toString(16).padStart(2, '0')).join('');
    const chunkHex = toHex(await crypto.subtle.digest('SHA-256', raw));
    const expectedIdentity = `placement-sha256-1m-v1:${toHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`placement-sha256-1m-v1:${raw.length}:${chunkHex}`)))}`;

    const { blockedSource, placementIdentity } = await stitch.assembleBlockedSource([
      { compressedBlocks: p0Blocks, blockSizes: Uint32Array.from([b0.length, b1.length]), storedMask: Uint8Array.from([2, 0]), sha256ChunkHexes: [chunkHex] },
      { compressedBlocks: b2, blockSizes: Uint32Array.from([b2.length]), storedMask: Uint8Array.from([1]), sha256ChunkHexes: [] },
    ], raw.length);
    // Piece 1 has non-empty blocks and empty sha256ChunkHexes -> shaComplete degrades cleanly to undefined
    expect(placementIdentity).toBeUndefined();

    // Passing complete chunk hexes across pieces produces exact placement-sha256-1m-v1 identity
    const allBlocks = new Uint8Array(b0.length + b1.length + b2.length);
    allBlocks.set(b0, 0);
    allBlocks.set(b1, b0.length);
    allBlocks.set(b2, b0.length + b1.length);
    const single = await stitch.assembleBlockedSource([
      { compressedBlocks: allBlocks, blockSizes: Uint32Array.from([b0.length, b1.length, b2.length]), storedMask: Uint8Array.from([2, 0, 1]), sha256ChunkHexes: [chunkHex] },
    ], raw.length);
    expect(single.placementIdentity).toBe(expectedIdentity);
    expect(stitch.isBlockedSourceTransfer(blockedSource)).toBe(true);
    expect(stitch.isBlockedSourceTransfer({ kind: 'blocked', blocks: new Uint8Array(0), index: new Uint32Array(1) })).toBe(false);

    // Tight 1-block cache exercises LRU eviction + recycled buffer pool reuse + 1-entry fast register
    const byteSource = stitch.blockStoreByteSource(blockedSource, blockSize);
    expect(byteSource.size).toBe(raw.length);
    // Negative offset / zero-length / past-EOF return empty / 0 safely
    expect(byteSource.read(-10, 20).byteLength).toBe(0);
    expect(byteSource.read(0, 0).byteLength).toBe(0);
    expect(byteSource.read(raw.length, 10).byteLength).toBe(0);
    const tinyDst = new Uint8Array(4);
    expect(byteSource.readInto!(-5, 10, tinyDst, 0)).toBe(0);
    expect(byteSource.readInto!(0, 0, tinyDst, 0)).toBe(0);
    expect(() => byteSource.readInto!(0, 16, tinyDst, 0)).toThrow(RangeError);
    expect(() => byteSource.readInto!(0, 2, tinyDst, -1)).toThrow(RangeError);

    // Repeat single-block reads (1-entry register hit) and evict/reload block 0 from pool
    expect(byteSource.read(0, 64)).toEqual(raw.subarray(0, 64));
    expect(byteSource.read(16, 32)).toEqual(raw.subarray(16, 48));
    expect(byteSource.read(blockSize, 64)).toEqual(raw.subarray(blockSize, blockSize + 64));
    expect(byteSource.read(0, 64)).toEqual(raw.subarray(0, 64));

    // Straddle block 0->1 and block 1->2 boundaries via both read() and readInto().
    const spanStart = blockSize - 500;
    const spanLen = blockSize + 1000;
    expect(byteSource.read(spanStart, spanLen)).toEqual(raw.subarray(spanStart, spanStart + spanLen));

    const dst = new Uint8Array(spanLen + 16);
    const copied = byteSource.readInto!(spanStart, spanLen, dst, 8);
    expect(copied).toBe(spanLen);
    expect(dst.subarray(8, 8 + spanLen)).toEqual(raw.subarray(spanStart, spanStart + spanLen));
  });

  it('rejects malformed pieces in assembleBlockedSource and corrupt/short blocks in blockStoreByteSource', async () => {
    expect(stitch.assembleBlockedSource).toBeDefined();
    expect(stitch.blockStoreByteSource).toBeDefined();
    // Mismatched storedMask vs blockSizes
    await expect(stitch.assembleBlockedSource([
      { compressedBlocks: new Uint8Array(4), blockSizes: Uint32Array.from([4]), storedMask: Uint8Array.from([1, 1]), sha256ChunkHexes: [] },
    ], 4)).rejects.toThrow(/storedMask length/);
    // Mismatched sum(blockSizes) vs compressedBlocks.byteLength
    await expect(stitch.assembleBlockedSource([
      { compressedBlocks: new Uint8Array(4), blockSizes: Uint32Array.from([3]), storedMask: Uint8Array.from([1]), sha256ChunkHexes: [] },
    ], 4)).rejects.toThrow(/sum\(blockSizes\)/);
    // Wrong totalBlocks for fileSize
    await expect(stitch.assembleBlockedSource([
      { compressedBlocks: new Uint8Array(4), blockSizes: Uint32Array.from([4]), storedMask: Uint8Array.from([1]), sha256ChunkHexes: [] },
    ], stitch.FILE_SHARD_BLOCK_SIZE * 2)).rejects.toThrow(/totalBlocks/);

    // Short verbatim block throws instead of leaking stale pooled bytes
    const shortVerbatim = stitch.blockStoreByteSource({
      kind: 'blocked',
      blocks: new Uint8Array(4),
      index: Uint32Array.from([0, 4]),
      storedMask: Uint8Array.from([1]),
      blockSize: 16,
      totalLength: 10,
      contentKey: 'bad-verbatim',
    });
    expect(() => shortVerbatim.read(0, 10)).toThrow(/corrupt verbatim/);

    // Short LZ4 block throws instead of leaking stale pooled bytes
    const shortLz4 = stitch.blockStoreByteSource({
      kind: 'blocked',
      blocks: Uint8Array.from([0x20, 0x41, 0x42]), // decodes to 2 bytes, expected 10
      index: Uint32Array.from([0, 3]),
      storedMask: Uint8Array.from([2]),
      blockSize: 16,
      totalLength: 10,
      contentKey: 'bad-lz4',
    });
    expect(() => shortLz4.read(0, 10)).toThrow(/corrupt LZ4/);

    // Unsupported block mode throws
    const badMode = stitch.blockStoreByteSource({
      kind: 'blocked',
      blocks: new Uint8Array(10),
      index: Uint32Array.from([0, 10]),
      storedMask: Uint8Array.from([3]),
      blockSize: 16,
      totalLength: 10,
      contentKey: 'bad-mode',
    });
    expect(() => badMode.read(0, 10)).toThrow(/unsupported block mode/);

    // Oversized mode-0 deflate block must throw identically on BOTH cold reads and warm reads (after eviction into pool)
    const okDeflate0 = deflateSync(new Uint8Array(16).fill(0x55), { level: 1 });
    const okDeflate1 = deflateSync(new Uint8Array(16).fill(0x77), { level: 1 });
    const oversizedDeflate = deflateSync(new Uint8Array(24).fill(0x66), { level: 1 });
    const deflatePayload = new Uint8Array(okDeflate0.length + okDeflate1.length + oversizedDeflate.length);
    deflatePayload.set(okDeflate0, 0);
    deflatePayload.set(okDeflate1, okDeflate0.length);
    deflatePayload.set(oversizedDeflate, okDeflate0.length + okDeflate1.length);
    const badDeflate = stitch.blockStoreByteSource({
      kind: 'blocked',
      blocks: deflatePayload,
      index: Uint32Array.from([0, okDeflate0.length, okDeflate0.length + okDeflate1.length, deflatePayload.length]),
      storedMask: Uint8Array.from([0, 0, 0]),
      blockSize: 16,
      totalLength: 48,
      contentKey: 'bad-deflate',
    }, 16); // 1-block cache: reading block 0 then block 1 evicts block 0's 16-byte buffer into the reuse pool
    expect(() => badDeflate.read(32, 16)).toThrow(/corrupt deflate/); // cold read
    expect(badDeflate.read(0, 16)).toEqual(new Uint8Array(16).fill(0x55));
    expect(badDeflate.read(16, 16)).toEqual(new Uint8Array(16).fill(0x77)); // evicts block 0 into pool
    expect(() => badDeflate.read(32, 16)).toThrow(/corrupt deflate/); // warm read with exact-size pooled buffer available
  });

  it('aligns shard ranges to 1 MiB boundaries without ever emitting empty shards', () => {
    expect(stitch.alignFileShardRanges).toBeDefined();
    const align = stitch.FILE_SHARD_ALIGN_BYTES;
    const fileSize = 5 * align + 12345;
    const ranges = stitch.alignFileShardRanges(fileSize, 4);
    expect(ranges).toHaveLength(4);
    expect(ranges[0][0]).toBe(0);
    expect(ranges[ranges.length - 1][1]).toBe(fileSize);
    for (let i = 0; i < ranges.length - 1; i++) {
      expect(ranges[i][1]).toBe(ranges[i + 1][0]);
      expect(ranges[i][1] % align).toBe(0);
      expect(ranges[i][1]).toBeGreaterThan(ranges[i][0]);
    }
    // Small files and edge counts never emit empty [X, X] ranges
    for (const [sz, count] of [
      [500_000, 4],
      [2 * align, 4],
      [Math.floor(3.2 * align), 4],
      [Math.floor(2.5 * align), 6],
      [align, 0],
    ] as const) {
      const rs = stitch.alignFileShardRanges(sz, count);
      expect(rs.length).toBeGreaterThanOrEqual(1);
      expect(rs[0][0]).toBe(0);
      expect(rs[rs.length - 1][1]).toBe(sz);
      for (let i = 0; i < rs.length; i++) {
        expect(rs[i][1]).toBeGreaterThan(rs[i][0]);
        if (i + 1 < rs.length) {
          expect(rs[i][1]).toBe(rs[i + 1][0]);
          expect(rs[i][1] % align).toBe(0);
        }
      }
    }
    expect(stitch.alignFileShardRanges(0, 4)).toEqual([[0, 0]]);
  });

  it('scanFileShard scans, LZ4-compresses, hashes, and round-trips through assembleBlockedSource', async () => {
    expect(stitch.scanFileShard).toBeDefined();
    const lines = [
      "#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,$);",
      "#2=IFCWALL('0000000000000000000002',$,'W',$,$,$,$,$,$);",
      "#3=IFCCARTESIANPOINT((0.,0.,0.));",
    ];
    const text = `ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n${lines.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`;
    const bytes = new TextEncoder().encode(text);
    const file = new File([bytes], 'sample.ifc');
    const mockApi = {
      scanEntityIndexShard(win: Uint8Array, rangeStart: number, rangeEnd: number) {
        const s = new TextDecoder().decode(win);
        const ids: number[] = [];
        const starts: number[] = [];
        const lengths: number[] = [];
        const typeStrings = ['IFCPROJECT', 'IFCWALL', 'IFCCARTESIANPOINT'];
        const typeIndices: number[] = [];
        let handoff = -1;
        for (const m of s.matchAll(/#(\d+)=([A-Z0-9_]+)\([^;]*;/g)) {
          const pos = m.index!;
          if (pos < rangeStart) continue;
          if (pos >= rangeEnd) { handoff = pos; break; }
          ids.push(Number(m[1]));
          starts.push(pos);
          lengths.push(m[0].length);
          typeIndices.push(typeStrings.indexOf(m[2]));
        }
        return {
          ids: Uint32Array.from(ids),
          starts: Uint32Array.from(starts),
          lengths: Uint32Array.from(lengths),
          classes: new Uint8Array(ids.length),
          handoff,
          oversizedIdStarts: new Uint32Array(0),
          typeIndices: Uint16Array.from(typeIndices),
          typeStrings,
        };
      },
    };
    const res = await stitch.scanFileShard(mockApi, file, 0, file.size);
    expect(res).not.toBeNull();
    expect([...res!.ids]).toEqual([1, 2, 3]);
    expect(res!.typeStrings).toEqual(['IFCPROJECT', 'IFCWALL', 'IFCCARTESIANPOINT']);
    expect(res!.sha256ChunkHexes).toHaveLength(1);
    const { blockedSource, placementIdentity } = await stitch.assembleBlockedSource([res!], file.size);
    expect(placementIdentity).toMatch(/^placement-sha256-1m-v1:[0-9a-f]{64}$/);
    const bs = stitch.blockStoreByteSource(blockedSource);
    expect(bs.read(0, file.size)).toEqual(bytes);

    // Reject files > 4 GiB (offsets cannot fit in Uint32Array) and ranges not aligned to 1 MiB (both 64 KiB block and 1 MiB SHA grid).
    const oversizedFile = new File([], 'huge.ifc');
    Object.defineProperty(oversizedFile, 'size', { value: 0x1_0000_0001 });
    await expect(stitch.scanFileShard(mockApi, oversizedFile, 0, stitch.FILE_SHARD_ALIGN_BYTES))
      .rejects.toThrow(/4 GiB/);
    const midMbFile = new File([new Uint8Array(Math.floor(stitch.FILE_SHARD_ALIGN_BYTES * 1.5))], 'mid-mb.ifc');
    const halfMb = stitch.FILE_SHARD_ALIGN_BYTES / 2;
    await expect(stitch.scanFileShard(mockApi, midMbFile, 1, stitch.FILE_SHARD_ALIGN_BYTES))
      .rejects.toThrow(/rangeStart/);
    await expect(stitch.scanFileShard(mockApi, midMbFile, halfMb, midMbFile.size))
      .rejects.toThrow(/rangeStart/);
    await expect(stitch.scanFileShard(mockApi, midMbFile, 0, halfMb))
      .rejects.toThrow(/rangeEnd/);
  });

  it('produces distinct SHA-256 contentKeys for distinct verbatim files when WebCrypto is unavailable', async () => {
    expect(stitch.assembleBlockedSource).toBeDefined();
    const blockSize = stitch.FILE_SHARD_BLOCK_SIZE;
    const fileA = new Uint8Array(blockSize).fill(0x41);
    const fileB = new Uint8Array(blockSize).fill(0x42);

    // Compute expected digest via node:crypto before stubbing global WebCrypto off during assembly.
    const header = new Uint8Array(12);
    const dv = new DataView(header.buffer);
    dv.setUint32(4, blockSize >>> 0, false);
    dv.setUint32(8, 1, false);
    const idx = Uint32Array.from([0, blockSize]);
    const idxBytes = new Uint8Array(idx.buffer);
    const expectedHash = createHash('sha256')
      .update(header)
      .update(Uint8Array.from([1]))
      .update(idxBytes)
      .update(fileA)
      .digest('hex');

    const origCryptoDesc = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
    Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true, writable: true });
    let a1: Awaited<ReturnType<typeof stitch.assembleBlockedSource>>;
    let a2: Awaited<ReturnType<typeof stitch.assembleBlockedSource>>;
    let b1: Awaited<ReturnType<typeof stitch.assembleBlockedSource>>;
    try {
      a1 = await stitch.assembleBlockedSource([
        { compressedBlocks: fileA, blockSizes: Uint32Array.from([blockSize]), storedMask: Uint8Array.from([1]), sha256ChunkHexes: [] },
      ], blockSize);
      a2 = await stitch.assembleBlockedSource([
        { compressedBlocks: fileA, blockSizes: Uint32Array.from([blockSize]), storedMask: Uint8Array.from([1]), sha256ChunkHexes: [] },
      ], blockSize);
      b1 = await stitch.assembleBlockedSource([
        { compressedBlocks: fileB, blockSizes: Uint32Array.from([blockSize]), storedMask: Uint8Array.from([1]), sha256ChunkHexes: [] },
      ], blockSize);
    } finally {
      if (origCryptoDesc) Object.defineProperty(globalThis, 'crypto', origCryptoDesc);
      else Reflect.deleteProperty(globalThis, 'crypto');
    }

    expect(a1.placementIdentity).toBeUndefined();
    expect(a1.blockedSource.contentKey).toBe(`blocked-sha256-${expectedHash}`);
    expect(a1.blockedSource.contentKey).toBe(a2.blockedSource.contentKey);
    expect(a1.blockedSource.contentKey).not.toBe(b1.blockedSource.contentKey);
  });

  it('rejects unaligned verbatim blocks and unknown storedMask values during assembly', async () => {
    expect(stitch.assembleBlockedSource).toBeDefined();
    const fileSize = stitch.FILE_SHARD_BLOCK_SIZE + 2; // 65,538 bytes -> 2 blocks (65,536 + 2)
    await expect(stitch.assembleBlockedSource([
      {
        compressedBlocks: new Uint8Array(stitch.FILE_SHARD_BLOCK_SIZE - 1),
        blockSizes: Uint32Array.from([stitch.FILE_SHARD_BLOCK_SIZE - 1]),
        storedMask: Uint8Array.from([1]),
        sha256ChunkHexes: [],
      },
      {
        compressedBlocks: new Uint8Array(3),
        blockSizes: Uint32Array.from([3]),
        storedMask: Uint8Array.from([1]),
        sha256ChunkHexes: [],
      },
    ], fileSize)).rejects.toThrow(/verbatim block size/);

    await expect(stitch.assembleBlockedSource([
      {
        compressedBlocks: new Uint8Array(4),
        blockSizes: Uint32Array.from([4]),
        storedMask: Uint8Array.from([9]),
        sha256ChunkHexes: [],
      },
    ], 4)).rejects.toThrow(/unknown storedMask/);
  });
});
