/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// fake-indexeddb installs a Node-compatible IDB implementation on
// `globalThis.indexedDB` (+ the IDB* constructors) via the `/auto` entry.
import 'fake-indexeddb/auto';

import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  setCached,
  getCached,
  clearCache,
  openDatabase,
  ensureRoomForEntry,
  evictToFree,
  availableQuotaBytes,
  PER_ENTRY_MAX_BYTES,
  putSceneSnapshot,
  clearSceneSnapshot,
  deleteCached,
} from './ifc-cache.js';
import { FolderOpfs } from '../test/folder-opfs.js';
import { storedModelLock } from './stored-model-lock.js';

const KB = 1024;
const MB = 1024 * 1024;

/** A buffer filled with a key-derived pattern so we can assert byte-identity. */
function patterned(bytes: number, seed: number): ArrayBuffer {
  const buf = new ArrayBuffer(bytes);
  const view = new Uint8Array(buf);
  for (let i = 0; i < bytes; i++) view[i] = (i * 31 + seed) & 0xff;
  return buf;
}

async function bytesEqual(a: Blob | ArrayBuffer, b: ArrayBuffer): Promise<boolean> {
  // Cache entries are stored as Blobs since the v13 cold tier; unwrap first.
  const bufA = a instanceof Blob ? await a.arrayBuffer() : a;
  if (bufA.byteLength !== b.byteLength) return false;
  const va = new Uint8Array(bufA);
  const vb = new Uint8Array(b);
  for (let i = 0; i < va.length; i++) if (va[i] !== vb[i]) return false;
  return true;
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

// --- navigator.storage.estimate stubbing (Safari-robustness paths) -----------
const savedNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

/** Install a `navigator.storage.estimate` that reports the given quota/usage. */
function stubEstimate(quota: number | undefined, usage: number | undefined): void {
  Object.defineProperty(globalThis, 'navigator', {
    value: { storage: { estimate: async () => ({ quota, usage }) } },
    configurable: true,
    writable: true,
  });
}

/** Simulate Safari / older browsers where the Storage estimate API is absent. */
function stubEstimateUnavailable(): void {
  Object.defineProperty(globalThis, 'navigator', {
    value: {}, // no `.storage`
    configurable: true,
    writable: true,
  });
}

function restoreNavigator(): void {
  if (savedNavigator) Object.defineProperty(globalThis, 'navigator', savedNavigator);
  else delete (globalThis as Record<string, unknown>).navigator;
}

describe('ifc-cache quota + robustness (blocker #2)', () => {
  beforeEach(async () => {
    await clearCache();
    stubEstimateUnavailable();
  });
  afterEach(() => {
    restoreNavigator();
  });

  it('round-trips the mesh-only validation metadata (lastModified + fullSourceHash)', async () => {
    // These fields are the source-decoupled tier's real validation guard, so a
    // hit can reject a changed source instead of forming a chimera.
    await setCached('meta', patterned(8 * KB, 8), 'meta.ifc', 8 * KB, undefined, {
      lastModified: 1_720_000_000_123,
      fullSourceHash: 'deadbeef'.repeat(8),
    });
    const got = await getCached('meta');
    assert.ok(got);
    assert.equal(got!.lastModified, 1_720_000_000_123);
    assert.equal(got!.fullSourceHash, 'deadbeef'.repeat(8));
    assert.equal(got!.sourceBuffer, undefined, 'mesh-only entries persist no source');
  });

  it('round-trips the source content key so a hit does not re-hash the source', async () => {
    await setCached('key', patterned(8 * KB, 9), 'key.ifc', 8 * KB, undefined, { sourceContentKey: '2000-1a2b3c4d' });
    assert.equal((await getCached('key'))!.sourceContentKey, '2000-1a2b3c4d');
  });

  it('round-trips a large single record (buffer + source) byte-identical', async () => {
    // Proves a single large IndexedDB record writes AND reads back intact, so
    // the mesh-only geometry blob does not need chunking: the per-entry ceiling
    // (PER_ENTRY_MAX_BYTES) + graceful-skip cover the only failure (Safari
    // rejecting an oversized blob), and everything under it round-trips.
    const buffer = patterned(24 * MB, 1);
    const source = patterned(16 * MB, 2);
    await setCached('big', buffer, 'big.ifc', source.byteLength, source);

    const got = await getCached('big');
    assert.ok(got, 'large record must be retrievable');
    assert.ok(await bytesEqual(got!.buffer, buffer), 'cache buffer round-trips byte-identical');
    assert.ok(got!.sourceBuffer && await bytesEqual(got!.sourceBuffer, source), 'source round-trips byte-identical');
  });

  it('estimate-unavailable → falls back to the per-entry ceiling and still writes', async () => {
    // availableQuotaBytes returns Infinity when the Storage API is absent, so
    // ensureRoomForEntry relies on the ceiling alone rather than refusing writes.
    assert.equal(await availableQuotaBytes(), Infinity);
    await setCached('u', patterned(64 * KB, 3), 'u.ifc', 64 * KB);
    const got = await getCached('u');
    assert.ok(got, 'write proceeds when the estimate API is unavailable');
  });

  it('estimate available → availableQuotaBytes reports quota minus usage', async () => {
    stubEstimate(500 * MB, 200 * MB);
    assert.equal(await availableQuotaBytes(), 300 * MB);
    stubEstimate(undefined, undefined); // malformed estimate → treat as unavailable
    assert.equal(await availableQuotaBytes(), Infinity);
  });

  it('refuses an oversized record (per-entry ceiling) without allocating it', async () => {
    const db = await openDatabase();
    // Pass a byte COUNT above the ceiling — no giant allocation needed.
    assert.equal(await ensureRoomForEntry(db, PER_ENTRY_MAX_BYTES + 1, 'x'), false);
    assert.equal(await ensureRoomForEntry(db, 10 * MB, 'x'), true);
  });

  it('quota exhausted (cannot free enough) → graceful skip; existing entries survive; no throw', async () => {
    // Seed a keeper while quota looks fine.
    await setCached('keep', patterned(32 * KB, 4), 'keep.ifc', 32 * KB);

    // Now the origin quota is nearly full and eviction cannot free the 128MB
    // headroom (there is nothing large to evict), so the write must be skipped.
    stubEstimate(1 * MB, 1 * MB - 4 * KB); // ~4KB free
    await assert.doesNotReject(
      setCached('new', patterned(2 * MB, 5), 'new.ifc', 2 * MB),
      'a quota failure must never throw (a cache write can never break the load)',
    );

    assert.equal(await getCached('new'), null, 'the over-quota entry was not written');
    const keep = await getCached('keep');
    assert.ok(keep && await bytesEqual(keep.buffer, patterned(32 * KB, 4)), 'the surviving entry is intact');
  });

  it('non-fatal when the put itself fails (transaction error/abort)', async () => {
    // Simulate a Safari "blob too large" rejection at put time (the estimate said
    // there was room). setCached must resolve, not reject or hang.
    const proto = (globalThis as unknown as { IDBObjectStore: { prototype: { put: unknown } } }).IDBObjectStore.prototype;
    const originalPut = proto.put;
    proto.put = function put(): never {
      throw new DOMException('simulated quota', 'QuotaExceededError');
    };
    try {
      await assert.doesNotReject(
        setCached('boom', patterned(16 * KB, 6), 'boom.ifc', 16 * KB),
        'a put failure must be caught and non-fatal',
      );
      assert.equal(await getCached('boom'), null);
    } finally {
      proto.put = originalPut;
    }
    // The cache is still usable after the failure.
    await setCached('after', patterned(16 * KB, 7), 'after.ifc', 16 * KB);
    assert.ok(await getCached('after'), 'cache still works after a transient put failure');
  });
});

describe('ifc-cache LRU eviction correctness (blocker #2)', () => {
  // Seed three entries oldest→newest with distinct createdAt (real-time gaps),
  // each 2KB, under an unlimited quota (no eviction during seeding).
  async function seedThree(): Promise<void> {
    await clearCache();
    stubEstimateUnavailable();
    await setCached('a', patterned(2 * KB, 10), 'a.ifc', 2 * KB);
    await delay(4);
    await setCached('b', patterned(2 * KB, 11), 'b.ifc', 2 * KB);
    await delay(4);
    await setCached('c', patterned(2 * KB, 12), 'c.ifc', 2 * KB);
  }

  beforeEach(seedThree);
  afterEach(restoreNavigator);

  it('evicts oldest-by-createdAt first (LRU), leaving the newest', async () => {
    const db = await openDatabase();
    // Free ~3KB: evict 'a' (2KB, still short), then 'b' (4KB total ≥ 3KB) → stop.
    const enough = await evictToFree(db, 3 * KB, '__none__');
    assert.equal(enough, true);
    assert.equal(await getCached('a'), null, 'oldest evicted');
    assert.equal(await getCached('b'), null, 'next-oldest evicted');
    assert.ok(await getCached('c'), 'newest survives (LRU order honoured)');
  });

  it('never evicts the keepKey (the entry being written), even if it is the oldest', async () => {
    const db = await openDatabase();
    // Free ~3KB while keepKey 'a' (the OLDEST) is skipped → evicts 'b' then 'c'.
    const enough = await evictToFree(db, 3 * KB, 'a');
    assert.equal(enough, true);
    assert.ok(await getCached('a'), 'keepKey preserved despite being the oldest');
    assert.equal(await getCached('b'), null);
    assert.equal(await getCached('c'), null);
  });

  it('is non-destructive when it cannot free enough (keeps every entry)', async () => {
    const db = await openDatabase();
    // Target exceeds the combined size of all eligible entries → delete NOTHING,
    // so we never throw away caches for a write that would be skipped anyway.
    const enough = await evictToFree(db, 1024 * MB, '__none__');
    assert.equal(enough, false);
    assert.ok(await getCached('a'), 'a survives a failed eviction');
    assert.ok(await getCached('b'), 'b survives a failed eviction');
    assert.ok(await getCached('c'), 'c survives a failed eviction');
  });

  /** The page's locks and another tab's, and what happens in between. */
  function useLocks(between: { query?: () => Promise<unknown>; given?: (name: string) => Promise<unknown>; done?: (name: string) => Promise<unknown> } = {}) {
    const opfs = new FolderOpfs(), { locks } = opfs.env({});
    const page = {
      async query() { const now = await locks.query(); await between.query?.(); return now; },
      request: (name: string, options: LockOptions, work: LockGrantedCallback<unknown>) => locks.request(name, options, async lock => {
        if (lock) await between.given?.(name);
        const result = await work(lock);
        if (lock) await between.done?.(name);
        return result;
      }),
    };
    Object.defineProperty(globalThis, 'navigator', { value: { locks: page }, configurable: true, writable: true });
    const open = (key: string) => new Promise<void>(held => {
      void opfs.env({}).locks.request(storedModelLock(key), { mode: 'shared' }, () => new Promise(() => { held(); }));
    });
    return { open };
  }

  it('#14851 passes over the entry of a model that is open in some tab, even if it is the oldest', async () => {
    const db = await openDatabase();
    await useLocks().open('a');
    assert.equal(await evictToFree(db, 2 * KB, '__none__'), true);
    assert.ok(await getCached('a'), 'the open model keeps its entry');
    assert.equal(await getCached('b'), null);
    assert.equal(await evictToFree(db, 3 * KB, '__none__'), false, 'the open one does not count as space');
    assert.ok(await getCached('c'));
  });

  it('#14851 keeps the entry of a model that another tab opens while room is being made', async () => {
    const db = await openDatabase();
    let opened: Promise<void> | undefined;
    const { open } = useLocks({ query: () => opened ??= open('a') });
    assert.equal(await evictToFree(db, 2 * KB, '__none__'), true);
    assert.ok(await getCached('a'), 'opened after the locks were looked at');
    assert.equal(await getCached('b'), null, 'the next oldest went instead');
  });

  it('#14851 deletes only what it has looked at, and before anybody else gets the lock', async () => {
    const db = await openDatabase();
    let replaced = false;
    const stored: string[] = [];
    useLocks({
      given: async name => {
        if (name !== storedModelLock('a') || replaced) return;
        replaced = true;
        await setCached('a', patterned(2 * KB, 20), 'new.ifc', 2 * KB);
      },
      done: async name => { for (const key of ['a', 'b', 'c']) if (name === storedModelLock(key) && await getCached(key)) stored.push(key); },
    });
    assert.equal(await evictToFree(db, 2 * KB, '__none__'), true);
    const kept = await getCached('a');
    assert.ok(kept && await bytesEqual(kept.buffer, patterned(2 * KB, 20)), 'the new entry stays');
    assert.equal(await getCached('b'), null, 'the oldest is now another');
    assert.deepEqual(stored, ['a'], 'b was gone when its lock was given back');
  });

  it('#14851 does not evict a same-millisecond replacement (new or legacy), while an unreplaced legacy entry still evicts', async t => {
    const db = await openDatabase();
    const putLegacy = async (key: string, createdAt: number) => {
      const tx = db.transaction(STORE_NAME_FOR_TEST, 'readwrite');
      await new Promise<void>((resolve, reject) => {
        tx.objectStore(STORE_NAME_FOR_TEST).put({ key, buffer: new ArrayBuffer(2 * KB), fileName: 'old.ifc', fileSize: 2 * KB, createdAt });
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
      });
    };
    const T = 1_700_000_000_000;
    let now = T;
    t.mock.method(Date, 'now', () => now);

    // 1. New entry replaced by another new write in the exact same millisecond.
    await clearCache();
    now = T;
    await setCached('a', patterned(2 * KB, 10), 'a.ifc', 2 * KB);
    now = T + 1;
    await setCached('b', patterned(2 * KB, 11), 'b.ifc', 2 * KB);
    let replaced = false;
    const locks1 = useLocks({
      given: async name => {
        if (name !== storedModelLock('a') || replaced) return;
        replaced = true;
        now = T;
        await setCached('a', patterned(2 * KB, 20), 'new.ifc', 2 * KB);
        void locks1.open('a');
      },
    });
    assert.equal(await evictToFree(db, 2 * KB, '__none__'), true);
    const kept1 = await getCached('a');
    assert.ok(kept1 && await bytesEqual(kept1.buffer, patterned(2 * KB, 20)), 'same-ms replacement stays');
    assert.equal(await getCached('b'), null, 'next oldest evicted instead');

    // 2. Legacy entry (no writeId) replaced by a new write in the exact same millisecond.
    await clearCache();
    await putLegacy('a', T);
    now = T + 1;
    await setCached('b', patterned(2 * KB, 11), 'b.ifc', 2 * KB);
    replaced = false;
    const locks2 = useLocks({
      given: async name => {
        if (name !== storedModelLock('a') || replaced) return;
        replaced = true;
        now = T;
        await setCached('a', patterned(2 * KB, 21), 'new2.ifc', 2 * KB);
        void locks2.open('a');
      },
    });
    assert.equal(await evictToFree(db, 2 * KB, '__none__'), true);
    const kept2 = await getCached('a');
    assert.ok(kept2 && await bytesEqual(kept2.buffer, patterned(2 * KB, 21)), 'legacy same-ms replacement stays');
    assert.equal(await getCached('b'), null, 'next oldest evicted instead');

    // 3. Unreplaced legacy entry (no writeId) still evicts cleanly.
    await clearCache();
    await putLegacy('a', T);
    useLocks();
    assert.equal(await evictToFree(db, 2 * KB, '__none__'), true);
    assert.equal(await getCached('a'), null, 'unreplaced legacy entry evicts');

    // 4. Without crypto.randomUUID (e.g. non-secure context), fallback writeId still carries random entropy so two tabs cannot collide on `${T}-1`.
    await clearCache();
    const origCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
    t.after(() => { if (origCrypto) Object.defineProperty(globalThis, 'crypto', origCrypto); });
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: { getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto) },
    });
    now = T;
    await setCached('a', patterned(2 * KB, 30), 'a.ifc', 2 * KB);
    await setCached('b', patterned(2 * KB, 31), 'b.ifc', 2 * KB);
    const rawRead = (key: string) => new Promise<{ writeId?: string } | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME_FOR_TEST, 'readonly');
      const req = tx.objectStore(STORE_NAME_FOR_TEST).get(key);
      req.onsuccess = () => resolve(req.result as { writeId?: string } | undefined);
      req.onerror = () => reject(req.error);
    });
    const wA = (await rawRead('a'))?.writeId;
    const wB = (await rawRead('b'))?.writeId;
    assert.ok(wA && wB && wA !== wB, 'fallback writeIds are unique');
    assert.match(wA, new RegExp(`^${T}-\\d+-[0-9a-f]{32}$`), 'fallback writeId includes 128-bit random hex entropy across tabs');
    assert.match(wB, new RegExp(`^${T}-\\d+-[0-9a-f]{32}$`), 'fallback writeId includes 128-bit random hex entropy across tabs');
  });

  it('#14851 removes the notes of the entries it deletes, and only those', async t => {
    const notes = new Map(['a', 'b', 'c'].map(key => [`ifc-lite:stored-model-lock:${key}`, '1']));
    const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    t.after(() => { if (before) Object.defineProperty(globalThis, 'localStorage', before); else Reflect.deleteProperty(globalThis, 'localStorage'); });
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { removeItem: (name: string) => notes.delete(name) } });
    const db = await openDatabase();
    assert.equal(await evictToFree(db, 1024 * MB, '__none__'), false);
    assert.equal(notes.size, 3, 'nothing was deleted');
    assert.equal(await evictToFree(db, 3 * KB, '__none__'), true);
    assert.deepEqual([...notes.keys()], ['ifc-lite:stored-model-lock:c']);
  });

  it('leaves surviving entries byte-identical (no corruption of neighbours)', async () => {
    const db = await openDatabase();
    await evictToFree(db, 2 * KB, '__none__'); // evict just 'a'
    assert.equal(await getCached('a'), null);
    const c = await getCached('c');
    assert.ok(c && await bytesEqual(c.buffer, patterned(2 * KB, 12)), 'survivor is uncorrupted');
  });
});

// ---------------------------------------------------------------------------
// A connection closed underneath the memo (issue: the cache dies for the tab)
// ---------------------------------------------------------------------------

type OpenFactory = typeof indexedDB.open;

/** Count `indexedDB.open` calls; returns a restore fn. */
function countOpens(): { calls: () => number; restore: () => void } {
  const factory = indexedDB as unknown as { open: OpenFactory };
  const real = factory.open.bind(indexedDB) as OpenFactory;
  let calls = 0;
  factory.open = ((name: string, version?: number) => {
    calls++;
    return real(name, version);
  }) as OpenFactory;
  return { calls: () => calls, restore: () => { factory.open = real; } };
}

/** Replace `indexedDB.open` with one that always fails asynchronously. */
function breakOpen(): { calls: () => number; restore: () => void } {
  const factory = indexedDB as unknown as { open: OpenFactory };
  const real = factory.open.bind(indexedDB) as OpenFactory;
  let calls = 0;
  factory.open = (() => {
    calls++;
    const request = {
      error: new DOMException('simulated open failure', 'UnknownError'),
      onerror: null as null | (() => void),
      onsuccess: null,
      onupgradeneeded: null,
    };
    setTimeout(() => request.onerror?.(), 0);
    return request as unknown as IDBOpenDBRequest;
  }) as OpenFactory;
  return { calls: () => calls, restore: () => { factory.open = real; } };
}

/**
 * Put the module's memoised connection into the state this suite is about: the
 * connection object is still memoised but is closed, so `db.transaction()`
 * throws `InvalidStateError` synchronously. Asserts that state is really
 * reached, so none of the tests below can pass vacuously.
 */
async function closeMemoisedConnection(): Promise<IDBDatabase> {
  const db = await openDatabase();
  db.close();
  assert.throws(
    () => db.transaction(STORE_NAME_FOR_TEST, 'readonly'),
    (err: unknown) => (err as DOMException).name === 'InvalidStateError',
    'precondition: the memoised connection must now be dead',
  );
  return db;
}

// Mirrors the module-private DB_NAME / STORE_NAME.
const STORE_NAME_FOR_TEST = 'models';
const DB_NAME_FOR_TEST = 'ifc-lite-cache';

describe('ifc-cache survives a connection closed underneath the memo', () => {
  beforeEach(async () => {
    await clearCache();
    stubEstimateUnavailable();
  });
  afterEach(restoreNavigator);

  it('a read after the connection closes still hits the cache (reopens)', async () => {
    await setCached('live', patterned(4 * KB, 20), 'live.ifc', 4 * KB);
    await closeMemoisedConnection();

    const got = await getCached('live');
    assert.ok(got, 'the read must reopen and hit, not degrade to a permanent miss');
    assert.ok(await bytesEqual(got!.buffer, patterned(4 * KB, 20)));
  });

  it('a write after the connection closes still persists (reopens)', async () => {
    await closeMemoisedConnection();

    await setCached('after-close', patterned(4 * KB, 21), 'after-close.ifc', 4 * KB);
    const got = await getCached('after-close');
    assert.ok(got, 'the write must reopen rather than being silently skipped');
    assert.ok(await bytesEqual(got!.buffer, patterned(4 * KB, 21)));
  });

  it('the cache stays usable for every later operation, not just the first', async () => {
    await closeMemoisedConnection();
    await setCached('one', patterned(2 * KB, 22), 'one.ifc', 2 * KB);
    assert.ok(await getCached('one'));
    await setCached('two', patterned(2 * KB, 23), 'two.ifc', 2 * KB);
    assert.ok(await getCached('two'));
    assert.ok(await getCached('one'), 'the first entry is still readable');
  });

  it('concurrent operations after a close share ONE reopen', async () => {
    await setCached('shared', patterned(2 * KB, 24), 'shared.ifc', 2 * KB);
    await closeMemoisedConnection();

    const spy = countOpens();
    try {
      const results = await Promise.all([
        getCached('shared'),
        getCached('shared'),
        getCached('shared'),
        getCached('shared'),
      ]);
      assert.equal(spy.calls(), 1, 'four concurrent reads must collapse onto a single reopen');
      for (const r of results) assert.ok(r, 'every concurrent read must succeed');
    } finally {
      spy.restore();
    }
  });

  it('a healthy operation never reopens', async () => {
    await setCached('healthy', patterned(2 * KB, 25), 'healthy.ifc', 2 * KB);
    const spy = countOpens();
    try {
      assert.ok(await getCached('healthy'));
      await setCached('healthy2', patterned(2 * KB, 26), 'healthy2.ifc', 2 * KB);
      assert.ok(await getCached('healthy2'));
      assert.equal(spy.calls(), 0, 'a live memoised connection is reused, never reopened');
    } finally {
      spy.restore();
    }
  });

  it('another tab deleting the database (versionchange) neither blocks it nor kills the cache', async () => {
    await setCached('vc', patterned(1 * KB, 29), 'vc.ifc', 1 * KB);
    const db = await openDatabase();

    // "Another tab" deletes the database. Our connection receives
    // `versionchange`; if it does not close, the delete is BLOCKED forever.
    const del = indexedDB.deleteDatabase(DB_NAME_FOR_TEST);
    const outcome = await new Promise<string>((resolve) => {
      const timer = setTimeout(() => resolve('blocked-or-hung'), 500);
      del.onsuccess = () => { clearTimeout(timer); resolve('deleted'); };
      del.onerror = () => { clearTimeout(timer); resolve('errored'); };
    });
    assert.equal(outcome, 'deleted', 'we must close on versionchange so another tab is not blocked');
    assert.throws(
      () => db.transaction(STORE_NAME_FOR_TEST, 'readonly'),
      (err: unknown) => (err as DOMException).name === 'InvalidStateError',
      'the connection really is closed after versionchange',
    );

    await setCached('after-vc', patterned(1 * KB, 30), 'after-vc.ifc', 1 * KB);
    assert.ok(await getCached('after-vc'), 'the cache reopens and keeps working');
  });

  it('a database that cannot be opened at all does not retry unboundedly', async () => {
    await closeMemoisedConnection();
    const broken = breakOpen();
    try {
      // Each operation is bounded: it may reopen at most once, so a genuinely
      // unopenable database costs one open attempt per op, never a loop.
      assert.equal(await getCached('nope'), null, 'read degrades to a miss');
      const afterRead = broken.calls();
      assert.ok(afterRead <= 2, `bounded open attempts per read, got ${afterRead}`);

      await assert.doesNotReject(setCached('nope', patterned(1 * KB, 27), 'nope.ifc', 1 * KB));
      const afterWrite = broken.calls() - afterRead;
      assert.ok(afterWrite <= 2, `bounded open attempts per write, got ${afterWrite}`);
    } finally {
      broken.restore();
    }
    // And the cache recovers once the database can be opened again.
    await setCached('recovered', patterned(1 * KB, 28), 'recovered.ifc', 1 * KB);
    assert.ok(await getCached('recovered'), 'cache works again after the outage');
  });
});

describe('putSceneSnapshot', () => {
  beforeEach(async () => { await clearCache(); });

  it('removes only its own write\'s snapshot and keeps the entry', async () => {
    await setCached('k', patterned(1 * KB, 5), 'k.ifc', 1 * KB, undefined, { fullSourceHash: 'h' });
    const createdAt = (await getCached('k'))!.createdAt!;
    await putSceneSnapshot('k', { createdAt, fullSourceHash: 'h' }, new Blob([new Uint8Array(32)]), 'policy');
    assert.equal(await clearSceneSnapshot('k', { createdAt, fullSourceHash: 'other' }), false);
    assert.equal((await getCached('k'))!.sceneSnapshot?.size, 32);
    assert.equal(await clearSceneSnapshot('k', { createdAt, fullSourceHash: 'h' }), true);
    const hit = (await getCached('k'))!;
    assert.equal(hit.sceneSnapshot, undefined);
    assert.equal(hit.sceneSnapshotKey, undefined);
    assert.ok(await bytesEqual(hit.buffer, patterned(1 * KB, 5)));
    assert.equal(await clearSceneSnapshot('k', { createdAt, fullSourceHash: 'h' }), false, 'nothing left to remove');
  });

  it('tells apart two writes in the same millisecond by their hash', async () => {
    await setCached('k', patterned(1 * KB, 1), 'k.ifc', 1 * KB, undefined, { fullSourceHash: 'new' });
    const createdAt = (await getCached('k'))!.createdAt!;
    assert.equal(await putSceneSnapshot('k', { createdAt, fullSourceHash: 'old' }, new Blob([new Uint8Array(32)]), 'policy'), false);
    assert.equal((await getCached('k'))!.sceneSnapshot, undefined);
    assert.equal(await putSceneSnapshot('k', { createdAt, fullSourceHash: 'new' }, new Blob([new Uint8Array(32)]), 'policy'), true);
  });

  const snapshot = () => new Blob([new Uint8Array(32)]);

  it('skips the snapshot rather than evict another model when quota is tight', async () => {
    await setCached('other', patterned(1 * KB, 3), 'other.ifc', 1 * KB);
    await setCached('k', patterned(1 * KB, 4), 'k.ifc', 1 * KB);
    const createdAt = (await getCached('k'))!.createdAt!;
    stubEstimate(1 * MB, 1 * MB);
    try {
      assert.equal(await putSceneSnapshot('k', { createdAt }, snapshot(), 'policy'), false);
    } finally {
      restoreNavigator();
    }
    assert.ok(await getCached('other'), 'the other model stays');
    assert.equal((await getCached('k'))!.sceneSnapshot, undefined);
  });

  it('resolves the identity of the write it stored, which a snapshot then attaches to (W2)', async () => {
    const write = await setCached('k', patterned(1 * KB, 6), 'k.ifc', 1 * KB, undefined, { fullSourceHash: 'h' });
    assert.deepEqual(write, { createdAt: (await getCached('k'))!.createdAt, fullSourceHash: 'h' });
    assert.equal(await putSceneSnapshot('k', write!, snapshot(), 'policy'), true);
    stubEstimate(1 * MB, 1 * MB - 4 * KB);
    try {
      assert.equal(await setCached('full', patterned(2 * MB, 7), 'full.ifc', 2 * MB), null, 'a skipped write has no identity');
    } finally {
      restoreNavigator();
    }
  });

  it('attaches to the write it was built from and comes back on a hit', async () => {
    await setCached('k', patterned(1 * KB, 1), 'k.ifc', 1 * KB);
    const entry = (await getCached('k'))!;
    assert.equal(await putSceneSnapshot('k', { createdAt: entry.createdAt! }, snapshot(), 'policy'), true);
    const hit = (await getCached('k'))!;
    assert.equal(hit.sceneSnapshot?.size, 32);
    assert.equal(hit.sceneSnapshotKey, 'policy');
    assert.ok(await bytesEqual(hit.buffer, patterned(1 * KB, 1)), 'the entry itself is unchanged');
  });

  it('deletes only the entry from the write it was given', async () => {
    const first = (await setCached('k', patterned(1 * KB, 1), 'k.ifc', 1 * KB))!;
    await delay(2);
    const second = (await setCached('k', patterned(1 * KB, 2), 'k.ifc', 1 * KB))!;
    await deleteCached('k', first);
    assert.ok(await bytesEqual((await getCached('k'))!.buffer, patterned(1 * KB, 2)), 'the newer copy stays');
    await deleteCached('k', second);
    assert.equal(await getCached('k'), null);
  });

  it('leaves a replaced or purged entry alone, and a rewrite drops the old snapshot', async () => {
    await setCached('k', patterned(1 * KB, 1), 'k.ifc', 1 * KB);
    const first = (await getCached('k'))!.createdAt!;
    assert.equal(await putSceneSnapshot('k', { createdAt: first }, snapshot(), 'policy'), true);
    await delay(2);
    await setCached('k', patterned(1 * KB, 2), 'k.ifc', 1 * KB);
    assert.equal((await getCached('k'))!.sceneSnapshot, undefined);

    assert.equal(await putSceneSnapshot('k', { createdAt: first }, snapshot(), 'policy'), false, 'built from the replaced write');
    assert.equal((await getCached('k'))!.sceneSnapshot, undefined);

    await deleteCached('k');
    assert.equal(await putSceneSnapshot('k', { createdAt: first }, snapshot(), 'policy'), false);
    assert.equal(await getCached('k'), null);
  });
});
