/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SortedU32PairTable, type SyncAccessHandleLike } from './sorted-run-table.js';
import { fnv1a64Ascii, SortedGuidTable } from './sorted-guid-table.js';
import {
  deserializeBlocksFromBuffer,
  EntityBlockIndex,
  serializeBlocksToBuffer,
} from './entity-block-index.js';
import {
  decodePropertyRecord,
  decodeQuantityRecord,
  detectUnitsFromHeadTail,
  findStepRecordInBlock,
  parseRefList,
  splitStepArgs,
  toIfcPascalType,
} from './step-record-decode.js';
import { SegmentedTileCacheRing } from './tile-cache-ring.js';
import {
  decodeTilePayload,
  deserializeTilesMeta,
  encodeTilePayload,
  serializeTilesMeta,
} from './tile-codec.js';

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

describe('unbounded storage primitives', () => {
  it('SortedU32PairTable merges multiple runs and answers single & batch lookups', () => {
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
  });

  it('SortedGuidTable hashes and resolves 64-bit GUID keys across merged runs', () => {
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
    table.appendBatch(Uint32Array.from(lo), Uint32Array.from(hi), Uint32Array.from(ids));
    table.finalize();

    assert.equal(table.recordCount, 8000);
    assert.ok(table.fences.hi.length >= 2);
    const target = '2O2Fr$t4X7Zf8NOew31234';
    const th = fnv1a64Ascii(target);
    assert.deepEqual(Array.from(table.lookupCandidates(th.hi, th.lo)), [1244]);
    const missing = fnv1a64Ascii('0000000000000000000000');
    assert.deepEqual(Array.from(table.lookupCandidates(missing.hi, missing.lo)), []);
  });

  it('EntityBlockIndex handles >4 GiB offsets and tile-real-ifc non-monotonic runs', () => {
    const idx = new EntityBlockIndex();
    const offset50GiB = 50 * 1024 * 1024 * 1024;
    const lo = (v: number) => (v % 0x100000000) >>> 0;
    const hi = (v: number) => Math.floor(v / 0x100000000) >>> 0;
    // Tile 0: monotonic 1..1000; Tile 1: prepended root #50000000 then body 1001..2000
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
  });

  it('step-record-decode parses STEP records, properties, quantities, and units', () => {
    const text = [
      "ISO-10303-21;",
      "HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;",
      "DATA;",
      "#10= IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);",
      "#34= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);",
      "#52= IFCUNITASSIGNMENT((#10));",
      "#20=IFCPROPERTYSINGLEVALUE('Fire''Rating',$,IFCLABEL('REI 90'),$);",
      "#21=IFCQUANTITYAREA('GrossSideArea',$,$,14.25,$);",
      "#30=IFCWALL('2O2Fr$t4X7Zf8NOew3FLOH',#5,'Wall-1',$,$,#11,#12,'W-01',.STANDARD.);",
      "ENDSEC;",
    ].join('\n');
    const bytes = new TextEncoder().encode(text);

    const units = detectUnitsFromHeadTail(bytes, bytes);
    assert.equal(units.schema, 'IFC4');
    assert.ok(Math.abs(units.lengthScale - 0.001) < 1e-9);

    const propRec = findStepRecordInBlock(bytes, 20);
    assert.ok(propRec);
    const prop = decodePropertyRecord(propRec);
    assert.equal(prop?.name, "Fire'Rating");
    assert.equal(prop?.value, 'REI 90');

    const qtyRec = findStepRecordInBlock(bytes, 21);
    assert.ok(qtyRec);
    const qty = decodeQuantityRecord(qtyRec);
    assert.equal(qty?.name, 'GrossSideArea');
    assert.equal(qty?.value, 14.25);

    const wallRec = findStepRecordInBlock(bytes, 30);
    assert.ok(wallRec);
    assert.equal(toIfcPascalType(wallRec.upperType), 'IfcWall');
    assert.equal(splitStepArgs(wallRec.body).length, 9);
    assert.deepEqual(parseRefList('(#10,#20, #30)'), [10, 20, 30]);
  });

  it('SegmentedTileCacheRing rotates across 3 segments and evicts oldest', () => {
    const segs = [new MemSyncHandle(), new MemSyncHandle(), new MemSyncHandle()];
    const ring = new SegmentedTileCacheRing(segs, 64);
    for (let i = 0; i < 6; i++) {
      const data = new Uint8Array(40);
      data.fill(i + 1);
      ring.write(i, data.buffer);
    }
    // 6 tiles * 40 B across 3 * 64 B segments -> only last 3 survive (1 per segment).
    assert.equal(ring.has(0), false);
    assert.equal(ring.has(5), true);
    const got = ring.read(5);
    assert.ok(got);
    assert.equal(new Uint8Array(got)[0], 6);
  });

  it('tile-codec roundtrips tile metadata and payloads', () => {
    const metas = [{
      tileId: 7, min: [-10, 0, -5] as [number, number, number], max: [20, 30, 15] as [number, number, number],
      productCount: 42, rgba8: 0xff112233, sampleProductId: 999999,
    }];
    assert.deepEqual(deserializeTilesMeta(serializeTilesMeta(metas)), metas);

    const payload = {
      tileId: 7,
      originYup: [10, 20, 30] as [number, number, number],
      boundsMin: [0, 0, 0] as [number, number, number],
      boundsMax: [5, 5, 5] as [number, number, number],
      productIds: Uint32Array.from([101, 202]),
      productColors: Uint32Array.from([0xff8899aa, 0xff112233]),
      opaquePages: [{ vertices: new Uint8Array(40), indices: Uint16Array.from([0, 1, 2]), vertexCount: 2 }],
      transparentPages: [],
      prototypes: [{
        repMapId: 77, hashLo: 0x11223344, hashHi: 0x55667788,
        vertices: new Uint8Array(32), indices: Uint32Array.from([0, 1, 2]),
        localBounds: Float32Array.from([0, 0, 0, 1, 1, 1]),
      }],
      instancedGroups: [{ repMapId: 77, protoKey: 0x11223344, instances: new Uint8Array(56) }],
      flatTriangles: 1,
      instanceCount: 1,
    };
    const decoded = decodeTilePayload(encodeTilePayload(payload));
    assert.ok(decoded);
    assert.equal(decoded.tileId, 7);
    assert.deepEqual(Array.from(decoded.productIds), [101, 202]);
    assert.equal(decoded.prototypes[0]?.hashLo, 0x11223344);
    assert.equal(decoded.instancedGroups[0]?.instances.byteLength, 56);
  });
});
