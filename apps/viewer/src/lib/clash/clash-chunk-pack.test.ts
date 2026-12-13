/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { COMPACT_RECORD_BYTES, type CompactRef } from '@ifc-lite/geometry/compact';
import type { CompactDecodeArena } from '@ifc-lite/geometry/compact-shell';
import { NonFiniteToleranceError, type Clash } from '@ifc-lite/clash';
import { ChunkBufferPool, MAX_POOLED_BUFFER_BYTES, packChunkBuffers, partitionPageIntoChunks, type ChunkSpec } from './clash-chunk-pack';
import { CompactStepExclusions } from './clash-compact-exclusions';
import type { ClashCatalog } from './clash-catalog-geom';
import { appendChunkFindings, catalogPairKeysUnique, reducePageFindings, resolveCatalogRuleGroups, resolveRuleCap, sliceBroadPageForCap, type RawFinding } from './clash-page-reduce';
import { ClashWorkerPool, pickClashWorkerCount, POOL_BUDGET_BYTES, schedulePageChunks } from './clash-worker-pool';

const flatPart = (expressId: number, positions: Float32Array, indices: Uint32Array, placedOrigin: readonly [number, number, number]) =>
  [{ mesh: { expressId, positions, normals: new Float32Array(9), indices, color: [1, 1, 1, 1] as [number, number, number, number] }, placedOrigin }];

describe('ChunkBufferPool — worker-to-main ArrayBuffer ping-pong', () => {
  it('reuses the smallest fitting pooled ArrayBuffer and caps pool entries', () => {
    const pool = new ChunkBufferPool(2), zeroPool = new ChunkBufferPool(0);
    zeroPool.release(new ArrayBuffer(1024)); assert.equal(zeroPool.size, 0);
    const small = pool.acquire(1024), large = pool.acquire(512 * 1024);
    pool.release(large); pool.release(large); pool.release(small);
    assert.equal(pool.size, 2); assert.equal(pool.acquire(512), small); assert.equal(pool.acquire(300 * 1024), large);
    assert.equal(pool.size, 0); pool.release(new ArrayBuffer(MAX_POOLED_BUFFER_BYTES + 4)); assert.equal(pool.size, 0);
    const a = new ArrayBuffer(1024), b = new ArrayBuffer(4096), c = new ArrayBuffer(8192);
    pool.release(a); pool.release(b); pool.release(c);
    assert.equal(pool.size, 2); assert.equal(pool.acquire(4096), b); assert.equal(pool.acquire(4096), c);
    pool.release(b); pool.clear(); assert.equal(pool.size, 0);
  });

  it('reuses ping-ponged ArrayBuffers across consecutive packChunkBuffers calls', async () => {
    const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), idx = new Uint32Array([0, 1, 2]);
    const catalog: ClashCatalog = {
      count: 2, modelIds: ['m0'], modelNames: ['m0'], modelIdx: new Uint16Array([0, 0]),
      keys: ['k0', 'k1'], refs: new Int32Array([1, 2]), localRefs: new Int32Array([1, 2]),
      tags: ['IfcWall', 'IfcWall'], names: ['w0', 'w1'], objectIds: new Uint32Array([0, 1]),
      aabbs: new Float64Array(12), aabbIsExact: new Uint8Array([1, 1]), approxTris: new Uint32Array([1, 1]),
      kind: new Uint8Array([0, 0]),
      flatParts: [flatPart(1, pos, idx, [0, 0, 0]), flatPart(2, pos, idx, [1, 0, 0])],
      instSlotOfElem: new Int32Array([-1, -1]), instProtoIds: new Uint32Array(0), instMat3: new Float32Array(0),
      instOrigins: new Float64Array(0), prototypes: [], exclusions: new CompactStepExclusions(),
      federationIdentity: new Map(), ambiguousModelKeys: new Set(),
    };
    const chunk: ChunkSpec = { pairsA: [0], pairsB: [1], origIdxs: [0], estimatedBytes: 1024, oversized: false };
    const arena: CompactDecodeArena = { positions: new Float32Array(0), posLen: 0, indices: new Uint32Array(0), idxLen: 0 };
    const pools = { pos: new ChunkBufferPool(4), idx: new ChunkBufferPool(4) };
    const first = await packChunkBuffers(catalog, chunk, arena, undefined, pools);
    const firstPosBuf = first.flatPositions.buffer, firstIdxBuf = first.flatIndices.buffer;
    pools.pos.release(firstPosBuf); pools.idx.release(firstIdxBuf);
    // Second call packs distinct geometry to prove reused buffers overwrite prior payload.
    const pos2 = new Float32Array([2, 3, 4, 5, 6, 7, 8, 9, 10]), idx2a = new Uint32Array([2, 1, 0]), idx2b = new Uint32Array([1, 2, 0]);
    const catalog2: ClashCatalog = { ...catalog, flatParts: [flatPart(1, pos2, idx2a, [0, 0, 0]), flatPart(2, pos2, idx2b, [10, 0, 0])] };
    const second = await packChunkBuffers(catalog2, chunk, arena, undefined, pools);
    assert.equal(second.flatPositions.buffer, firstPosBuf); assert.equal(second.flatIndices.buffer, firstIdxBuf);
    assert.deepEqual(Array.from(second.flatPositions), [2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 3, 4, 15, 6, 7, 18, 9, 10]);
    assert.deepEqual(Array.from(second.flatIndices), [2, 1, 0, 1, 2, 0]);
    const ac = new AbortController(); ac.abort();
    await assert.rejects(() => packChunkBuffers(catalog, chunk, arena, ac.signal, pools), { name: 'AbortError' });
  });

  it('enforces prototype residency budget, non-overlapping admission, oversized exclusivity, and fail-fast pack abort', async () => {
    const MiB = 1024 * 1024;
    assert.equal(pickClashWorkerCount(128 * MiB), 1);
    const protoPool = new ClashWorkerPool(2, 40 * MiB); // (2 + 1) * 40 = 120 MiB -> 80 MiB admission budget
    assert.equal(protoPool.admissionBudgetBytes, 80 * MiB); protoPool.reserve(50 * MiB); assert.equal(protoPool.canAdmit(40 * MiB), false);
    const pool = new ClashWorkerPool(3);
    const chunks = [
      { estimatedBytes: Math.floor(POOL_BUDGET_BYTES * 0.7), oversized: false }, { estimatedBytes: Math.floor(POOL_BUDGET_BYTES * 0.6), oversized: false },
      { estimatedBytes: 90 * MiB, oversized: true }, { estimatedBytes: 10 * MiB, oversized: false },
    ];
    const started = new Set<number>(), done: number[] = [], release: Array<() => void> = [];
    const tick = async () => { for (let k = 0; k < 8; k += 1) await Promise.resolve(); };
    const runP = schedulePageChunks(chunks, pool, true, async (i) => i, () => {}, (i, wIdx) => {
      started.add(i); if (chunks[i].oversized) assert.notEqual(wIdx, 0);
      return new Promise<void>((r) => { release[i] = () => { done.push(i); r(); }; });
    });
    await tick(); assert.equal(started.has(0), true); assert.equal(started.has(1), false); // 70% + 60% must not overlap
    release[0](); await tick(); assert.equal(started.has(1), true); assert.equal(started.has(2), false); // oversized waits for inFlight === 0
    release[1](); await tick(); assert.equal(started.has(2), true); assert.equal(started.has(3), false); // 10 MiB cannot overlap oversized 90 MiB
    release[2](); await tick(); assert.equal(started.has(3), true); release[3](); await runP; assert.deepEqual(done, [0, 1, 2, 3]);

    // Worker failure aborts suspended pack and rejects even when rejection value is `undefined`.
    let packAborted = false;
    const twoChunks = [{ estimatedBytes: 1024, oversized: false }, { estimatedBytes: 1024, oversized: false }];
    await assert.rejects(() => schedulePageChunks(
      twoChunks, new ClashWorkerPool(2), false,
      (i, sig) => i === 0 ? Promise.resolve(0) : new Promise<number>((_, rej) => {
        sig.addEventListener('abort', () => { packAborted = true; rej(new DOMException('aborted', 'AbortError')); }, { once: true });
      }),
      () => {}, async () => { throw new Error('worker boom'); },
    ), /worker boom/);
    assert.equal(packAborted, true);
    await assert.rejects(() => schedulePageChunks(twoChunks.slice(0, 1), new ClashWorkerPool(1), false, async () => 0, () => {}, () => Promise.reject(undefined)), /undefined/);
    await assert.rejects(() => schedulePageChunks(twoChunks.slice(0, 1), new ClashWorkerPool(1), false, () => Promise.reject(undefined), () => {}, async () => {}), /undefined/);
    // Aborting signal or disposing pool while the final `run` is pending rejects with AbortError even if `run` resolves afterward.
    const abortAc = new AbortController(); let resolveLateRun!: () => void;
    const lateAbortP = schedulePageChunks(twoChunks.slice(0, 1), new ClashWorkerPool(1), false, async () => 0, () => {}, () => new Promise<void>((r) => { resolveLateRun = r; }), abortAc.signal);
    await tick(); abortAc.abort(); resolveLateRun();
    await assert.rejects(() => lateAbortP, { name: 'AbortError' });
    const dispPool = new ClashWorkerPool(1); let resolveDispRun!: () => void;
    const dispAbortP = schedulePageChunks(twoChunks.slice(0, 1), dispPool, false, async () => 0, () => {}, () => new Promise<void>((r) => { resolveDispRun = r; }));
    await tick(); dispPool.dispose(); resolveDispRun();
    await assert.rejects(() => dispAbortP, { name: 'AbortError' });

    // >4B finite maxCandidatePairs passes u32::MAX to Rust and enforces the exact JS cap per page without premature 4.29B truncation.
    assert.deepEqual(resolveRuleCap(5_000_000_000), { ruleCap: 5_000_000_000, maxPairsU32: 0xffff_ffff });
    assert.deepEqual(resolveRuleCap(0xffff_fffe), { ruleCap: 0xffff_fffe, maxPairsU32: 0xffff_fffe });
    assert.deepEqual(resolveRuleCap(Number.NaN), { ruleCap: 0, maxPairsU32: 0 });
    const overCap = sliceBroadPageForCap(new Uint32Array([0, 1, 2, 3, 4, 5]), 3, 0, 4_999_999_999, 5_000_000_000);
    assert.deepEqual([Array.from(overCap.pairs), overCap.accepted, overCap.dropped], [[0, 1], 1, 2]);
    const pastCap = sliceBroadPageForCap(new Uint32Array([6, 7, 8, 9]), 2, 0, 5_000_000_000, 5_000_000_000);
    assert.deepEqual([Array.from(pastCap.pairs), pastCap.accepted, pastCap.dropped], [[], 0, 2]);

    // Non-finite clearance rejects even on an empty catalog; ambiguous GlobalIds get distinct clash IDs; same-id hits collapse to mostSevere.
    const emptyCat: ClashCatalog = {
      count: 0, modelIds: [], modelNames: [], modelIdx: new Uint16Array(0), keys: [], refs: new Int32Array(0),
      localRefs: new Int32Array(0), tags: [], names: [], objectIds: new Uint32Array(0), aabbs: new Float64Array(0),
      aabbIsExact: new Uint8Array(0), approxTris: new Uint32Array(0), kind: new Uint8Array(0), flatParts: [],
      instSlotOfElem: new Int32Array(0), instProtoIds: new Uint32Array(0), instMat3: new Float32Array(0),
      instOrigins: new Float64Array(0), prototypes: [], exclusions: new CompactStepExclusions(),
      federationIdentity: new Map(), ambiguousModelKeys: new Set(),
    };
    await assert.rejects(() => resolveCatalogRuleGroups(emptyCat, [{ id: 'r-clr', name: 'clr', a: 'IfcPipe', mode: 'clearance', clearance: Number.NaN }], undefined, 0.01), NonFiniteToleranceError);
    const dupCat: ClashCatalog = {
      ...emptyCat, count: 3, modelIds: ['m0'], modelNames: ['m0'], modelIdx: new Uint16Array([0, 0, 0]),
      keys: ['DUP', 'DUP', 'C'], refs: new Int32Array([1, 2, 3]), localRefs: new Int32Array([1, 2, 3]),
      tags: ['IfcWall', 'IfcWall', 'IfcBeam'], names: [undefined, undefined, undefined], objectIds: new Uint32Array([0, 1, 2]),
      aabbs: new Float64Array(18), aabbIsExact: new Uint8Array([1, 1, 1]), approxTris: new Uint32Array([1, 1, 1]),
      kind: new Uint8Array([0, 0, 0]), flatParts: [undefined, undefined, undefined], instSlotOfElem: new Int32Array([-1, -1, -1]),
      ambiguousModelKeys: new Set(['0\0DUP']),
    };
    const pt: [number, number, number] = [0, 0, 0], bounds = { min: pt, max: pt }, rule = { id: 'r1', name: 'r1', mode: 'hard' as const, a: 'IfcWall', b: 'IfcBeam' };
    assert.equal(await catalogPairKeysUnique(dupCat), true);
    const clashes: Clash[] = [], seen = new Map<string | number, number>();
    await reducePageFindings(dupCat, rule, [
      { origIdx: 0, a: 0, b: 2, status: 'touch', distance: 0, distanceKind: 'mesh', depthFloor: undefined, point: pt, bounds },
      { origIdx: 1, a: 1, b: 2, status: 'hard', distance: -0.2, distanceKind: 'mesh', depthFloor: 0.2, point: pt, bounds },
      { origIdx: 2, a: 0, b: 2, status: 'hard', distance: -0.5, distanceKind: 'mesh', depthFloor: 0.5, point: pt, bounds },
    ], [], seen, false, 0, clashes);
    assert.equal(clashes.length, 2);
    assert.notEqual(clashes[0].id, clashes[1].id);
    assert.deepEqual(clashes.map((c) => [c.a.ref, c.b.ref, c.status, c.distance]), [[1, 3, 'hard', -0.5], [2, 3, 'hard', -0.2]]);
    // Same-id sub-parts collapse to 1 most-severe clash (unique clash.id parity with orchestrator.ts).
    const sameCat: ClashCatalog = { ...dupCat, refs: new Int32Array([1, 1, 3]), ambiguousModelKeys: new Set() };
    assert.equal(await catalogPairKeysUnique(sameCat), false);
    const sameClashes: Clash[] = [];
    await reducePageFindings(sameCat, rule, [
      { origIdx: 0, a: 0, b: 2, status: 'touch', distance: 0, distanceKind: 'mesh', depthFloor: undefined, point: pt, bounds },
      { origIdx: 1, a: 1, b: 2, status: 'hard', distance: -0.4, distanceKind: 'mesh', depthFloor: 0.4, point: pt, bounds },
    ], [], new Map(), false, 0, sameClashes);
    assert.equal(sameClashes.length, 1); assert.equal(sameClashes[0].distance, -0.4);

    // Georeferenced >1 km rebase (flat, instanced, compact.origin), world point/bounds restoration, and long-A + 100 km-apart B chunk splitting.
    const geoPos = new Float32Array([0, 0, 0, 0.1, 0, 0, 0, 0.1, 0]), geoIdx = new Uint32Array([0, 1, 2]);
    const geoCat: ClashCatalog = {
      ...emptyCat, count: 5, modelIds: ['m0'], modelNames: ['m0'], modelIdx: new Uint16Array([0, 0, 0, 0, 0]),
      keys: ['g0', 'g1', 'longA', 'nearB', 'farB'], refs: new Int32Array([1, 2, 3, 4, 5]), localRefs: new Int32Array([1, 2, 3, 4, 5]),
      tags: ['IfcWall', 'IfcBeam', 'IfcWall', 'IfcBeam', 'IfcBeam'], names: [undefined, undefined, undefined, undefined, undefined],
      objectIds: new Uint32Array([0, 1, 2, 3, 4]), aabbIsExact: new Uint8Array([1, 1, 1, 1, 1]), approxTris: new Uint32Array([1, 1, 1, 1, 1]),
      aabbs: new Float64Array([1e7, 0, 0, 1e7 + 1, 1, 1, 1e7, 0, 0, 1e7 + 1, 1, 1, 0, 0, 0, 100_001, 1, 1, 0, 0, 0, 1, 1, 1, 100_000, 0, 0, 100_001, 1, 1]),
      kind: new Uint8Array([0, 1, 0, 0, 0]), instSlotOfElem: new Int32Array([-1, 0, -1, -1, -1]),
      flatParts: [flatPart(1, geoPos, geoIdx, [10_000_000, 0, 0]), undefined, flatPart(3, geoPos, geoIdx, [0, 0, 0]), flatPart(4, geoPos, geoIdx, [0, 0, 0]), flatPart(5, geoPos, geoIdx, [100_000, 0, 0])],
      instProtoIds: new Uint32Array([0]), instMat3: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]), instOrigins: new Float64Array([10_000_000.25, 0, 0]),
    };
    const part = await partitionPageIntoChunks(geoCat, new Uint32Array([2, 3, 2, 4]), false, geoCat.exclusions, false, 0);
    assert.equal(part.chunks.length, 2);
    const geoArena: CompactDecodeArena = { positions: new Float32Array(0), posLen: 0, indices: new Uint32Array(0), idxLen: 0 };
    const nearPacked = await packChunkBuffers(geoCat, part.chunks[0], geoArena);
    assert.deepEqual(nearPacked.chunkOrigin, [0, 0, 0]);
    const farPacked = await packChunkBuffers(geoCat, part.chunks[1], geoArena);
    assert.deepEqual(farPacked.chunkOrigin, [100_000.5, 0.5, 0.5]);
    const geoPacked = await packChunkBuffers(geoCat, { pairsA: [0], pairsB: [1], origIdxs: [0], estimatedBytes: 1024, oversized: false }, geoArena);
    assert.deepEqual(geoPacked.chunkOrigin, [10_000_000.5, 0.5, 0.5]);
    assert.ok(Math.abs((geoPacked.flatPositions[3] - geoPacked.flatPositions[0]) - 0.1) < 1e-6);
    assert.deepEqual(Array.from(geoPacked.instOrigins), [-0.25, -0.5, -0.5]);
    const rawGeo: RawFinding[] = [];
    assert.equal(appendChunkFindings(new Uint32Array([1, 0, 1, 0, 0]), new Float64Array([-0.05, 0.05, -0.25, -0.25, -0.25, -0.5, -0.5, -0.5, -0.25, -0.25, 0]), new Uint32Array([0, 1]), geoPacked.chunkOrigin, rawGeo), 1);
    const geoClashes: Clash[] = [];
    await reducePageFindings(geoCat, rule, rawGeo, [], new Map(), false, 0, geoClashes);
    assert.deepEqual(geoClashes[0].point, [10_000_000.25, 0.25, 0.25]);
    assert.deepEqual(geoClashes[0].bounds, { min: [10_000_000, 0, 0], max: [10_000_000.25, 0.25, 0.5] });

    // Compact mesh with placedOrigin [0, 0, 0] and compact.origin [10_000_000, 0, 0] rebases in f64 before f32 store.
    const cRecs = new Uint8Array(3 * COMPACT_RECORD_BYTES), dv = new DataView(cRecs.buffer);
    dv.setUint16(COMPACT_RECORD_BYTES, 100, true); dv.setUint16(COMPACT_RECORD_BYTES * 2 + 2, 100, true);
    const cRef: CompactRef = {
      row: 0, origin: [10_000_000, 0, 0],
      payload: { records: cRecs, indices: new Uint16Array([0, 1, 2]), table: new Uint32Array([0, 0, 3, 0, 3, 10, 3]), windows: new Float64Array([0, 0, 0]), bounds: new Float64Array([0, 0, 0, 100 / 1024, 100 / 1024, 0]), cells: new Int32Array([0, 0, 0]) },
    };
    const cCat: ClashCatalog = {
      ...emptyCat, count: 1, modelIds: ['m0'], modelNames: ['m0'], modelIdx: new Uint16Array([0]), keys: ['c0'], refs: new Int32Array([1]), localRefs: new Int32Array([1]),
      tags: ['IfcWall'], names: [undefined], objectIds: new Uint32Array([0]), aabbs: new Float64Array(6), aabbIsExact: new Uint8Array([0]), approxTris: new Uint32Array([1]), kind: new Uint8Array([0]), instSlotOfElem: new Int32Array([-1]),
      flatParts: [[{ mesh: { expressId: 1, positions: new Float32Array(0), normals: new Float32Array(0), indices: new Uint32Array(0), color: [1, 1, 1, 1], compact: cRef }, placedOrigin: [0, 0, 0] as const }]],
    };
    const cPacked = await packChunkBuffers(cCat, { pairsA: [0], pairsB: [0], origIdxs: [0], estimatedBytes: 1024, oversized: false }, geoArena);
    assert.deepEqual(cPacked.chunkOrigin, [-10_000_000, 0, 0]);
    assert.ok(Math.abs((cPacked.flatPositions[3] - cPacked.flatPositions[0]) - 100 / 1024) < 1e-6);
  });
});
