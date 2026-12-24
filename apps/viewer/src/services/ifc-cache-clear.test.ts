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
const [K1, K2] = [1, 2].map(n => `ifc-100${n}-ab${n}-v1-m0`) as [string, string];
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
    keys => { seen.inWorker.push(keys); answering = true; },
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
    await setCached(K1, new ArrayBuffer(2 * KB), 'a.ifc', KB);
    release?.();
    let rewritten = false;
    t.after(installCacheSizesWorker());
    const request = locks!.request.bind(locks!);
    t.mock.method(locks!, 'request', async (...args: Parameters<typeof request>) => {
      if (!rewritten && args[0] === storedModelLock(K1)) {
        rewritten = true;
        const at = Number(localStorage.getItem(notes()[0]!)) + 1;
        await storeOldRecord(K1, KB, at);
      }
      return request(...args);
    });
    assert.equal((await clearIfcCache(locks)).freed, 0);
    assert.ok(rewritten);
    assert.ok(await getCached(K1), 'the newer entry stays');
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
