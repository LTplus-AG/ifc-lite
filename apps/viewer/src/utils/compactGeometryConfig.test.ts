/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { GLOBAL_INSTANCING_MIN_BYTES } from '@ifc-lite/geometry';
import { adoptCompactMeshes, COMPACT_CELL_METRES, type CompactPayload } from '@ifc-lite/geometry/compact';
import { enableCompactGeometry } from './compactGeometryConfig.js';
import { compactCellSizeForLoad, compactCellSizeOnce, compactGeometryExpected, findServableCacheEntry, servableCacheEntries, type CompactLoadOptions } from './compactGeometryLoad.js';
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

  it('is decided once per load: after a stalled wait in the lookup, the parse does not wait again', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let fetches = 0;
    const sizeForLoad = compactCellSizeOnce('primary', LARGE, { ...POOL, loadCode: () => { fetches++; return new Promise<number>(() => {}); } });
    const hit = sizeForLoad(); // the lookup asks for the page code before it serves a compact entry
    t.mock.timers.tick(10_000);
    assert.equal(await hit, undefined, 'the lookup gives up after one wait and the load parses');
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

describe('the cache entries a load can serve (servableCacheEntries)', () => {
  const facts = (compactLoad: boolean, codeAvailable: boolean, compactEntry: boolean, f32Entry: boolean) => ({ compactLoad, codeAvailable, compactEntry, f32Entry });
  it('lists compact first when it exists and its code is available, then f32 when it exists; nothing it lists is refused', () => {
    assert.deepEqual(servableCacheEntries(facts(true, true, true, true)), ['compact', 'f32']);
    assert.deepEqual(servableCacheEntries(facts(true, false, true, true)), ['f32'], 'compact code unavailable: the compact entry is not offered');
    assert.deepEqual(servableCacheEntries(facts(true, false, true, false)), [], 'and with no f32 entry the load parses');
    assert.deepEqual(servableCacheEntries(facts(false, true, true, true)), ['f32'], 'an f32 load (small tier, federated, no pool) never serves compact rows');
    assert.deepEqual(servableCacheEntries(facts(true, true, false, false)), []);
  });
});

/**
 * The loader's cache path for one load past the tier, over the whole matrix: compact code {available, failed, stalled}
 * × worker pool {yes, no} × entries already cached {none, -cg, f32, both, a corrupt -cg alone or beside f32} × what the
 * parse returns {compact records, encoder refused}. It runs as `useIfcLoader` does: the lookup (`findServableCacheEntry`,
 * with the load's one compact outcome); a served entry its decode rejects deleted and the lookup run again, once per key
 * (only a compact entry has one behind it); a hit served as is; a miss parsed with the engine taking that same outcome,
 * the write keyed and `compact_records` reported from the records returned (`compactRecordsSeen`); then a reopen in the
 * same environment.
 */
type Code = 'available' | 'failed' | 'stalled';
type Entries = 'none' | '-cg' | 'f32' | 'both' | 'corrupt -cg' | 'corrupt -cg + f32';
type Key = '-cg' | 'f32';
/**
 * [code, pool, entries, keys the lookup reads, entry served, write key if the parse makes compact records, write key if
 * the encoder refuses every mesh]; a hit writes nothing. The rules: a compact entry is served only with a pool and the
 * compact code; an f32 entry is served by any load; a miss writes the key of what its parse returned (`-cg` only with a
 * pool, the code and a compact row). The f32 key is read only when the compact entry is not served. A served entry
 * that fails to decode is deleted and the next servable entry is tried before a parse.
 */
const MATRIX: Array<[Code, boolean, Entries, Key[], Key | null, Key | null, Key | null]> = [
  ['available', true, 'none', ['-cg', 'f32'], null, '-cg', 'f32'],
  ['available', true, '-cg', ['-cg'], '-cg', null, null],
  ['available', true, 'f32', ['-cg', 'f32'], 'f32', null, null],
  ['available', true, 'both', ['-cg'], '-cg', null, null],
  ['failed', true, 'none', ['-cg', 'f32'], null, 'f32', 'f32'],
  ['failed', true, '-cg', ['-cg', 'f32'], null, 'f32', 'f32'],
  ['failed', true, 'f32', ['-cg', 'f32'], 'f32', null, null],
  ['failed', true, 'both', ['-cg', 'f32'], 'f32', null, null], // r4813075735: the kept -cg entry is skipped, the f32 one served
  ['stalled', true, 'none', ['-cg', 'f32'], null, 'f32', 'f32'],
  ['stalled', true, '-cg', ['-cg', 'f32'], null, 'f32', 'f32'],
  ['stalled', true, 'f32', ['-cg', 'f32'], 'f32', null, null],
  ['stalled', true, 'both', ['-cg', 'f32'], 'f32', null, null],
  // r4813414875: a served -cg entry its decode rejects is deleted, and the lookup runs again for the next servable entry.
  ['available', true, 'corrupt -cg', ['-cg', 'f32'], null, '-cg', 'f32'], // the retry skips the rejected key
  ['available', true, 'corrupt -cg + f32', ['-cg', 'f32'], 'f32', null, null],
  ...(['failed', 'stalled'] as const).flatMap((code): Array<[Code, boolean, Entries, Key[], Key | null, Key | null, Key | null]> => [
    [code, true, 'corrupt -cg', ['-cg', 'f32'], null, 'f32', 'f32'], // without the code the corrupt entry is never served, so never decoded
    [code, true, 'corrupt -cg + f32', ['-cg', 'f32'], 'f32', null, null],
  ]),
  ...(['available', 'failed', 'stalled'] as const).flatMap((code): Array<[Code, boolean, Entries, Key[], Key | null, Key | null, Key | null]> => [
    [code, false, 'none', ['f32'], null, 'f32', 'f32'], // no pool: f32 throughout, the compact code never fetched
    [code, false, '-cg', ['f32'], null, 'f32', 'f32'],
    [code, false, 'f32', ['f32'], 'f32', null, null],
    [code, false, 'both', ['f32'], 'f32', null, null],
    [code, false, 'corrupt -cg', ['f32'], null, 'f32', 'f32'],
    [code, false, 'corrupt -cg + f32', ['f32'], 'f32', null, null],
  ]),
];

describe('a lookup after a rejected entry (findServableCacheEntry, `rejected`)', () => {
  const keyFor = (compact: boolean) => (compact ? 'k-cg' : 'k');
  it('counts the rejected entry as absent even if its delete failed, so the next servable entry is served', async () => {
    const stored: Record<string, string> = { 'k-cg': 'corrupt compact rows, still stored', k: 'f32 meshes' };
    const reads: string[] = [];
    const read = async (key: string) => { reads.push(key); return stored[key] ?? null; };
    const lookup = await findServableCacheEntry(true, keyFor, read, async () => COMPACT_CELL_METRES, 'k-cg');
    assert.deepEqual(lookup, { entry: 'f32 meshes', key: 'k' }, 'the f32 entry, not the rejected compact one again');
    assert.deepEqual(reads, ['k'], 'the rejected entry is not read');
  });
});

describe('the cache key matrix: lookup order, served entry, write key and compact_records', () => {
  const keyFor = (compact: boolean) => buildGeometryCacheKey(LARGE, 'abc', false, undefined, false, undefined, compact);
  const name = (key: string): Key => (key === keyFor(true) ? '-cg' : 'f32');
  const f32Mesh = () => ({ positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) } as unknown as MeshData);
  const PAYLOAD: Record<Key, string> = { '-cg': 'compact rows', f32: 'f32 meshes' };
  const CORRUPT = 'corrupt compact rows';
  const LOAD_CODE: Record<Code, () => Promise<number>> = {
    available: async () => COMPACT_CELL_METRES,
    failed: () => Promise.reject(new Error('chunk 404')),
    stalled: () => new Promise<number>(() => {}),
  };

  for (const [code, pool, entries, reads, served, writeIfCompact, writeIfRefused] of MATRIX) {
    for (const outcome of ['compact records', 'encoder refused'] as const) {
      const write = outcome === 'compact records' ? writeIfCompact : writeIfRefused;
      it(`code ${code}, ${pool ? 'pool' : 'no pool'}, cached ${entries}, ${outcome}: reads ${reads.join(' then ')}, serves ${served ?? 'nothing'}, writes ${write ?? 'nothing'}`, async (t) => {
        t.mock.method(console, 'warn', () => {});
        t.mock.timers.enable({ apis: ['setTimeout'] });
        const stored = new Map<string, string>();
        if (entries === '-cg' || entries === 'both') stored.set(keyFor(true), PAYLOAD['-cg']);
        if (entries.startsWith('corrupt')) stored.set(keyFor(true), CORRUPT);
        if (entries === 'f32' || entries === 'both' || entries === 'corrupt -cg + f32') stored.set(keyFor(false), PAYLOAD.f32);
        const keysRead: string[] = [];
        const read = async (key: string) => { keysRead.push(key); return stored.get(key) ?? null; };

        /** One load as the loader runs it; `waits` counts the 10 s compact-code waits it sat through. */
        async function load() {
          let fetches = 0, waits = 0;
          const options: CompactLoadOptions = { workerPool: pool, loadCode: () => { fetches++; return LOAD_CODE[code](); } };
          /** Await `p`, letting the compact-code wait elapse (one 10 s tick) whenever only a timer can settle it. */
          const settle = async <T,>(p: Promise<T>): Promise<T> => {
            let done = false;
            void p.then(() => { done = true; }, () => { done = true; });
            for (;;) {
              await new Promise((resolve) => setImmediate(resolve));
              if (done) return p;
              t.mock.timers.tick(10_000);
              waits++;
            }
          };
          const compactLoad = compactGeometryExpected('primary', LARGE, options);
          const sizeForLoad = compactCellSizeOnce('primary', LARGE, options);
          keysRead.length = 0;
          let hit: { entry: string | null; key: string } = { entry: null, key: '' };
          for (let rejected = ''; ;) { // the loader's lookup loop
            const lookup = await settle(findServableCacheEntry(compactLoad, keyFor, read, sizeForLoad, rejected));
            if (lookup.entry !== null) {
              if (lookup.entry !== CORRUPT) { hit = lookup; break; }
              stored.delete(lookup.key); // `loadFromCache` deletes an entry its decode rejects
            }
            if (lookup.entry === null || name(lookup.key) !== '-cg') break;
            rejected = lookup.key;
          }
          const lookup = hit;
          const lookupReads = keysRead.map(name);
          if (lookup.entry !== null) return { lookupReads, lookup, write: null, telemetry: { load_path: 'cache' }, fetches, waits };
          const size = await settle(sizeForLoad()); // engine init
          const records = compactRecordsSeen();
          records.add([size !== undefined && outcome === 'compact records' ? { ...f32Mesh(), compact: { row: 0 } } as unknown as MeshData : f32Mesh()]);
          const writeKey = keyFor(records.produced());
          stored.set(writeKey, 'the parse\'s entry');
          return { lookupReads, lookup, write: name(writeKey), telemetry: { load_path: 'wasm', compact_records: records.produced() }, fetches, waits };
        }

        const first = await load();
        assert.deepEqual(first.lookupReads, reads, 'lookup order');
        assert.equal(first.lookup.entry === null ? null : name(first.lookup.key), served, 'served entry');
        assert.equal(first.lookup.entry, served === null ? null : PAYLOAD[served], 'served payload, not only its key');
        assert.equal(first.write, write, 'write key');
        assert.deepEqual(first.telemetry, write === null ? { load_path: 'cache' } : { load_path: 'wasm', compact_records: write === '-cg' }, 'telemetry follows the records returned');
        // The compact code is fetched only by a pool load that needs it (a compact entry to try, or a parse), and waited on at most once.
        const needsCode = pool && (entries.includes('-cg') || entries === 'both' || served === null);
        assert.equal(first.fetches, needsCode ? 1 : 0, 'compact code fetches');
        assert.equal(first.waits, needsCode && code === 'stalled' ? 1 : 0, 'one 10 s wait at most');
        const reopen = await load();
        // The reopen in the same environment is warm: the entry the first open served, or the one its parse wrote.
        assert.equal(name(reopen.lookup.key), served ?? write);
        assert.equal(reopen.lookup.entry, served === null ? 'the parse\'s entry' : PAYLOAD[served]);
        assert.equal(reopen.write, null);
      });
    }
  }
});
