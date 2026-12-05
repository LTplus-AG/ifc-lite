/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { GLOBAL_INSTANCING_MIN_BYTES } from '@ifc-lite/geometry';
import { adoptCompactMeshes, COMPACT_CELL_METRES, type CompactPayload } from '@ifc-lite/geometry/compact';
import { enableCompactGeometry } from './compactGeometryConfig.js';
import { compactCellSizeForLoad, compactCellSizeOnce, compactGeometryExpected, findServableCacheEntry, type CompactLoadOptions } from './compactGeometryLoad.js';
import { compactRecordsSeen } from './loadTelemetry.js';
import { buildGeometryCacheKey } from '../hooks/geometryCacheKey.js';
import type { MeshData } from '@ifc-lite/geometry';
import { PERF_FLAGS } from '../lib/perf/flags.js';

/** A source past the small-file tier: compact records apply to it. */
const LARGE = GLOBAL_INSTANCING_MIN_BYTES;
/** A load in a browser with the geometry worker pool (node has no `Worker`, so the default there is none). */
const POOL: CompactLoadOptions = { workerPool: true };

/** Whether the record decoder has been fetched: without it a batch that carries payloads is refused. */
function decoderLoaded(): boolean {
  try {
    adoptCompactMeshes([], [{} as CompactPayload]);
    return true;
  } catch {
    return false;
  }
}

describe('the cache key discriminator', () => {
  it('expects compact records for a primary load past the small-file tier with a worker pool, no flag', () => {
    assert.equal(compactGeometryExpected('primary', LARGE, POOL), true);
    assert.equal(compactGeometryExpected('primary', LARGE - 1, POOL), false, 'small-file tier');
    assert.equal(compactGeometryExpected('federated', LARGE, POOL), false, 'federated loads stay f32');
    assert.equal(compactGeometryExpected('primary', LARGE, { workerPool: false }), false, 'no worker pool: the load meshes f32 on the main thread');
    assert.equal(compactGeometryExpected('primary', LARGE), false, 'node has no Worker, so no pool by default');
  });
});

describe('the cell size for a load', () => {
  // Order matters: the decoder is a module-level chunk, so the cases that must fetch nothing run first.
  it('is undefined, and nothing is fetched, for a small-file-tier source or a federated load', async () => {
    // The owner's rollout rule (#11907): compact records only for sources at or past the tier the global instance plan
    // and out-of-core use (10 MiB of the bytes the pool meshes); a smaller one stays on exact f32 meshes.
    assert.equal(await compactCellSizeForLoad('primary', GLOBAL_INSTANCING_MIN_BYTES - 1, POOL), undefined, 'one byte below the tier');
    assert.equal(await compactCellSizeForLoad('primary', 0, POOL), undefined);
    assert.equal(await compactCellSizeForLoad('federated', LARGE, POOL), undefined, 'a federated add at the tier');
    assert.equal(await compactCellSizeForLoad('federated', 50 * GLOBAL_INSTANCING_MIN_BYTES, POOL), undefined, 'a federated add at any size');
    assert.equal(await compactCellSizeForLoad('primary', LARGE, { workerPool: false }), undefined, 'a load past the tier with no worker pool');
    assert.equal(await compactCellSizeForLoad('primary', LARGE), undefined, 'the same in node, by default');
    assert.equal(decoderLoaded(), false, 'none of these calls fetched the decoder');
  });

  it('is the default cell for a primary load at or past the tier, with no flag set, once the decoder and the page code are loaded', async () => {
    assert.equal(await compactCellSizeForLoad('primary', LARGE, POOL), COMPACT_CELL_METRES, 'the tier itself');
    assert.equal(decoderLoaded(), true);
    assert.equal(await compactCellSizeForLoad('primary', 50 * GLOBAL_INSTANCING_MIN_BYTES, POOL), COMPACT_CELL_METRES);
    assert.equal(await enableCompactGeometry(), COMPACT_CELL_METRES);
    assert.equal(COMPACT_CELL_METRES, 32, 'the largest cell the encoder accepts');
  });

  it('falls back to f32 meshes when the compact code fails to fetch or stalls past the wait', async (t) => {
    const warn = t.mock.method(console, 'warn', () => {});
    assert.equal(await compactCellSizeForLoad('primary', LARGE, { ...POOL, loadCode: () => Promise.reject(new Error('chunk 404')) }), undefined, 'a failed fetch');
    assert.equal(warn.mock.callCount(), 1, 'the failure is logged, not swallowed');
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const stalled = compactCellSizeForLoad('primary', LARGE, { ...POOL, loadCode: () => new Promise<number>(() => {}) });
    t.mock.timers.tick(10_000);
    assert.equal(await stalled, undefined, 'a fetch still pending after 10 s');
  });

  it('is decided once per load: after a stalled wait, the parse a cache hit falls back to does not wait again', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let fetches = 0;
    const sizeForLoad = compactCellSizeOnce('primary', LARGE, { ...POOL, loadCode: () => { fetches++; return new Promise<number>(() => {}); } });
    const hit = sizeForLoad(); // the cache hit of a compact entry waits for the page code
    t.mock.timers.tick(10_000);
    assert.equal(await hit, undefined, 'the hit gives up after one wait and the load parses');
    // The parse asks again (engine init): with no timer ticked, only an outcome already decided can settle.
    const parse = await Promise.race([sizeForLoad().then((size) => ({ size })), new Promise<'waiting'>((resolve) => setImmediate(() => resolve('waiting')))]);
    assert.deepEqual(parse, { size: undefined }, 'no second 10 s wait');
    assert.equal(fetches, 1, 'one fetch per load');
  });

  it('is not a registered perf flag any more (no URL param, no PostHog ramp)', () => {
    assert.equal(PERF_FLAGS.some((flag) => (flag.id as string) === 'compactGeom'), false);
  });
});

it('a compact mesh is backed as the f32 mesh it decodes to (geometry-backing record)', async () => {
  const { loadCompactGeometry } = await import('@ifc-lite/geometry/compact');
  const { decodeMeshRecord, encodeMeshRecord, SourcePool, TextureBitmapTable } = await import('../lib/geometry-backing/mesh-record.js');
  await loadCompactGeometry();
  // One triangle on the 2^-10 lattice: (0,0,0), (1,0,0), (0,1,0), normals +z.
  const payload: CompactPayload = {
    records: new Uint8Array(3 * 12), indices: Uint16Array.from([0, 1, 2]), table: Uint32Array.from([0, 0, 3, 0, 3, 10, 3]),
    windows: new Float64Array(3), bounds: Float64Array.from([0, 0, 0, 1, 1, 0]), cells: new Int32Array(3),
  };
  const view = new DataView(payload.records.buffer);
  [[0, 0], [1024, 0], [0, 1024]].forEach(([x, y], corner) => {
    view.setUint16(corner * 12, x, true);
    view.setUint16(corner * 12 + 2, y, true);
    view.setUint16(corner * 12 + 6, (128 << 8) | 128, true);
  });
  const mesh = { expressId: 7, color: [1, 1, 1, 1], positions: new Float32Array(0), normals: new Float32Array(0), indices: new Uint32Array(0), compact: { batch: 0, row: 0 } } as unknown as Parameters<typeof encodeMeshRecord>[0];
  adoptCompactMeshes([mesh], [payload]);
  assert.ok(mesh.compact);
  const encoded = encodeMeshRecord(mesh, new SourcePool(), new TextureBitmapTable());
  const restored = decodeMeshRecord(structuredClone(encoded.record), { source: () => { throw new Error('no pooled source'); }, bitmap: () => undefined });
  assert.equal(restored.compact, undefined, 'the record is an ordinary mesh');
  assert.deepEqual([...restored.positions], [0, 0, 0, 1, 0, 0, 0, 1, 0]);
  assert.deepEqual([...restored.indices], [0, 1, 2]);
});

describe('the cache entry a load may serve', () => {
  const keyFor = (compact: boolean) => (compact ? 'k-cg' : 'k');
  /** A cache holding `entries`, recording each key read. */
  function cache(entries: Record<string, string>) {
    const reads: string[] = [];
    return { reads, read: async (key: string) => { reads.push(key); return entries[key] ?? null; } };
  }
  /** The load's compact outcome, counting how often it is asked. */
  function outcome(size: number | undefined) {
    const asked = { count: 0 };
    return { asked, compactSize: async () => { asked.count++; return size; } };
  }

  it('serves the compact entry of a load that asks for compact records, without waiting on the compact code', async () => {
    const c = cache({ 'k-cg': 'compact rows', k: 'f32 meshes' }), o = outcome(COMPACT_CELL_METRES);
    assert.deepEqual(await findServableCacheEntry(true, keyFor, c.read, o.compactSize), { entry: 'compact rows', key: 'k-cg', compact: true });
    assert.deepEqual(c.reads, ['k-cg']);
    assert.equal(o.asked.count, 0, 'the hit path decides about the page code itself');
  });

  it('serves the f32 entry a failed compact load filed when the compact code is unavailable again', async () => {
    const c = cache({ k: 'f32 meshes' }), o = outcome(undefined);
    assert.deepEqual(await findServableCacheEntry(true, keyFor, c.read, o.compactSize), { entry: 'f32 meshes', key: 'k', compact: false });
    assert.deepEqual(c.reads, ['k-cg', 'k']);
  });

  it('parses compact instead of serving that f32 entry when the compact code is available', async () => {
    const c = cache({ k: 'f32 meshes' }), o = outcome(COMPACT_CELL_METRES);
    assert.equal((await findServableCacheEntry(true, keyFor, c.read, o.compactSize)).entry, null);
  });

  it('misses without waiting on the compact code when neither entry exists (a cold load)', async () => {
    const c = cache({}), o = outcome(undefined);
    assert.equal((await findServableCacheEntry(true, keyFor, c.read, o.compactSize)).entry, null);
    assert.equal(o.asked.count, 0, 'the code is fetched beside the engine, not before it');
  });

  it('reads only the f32 key for an f32 load (small-file tier, federated)', async () => {
    const c = cache({ 'k-cg': 'compact rows', k: 'f32 meshes' }), o = outcome(COMPACT_CELL_METRES);
    assert.deepEqual(await findServableCacheEntry(false, keyFor, c.read, o.compactSize), { entry: 'f32 meshes', key: 'k', compact: false });
    assert.deepEqual(c.reads, ['k']);
    assert.equal(o.asked.count, 0);
  });
});

/**
 * The loader's cache and telemetry wiring for one load past the tier (`useIfcLoader`): the lookup reads the entry
 * `findServableCacheEntry` picks for its expected records, the engine takes the load's one compact outcome, and the
 * write key and `compact_records` both follow the records the run returned (`compactRecordsSeen`).
 */
async function cacheAndTelemetry(options: CompactLoadOptions, returned: (size: number | undefined) => MeshData[], stored: Record<string, string>, advance?: () => Promise<void>) {
  const keyFor = (compact: boolean) => buildGeometryCacheKey(LARGE, 'abc', false, undefined, false, undefined, compact);
  const reads: string[] = [];
  const read = async (key: string) => { reads.push(key); return stored[key] ?? null; };
  const sizeForLoad = compactCellSizeOnce('primary', LARGE, options);
  const pending = findServableCacheEntry(compactGeometryExpected('primary', LARGE, options), keyFor, read, sizeForLoad);
  await advance?.();
  const lookup = await pending;
  const engine = sizeForLoad(); // engine init: the load's one outcome. Nothing advances the clock again, so a second wait would hang.
  const records = compactRecordsSeen();
  records.add(returned(await engine));
  return { reads, served: lookup.entry, writeKey: keyFor(records.produced()), compactRecords: records.produced(), f32Key: keyFor(false), compactKey: keyFor(true) };
}

describe('each f32 fallback keys its cache entry and reports its telemetry as f32', () => {
  const f32 = () => [{ positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) } as unknown as MeshData];
  const shells = (size: number | undefined) => (size === undefined ? f32() : [{ ...f32()[0], compact: { row: 0 } } as unknown as MeshData]);

  it('no worker pool: looks up and writes the f32 key, reports false, and never fetches the compact code', async () => {
    let fetched = 0;
    const r = await cacheAndTelemetry({ workerPool: false, loadCode: async () => { fetched++; return COMPACT_CELL_METRES; } }, f32, {});
    assert.deepEqual(r.reads, [r.f32Key]);
    assert.equal(r.writeKey, r.f32Key);
    assert.equal(r.compactRecords, false);
    assert.equal(fetched, 0);
  });

  it('compact code fails to fetch: serves the f32 entry an earlier fallback wrote, writes the f32 key, reports false', async (t) => {
    t.mock.method(console, 'warn', () => {});
    const r = await cacheAndTelemetry({ ...POOL, loadCode: () => Promise.reject(new Error('chunk 404')) }, shells, { [buildGeometryCacheKey(LARGE, 'abc', false, undefined, false, undefined, false)]: 'f32 meshes' });
    assert.deepEqual(r.reads, [r.compactKey, r.f32Key]);
    assert.equal(r.served, 'f32 meshes');
    assert.equal(r.writeKey, r.f32Key);
    assert.equal(r.compactRecords, false);
  });

  it('compact code stalls: one 10 s wait, then the f32 key and false', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const r = await cacheAndTelemetry({ ...POOL, loadCode: () => new Promise<number>(() => {}) }, shells, { [buildGeometryCacheKey(LARGE, 'abc', false, undefined, false, undefined, false)]: 'f32 meshes' }, async () => { await new Promise<void>((resolve) => setImmediate(resolve)); t.mock.timers.tick(10_000); });
    assert.equal(r.served, 'f32 meshes');
    assert.equal(r.writeKey, r.f32Key);
    assert.equal(r.compactRecords, false);
  });

  it('a pool and the compact code: the compact key and true (the control)', async () => {
    const r = await cacheAndTelemetry({ ...POOL, loadCode: async () => COMPACT_CELL_METRES }, shells, {});
    assert.deepEqual(r.reads, [r.compactKey, r.f32Key]);
    assert.equal(r.writeKey, r.compactKey);
    assert.equal(r.compactRecords, true);
  });
});
