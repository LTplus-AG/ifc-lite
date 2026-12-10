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
  it('SpatialTileBinner bins Z-up products into Y-up spatial tiles, isolates unresolved parents, and suppresses overflow HLOD', () => {
    const binner = new SpatialTileBinner(3 * 1024 ** 3);
    assert.deepEqual(binner.getBoundsMinYup(), [-50, -50, -50]);
    assert.deepEqual(binner.getBoundsMaxYup(), [50, 50, 50]);

    const res = binner.assignBatch({
      prodIds: Uint32Array.from([101, 102, 103, 104]),
      prodRgba8: Uint32Array.from([0xff112233, 0xff112233, 0xff445566, 0xff778899]),
      // IFC Z-up (x, y, z) -> Y-up (x, z, -y)
      prodWorldXyz: Float32Array.from([
        1000, 2000, 3000,
        1500, 2500, 3500,
        50000, 0, 0,
        0, 0, 0,
      ]),
      prodUnresolvedParent: Uint32Array.from([0, 0, 0, 999]),
      lengthScale: 0.001,
      effRtcX: 0,
      effRtcY: 0,
      effRtcZ: 0,
    });
    assert.equal(binner.totalProducts, 4);
    assert.equal(res.tileKeys[0], res.tileKeys[1], 'nearby resolved products share one spatial tile');
    assert.notEqual(res.tileKeys[0], res.tileKeys[2], 'distant resolved product starts a separate tile');
    assert.notEqual(res.tileKeys[0], res.tileKeys[3], 'unresolved parent uses u:<parent> cell bucket');
    assert.equal(binner.tiles.length, 3);
    // Product 101 at Z-up (1, 2, 3) -> Y-up (1, 3, -2), expanded by +-1.5m.
    assert.ok(binner.getBoundsMinYup()[2]! <= -3.5);
    assert.ok(binner.getBoundsMaxYup()[0]! >= 51.5);

    // Overflowing a single voxel past maxProductsPerTile (1,024) spawns a zero-volume sibling tile.
    const count = 1030;
    const ids = new Uint32Array(count);
    const colors = new Uint32Array(count).fill(0xffffffff);
    const xyz = new Float32Array(count * 3);
    const unres = new Uint32Array(count);
    for (let i = 0; i < count; i++) {
      ids[i] = 1000 + i;
      xyz[i * 3] = 100;
    }
    const overflow = new SpatialTileBinner(1024);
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
    assert.equal(overflow.tiles[0]!.productCount, 1024);
    assert.equal(overflow.tiles[1]!.productCount, 6);
    assert.ok(overflow.tiles[0]!.max[0] > overflow.tiles[0]!.min[0], 'primary tile carries non-degenerate HLOD box');
    assert.deepEqual(overflow.tiles[1]!.min, overflow.tiles[1]!.max, 'overflow sibling suppresses redundant HLOD box');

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

    // Mutated interior stripe must fail with hash_mismatch at stripe 1.
    const mutated = makeStripe(2);
    mutated[0] ^= 0xff;
    const mismatch = await verifyFileStripeHashes(makeVirtualBlob({ idx: 1, bytes: mutated }), hashes);
    assert.equal(mismatch.ok, false);
    assert.equal(mismatch.reason, 'hash_mismatch');
    if (!mismatch.ok && mismatch.reason === 'hash_mismatch') {
      assert.equal(mismatch.stripeIndex, 1);
    }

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

    // Cancellation halts verification cleanly.
    const cancelled = await verifyFileStripeHashes(makeVirtualBlob(), hashes, () => true);
    assert.deepEqual(cancelled, { ok: false, reason: 'cancelled' });
  });

  it('unbounded-mesher-pack coalesces pages safely, avoids oversized-page loops, rebases product slots, and merges buckets', () => {
    const makePage = (vertexCount: number, indices: number[], prodSlot: number) => {
      const vertices = new Uint8Array(vertexCount * 20);
      const dv = new DataView(vertices.buffer);
      for (let i = 0; i < vertexCount; i++) dv.setUint32(i * 20 + 16, prodSlot, true);
      return { vertexCount, vertices, indices: Uint16Array.from(indices) };
    };

    const p1 = makePage(3, [0, 1, 2], 0);
    const p2 = makePage(3, [0, 1, 2], 1);
    const merged = packFlatPages([p1, p2]);
    assert.equal(merged.length, 1);
    assert.equal(merged[0]!.vertexCount, 6);
    assert.deepEqual(Array.from(merged[0]!.indices), [0, 1, 2, 3, 4, 5]);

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
    const tiles: UnboundedTileMeta[] = [
      { tileId: 1, min: [-5, -5, -55], max: [5, 5, -45], productCount: 10, rgba8: 0xffffffff, sampleProductId: 100 },
      { tileId: 2, min: [-5, -5, 45], max: [5, 5, 55], productCount: 10, rgba8: 0xffffffff, sampleProductId: 500 },
      { tileId: 3, min: [Number.NaN, 0, 0], max: [1, 1, 1], productCount: 1, rgba8: 0xffffffff, sampleProductId: 900 },
    ];
    // Looking toward -Z with a non-unit forward vector [0, 0, -10] prioritizes tile 1 over tile 2 behind camera.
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
    assert.deepEqual(picked.map((t) => t.tileId), [1, 2]);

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
