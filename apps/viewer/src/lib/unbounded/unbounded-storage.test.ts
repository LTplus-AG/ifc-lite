/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { IfcTypeEnum } from '@ifc-lite/data';
import { SortedU32PairTable, type SyncAccessHandleLike } from './sorted-run-table.js';
import { fetchStepRecords } from './step-record-fetch.js';
import { fnv1a64Ascii, SortedGuidTable } from './sorted-guid-table.js';
import {
  deserializeBlocksFromBuffer,
  EntityBlockIndex,
  serializeBlocksToBuffer,
} from './entity-block-index.js';
import { SegmentedTileCacheRing } from './tile-cache-ring.js';
import {
  decodeTilePayload,
  deserializeTilesMeta,
  encodeTilePayload,
  serializeTilesMeta,
} from './tile-codec.js';
import {
  browserStorageProbeEnv,
  checkUnboundedStorageSupport,
  requestPersistentStorage,
  estimateRequiredOpfsBytes,
} from './opfs-quota-guard.js';
import {
  buildSpatialHierarchyFacade,
  deserializeSpatialTree,
  serializeSpatialTree,
  spatialMetadata,
  SPATIAL_BUILDING,
  SPATIAL_PROJECT,
  SPATIAL_SITE,
  SPATIAL_STOREY,
  UnboundedSpatialTreeBuilder,
} from './unbounded-spatial-tree.js';

class MemSyncHandle implements SyncAccessHandleLike {
  private buf = new Uint8Array(0);
  getSize(): number { return this.buf.byteLength; }
  read(target: ArrayBuffer | ArrayBufferView, options?: { at?: number }): number {
    const at = options?.at ?? 0;
    const dst = target instanceof ArrayBuffer
      ? new Uint8Array(target)
      : new Uint8Array(target.buffer, target.byteOffset, target.byteLength);
    const avail = Math.max(0, Math.min(dst.byteLength, this.buf.byteLength - at));
    if (avail > 0) dst.set(this.buf.subarray(at, at + avail), 0);
    return avail;
  }
  write(src: ArrayBuffer | ArrayBufferView, options?: { at?: number }): number {
    const at = options?.at ?? 0;
    const bytes = src instanceof ArrayBuffer
      ? new Uint8Array(src)
      : new Uint8Array(src.buffer, src.byteOffset, src.byteLength);
    const end = at + bytes.byteLength;
    if (end > this.buf.byteLength) {
      const next = new Uint8Array(end);
      next.set(this.buf, 0);
      this.buf = next;
    }
    this.buf.set(bytes, at);
    return bytes.byteLength;
  }
  truncate(newSize: number): void {
    this.buf = this.buf.slice(0, newSize);
  }
  flush(): void { /* no-op */ }
  close(): void { /* no-op */ }
}

describe('unbounded external storage primitives', () => {
  it('SortedU32PairTable merges runs, answers boundary-spanning keys, and rejects corrupt SSTs', () => {
    const tmp = new MemSyncHandle();
    const sst = new MemSyncHandle();
    const table = new SortedU32PairTable(tmp, sst, 16 * 1024);
    const expected = new Map<number, number[]>();
    const keys: number[] = [];
    const vals: number[] = [];
    for (let i = 0; i < 12_000; i++) {
      const k = ((i * 2654435761) >>> 0) % 700 + 1;
      const v = i + 100;
      keys.push(k);
      vals.push(v);
      const list = expected.get(k) ?? [];
      list.push(v);
      expected.set(k, list);
    }
    table.appendBatch(Uint32Array.from(keys), Uint32Array.from(vals));
    table.finalize();

    assert.equal(table.recordCount, 12_000);
    assert.ok(table.fenceKeys.length >= 2);
    for (const testKey of [1, 42, 350, 699, 700, 99999]) {
      const got = Array.from(table.lookupOne(testKey)).sort((a, b) => a - b);
      const want = (expected.get(testKey) ?? []).slice().sort((a, b) => a - b);
      assert.deepEqual(got, want);
    }

    const queryKeys = Uint32Array.from([5, 19, 100, 500, 700]);
    const batch = table.lookupSortedKeys(queryKeys);
    const byKey = new Map<number, number[]>();
    for (let i = 0; i < batch.keys.length; i++) {
      const k = batch.keys[i]!;
      const arr = byKey.get(k) ?? [];
      arr.push(batch.vals[i]!);
      byKey.set(k, arr);
    }
    for (const qk of queryKeys) {
      assert.deepEqual(
        (byKey.get(qk) ?? []).sort((a, b) => a - b),
        (expected.get(qk) ?? []).slice().sort((a, b) => a - b),
      );
    }

    // Key 50 straddles exact 64 KiB page boundaries (ends page 0, fills page 1, starts page 2).
    const tmp2 = new MemSyncHandle();
    const sst2 = new MemSyncHandle();
    const boundary = new SortedU32PairTable(tmp2, sst2, 64 * 1024);
    const bKeys = new Uint32Array(8190 + 8202);
    const bVals = new Uint32Array(8190 + 8202);
    for (let i = 0; i < 8190; i++) { bKeys[i] = 1; bVals[i] = i + 1; }
    for (let i = 0; i < 8202; i++) { bKeys[8190 + i] = 50; bVals[8190 + i] = i + 1; }
    boundary.appendBatch(bKeys, bVals);
    boundary.finalize();
    assert.equal(boundary.lookupOne(50).length, 8202, 'lookupOne must return matches straddling page 0 -> page 1 -> page 2');
    assert.equal(boundary.lookupSortedKeys(Uint32Array.from([50])).vals.length, 8202);
    // #13165: an inverse fan-out spanning pages must stop before building an unbounded worker reply.
    assert.throws(() => boundary.lookupSortedKeys(Uint32Array.of(50), 8201), /budget/);
    assert.equal(boundary.lookupSortedKeys(Uint32Array.of(50), 8202).vals.length, 8202);

    // Corrupt truncated SST must throw on loadExisting instead of reading zeroed garbage.
    const shortSst = new MemSyncHandle();
    const reader = new SortedU32PairTable(null, shortSst);
    assert.throws(() => reader.loadExisting(10, Uint32Array.from([1])), /corrupt SST/);
  });

  it('SortedGuidTable hashes, deduplicates, and resolves 64-bit GUID keys across page boundaries', () => {
    const tmp = new MemSyncHandle();
    const sst = new MemSyncHandle();
    const table = new SortedGuidTable(tmp, sst, 16 * 1024);
    const hi: number[] = [];
    const lo: number[] = [];
    const ids: number[] = [];
    for (let i = 0; i < 8000; i++) {
      const guid = `2O2Fr$t4X7Zf8NOew3${String(i).padStart(4, '0')}`;
      const h = fnv1a64Ascii(guid);
      hi.push(h.hi); lo.push(h.lo); ids.push(i + 10);
    }
    // Append duplicate entry to verify deduplication.
    hi.push(hi[0]!); lo.push(lo[0]!); ids.push(ids[0]!);
    table.appendBatch(Uint32Array.from(lo), Uint32Array.from(hi), Uint32Array.from(ids));
    table.finalize();

    assert.equal(table.recordCount, 8000);
    assert.ok(table.fences.hi.length >= 2);
    // Standard 64-bit FNV-1a test vector: fnv1a64("foobar") == 0x85944171f73967e8.
    assert.deepEqual(fnv1a64Ascii('foobar'), { hi: 0x85944171, lo: 0xf73967e8 });
    const target = '2O2Fr$t4X7Zf8NOew31234';
    const th = fnv1a64Ascii(target);
    assert.deepEqual(Array.from(table.lookupCandidates(th.hi, th.lo)), [1244]);
    const missing = fnv1a64Ascii('0000000000000000000000');
    assert.deepEqual(Array.from(table.lookupCandidates(missing.hi, missing.lo)), []);
    // loadExisting must reject empty or mismatched fence arrays for nonempty SSTs.
    const reopened = new SortedGuidTable(null, sst);
    assert.throws(() => reopened.loadExisting(table.recordCount, new Uint32Array(0), table.fences.lo));
    assert.throws(() => reopened.loadExisting(table.recordCount, table.fences.hi, new Uint32Array(1)));
    reopened.loadExisting(table.recordCount, table.fences.hi, table.fences.lo);
    assert.deepEqual(Array.from(reopened.lookupCandidates(th.hi, th.lo)), [1244]);
  });

  it('EntityBlockIndex handles >50 GiB offsets, non-monotonic runs, coalescing, and corrupt buffers', async () => {
    // Appending after finalizing an empty index must grow from positive capacity without looping.
    const emptyIdx = new EntityBlockIndex();
    emptyIdx.finalize();
    emptyIdx.appendBatch(
      Uint32Array.from([1]), Uint32Array.from([2]),
      Uint32Array.from([0]), Uint32Array.from([0]), Uint32Array.from([64]),
    );
    emptyIdx.finalize();
    assert.equal(emptyIdx.blockCount, 1);

    const idx = new EntityBlockIndex();
    const offset50GiB = 50 * 1024 * 1024 * 1024;
    const lo = (v: number) => (v % 0x100000000) >>> 0;
    const hi = (v: number) => Math.floor(v / 0x100000000) >>> 0;
    idx.appendBatch(
      Uint32Array.from([1, 50_000_000, 1001]),
      Uint32Array.from([1000, 50_000_002, 2000]),
      Uint32Array.from([lo(0), lo(offset50GiB), lo(offset50GiB + 512)]),
      Uint32Array.from([hi(0), hi(offset50GiB), hi(offset50GiB + 512)]),
      Uint32Array.from([200_000, 512, 200_000]),
    );
    idx.finalize();

    const roundtrip = EntityBlockIndex.fromSerialized(
      deserializeBlocksFromBuffer(serializeBlocksToBuffer(idx.serialize()))!,
    );
    assert.equal(roundtrip.findSpansForId(500)[0]?.start, 0);
    assert.equal(roundtrip.findSpansForId(50_000_001)[0]?.start, offset50GiB);
    assert.equal(roundtrip.findSpansForId(1500)[0]?.start, offset50GiB + 512);
    assert.equal(roundtrip.findSpansForId(999_999).length, 0);

    // Adjacent blocks at >50 GiB are read at once without losing upper 32 offset bits.
    const reads: [number, number][] = [];
    const blank = { size: offset50GiB * 2, slice: (start = 0, end = 0) => { reads.push([start, end - start]); return { arrayBuffer: async () => new ArrayBuffer(end - start) }; } };
    await fetchStepRecords(blank, roundtrip, [1500, 50_000_001], 2 ** 20);
    assert.deepEqual(reads.splice(0), [[offset50GiB, 200_512]]);

    // Of an oversized single block at most 4 MiB are read, and the result says that something is missing.
    const bigBlock = new EntityBlockIndex();
    bigBlock.appendBatch(
      Uint32Array.from([1]), Uint32Array.from([1]),
      Uint32Array.from([0]), Uint32Array.from([0]), Uint32Array.from([10 * 1024 * 1024]),
    );
    bigBlock.finalize();
    assert.equal((await fetchStepRecords(blank, bigBlock, [1], 2 ** 20)).truncated, true);
    assert.ok(reads.every(([, length]) => length <= 4 * 1024 * 1024));

    assert.equal(deserializeBlocksFromBuffer(new ArrayBuffer(8)), null);
  });

  it('SegmentedTileCacheRing lets the oldest tiles go when the browser gives no more space', () => {
    const segs = [new MemSyncHandle(), new MemSyncHandle(), new MemSyncHandle()];
    let quota = 100;
    for (const seg of segs) {
      const write = seg.write.bind(seg);
      seg.write = (buf, opts) => {
        const used = segs.reduce((n, other) => n + other.getSize(), 0);
        if (used + Math.max(0, (opts?.at ?? 0) + buf.byteLength - seg.getSize()) > quota) throw new DOMException('no space', 'QuotaExceededError');
        return write(buf, opts);
      };
    }
    const ring = new SegmentedTileCacheRing(segs, 64), kept = () => [1, 2, 3, 4, 5].filter(id => ring.has(id));
    const tile = (id: number) => new Uint8Array(40).fill(id).buffer;
    // Two segments of 48 bytes fit, the third does not.
    assert.deepEqual([ring.write(1, tile(1)), ring.write(2, tile(2))], [true, true]);
    ring.write(3, tile(3));
    ring.write(4, tile(4));
    assert.ok(ring.has(4) && !ring.has(1), 'the newest is there, the oldest is gone: ' + kept().join());
    for (const id of kept()) assert.deepEqual(new Uint8Array(ring.read(id)!), new Uint8Array(tile(id)));
    // Nothing fits any more: no tile is stored, and none is read wrongly.
    quota = 0;
    assert.equal(ring.write(5, tile(5)), false);
    assert.equal(ring.read(5), null);
    for (const id of kept()) assert.deepEqual(new Uint8Array(ring.read(id)!), new Uint8Array(tile(id)));
  });

  it('SegmentedTileCacheRing rotates across 3 segments and filters corrupt restore entries', () => {
    const segs = [new MemSyncHandle(), new MemSyncHandle(), new MemSyncHandle()];
    const ring = new SegmentedTileCacheRing(segs, 64);
    for (let i = 0; i < 6; i++) {
      const data = new Uint8Array(40);
      data.fill(i + 1);
      ring.write(i, data.buffer);
    }
    assert.equal(ring.has(0), false);
    assert.equal(ring.has(5), true);
    const got = ring.read(5);
    assert.ok(got);
    assert.equal(new Uint8Array(got)[0], 6);

    // Non-quota write exception must fail without evicting an existing segment.
    const errSeg0 = new MemSyncHandle();
    const errSeg1 = new MemSyncHandle();
    const origWrite = errSeg0.write.bind(errSeg0);
    let failNonQuota = false;
    errSeg0.write = (buf, opts) => {
      if (failNonQuota) throw new Error('IOError');
      return origWrite(buf, opts);
    };
    const errRing = new SegmentedTileCacheRing([errSeg0, errSeg1], 64);
    assert.equal(errRing.write(1, new Uint8Array(16).buffer), true);
    failNonQuota = true;
    assert.equal(errRing.write(2, new Uint8Array(16).buffer), false);
    assert.equal(errRing.has(1), true, 'non-quota write failure must not evict existing segment');

    const state = ring.serialize();
    state.entries.push([999, 0, -4, 16], [998, 0, 0, 0], [997, 99, 0, 10]);
    const restored = new SegmentedTileCacheRing(segs, 64);
    restored.restore(state);
    assert.equal(restored.has(999), false);
    assert.equal(restored.has(998), false);
    assert.equal(restored.has(997), false);
    assert.equal(restored.has(5), true);

    // Regression (#13194): stale manifest pointing into a segment whose bytes were later
    // overwritten by a wrap-around rotation must be rejected via segment generation mismatch.
    const staleSegs = [new MemSyncHandle(), new MemSyncHandle(), new MemSyncHandle()];
    const liveRing = new SegmentedTileCacheRing(staleSegs, 64);
    assert.equal(liveRing.write(10, Uint8Array.from({ length: 40 }, () => 0xaa).buffer), true);
    const staleSnapshot = liveRing.serialize();
    // Wrap around all 3 segments so seg 0 is truncated and reused for a different tile (gen 1 -> gen 2).
    for (let t = 11; t <= 13; t++) {
      assert.equal(liveRing.write(t, Uint8Array.from({ length: 40 }, () => t).buffer), true);
    }
    const reopened = new SegmentedTileCacheRing(staleSegs, 64);
    reopened.restore(staleSnapshot);
    assert.equal(reopened.has(10), false, 'stale manifest entry in rotated segment must not survive restore');
    assert.equal(reopened.read(10), null, 'must never return another tile payload for a stale manifest entry');

    // Regression (#13194): short header write during rotation after truncate(0) must still evict
    // the truncated victim's index entries, and reopening a corrupt header must preserve savedGen
    // as a generation lower bound so a subsequent rotation never collides with the stale manifest.
    const shortSegs = [new MemSyncHandle(), new MemSyncHandle(), new MemSyncHandle()];
    const shortRing = new SegmentedTileCacheRing(shortSegs, 64);
    assert.equal(shortRing.write(10, Uint8Array.from({ length: 40 }, () => 0x10).buffer), true);
    assert.equal(shortRing.write(11, Uint8Array.from({ length: 40 }, () => 0x11).buffer), true);
    assert.equal(shortRing.write(12, Uint8Array.from({ length: 40 }, () => 0x12).buffer), true);
    const committedSnap = shortRing.serialize();
    const realWrite0 = shortSegs[0]!.write.bind(shortSegs[0]!);
    shortSegs[0]!.write = () => 4; // short header write after truncate(0)
    assert.equal(shortRing.write(13, Uint8Array.from({ length: 40 }, () => 0x13).buffer), false);
    assert.equal(shortRing.has(10), false, 'truncated victim entry must be evicted even when header write is short');
    assert.equal(shortRing.tileCount, 2);
    assert.equal(shortRing.serialize().entries.some(([id]) => id === 10), false);
    shortSegs[0]!.write = realWrite0;

    // Reopen with the old committedSnap while seg 0 has no valid header on disk -> savedGen=1 preserved as floor.
    const recovered = new SegmentedTileCacheRing(shortSegs, 64);
    recovered.restore(committedSnap);
    assert.equal(recovered.has(10), false, 'corrupt segment entries must be rejected on restore');
    assert.equal(recovered.write(13, Uint8Array.from({ length: 40 }, () => 0x13).buffer), true);
    const nextSnap = recovered.serialize();
    assert.ok((nextSnap.segGens?.[0] ?? 0) > (committedSnap.segGens?.[0] ?? 0), 'next generation must advance past savedGen floor');
    // Even if manifest.json still holds committedSnap, diskGen(2) != savedGen(1) must reject tile 10.
    const staleReopen = new SegmentedTileCacheRing(shortSegs, 64);
    staleReopen.restore(committedSnap);
    assert.equal(staleReopen.has(10), false, 'stale manifest must never accept new tile 13 bytes as tile 10');
  });

  it('tile-codec roundtrips metadata/payloads and safely returns null on truncated blobs', () => {
    const metas = [{
      tileId: 7, min: [-10, 0, -5] as [number, number, number], max: [20, 30, 15] as [number, number, number],
      productCount: 42, rgba8: 0xff112233, sampleProductId: 999999,
    }];
    assert.deepEqual(deserializeTilesMeta(serializeTilesMeta(metas)), metas);
    assert.deepEqual(deserializeTilesMeta(serializeTilesMeta([])), []);
    // Header declaring 1 tile with no body (or bad magic / short buffer) must return null, distinct from [].
    const truncatedMeta = serializeTilesMeta(metas).slice(0, 8);
    assert.equal(deserializeTilesMeta(truncatedMeta), null);
    assert.equal(deserializeTilesMeta(new ArrayBuffer(4)), null);
    const badMagicMeta = new Uint32Array([0xdeadbeef, 0]).buffer;
    assert.equal(deserializeTilesMeta(badMagicMeta), null);

    // TMT2 preserves the suppressHlod and unplaced flags, rejects unknown flag bits, and remains compatible with legacy TMT1.
    const metasWithFlag = [
      metas[0]!,
      { ...metas[0]!, tileId: 8, suppressHlod: true },
      { ...metas[0]!, tileId: 9, suppressHlod: true, unplaced: true },
    ];
    const tmt2Buf = serializeTilesMeta(metasWithFlag);
    assert.equal(new Uint32Array(tmt2Buf, 0, 1)[0], 0x544d5432, 'serializeTilesMeta emits TMT2');
    assert.deepEqual(deserializeTilesMeta(tmt2Buf), metasWithFlag);
    const badFlagTmt2 = tmt2Buf.slice(0);
    new Uint32Array(badFlagTmt2)[2 + 10] = 0x4; // unknown bit
    assert.equal(deserializeTilesMeta(badFlagTmt2), null, 'unknown TMT2 flag bits must be rejected');
    const legacyTmt1 = new ArrayBuffer(8 + 40);
    const t1u = new Uint32Array(legacyTmt1);
    const t1f = new Float32Array(legacyTmt1);
    t1u[0] = 0x544d5431; t1u[1] = 1;
    t1u[2] = 7; t1f[3] = -10; t1f[4] = 0; t1f[5] = -5; t1f[6] = 20; t1f[7] = 30; t1f[8] = 15;
    t1u[9] = 42; t1u[10] = 0xff112233; t1u[11] = 999999;
    assert.deepEqual(deserializeTilesMeta(legacyTmt1), metas);

    const opaqueVerts = Uint8Array.from({ length: 40 }, (_, i) => (i * 7 + 3) & 0xff);
    const protoVerts = Uint8Array.from({ length: 32 }, (_, i) => (i * 11 + 5) & 0xff);
    const instBytes = Uint8Array.from({ length: 56 }, (_, i) => (i * 13 + 9) & 0xff);
    const payload = {
      tileId: 7,
      originYup: [10, 20, 30] as [number, number, number],
      boundsMin: [0, 0, 0] as [number, number, number],
      boundsMax: [5, 5, 5] as [number, number, number],
      productIds: Uint32Array.from([101, 202]),
      productColors: Uint32Array.from([0xff8899aa, 0xff112233]),
      opaquePages: [{ vertices: opaqueVerts, indices: Uint16Array.from([0, 1, 2]), vertexCount: 2 }],
      transparentPages: [],
      prototypes: [{
        repMapId: 77, hashLo: 0x11223344, hashHi: 0x55667788,
        vertices: protoVerts, indices: Uint32Array.from([0, 1, 2]),
        localBounds: Float32Array.from([0, 0, 0, 1, 1, 1]),
      }],
      instancedGroups: [{ repMapId: 77, protoKey: 0x11223344, instances: instBytes }],
      flatTriangles: 1,
      instanceCount: 1,
    };
    const encoded = encodeTilePayload(payload);
    const decoded = decodeTilePayload(encoded);
    assert.ok(decoded);
    assert.equal(decoded.tileId, 7);
    assert.deepEqual(Array.from(decoded.productIds), [101, 202]);
    assert.deepEqual(Array.from(decoded.opaquePages[0]!.vertices), Array.from(opaqueVerts));
    assert.deepEqual(Array.from(decoded.opaquePages[0]!.indices), [0, 1, 2]);
    assert.equal(decoded.prototypes[0]?.hashLo, 0x11223344);
    assert.deepEqual(Array.from(decoded.prototypes[0]!.vertices), Array.from(protoVerts));
    assert.deepEqual(Array.from(decoded.instancedGroups[0]!.instances), Array.from(instBytes));
    assert.throws(() => encodeTilePayload({ ...payload, productColors: Uint32Array.from([0xff8899aa]) }), RangeError);

    // Truncated blobs at any byte boundary must return null instead of throwing RangeError.
    for (const cut of [0, 16, 108, encoded.byteLength - 12, encoded.byteLength - 1]) {
      assert.equal(decodeTilePayload(encoded.slice(0, cut)), null, `cut at ${cut} bytes must return null`);
    }

    // UTL2 roundtrips optional 64-bit prototype hashes on instanced groups and rejects malformed flags/partial hashes.
    const hashedPayload = {
      ...payload,
      instancedGroups: [
        { repMapId: 77, protoKey: 77, hashLo: 0xdeadbeef, hashHi: 0x01020304, instances: instBytes },
        { repMapId: 78, protoKey: 78, instances: instBytes },
      ],
    };
    const hashedBuf = encodeTilePayload(hashedPayload);
    assert.equal(new DataView(hashedBuf).getUint32(0, true), 0x55544c32, 'encodeTilePayload must emit UTL2 magic');
    const hashedDec = decodeTilePayload(hashedBuf);
    assert.ok(hashedDec);
    assert.equal(hashedDec.instancedGroups[0]?.hashLo, 0xdeadbeef);
    assert.equal(hashedDec.instancedGroups[0]?.hashHi, 0x01020304);
    assert.equal(hashedDec.instancedGroups[1]?.hashLo, undefined);
    assert.equal(hashedDec.instancedGroups[1]?.hashHi, undefined);
    assert.throws(
      () => encodeTilePayload({
        ...payload,
        instancedGroups: [{ repMapId: 77, protoKey: 77, hashLo: 1, instances: instBytes }],
      }),
      RangeError,
      'partial hashLo without hashHi must be rejected',
    );
    // Corrupt UTL2 hasHash flag (value 2) must return null.
    const corruptFlag = hashedBuf.slice(0);
    const dvCorrupt = new DataView(corruptFlag);
    const firstGroupStart = hashedBuf.byteLength - (24 + instBytes.byteLength) * 2;
    dvCorrupt.setUint32(firstGroupStart + 8, 2, true);
    assert.equal(decodeTilePayload(corruptFlag), null, 'invalid UTL2 hasHash flag must be rejected');

    // Backward compatibility: legacy UTL1 blob (12-byte instanced group header, no hash fields) still decodes.
    const v1Buf = new ArrayBuffer(108 + 12 + instBytes.byteLength);
    const v1Dv = new DataView(v1Buf);
    v1Dv.setUint32(0, 0x55544c31, true); // 'UTL1'
    v1Dv.setUint32(4, 9, true);
    v1Dv.setUint32(96, 1, true); // instN = 1
    v1Dv.setUint32(108, 77, true);
    v1Dv.setUint32(112, 77, true);
    v1Dv.setUint32(116, instBytes.byteLength, true);
    new Uint8Array(v1Buf, 120).set(instBytes);
    const v1Dec = decodeTilePayload(v1Buf);
    assert.ok(v1Dec);
    assert.equal(v1Dec.tileId, 9);
    assert.equal(v1Dec.instancedGroups.length, 1);
    assert.equal(v1Dec.instancedGroups[0]?.hashLo, undefined);
    assert.deepEqual(Array.from(v1Dec.instancedGroups[0]!.instances), Array.from(instBytes));
  });

  it('SortedU32PairTable.findFirstKeyForValue scans multi-page SSTs in O(1) RAM and guards uint32 bounds', () => {
    const run = new MemSyncHandle();
    const sst = new MemSyncHandle();
    const tbl = new SortedU32PairTable(run, sst, 4096);
    const count = 10_000; // spans >1 64 KiB SST page (8,192 pairs/page)
    const keys = new Uint32Array(count);
    const vals = new Uint32Array(count);
    for (let i = 0; i < count; i++) {
      keys[i] = 1 + (i % 50);
      vals[i] = 1_000_000 + i;
    }
    // Place a high uint32 (> 2^31) value in a late key on page 2.
    keys[count - 1] = 49;
    vals[count - 1] = 3_299_800_755;
    tbl.appendBatch(keys, vals);
    const res = tbl.finalize();
    assert.ok(res.fences.length >= 2, 'fixture must span at least 2 SST pages');

    assert.equal(tbl.findFirstKeyForValue(1_000_000), 1);
    assert.equal(tbl.findFirstKeyForValue(3_299_800_755), 49, 'must resolve >2^31 uint32 product IDs across page boundaries');
    assert.equal(tbl.findFirstKeyForValue(999_999), null);
    assert.equal(tbl.findFirstKeyForValue(-1), null);
    assert.equal(tbl.findFirstKeyForValue(Number.NaN), null);
    assert.equal(tbl.findFirstKeyForValue(1.5), null);
    assert.equal(tbl.findFirstKeyForValue(0x1_0000_0000), null);
  });

  it('asks for persistent storage only for files that can only be streamed, and never waits for or fails on the answer (#14704)', async () => {
    const storage = Object.getOwnPropertyDescriptor(navigator, 'storage');
    let asked = 0;
    const answer = (persist?: () => Promise<boolean>) => Object.defineProperty(navigator, 'storage', { configurable: true, value: { persist: persist && (() => { asked++; return persist(); }) } });
    try {
      for (const persist of [async () => false, () => new Promise<boolean>(() => {}), async () => { throw new Error('blocked'); }]) {
        answer(persist);
        requestPersistentStorage(2 ** 31);
      }
      assert.equal(asked, 3);
      requestPersistentStorage(2 ** 31 - 1);
      assert.equal(asked, 3);
      answer(undefined);
      requestPersistentStorage(2 ** 31);
      await new Promise(resolve => setTimeout(resolve, 0)); // an unhandled rejection would fail this test
    } finally {
      if (storage) Object.defineProperty(navigator, 'storage', storage);
      else Reflect.deleteProperty(navigator, 'storage');
    }
  });

  it('opfs-quota-guard refuses missing OPFS, Incognito RAM quotas, and insufficient disk space', async () => {
    const GiB = 1024 ** 3;
    const MiB = 1024 ** 2;
    assert.equal(estimateRequiredOpfsBytes(2 * GiB), 512 * MiB);
    assert.equal(estimateRequiredOpfsBytes(100 * GiB), 8 * GiB);

    const noOpfs = await checkUnboundedStorageSupport(4 * GiB, {
      hasOpfsDirectory: () => false,
      estimateStorage: async () => ({ quota: 20 * GiB, usage: 0 }),
      probeSyncAccessHandle: async () => true,
    });
    assert.equal(noOpfs.supported, false);
    assert.equal(noOpfs.reason, 'opfs-unsupported');

    const missingUsage = await checkUnboundedStorageSupport(4 * GiB, {
      hasOpfsDirectory: () => true,
      estimateStorage: async () => ({ quota: 20 * GiB }),
      probeSyncAccessHandle: async () => true,
    });
    assert.equal(missingUsage.supported, false);
    assert.equal(missingUsage.reason, 'quota-unavailable');

    const incognito = await checkUnboundedStorageSupport(4 * GiB, {
      hasOpfsDirectory: () => true,
      estimateStorage: async () => ({ quota: 120 * MiB, usage: 0 }),
      probeSyncAccessHandle: async () => true,
    });
    assert.equal(incognito.supported, false);
    assert.equal(incognito.reason, 'private-browsing-or-tiny-quota');

    const lowDisk = await checkUnboundedStorageSupport(50 * GiB, {
      hasOpfsDirectory: () => true,
      estimateStorage: async () => ({ quota: 10 * GiB, usage: 9 * GiB }),
      probeSyncAccessHandle: async () => true,
    });
    assert.equal(lowDisk.supported, false);
    assert.equal(lowDisk.reason, 'insufficient-disk-quota');

    const omittedProbe = await checkUnboundedStorageSupport(4 * GiB, {
      hasOpfsDirectory: () => true,
      estimateStorage: async () => ({ quota: 40 * GiB, usage: 1 * GiB }),
    });
    assert.equal(omittedProbe.supported, false);
    assert.equal(omittedProbe.reason, 'sync-access-unsupported');

    const noSyncHandle = await checkUnboundedStorageSupport(4 * GiB, {
      hasOpfsDirectory: () => true,
      estimateStorage: async () => ({ quota: 40 * GiB, usage: 1 * GiB }),
      probeSyncAccessHandle: async () => false,
    });
    assert.equal(noSyncHandle.supported, false);
    assert.equal(noSyncHandle.reason, 'sync-access-unsupported');

    const ok = await checkUnboundedStorageSupport(10 * GiB, {
      hasOpfsDirectory: () => true,
      estimateStorage: async () => ({ quota: 40 * GiB, usage: 1 * GiB }),
      probeSyncAccessHandle: async () => true,
    });
    assert.equal(ok.supported, true);
    assert.equal(ok.availableBytes, 39 * GiB);
  });

  it('gives the browser 30 seconds to say how much room there is (#14797)', async (t) => {
    const before = Object.getOwnPropertyDescriptor(navigator, 'storage');
    Object.defineProperty(navigator, 'storage', { configurable: true, value: { getDirectory: async () => ({}), estimate: () => new Promise(() => {}) } });
    t.mock.timers.enable({ apis: ['setTimeout'] });
    try {
      let answered = false;
      const check = checkUnboundedStorageSupport(4 * 1024 ** 3, browserStorageProbeEnv(async () => true)).finally(() => { answered = true; });
      t.mock.timers.tick(29_999);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(answered, false);
      t.mock.timers.tick(1);
      const { supported, reason } = await check;
      assert.deepEqual([supported, reason], [false, 'quota-unavailable']);
    } finally {
      if (before) Object.defineProperty(navigator, 'storage', before); else Reflect.deleteProperty(navigator, 'storage');
    }
  });

  it('unbounded-spatial-tree builds, roundtrips, and exposes a lightweight SpatialHierarchy facade', () => {
    const builder = new UnboundedSpatialTreeBuilder();
    // Aggregate edges arriving BEFORE spatial nodes + a deliberate cycle edge (4 -> 1) must be handled cleanly.
    builder.addAggregateEdges(
      Uint32Array.from([1, 2, 3, 3, 4]),
      Uint32Array.from([2, 3, 4, 5, 1]),
    );
    builder.addNodes(
      Uint32Array.from([1, 2, 3, 4, 5]),
      Uint8Array.from([SPATIAL_PROJECT, SPATIAL_SITE, SPATIAL_BUILDING, SPATIAL_STOREY, SPATIAL_STOREY]),
      Float64Array.from([Number.NaN, Number.NaN, Number.NaN, -3.5, 0.0]),
      ['Campus', 'North Site', 'Tower A', 'Basement', 'Ground'],
    );
    builder.addStoreyCounts(Uint32Array.from([4, 5, 4]), Uint32Array.from([120, 450, 80]));

    const finalized = builder.finalize();
    const bin = serializeSpatialTree(finalized);
    const decoded = deserializeSpatialTree(bin);
    assert.ok(decoded);
    assert.equal(decoded.nodes.length, 5);
    assert.equal(decoded.nodes.find((n) => n.expressId === 1)?.parentId, 0, 'cycle edge 4->1 must be rejected in decoded payload');
    assert.equal(deserializeSpatialTree(bin.slice(0, 12)), null, 'truncated spatial_tree.bin returns null');

    const facade = buildSpatialHierarchyFacade(decoded, 1);
    assert.equal(facade.project.expressId, 1);
    assert.equal(facade.project.type, IfcTypeEnum.IfcProject);
    assert.equal(facade.project.name, 'Campus');
    assert.equal(facade.project.children[0]?.expressId, 2);
    assert.equal(facade.project.children[0]?.children[0]?.expressId, 3);
    assert.deepEqual(
      facade.project.children[0]?.children[0]?.children.map((s) => s.expressId),
      [4, 5],
    );
    assert.deepEqual(facade.getPath(4).map((n) => n.expressId), [1, 2, 3, 4], 'getPath(storey) must return full ancestor chain');
    assert.deepEqual(facade.getPath(999_999), [], 'getPath(unknown) must return empty array');
    assert.equal(facade.containedCounts.get(4), 200);
    assert.equal(facade.containedCounts.get(5), 450);
    assert.equal(facade.storeyElevations.get(4), -3.5);
    assert.equal(facade.storeyElevations.get(5), 0.0);
    assert.equal(facade.storeyHeights.get(4), 3.5);
    assert.equal(facade.getStoreyByElevation(-3.2), 4);
    assert.equal(facade.getStoreyByElevation(0.4), 5);
    assert.equal(facade.getStoreyByElevation(50), null, 'shared findStoreyByElevation respects 1m tolerance');
    assert.equal(facade.reachableSpatialNodes?.size, 5);

    // 16,385th distinct valid spatial node must mark the builder & finalized tree as truncated.
    const capBuilder = new UnboundedSpatialTreeBuilder();
    const total = 16_385;
    const ids = new Uint32Array(total);
    const kinds = new Uint8Array(total);
    const elevs = new Float64Array(total);
    const names = new Array<string>(total);
    for (let i = 0; i < total; i++) {
      ids[i] = i + 1;
      kinds[i] = SPATIAL_STOREY;
      elevs[i] = i;
      names[i] = '';
    }
    capBuilder.addNodes(ids.subarray(0, 16_384), kinds.subarray(0, 16_384), elevs.subarray(0, 16_384), names.slice(0, 16_384));
    assert.equal(capBuilder.isTruncated, false);
    capBuilder.addNodes(ids.subarray(16_384), kinds.subarray(16_384), elevs.subarray(16_384), names.slice(16_384));
    assert.equal(capBuilder.isTruncated, true);
    const capFinal = capBuilder.finalize();
    assert.equal(capFinal.nodes.length, 16_384);
    assert.equal(capFinal.truncated, true);
    const capDecoded = deserializeSpatialTree(serializeSpatialTree(capFinal));
    assert.ok(capDecoded);
    assert.equal(capDecoded.nodes.length, 16_384);
    assert.equal(capDecoded.truncated, true, 'truncated flag must survive spatial_tree.bin serialization');
    assert.equal(buildSpatialHierarchyFacade(capDecoded, 1).truncated, true);
    assert.equal(decoded.truncated, undefined, 'untruncated tree must stay untruncated after roundtrip');
  });

  it('a streamed file shows each of its projects as a root of its own (#16085)', () => {
    const builder = new UnboundedSpatialTreeBuilder();
    // Two projects, each with a building and two storeys; the first one also aggregates the second.
    builder.addAggregateEdges(
      Uint32Array.from([101, 103, 103, 201, 203, 203, 101]),
      Uint32Array.from([103, 104, 105, 203, 204, 205, 201]),
    );
    builder.addNodes(
      Uint32Array.from([101, 103, 104, 105, 201, 203, 204, 205]),
      Uint8Array.from([SPATIAL_PROJECT, SPATIAL_BUILDING, SPATIAL_STOREY, SPATIAL_STOREY, SPATIAL_PROJECT, SPATIAL_BUILDING, SPATIAL_STOREY, SPATIAL_STOREY]),
      Float64Array.from([Number.NaN, Number.NaN, 0, 3, Number.NaN, Number.NaN, 1000, 5000]),
      ['P1', 'B1', 'S1', 'T1', 'P2', 'B2', 'S2', 'T2'],
    );
    const tree = deserializeSpatialTree(serializeSpatialTree(builder.finalize()));
    assert.ok(tree);
    const facade = buildSpatialHierarchyFacade(tree, (id) => (id > 200 ? 0.001 : 1));

    assert.deepEqual([facade.project, ...(facade.laterProjects ?? [])].map((root) => root.expressId), [101, 201]);
    assert.deepEqual(facade.project.children.map((node) => node.expressId), [103]);
    assert.deepEqual(facade.getPath(204).map((node) => node.expressId), [201, 203, 204]);
    assert.ok(facade.reachableSpatialNodes?.has(205));
    // In metres, and a storey ends at the next one of its own project.
    assert.deepEqual([...facade.storeyElevations], [[104, 0], [105, 3], [204, 1], [205, 5]]);
    assert.deepEqual([...facade.storeyHeights].sort((a, b) => a[0] - b[0]), [[104, 3], [204, 4]]);

    assert.equal(spatialMetadata(facade).get(203)?.name, 'B2', 'the rows of a later project have their names');
  });
});
