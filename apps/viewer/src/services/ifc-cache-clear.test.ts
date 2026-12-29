/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { beforeEach, describe, it, type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { heldLocks } from '../lib/storage/in-use-lock.js';
import { installCacheSizesWorker } from '../test/cache-sizes-worker.js';
import { FolderOpfs } from '../test/folder-opfs.js';
import { clearIfcCache, measureIfcCache } from './ifc-cache-clear.js';
import { beginTransaction, STORE_NAME } from './ifc-cache-connection.js';
import { clearCache, clearSceneSnapshot, deleteCached, getCached, putSceneSnapshot, setCached } from './ifc-cache.js';
import { storedModelLock, takeStoredModel } from './stored-model-lock.js';

const KB = 1024;
const [K1, K2, K3] = [1, 2, 3].map(n => `ifc-100${n}-ab${n}-v1-m0`) as [string, string, string];
const notes = () => Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!).filter(name => name.startsWith('ifc-lite:stored-model-lock:'));

/** A record as viewers before #1707 stored it: all its bytes in memory, not in a file on disk. */
async function storeOldRecord(key: string, bytes: number, createdAt: number): Promise<void> {
  const tx = await beginTransaction('readwrite');
  await new Promise<void>((resolve, reject) => {
    tx.objectStore(STORE_NAME).put({ key, buffer: new ArrayBuffer(bytes), fileName: 'old.ifc', fileSize: bytes, createdAt });
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
}

/** Counts the records that are read outside the worker, and lists what each run of the worker was asked for. */
function watchReads(t: TestContext) {
  const seen = { onPage: 0, inWorker: [] as string[][] };
  let answering = false;
  t.after(installCacheSizesWorker(
    keys => { if (keys.length) seen.inWorker.push(keys); answering = true; },
    () => { answering = false; },
  ));
  for (const [owner, name] of [[IDBObjectStore, 'get'], [IDBObjectStore, 'getAll'], [IDBObjectStore, 'openCursor'], [IDBIndex, 'get'], [IDBIndex, 'getAll'], [IDBIndex, 'openCursor']] as const) {
    const read = Reflect.get(owner.prototype, name) as (...args: unknown[]) => unknown;
    t.mock.method(owner.prototype as unknown as Record<string, typeof read>, name, function (this: unknown, ...args: unknown[]) {
      if (!answering) seen.onPage++;
      return Reflect.apply(read, this, args);
    });
  }
  return seen;
}

beforeEach(async () => { await clearCache(); localStorage.clear(); });

describe('clearing the geometry cache (#14851)', () => {
  it('never reads a record on the page, and reads one that is in memory only once', async t => {
    await storeOldRecord(K1, 5 * KB, 1);
    await setCached(K2, new ArrayBuffer(2 * KB), 'new.ifc', KB);
    const { locks } = new FolderOpfs().env({}), seen = watchReads(t);

    assert.deepEqual(await measureIfcCache(locks), { used: 7 * KB, free: 0, inUse: 0, unchecked: 2 });
    assert.equal((await measureIfcCache(locks)).used, 7 * KB);
    await clearIfcCache(locks);
    await clearIfcCache(undefined);
    assert.deepEqual(seen, { onPage: 0, inWorker: [[K1, K2], [K2], [K2]] });
  });

  it('counts a page read that happens after the worker replies, before the operation returns', async t => {
    const { locks } = new FolderOpfs().env({});
    const release = await takeStoredModel(locks, K1);
    await setCached(K1, new ArrayBuffer(2 * KB), 'a.ifc', KB);
    release?.();
    const seen = watchReads(t);
    const request = locks!.request.bind(locks!);
    let readAfterReply = false;
    t.mock.method(locks!, 'request', async (...args: Parameters<typeof request>) => {
      if (!readAfterReply && args[0] === storedModelLock(K1)) {
        readAfterReply = true;
        await getCached(K1);
      }
      return request(...args);
    });

    await clearIfcCache(locks);
    assert.ok(readAfterReply);
    assert.equal(seen.onPage, 1, 'exemption ended before onmessage, so a post-reply page read is counted');
  });

  it('counts an entry as in use when another tab takes its lock while sizes are being read', async t => {
    const opfs = new FolderOpfs();
    const { locks } = opfs.env({});
    const release = await takeStoredModel(locks, K1);
    await setCached(K1, new ArrayBuffer(2 * KB), 'a.ifc', KB);
    release?.();
    await setImmediate();
    assert.equal((await heldLocks(locks!)).has(storedModelLock(K1)), false, 'entry starts idle before measuring');
    const releases: Array<() => void> = [];
    t.after(installCacheSizesWorker(async () => {
      if (releases.length) return;
      const held = await takeStoredModel(opfs.env({}).locks, K1);
      if (held) releases.push(held);
    }));

    try {
      assert.deepEqual(await measureIfcCache(locks), { used: 2 * KB, free: 0, inUse: 1, unchecked: 0 });
      assert.equal(releases.length, 1);
    } finally {
      for (const stop of releases) stop();
    }
  });

  it('updates measured and freed bytes when another tab attaches or clears a scene snapshot on a legacy source-backed record', async t => {
    const { locks } = new FolderOpfs().env({});
    const release = await takeStoredModel(locks, K1);
    const write = (await setCached(K1, new ArrayBuffer(2 * KB), 'legacy.ifc', KB, new ArrayBuffer(KB)))!;
    release?.();
    await storeOldRecord(K2, 5 * KB, 1);
    const seen = watchReads(t);

    assert.deepEqual(await measureIfcCache(locks), { used: 8 * KB, free: 3 * KB, inUse: 0, unchecked: 1 });
    // Another tab attaches a scene snapshot to the legacy Blob + sourceBuffer record (preserving createdAt).
    assert.equal(await putSceneSnapshot(K1, write, new Blob([new Uint8Array(4 * KB)]), 'policy'), true);
    // A pre-#1707 ArrayBuffer record cannot gain a scene snapshot, so its remembered size stays exact.
    assert.equal(await putSceneSnapshot(K2, { createdAt: 1 }, new Blob([new Uint8Array(4 * KB)]), 'policy'), false);
    assert.deepEqual(await measureIfcCache(locks), { used: 12 * KB, free: 7 * KB, inUse: 0, unchecked: 1 });

    // Another tab clears the refused snapshot (preserving createdAt).
    assert.equal(await clearSceneSnapshot(K1, write), true);
    assert.deepEqual(await measureIfcCache(locks), { used: 8 * KB, free: 3 * KB, inUse: 0, unchecked: 1 });

    // Another tab re-attaches the snapshot before clear: freed bytes reflect the updated record.
    assert.equal(await putSceneSnapshot(K1, write, new Blob([new Uint8Array(4 * KB)]), 'policy'), true);
    assert.deepEqual(await clearIfcCache(locks), { freed: 7 * KB, inUse: 0, unchecked: 1, failed: 0 });
    assert.deepEqual(seen.inWorker, [[K2, K1], [K1], [K1], [K1]]);
  });

  it('reads the size again when the entry was written again', async t => {
    t.after(installCacheSizesWorker());
    const { locks } = new FolderOpfs().env({});
    await storeOldRecord(K1, 5 * KB, 1);
    assert.equal((await measureIfcCache(locks)).used, 5 * KB);
    await storeOldRecord(K1, 3 * KB, 2);
    assert.equal((await measureIfcCache(locks)).used, 3 * KB);
  });

  it('removes only the entry it looked at', async t => {
    const { locks } = new FolderOpfs().env({});
    const release = await takeStoredModel(locks, K1);
    const write = (await setCached(K1, new ArrayBuffer(2 * KB), 'a.ifc', KB))!;
    release?.();
    let rewritten = false;
    t.after(installCacheSizesWorker());
    const request = locks!.request.bind(locks!);
    t.mock.method(locks!, 'request', async (...args: Parameters<typeof request>) => {
      if (!rewritten && args[0] === storedModelLock(K1)) {
        rewritten = true;
        await storeOldRecord(K1, KB, write.createdAt + 1);
      }
      return request(...args);
    });
    assert.equal((await clearIfcCache(locks)).freed, 0);
    assert.ok(rewritten);
    assert.ok(await getCached(K1), 'the newer entry stays');
    assert.deepEqual(notes(), [`ifc-lite:stored-model-lock:${K1}`], 'mismatched row note stays intact');
  });

  it('protects same-millisecond replacements in manual clear (new and legacy) while unreplaced legacy entries still clear', async t => {
    const T = 1_700_000_000_000;
    t.mock.method(Date, 'now', () => T);
    t.after(installCacheSizesWorker());

    // 1. New -> new replacement in the exact same millisecond.
    const { locks } = new FolderOpfs().env({});
    const r1 = await takeStoredModel(locks, K1);
    await setCached(K1, new ArrayBuffer(2 * KB), 'a.ifc', KB);
    r1?.();
    await setImmediate();
    const request1 = locks!.request.bind(locks!);
    let replaced = false;
    const mock1 = t.mock.method(locks!, 'request', async (...args: Parameters<typeof request1>) => {
      if (!replaced && args[0] === storedModelLock(K1)) {
        replaced = true;
        await setCached(K1, new ArrayBuffer(4 * KB), 'a-new.ifc', KB);
      }
      return request1(...args);
    });
    assert.deepEqual(await clearIfcCache(locks), { freed: 0, inUse: 1, unchecked: 0, failed: 0 });
    assert.ok(replaced);
    const kept1 = await getCached(K1);
    assert.equal(kept1?.buffer instanceof Blob ? kept1.buffer.size : kept1?.buffer.byteLength, 4 * KB, 'same-ms new replacement stays');
    assert.deepEqual(notes(), [`ifc-lite:stored-model-lock:${K1}`], 'mismatched row note stays intact');
    mock1.mock.restore();

    // 2. Legacy (no writeId) -> new replacement in the exact same millisecond.
    await clearCache();
    localStorage.clear();
    await storeOldRecord(K1, 5 * KB, T);
    const r2 = await takeStoredModel(locks, K1);
    await getCached(K1); // notes locked use for legacy record at T
    r2?.();
    await setImmediate();
    replaced = false;
    const mock2 = t.mock.method(locks!, 'request', async (...args: Parameters<typeof request1>) => {
      if (!replaced && args[0] === storedModelLock(K1)) {
        replaced = true;
        await setCached(K1, new ArrayBuffer(4 * KB), 'a-new2.ifc', KB);
      }
      return request1(...args);
    });
    assert.deepEqual(await clearIfcCache(locks), { freed: 0, inUse: 1, unchecked: 0, failed: 0 });
    assert.ok(replaced);
    const kept2 = await getCached(K1);
    assert.equal(kept2?.buffer instanceof Blob ? kept2.buffer.size : kept2?.buffer.byteLength, 4 * KB, 'same-ms legacy replacement stays');
    assert.deepEqual(notes(), [`ifc-lite:stored-model-lock:${K1}`], 'legacy mismatch preserves note');
    mock2.mock.restore();

    // 3. Unreplaced legacy entry with known lock still clears cleanly.
    await clearCache();
    localStorage.clear();
    await storeOldRecord(K2, 5 * KB, T);
    const r3 = await takeStoredModel(locks, K2);
    await getCached(K2);
    r3?.();
    await setImmediate();
    assert.deepEqual(await clearIfcCache(locks), { freed: 5 * KB, inUse: 0, unchecked: 0, failed: 0 });
    assert.equal(await getCached(K2), null);
    assert.deepEqual(notes(), []);
  });

  it('revalidates remembered legacy sizes on repeated measure after a same-ms 5 KiB -> 4 KiB rewrite before any clear', async t => {
    const T = 1_700_000_000_000;
    t.mock.method(Date, 'now', () => T);
    const { locks } = new FolderOpfs().env({});
    await storeOldRecord(K1, 5 * KB, T);
    const rWarm = await takeStoredModel(locks, K1);
    await getCached(K1);
    rWarm?.();
    await setImmediate();
    const seen = watchReads(t);

    // First measure reads K1 in worker and memoizes it; second measure reuses the memo without re-reading.
    assert.deepEqual(await measureIfcCache(locks), { used: 5 * KB, free: 5 * KB, inUse: 0, unchecked: 0 });
    assert.deepEqual(await measureIfcCache(locks), { used: 5 * KB, free: 5 * KB, inUse: 0, unchecked: 0 });
    assert.deepEqual(seen, { onPage: 0, inWorker: [[K1]] }, 'unchanged legacy entry stays memoized with zero page reads');

    // Cross-tab same-ms rewrite (5 KiB legacy -> 4 KiB new with writeId) updates localStorage note without touching this tab's in-memory write map.
    const tx = await beginTransaction('readwrite');
    await new Promise<void>((resolve, reject) => {
      tx.objectStore(STORE_NAME).put({
        key: K1, buffer: new Blob([new ArrayBuffer(4 * KB)]), fileName: 'other-tab.ifc', fileSize: KB, createdAt: T, writeId: 'other-tab-write',
      });
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    localStorage.setItem(`ifc-lite:stored-model-lock:${K1}`, `${T}:other-tab-write`);

    // Repeated measure reports the 4 KiB replacement immediately, before any attempted clear, with zero page reads.
    assert.deepEqual(await measureIfcCache(locks), { used: 4 * KB, free: 4 * KB, inUse: 0, unchecked: 0 });
    assert.deepEqual(seen, { onPage: 0, inWorker: [[K1], [K1]] });

    // Same-tab rewrite via setCached also revalidates immediately on measure before any clear.
    await clearCache();
    localStorage.clear();
    await storeOldRecord(K2, 5 * KB, T);
    const rSame = await takeStoredModel(locks, K2);
    await getCached(K2);
    rSame?.();
    await setImmediate();
    const beforeSameTab = seen.onPage;
    assert.deepEqual(await measureIfcCache(locks), { used: 5 * KB, free: 5 * KB, inUse: 0, unchecked: 0 });
    const rReplace = await takeStoredModel(locks, K2);
    await setCached(K2, new ArrayBuffer(4 * KB), 'same-tab.ifc', KB);
    rReplace?.();
    await setImmediate();
    assert.deepEqual(await measureIfcCache(locks), { used: 4 * KB, free: 4 * KB, inUse: 0, unchecked: 0 });
    assert.equal(seen.onPage, beforeSameTab, 'zero page payload reads across all measurements');
    assert.deepEqual(await clearIfcCache(locks), { freed: 4 * KB, inUse: 0, unchecked: 0, failed: 0 });
    assert.equal(seen.onPage, beforeSameTab, 'zero page payload reads during clear');
  });

  it('removes the old note inside the exclusive lock so a replacement acquiring the shared lock at release keeps its note', async t => {
    const opfs = new FolderOpfs();
    const { locks } = opfs.env({});
    t.after(installCacheSizesWorker());
    const r1 = await takeStoredModel(locks, K1);
    await setCached(K1, new ArrayBuffer(2 * KB), 'old.ifc', KB);
    r1?.();
    await setImmediate();

    const request = locks!.request.bind(locks!);
    let replaced = false;
    t.mock.method(locks!, 'request', async (...args: Parameters<typeof request>) => {
      const res = await request(...args);
      if (!replaced && args[0] === storedModelLock(K1)) {
        replaced = true;
        // Exclusive lock just released; another tab acquires the shared lock immediately and writes a replacement + note.
        const r2 = await takeStoredModel(opfs.env({}).locks, K1);
        assert.ok(r2, 'replacement acquired shared lock immediately after exclusive release');
        await setCached(K1, new ArrayBuffer(4 * KB), 'replacement.ifc', KB);
        r2();
        await setImmediate();
      }
      return res;
    });

    assert.deepEqual(await clearIfcCache(locks), { freed: 2 * KB, inUse: 0, unchecked: 0, failed: 0 });
    assert.ok(replaced);
    assert.deepEqual(notes(), [`ifc-lite:stored-model-lock:${K1}`], 'replacement note survives after exclusive callback returns');
    assert.deepEqual(await measureIfcCache(locks), { used: 4 * KB, free: 4 * KB, inUse: 0, unchecked: 0 }, 'replacement is known and clearable, not unchecked');
  });

  it('reports actual freed bytes across snapshot growth and shrink between measurement and locked deletion without page reads', async t => {
    const { locks } = new FolderOpfs().env({});
    const seen = watchReads(t);
    const request = locks!.request.bind(locks!);

    // 1. Snapshot attached (growth: 2 KB -> 6 KB) between listSizes() and locked delete.
    const r1 = await takeStoredModel(locks, K1);
    const write1 = (await setCached(K1, new ArrayBuffer(2 * KB), 'grow.ifc', KB))!;
    r1?.();
    await setImmediate();
    let mutated = false;
    let readsAfterOtherTab = -1;
    const mockGrow = t.mock.method(locks!, 'request', async (...args: Parameters<typeof request>) => {
      if (!mutated && args[0] === storedModelLock(K1)) {
        mutated = true;
        assert.equal(seen.onPage, 0, 'no page read before simulated other-tab attach');
        assert.equal(await putSceneSnapshot(K1, write1, new Blob([new Uint8Array(4 * KB)]), 'policy'), true);
        readsAfterOtherTab = seen.onPage;
      }
      return request(...args);
    });
    assert.deepEqual(await clearIfcCache(locks), { freed: 6 * KB, inUse: 0, unchecked: 0, failed: 0 });
    assert.ok(mutated);
    assert.equal(seen.onPage, readsAfterOtherTab, 'no page-side payload read during snapshot-growth clear');
    assert.equal(await getCached(K1), null);
    mockGrow.mock.restore();

    // 2. Snapshot cleared (shrink: 6 KB -> 2 KB) between listSizes() and locked delete.
    const r2 = await takeStoredModel(locks, K2);
    const write2 = (await setCached(K2, new ArrayBuffer(2 * KB), 'shrink.ifc', KB))!;
    assert.equal(await putSceneSnapshot(K2, write2, new Blob([new Uint8Array(4 * KB)]), 'policy'), true);
    r2?.();
    await setImmediate();
    mutated = false;
    const beforeShrinkClear = seen.onPage;
    readsAfterOtherTab = -1;
    const mockShrink = t.mock.method(locks!, 'request', async (...args: Parameters<typeof request>) => {
      if (!mutated && args[0] === storedModelLock(K2)) {
        mutated = true;
        assert.equal(seen.onPage, beforeShrinkClear, 'no page read before simulated other-tab clear');
        assert.equal(await clearSceneSnapshot(K2, write2), true);
        readsAfterOtherTab = seen.onPage;
      }
      return request(...args);
    });
    assert.deepEqual(await clearIfcCache(locks), { freed: 2 * KB, inUse: 0, unchecked: 0, failed: 0 });
    assert.ok(mutated);
    assert.equal(seen.onPage, readsAfterOtherTab, 'no page-side payload read during snapshot-shrink clear');
    assert.equal(await getCached(K2), null);
    mockShrink.mock.restore();
  });

  it('keeps an unreadable middle key intact and counted while readable entries clear, and preserves whole-store failure', async t => {
    const { locks } = new FolderOpfs().env({});
    t.after(installCacheSizesWorker());
    for (const [key, bytes] of [[K1, 2 * KB], [K2, 3 * KB], [K3, 4 * KB]] as const) {
      const release = await takeStoredModel(locks, key);
      await setCached(key, new ArrayBuffer(bytes), `${key}.ifc`, KB);
      release?.();
    }
    await setImmediate();

    let faultK2 = true;
    const origGet = IDBObjectStore.prototype.get;
    const getMock = t.mock.method(IDBObjectStore.prototype, 'get', function (this: IDBObjectStore, query: IDBValidKey | IDBKeyRange) {
      if (faultK2 && query === K2) throw new DOMException('corrupt record', 'DataError');
      return origGet.call(this, query);
    });

    assert.deepEqual(await measureIfcCache(locks), { used: 6 * KB, free: 6 * KB, inUse: 0, unchecked: 1 });
    assert.deepEqual(await clearIfcCache(locks), { freed: 6 * KB, inUse: 0, unchecked: 0, failed: 1 });

    faultK2 = false;
    getMock.mock.restore();
    assert.equal(await getCached(K1), null, 'first readable key cleared');
    assert.equal(await getCached(K3), null, 'third readable key cleared');
    const kept = await getCached(K2);
    assert.equal(kept?.buffer instanceof Blob ? kept.buffer.size : kept?.buffer.byteLength, 3 * KB, 'unreadable middle key stays intact');
    assert.deepEqual(notes(), [`ifc-lite:stored-model-lock:${K2}`], 'unreadable middle key note stays intact');

    // Whole-store failure still rejects so stored-models.ts handles the store-level outage.
    const cursorMock = t.mock.method(IDBIndex.prototype, 'openKeyCursor', () => {
      throw new DOMException('store unavailable', 'UnknownError');
    });
    await assert.rejects(measureIfcCache(locks), /store unavailable/);
    await assert.rejects(clearIfcCache(locks), /store unavailable/);
    cursorMock.mock.restore();
  });

  it('leaves no note behind when an entry is deleted, whichever way', async () => {
    const { locks } = new FolderOpfs().env({});
    const release = await takeStoredModel(locks, K1), other = await takeStoredModel(locks, K2);
    const store = async (key: string) => (await setCached(key, new ArrayBuffer(KB), 'a.ifc', KB))!;

    await store(K2);
    const write = await store(K1);
    assert.equal(notes().length, 2);
    await deleteCached(K1, { ...write, createdAt: write.createdAt - 1 });
    assert.equal(notes().length, 2, 'the entry of another write stays, and so does its note');
    await deleteCached(K1, write);
    assert.equal(notes().length, 1, 'deleted with its write');
    await store(K1);
    await deleteCached(K1);
    assert.deepEqual(notes(), [`ifc-lite:stored-model-lock:${K2}`], 'deleted without its write');
    await store(K1);
    localStorage.setItem('ifc-lite-theme', 'dark');
    await clearCache();
    assert.deepEqual([notes(), localStorage.getItem('ifc-lite-theme')], [[], 'dark'], 'all cleared');
    release?.(); other?.();
  });
});
