/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SpatialTileBinner } from './unbounded-tile-binning.js';
import {
  expectedStripeCount,
  hashStripeSample,
  selectStratifiedStripeIndices,
  STRIPE_INTERVAL_BYTES,
  STRIPE_SAMPLE_BYTES,
  verifyFileStripeHashes,
} from './unbounded-stripe-hash.js';
import {
  appendRebasedPages,
  buildLocalStyleMap,
  mergeInstancedBuckets,
  packFlatPages,
  packVoidArgs,
  protoHashKey,
} from './unbounded-mesher-pack.js';
import {
  pickTargetTileForEntity,
  selectDemandTiles,
} from './unbounded-demand-scheduler.js';
import type { UnboundedTileMeta } from './tile-codec.js';

describe('Unbounded streaming pipeline core (#13165)', () => {
  it('SpatialTileBinner bins Z-up products into Y-up spatial tiles, keeps products without a position apart, and suppresses overflow HLOD', () => {
    const binner = new SpatialTileBinner(3 * 1024 ** 3);
    assert.deepEqual(binner.getBoundsMinYup(), [-50, -50, -50]);
    assert.deepEqual(binner.getBoundsMaxYup(), [50, 50, 50]);

    const res = binner.assignBatch({
      prodIds: Uint32Array.from([101, 102, 103, 104, 105]),
      prodRgba8: Uint32Array.from([0xff112233, 0xff112233, 0xff445566, 0xff778899, 0xff778899]),
      // IFC Z-up (x, y, z) -> Y-up (x, z, -y)
      prodWorldXyz: Float32Array.from([
        1000, 2000, 3000,
        1500, 2500, 3500,
        50000, 0, 0,
        -900000, 0, 0,
        0, 900000, 0,
      ]),
      prodUnresolvedParent: Uint32Array.from([0, 0, 0, 999, 998]),
      lengthScale: 0.001,
      effRtcX: 0,
      effRtcY: 0,
      effRtcZ: 0,
    });
    assert.equal(binner.totalProducts, 5);
    assert.equal(res.tileKeys[0], res.tileKeys[1], 'nearby resolved products share one spatial tile');
    assert.notEqual(res.tileKeys[0], res.tileKeys[2], 'distant resolved product starts a separate tile');
    assert.notEqual(res.tileKeys[0], res.tileKeys[3], 'a product without a position gets a tile without one');
    assert.equal(res.tileKeys[3], res.tileKeys[4], 'and shares it with others, whatever their placement refers to');
    assert.deepEqual(binner.tiles.map(tile => !!tile.unplaced), [false, false, true]);
    assert.equal(binner.tiles.length, 3);
    // Product 101 at Z-up (1, 2, 3) -> Y-up (1, 3, -2), expanded by +-1.5m.
    assert.ok(binner.getBoundsMinYup()[2]! <= -3.5);
    assert.ok(binner.getBoundsMaxYup()[0]! >= 51.5);
    assert.deepEqual([binner.getBoundsMinYup()[0], binner.getBoundsMinYup()[2]], [-0.5, -4], 'what is known of the other two is not where they are');

    // Overflowing a single 128 m cell past maxProductsPerTile (2,048 on >40 GB) spawns a sibling
    // with suppressHlod=true whose bounds still expand to cover distant products inside the cell (#13206).
    const count = 2052;
    const ids = new Uint32Array(count);
    const colors = new Uint32Array(count).fill(0xffffffff);
    const xyz = new Float32Array(count * 3);
    const unres = new Uint32Array(count);
    for (let i = 0; i < count; i++) {
      ids[i] = 1000 + i;
      xyz[i * 3] = 1; // near x=1 inside cell [0, 128)
    }
    // Place final overflow product near the opposite corner of the 128 m cell (x=125).
    xyz[(count - 1) * 3] = 125;
    const overflow = new SpatialTileBinner(50e9);
    overflow.assignBatch({
      prodIds: ids,
      prodRgba8: colors,
      prodWorldXyz: xyz,
      prodUnresolvedParent: unres,
      lengthScale: 1,
      effRtcX: 0,
      effRtcY: 0,
      effRtcZ: 0,
    });
    assert.equal(overflow.tiles.length, 2);
    assert.equal(overflow.tiles[0]!.productCount, 2048);
    assert.equal(overflow.tiles[1]!.productCount, 4);
    assert.equal(overflow.tiles[0]!.suppressHlod, undefined, 'primary tile renders coarse HLOD box');
    assert.equal(overflow.tiles[1]!.suppressHlod, true, 'overflow sibling suppresses redundant HLOD box');
    assert.ok(overflow.tiles[1]!.max[0] >= 126.5, 'overflow sibling bounds must expand to include x=125 product');
    // Camera right next to x=125 must select the overflow sibling via SSE demand scoring (#13206).
    const demandOverflow = selectDemandTiles({
      tiles: overflow.tiles,
      eye: [125, 0, 5],
      vpH: 1000,
      residentTiles: 0,
      inFlightCount: 0,
      hasTile: (id) => id === overflow.tiles[0]!.tileId,
      isInFlight: () => false,
    });
    assert.deepEqual(demandOverflow.map((t) => t.tileId), [overflow.tiles[1]!.tileId]);

    // Regression (#13206): crossing MAX_ACTIVE_CELLS (40,000) must recompute cellKey at the coarsened
    // 32 m cell size so x=640,000 (old key 40000,0,0) and x=1,280,000 (new key 40000,0,0) get distinct tiles.
    const resizeBinner = new SpatialTileBinner(1024);
    const cellN = 40_000;
    const cellIds = new Uint32Array(cellN);
    const cellRgba = new Uint32Array(cellN).fill(0xffffffff);
    const cellXyz = new Float32Array(cellN * 3);
    const cellUnres = new Uint32Array(cellN);
    for (let i = 0; i < cellN; i++) {
      cellIds[i] = i + 1;
      cellXyz[i * 3] = i * 16;
    }
    resizeBinner.assignBatch({
      prodIds: cellIds, prodRgba8: cellRgba, prodWorldXyz: cellXyz, prodUnresolvedParent: cellUnres,
      lengthScale: 1, effRtcX: 0, effRtcY: 0, effRtcZ: 0,
    });
    const afterResize = resizeBinner.assignBatch({
      prodIds: Uint32Array.from([50_001, 50_002, 50_003]),
      prodRgba8: Uint32Array.from([0xffffffff, 0xffffffff, 0xffffffff]),
      prodWorldXyz: Float32Array.from([640_000, 0, 0, 1_280_000, 0, 0, 0, 0, 0]),
      prodUnresolvedParent: Uint32Array.from([0, 0, 0]),
      lengthScale: 1, effRtcX: 0, effRtcY: 0, effRtcZ: 0,
    });
    assert.notEqual(
      afterResize.tileKeys[0],
      afterResize.tileKeys[1],
      'products at x=640,000 and x=1,280,000 must not share one tile across cell-size coarsening',
    );
    const newFarTile = resizeBinner.tiles[afterResize.tileKeys[0]! - 1]!;
    const revisitedTile = resizeBinner.tiles[afterResize.tileKeys[2]! - 1]!;
    assert.equal(newFarTile.suppressHlod, undefined, 'unvisited coarse cell after resize still emits HLOD');
    assert.equal(revisitedTile.suppressHlod, true, 'revisiting x=0 after coarsening must suppress overlapping HLOD (#13206)');

    // Regression (#13206): when 40,000 cells remain distinct even at 512 m saturation, clearing suppresses overlapping post-cap HLOD.
    const sparseBinner = new SpatialTileBinner(1024);
    for (let i = 0; i < cellN; i++) cellXyz[i * 3] = i * 1000;
    sparseBinner.assignBatch({
      prodIds: cellIds, prodRgba8: cellRgba, prodWorldXyz: cellXyz, prodUnresolvedParent: cellUnres,
      lengthScale: 1, effRtcX: 0, effRtcY: 0, effRtcZ: 0,
    });
    const postSat = sparseBinner.assignBatch({
      prodIds: Uint32Array.from([60_001, 60_002]),
      prodRgba8: Uint32Array.from([0xffffffff, 0xffffffff]),
      // First product at a new 40,001st cell triggers 512 m saturation clear; second revisits x=0.
      prodWorldXyz: Float32Array.from([cellN * 1000, 0, 0, 0, 0, 0]),
      prodUnresolvedParent: Uint32Array.from([0, 0]),
      lengthScale: 1, effRtcX: 0, effRtcY: 0, effRtcZ: 0,
    });
    assert.notEqual(postSat.tileKeys[1], 1, 'post-clear revisit creates a new tile');
    assert.equal(
      sparseBinner.tiles[postSat.tileKeys[1]! - 1]!.suppressHlod,
      true,
      'post-512m-saturation revisit must suppress overlapping HLOD',
    );

    // Mismatched batch lengths and invalid scales throw RangeError.
    assert.throws(() => binner.assignBatch({
      prodIds: Uint32Array.from([1, 2]),
      prodRgba8: Uint32Array.from([1]),
      prodWorldXyz: new Float32Array(6),
      prodUnresolvedParent: new Uint32Array(2),
      lengthScale: 1,
      effRtcX: 0,
      effRtcY: 0,
      effRtcZ: 0,
    }), RangeError);
    assert.throws(() => binner.assignBatch({
      prodIds: Uint32Array.from([1]),
      prodRgba8: Uint32Array.from([1]),
      prodWorldXyz: new Float32Array(3),
      prodUnresolvedParent: new Uint32Array(1),
      lengthScale: 0,
      effRtcX: 0,
      effRtcY: 0,
      effRtcZ: 0,
    }), RangeError);
  });

  it('unbounded-stripe-hash fingerprints stripes deterministically and catches edits, truncations, invalid sizes, and cancellations', async () => {
    assert.equal(expectedStripeCount(0), 0);
    assert.equal(expectedStripeCount(-5), 0);
    assert.equal(expectedStripeCount(Number.NaN), 0);
    assert.equal(expectedStripeCount(1), 1);
    assert.equal(expectedStripeCount(STRIPE_INTERVAL_BYTES), 1);
    assert.equal(expectedStripeCount(STRIPE_INTERVAL_BYTES + 1), 2);

    const stratified = selectStratifiedStripeIndices(1600, 64);
    assert.equal(stratified.length, 64);
    assert.equal(stratified[0], 0);
    assert.equal(stratified[stratified.length - 1], 1599);
    assert.deepEqual(selectStratifiedStripeIndices(0, 64), []);
    assert.deepEqual(selectStratifiedStripeIndices(10, Number.NaN), []);
    assert.deepEqual(selectStratifiedStripeIndices(10, 1), [0]);

    // Virtual 3-stripe file backed by distinct 64 KiB stripe headers.
    const makeStripe = (seed: number) => Uint8Array.from({ length: STRIPE_SAMPLE_BYTES }, (_, i) => (i + seed) & 0xff);
    const stripes = [makeStripe(1), makeStripe(2), makeStripe(3)];
    const virtualSize = STRIPE_INTERVAL_BYTES * 2 + STRIPE_SAMPLE_BYTES;
    const makeVirtualBlob = (overrideStripe?: { idx: number; bytes: Uint8Array }): Pick<Blob, 'size' | 'slice'> => ({
      size: virtualSize,
      slice(start = 0, end = virtualSize) {
        const idx = Math.floor(start / STRIPE_INTERVAL_BYTES);
        const src = overrideStripe && overrideStripe.idx === idx ? overrideStripe.bytes : stripes[idx]!;
        const len = Math.max(0, Math.min(src.length, end - start));
        const copy = src.slice(0, len);
        return new Blob([copy]);
      },
    });
    const hashes = stripes.map((s) => hashStripeSample(s));
    const ok = await verifyFileStripeHashes(makeVirtualBlob(), hashes);
    assert.deepEqual(ok, { ok: true, checkedCount: 3 });

    // Mutating ONLY byte 1 (not on a 32-byte stride) or the final byte of a full 64 KiB stripe must fail (#13206).
    const mutatedByte1 = makeStripe(2);
    mutatedByte1[1] ^= 0x01;
    const mismatchByte1 = await verifyFileStripeHashes(makeVirtualBlob({ idx: 1, bytes: mutatedByte1 }), hashes);
    assert.equal(mismatchByte1.ok, false);
    assert.equal(mismatchByte1.reason, 'hash_mismatch');
    if (!mismatchByte1.ok && mismatchByte1.reason === 'hash_mismatch') {
      assert.equal(mismatchByte1.stripeIndex, 1);
    }
    const mutatedLastByte = makeStripe(2);
    mutatedLastByte[STRIPE_SAMPLE_BYTES - 1] ^= 0x80;
    const mismatchLast = await verifyFileStripeHashes(makeVirtualBlob({ idx: 1, bytes: mutatedLastByte }), hashes);
    assert.equal(mismatchLast.ok, false);
    assert.equal(mismatchLast.reason, 'hash_mismatch');

    // Truncated slice (shorter than requested range) must fail even if hash matched shorter bytes.
    const shortStripe = makeStripe(0).slice(0, 16);
    const shortHash = hashStripeSample(shortStripe);
    const truncatedRes = await verifyFileStripeHashes(
      makeVirtualBlob({ idx: 0, bytes: shortStripe }),
      [shortHash, hashes[1]!, hashes[2]!],
    );
    assert.equal(truncatedRes.ok, false);
    assert.equal(truncatedRes.reason, 'hash_mismatch');

    // Invalid (NaN / negative) file size must fail instead of succeeding against [].
    const badSize = await verifyFileStripeHashes({ size: Number.NaN, slice: () => new Blob() }, []);
    assert.equal(badSize.ok, false);
    assert.equal(badSize.reason, 'count_mismatch');

    // Regression (#13206): maxChecks=0 or NaN on a non-empty file must reject rather than returning ok with 0 checks.
    const oneByte = new Blob([new Uint8Array([42])]);
    await assert.rejects(() => verifyFileStripeHashes(oneByte, ['0000000000000000'], () => false, 0), RangeError);
    await assert.rejects(() => verifyFileStripeHashes(oneByte, ['0000000000000000'], () => false, Number.NaN), RangeError);

    // Cancellation halts verification cleanly.
    const cancelled = await verifyFileStripeHashes(makeVirtualBlob(), hashes, () => true);
    assert.deepEqual(cancelled, { ok: false, reason: 'cancelled' });
  });

  it('unbounded-mesher-pack coalesces pages safely, avoids oversized-page loops, rebases product slots, and merges buckets', () => {
    const makePage = (vertexCount: number, indices: number[], prodSlot: number, seed = 1) => {
      const vertices = new Uint8Array(vertexCount * 20);
      const dv = new DataView(vertices.buffer);
      for (let i = 0; i < vertexCount; i++) {
        for (let b = 0; b < 16; b++) vertices[i * 20 + b] = (seed * 31 + i * 7 + b) & 0xff;
        dv.setUint32(i * 20 + 16, prodSlot, true);
      }
      return { vertexCount, vertices, indices: Uint16Array.from(indices) };
    };

    const p1 = makePage(3, [0, 1, 2], 3, 1);
    const p2 = makePage(3, [0, 1, 2], 7, 2);
    const merged = packFlatPages([p1, p2]);
    assert.equal(merged.length, 1);
    assert.equal(merged[0]!.vertexCount, 6);
    assert.deepEqual(Array.from(merged[0]!.indices), [0, 1, 2, 3, 4, 5]);
    // Regression (#13206): assert the concatenated vertex payload byte-for-byte including join-boundary product slots.
    const expectedVerts = new Uint8Array(p1.vertices.byteLength + p2.vertices.byteLength);
    expectedVerts.set(p1.vertices, 0);
    expectedVerts.set(p2.vertices, p1.vertices.byteLength);
    assert.deepEqual(Array.from(merged[0]!.vertices), Array.from(expectedVerts));
    const mergedDv = new DataView(merged[0]!.vertices.buffer, merged[0]!.vertices.byteOffset, merged[0]!.vertices.byteLength);
    assert.equal(mergedDv.getUint32(2 * 20 + 16, true), 3, 'last vertex of p1 keeps prodSlot 3');
    assert.equal(mergedDv.getUint32(3 * 20 + 16, true), 7, 'first vertex of p2 keeps prodSlot 7');

    // An oversized (> 65,535 verts) or byte-mismatched page must pass through without looping forever.
    const oversized = { vertexCount: 70_000, vertices: new Uint8Array(0), indices: new Uint16Array(0) };
    const safePacked = packFlatPages([p1, oversized, p2]);
    assert.equal(safePacked.length, 3);
    assert.equal(safePacked[1], oversized);

    // appendRebasedPages shifts localProductIdx at offset 16 by prodBase.
    const dst: Array<{ vertexCount: number; vertices: Uint8Array; indices: Uint16Array }> = [];
    appendRebasedPages([makePage(2, [0, 1], 5)], 10, dst);
    const dv = new DataView(dst[0]!.vertices.buffer);
    assert.equal(dv.getUint32(16, true), 15);
    assert.equal(dv.getUint32(36, true), 15);
    assert.throws(() => appendRebasedPages([], -1, dst), RangeError);

    // packVoidArgs & buildLocalStyleMap filter cleanly and reject mismatched lengths.
    const voids = packVoidArgs(
      new Set([10, 20]),
      Uint32Array.from([10, 30, 10, 20]),
      Uint32Array.from([101, 301, 102, 201]),
    );
    assert.deepEqual(Array.from(voids.keys), [10, 20]);
    assert.deepEqual(Array.from(voids.counts), [2, 1]);
    assert.deepEqual(Array.from(voids.values), [101, 102, 201]);
    assert.deepEqual(voids.openingIds, [101, 102, 201]);
    assert.throws(() => packVoidArgs(new Set(), Uint32Array.from([1]), new Uint32Array(0)), RangeError);

    const styleMap = buildLocalStyleMap(Uint32Array.from([5, 5, 6]), Uint32Array.from([50, 51, 60]));
    assert.deepEqual(styleMap?.get(5), [50, 51]);
    assert.deepEqual(styleMap?.get(6), [60]);
    assert.equal(buildLocalStyleMap(new Uint32Array(0), new Uint32Array(0)), null);
    assert.throws(() => buildLocalStyleMap(Uint32Array.from([1, 2]), Uint32Array.from([1])), RangeError);

    assert.equal(protoHashKey(-1, 1), '4294967295:1');
    const mergedGroups = mergeInstancedBuckets([
      { repMapId: 7, hashLo: 1, hashHi: 2, chunks: [Uint8Array.from([1, 2]), Uint8Array.from([3, 4])] },
      { repMapId: 8, hashLo: 3, hashHi: 4, chunks: [new Uint8Array(0)] },
    ]);
    assert.equal(mergedGroups.length, 1, 'empty 0-byte instanced buckets must be skipped');
    assert.deepEqual(Array.from(mergedGroups[0]!.instances), [1, 2, 3, 4]);
    assert.equal(mergedGroups[0]!.hashLo, 1);
    assert.equal(mergedGroups[0]!.hashHi, 2);
  });

  it('unbounded-demand-scheduler ranks in-view tiles above rear tiles, normalizes forward, and validates inputs', () => {
    // Give the rear tile the LOWER tileId (1) and the front tile the HIGHER tileId (2) at equal distance/radius
    // so removing the view-direction penalty reverses the order via tile-ID tie-break (#13206).
    const tiles: UnboundedTileMeta[] = [
      { tileId: 1, min: [-5, -5, 45], max: [5, 5, 55], productCount: 10, rgba8: 0xffffffff, sampleProductId: 100 },
      { tileId: 2, min: [-5, -5, -55], max: [5, 5, -45], productCount: 10, rgba8: 0xffffffff, sampleProductId: 500 },
      { tileId: 3, min: [Number.NaN, 0, 0], max: [1, 1, 1], productCount: 1, rgba8: 0xffffffff, sampleProductId: 900 },
    ];
    // Looking toward -Z with a non-unit forward vector [0, 0, -10] must rank front tile 2 ahead of rear tile 1.
    const picked = selectDemandTiles({
      tiles,
      eye: [0, 0, 0],
      forward: [0, 0, -10],
      vpH: 1000,
      residentTiles: 0,
      inFlightCount: 0,
      hasTile: () => false,
      isInFlight: () => false,
      maxConcurrent: 2,
    });
    assert.deepEqual(picked.map((t) => t.tileId), [2, 1]);
    // Without forward direction, equal-SSE tiles tie-break deterministically by ascending tileId ([1, 2]).
    const pickedNoFwd = selectDemandTiles({
      tiles,
      eye: [0, 0, 0],
      vpH: 1000,
      residentTiles: 0,
      inFlightCount: 0,
      hasTile: () => false,
      isInFlight: () => false,
      maxConcurrent: 2,
    });
    assert.deepEqual(pickedNoFwd.map((t) => t.tileId), [1, 2]);

    // Regression (#13206): in-flight tiles reserve resident slots so residentTiles + inFlightCount never exceeds maxResidentTiles.
    assert.deepEqual(selectDemandTiles({
      tiles, eye: [0, 0, 0], vpH: 1000, residentTiles: 95, inFlightCount: 1,
      maxResidentTiles: 96, maxConcurrent: 2, hasTile: () => false, isInFlight: () => false,
    }), []);
    assert.equal(selectDemandTiles({
      tiles, eye: [0, 0, 0], vpH: 1000, residentTiles: 94, inFlightCount: 1,
      maxResidentTiles: 96, maxConcurrent: 2, hasTile: () => false, isInFlight: () => false,
    }).length, 1);

    // Non-finite eye components or non-positive vpH return [] rather than NaN-ordered candidates.
    assert.deepEqual(selectDemandTiles({
      tiles, eye: [0, Number.NaN, 0], vpH: 1000, residentTiles: 0, inFlightCount: 0,
      hasTile: () => false, isInFlight: () => false,
    }), []);
    assert.deepEqual(selectDemandTiles({
      tiles, eye: [0, 0, 0], vpH: 0, residentTiles: 0, inFlightCount: 0,
      hasTile: () => false, isInFlight: () => false,
    }), []);

    // pickTargetTileForEntity returns exact/nearest hint tile and rejects invalid uint32 IDs.
    assert.equal(pickTargetTileForEntity(tiles, 500)?.tileId, 2);
    assert.equal(pickTargetTileForEntity(tiles, 120)?.tileId, 1);
    assert.equal(pickTargetTileForEntity(tiles, -1), null);
    assert.equal(pickTargetTileForEntity(tiles, Number.NaN), null);
    assert.equal(pickTargetTileForEntity([], 100), null);
  });
});
