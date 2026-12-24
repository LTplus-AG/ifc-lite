/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { FolderOpfs } from '../../test/folder-opfs.js';
import { indexStreamed, MemoryStorageWorker, STREAMED } from '../../test/memory-opfs.js';
import { clearCache, getCached, setCached } from '../../services/ifc-cache.js';
import { entryDirName, OPFS_GENERATION_LOCK_PREFIX, type OpfsManifestEntry } from '../../services/opfs-cache/opfs-format.js';
import { storedModelLock, takeStoredModel } from '../../services/stored-model-lock.js';
import { OpfsStorageClient } from '../unbounded/opfs-storage-client.js';
import { clearStoredModels, measureStoredModels } from './stored-models.js';

const KB = 1024;
const [A, B, C] = ['a', 'b', 'c'].map(name => Buffer.from(name).toString('hex').padEnd(64, '0')) as [string, string, string];
/** Cache keys as `buildGeometryCacheKey` writes them: the file first, then the load options. */
const [K1, K2, K3] = [1, 2, 3].map(n => `ifc-100${n}-ab${n}-v1-m0`) as [string, string, string];
const copyOf = (key: string) => `${entryDirName(key)}_11111111-2222-3333-4444-555555555555`;
const tile = (byte: number) => new Uint8Array(4).fill(byte).buffer;
const nothing = { used: 0, free: 0, inUse: 0, unchecked: 0 };

const streamedTab = (opfs: FolderOpfs) => new OpfsStorageClient(undefined, new MemoryStorageWorker(opfs));
const reopen = (client: OpfsStorageClient, name: string) => client.checkWarm(name, STREAMED.fileSize, STREAMED.lastModified);
async function streamedVisit(opfs: FolderOpfs, name: string): Promise<void> {
  const client = streamedTab(opfs);
  await indexStreamed(client, 3, name);
  await client.writeCachedTile(1, tile(1), true);
  for (let i = 0; i < 50; i++) await setImmediate();
  client.dispose();
}

/** A tab that has opened the file of `key` and stored 3 KiB for it. */
async function cachedTab(opfs: FolderOpfs, key: string): Promise<{ close: () => void }> {
  const owner = {};
  const release = await takeStoredModel(opfs.env(owner).locks, key);
  assert.ok(release);
  await setCached(key, new ArrayBuffer(2 * KB), 'model.ifc', KB, new ArrayBuffer(KB));
  return { close: () => { release(); opfs.release(owner); } };
}
const cachedVisit = async (opfs: FolderOpfs, key: string) => { (await cachedTab(opfs, key)).close(); await setImmediate(); };
const hold = (opfs: FolderOpfs, name: string) => new Promise<() => void>(held => {
  void opfs.env({}).locks.request(name, { mode: 'shared' }, () => new Promise<void>(release => held(release)));
});

const openDb = (name: string) => new Promise<IDBDatabase>((resolve, reject) => {
  const request = indexedDB.open(name);
  request.onupgradeneeded = () => { request.result.createObjectStore('data'); };
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
const ask = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

beforeEach(async () => { await clearCache(); localStorage.clear(); });

describe('stored models (#14851)', () => {
  it('clears what nobody has open, frees the space it showed, and the files open again as if for the first time', async () => {
    const opfs = new FolderOpfs(), page = opfs.env({});
    await streamedVisit(opfs, A);
    opfs.seedCopy(copyOf(K1), 8 * KB);
    await cachedVisit(opfs, K1);
    const space = await measureStoredModels(page);
    const bytes = opfs.usage(opfs.folders) + 11 * KB;
    assert.deepEqual(space, { ...nothing, used: bytes, free: bytes });

    assert.deepEqual(await clearStoredModels(page), { freed: bytes, inUse: 0, unchecked: 0, failed: 0 });
    assert.deepEqual([opfs.folders.size, opfs.copies.size, await getCached(K1)], [0, 0, null]);
    assert.deepEqual(await measureStoredModels(page), nothing);
    assert.equal(localStorage.length, 0, 'no note is left behind');

    const again = streamedTab(opfs);
    assert.equal((await reopen(again, A)).hit, false);
    again.dispose();
    await streamedVisit(opfs, A);
    const third = streamedTab(opfs);
    assert.equal((await reopen(third, A)).hit, true);
    assert.deepEqual(await third.readCachedTile(1), tile(1));
    await cachedVisit(opfs, K1);
    assert.equal((await getCached(K1))?.sourceBuffer?.byteLength, KB);
  });

  it('keeps the data of a model that is open or loading in any tab, and does not count it as space to free', async () => {
    const opfs = new FolderOpfs(), page = opfs.env({});
    for (const name of [A, B, C]) await streamedVisit(opfs, name);
    const open = streamedTab(opfs), loading = streamedTab(opfs);
    assert.equal((await reopen(open, A)).hit, true);
    await reopen(loading, B);
    await loading.beginCold(B);

    // The first copy is held by its reader, the second only by the tab that has the file open.
    for (const key of [K1, K2, K3]) opfs.seedCopy(copyOf(key), 8 * KB);
    const reader = await hold(opfs, OPFS_GENERATION_LOCK_PREFIX + copyOf(K1));
    const second = await cachedTab(opfs, K2);
    await cachedVisit(opfs, K3);

    const idle = opfs.usage(opfs.folders.get(`m_${C}`) as FolderOpfs['folders']) + 11 * KB;
    const space = await measureStoredModels(page);
    assert.equal(space.free, idle);
    assert.equal(space.used, opfs.usage() + 6 * KB);
    assert.deepEqual(await clearStoredModels(page), { freed: idle, inUse: 5, unchecked: 0, failed: 0 });
    assert.deepEqual(opfs.keys(), [A, B].sort());
    assert.deepEqual([...opfs.copies.keys()], [copyOf(K1), copyOf(K2)]);
    assert.ok(await getCached(K2));
    assert.equal(await getCached(K3), null);
    assert.deepEqual(await open.readCachedTile(1), tile(1), 'the open model still reads its data');
    await indexStreamed(loading, 3, B);
    await loading.writeCachedTile(2, tile(2), true);
    assert.deepEqual(await loading.readCachedTile(2), tile(2), 'the load goes on');

    open.dispose(); loading.dispose(); reader(); second.close();
    await setImmediate();
    const rest = (await measureStoredModels(page)).free;
    assert.ok(rest > 0);
    assert.deepEqual(await clearStoredModels(page), { freed: rest, inUse: 0, unchecked: 0, failed: 0 }, 'closed now');
  });

  it('keeps a model that is opened between the question and the answer', async () => {
    const opfs = new FolderOpfs(), page = opfs.env({});
    await cachedVisit(opfs, K1);
    assert.equal((await measureStoredModels(page)).free, 3 * KB);
    const release = await takeStoredModel(opfs.env({}).locks, K1);
    assert.ok(release);
    assert.deepEqual(await clearStoredModels(page), { freed: 0, inUse: 1, unchecked: 0, failed: 0 });
    assert.ok(await getCached(K1));
    release();
  });

  it('keeps entries of an older version, which shows nobody that it uses them, and says so', async () => {
    const opfs = new FolderOpfs(), page = opfs.env({});
    await setCached(K1, new ArrayBuffer(2 * KB), 'old.ifc', KB); // without the lock, as before this version
    await cachedVisit(opfs, K2);
    localStorage.setItem(`ifc-lite:stored-model-lock:${K3}`, '1'); // then written again by an older version
    await setCached(K3, new ArrayBuffer(2 * KB), 'old.ifc', KB);
    assert.deepEqual(await measureStoredModels(page), { used: 7 * KB, free: 3 * KB, inUse: 0, unchecked: 2 });
    assert.deepEqual(await clearStoredModels(page), { freed: 3 * KB, inUse: 0, unchecked: 2, failed: 0 });
    assert.ok(await getCached(K1));
    assert.ok(await getCached(K3));

    const release = await takeStoredModel(opfs.env({}).locks, K1);
    await getCached(K1); // opened again by this version
    release?.();
    await setImmediate();
    assert.equal((await clearStoredModels(page)).freed, 2 * KB);
    assert.equal(await getCached(K1), null);
  });

  it('deletes nothing in a browser without Web Locks', async () => {
    const opfs = new FolderOpfs(), owner = {};
    await streamedVisit(opfs, A);
    opfs.seedCopy(copyOf(K1), 8 * KB);
    await cachedVisit(opfs, K1);
    opfs.withoutLocks.add(owner);
    const page = opfs.env(owner);
    assert.equal((await measureStoredModels(page)).free, 0);
    assert.deepEqual(await clearStoredModels(page), { freed: 0, inUse: 0, unchecked: 3, failed: 0 });
    assert.deepEqual([opfs.folders.size, opfs.copies.size], [1, 1]);
    assert.ok(await getCached(K1));
  });

  it('deletes the others when some data cannot be deleted, and counts only what is gone', async () => {
    const opfs = new FolderOpfs(), page = opfs.env({});
    await streamedVisit(opfs, A);
    opfs.seed(B, 4 * KB, 1);
    opfs.seedCopy(copyOf(K1), 8 * KB);
    opfs.seedCopy(copyOf(K2), 8 * KB);
    await cachedVisit(opfs, K1);
    const all = (await measureStoredModels(page)).free;
    opfs.onRemove = path => {
      if (path.endsWith(`m_${B}/manifest.json`) || path.endsWith(`${copyOf(K1)}/meta.bin`)) throw new Error('refused');
    };
    // Of the first copy only `gpu.bin` is gone.
    assert.deepEqual(await clearStoredModels(page), { freed: all - 4 * KB - 6 * KB, inUse: 0, unchecked: 0, failed: 2 });
    assert.deepEqual([opfs.keys(), [...opfs.copies.keys()], await getCached(K1)], [[B], [copyOf(K1)], null]);
  });

  it('a store that cannot be read does not stop the others', async () => {
    const opfs = new FolderOpfs(), page = opfs.env({});
    await streamedVisit(opfs, A);
    await cachedVisit(opfs, K1);
    opfs.seedCopy(copyOf(K2), 8 * KB);
    opfs.onList = path => { if (path === 'ifc-lite-opfs/') throw new Error('unreadable'); };
    assert.equal((await measureStoredModels(page)).unchecked, 1);
    const result = await clearStoredModels(page);
    assert.deepEqual([result.failed, opfs.folders.size, opfs.copies.size, await getCached(K1)], [1, 0, 1, null]);
  });

  it('touches nothing else: settings, reviews, layers, rooms with unsaved edits, unknown files', async () => {
    const opfs = new FolderOpfs(), page = opfs.env({});
    await streamedVisit(opfs, A);
    await cachedVisit(opfs, K1);
    opfs.seedCopy(copyOf(K1), 8 * KB);
    const file = () => ({ bytes: Uint8Array.of(7), padding: 0, date: 1 });
    opfs.copies.set('manifest.json', file());
    opfs.copies.set('foreign', new Map([['gpu.bin', file()]]));
    opfs.seedCopy(copyOf(K2), 8 * KB, ['gpu.bin', 'notes.txt']);
    opfs.folders.set('notes', new Map([['a.txt', file()]]));
    opfs.root.set('other-app', new Map([['b.txt', file()]]));
    const kept = ['ifc-lite-user-content', 'ifc-lite-layer-store', 'ifc-lite-flow-checkpoints', 'ifc-lite-drawing2d-dxf', 'ifc-lite-file-cache', 'ifc-lite-room-1'];
    for (const name of kept) {
      const db = await openDb(name);
      await ask(db.transaction('data', 'readwrite').objectStore('data').put(`edit in ${name}`, 'entry'));
      db.close();
    }
    localStorage.setItem('ifc-lite-theme', 'dark');

    assert.equal((await clearStoredModels(page)).failed, 0);
    assert.deepEqual([...opfs.root.keys()].sort(), ['ifc-lite-opfs', 'ifc-lite-unbounded-v1', 'other-app']);
    assert.deepEqual([...opfs.copies.keys()].sort(), [copyOf(K2), 'foreign', 'manifest.json'].sort());
    assert.deepEqual([...opfs.folders.keys()], ['notes']);
    assert.deepEqual([localStorage.length, localStorage.getItem('ifc-lite-theme')], [1, 'dark']);
    // New connections, as after a reload.
    for (const name of kept) {
      const db = await openDb(name);
      assert.equal(await ask(db.transaction('data').objectStore('data').get('entry')), `edit in ${name}`);
      db.close();
    }
  });

  it('takes the deleted copies off the list for fast reopening', async t => {
    const opfs = new FolderOpfs(), page = opfs.env({});
    opfs.seedCopy(copyOf(K1), 8 * KB);
    opfs.seedCopy(copyOf(K2), 8 * KB);
    await hold(opfs, OPFS_GENERATION_LOCK_PREFIX + copyOf(K2));
    const listed = Object.fromEntries([K1, K2].map(key => [key, { key, dirName: copyOf(key) } as OpfsManifestEntry]));
    const deleted: unknown[] = [];
    class ListWorker {
      onmessage: ((event: { data: unknown }) => void) | null = null;
      postMessage({ id, kind, ...rest }: { id: number; kind: string; key?: string }) {
        if (kind === 'deleteEntry') { deleted.push(rest); delete listed[rest.key!]; }
        queueMicrotask(() => this.onmessage?.({ data: { id, kind: 'manifest', ok: true, manifest: { version: 3, entries: { ...listed } } } }));
      }
      terminate() {}
    }
    const own = (['Worker', 'navigator'] as const).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
    t.after(() => {
      for (const [name, before] of own) if (before) Object.defineProperty(globalThis, name, before); else Reflect.deleteProperty(globalThis, name);
    });
    Object.defineProperty(globalThis, 'Worker', { configurable: true, value: ListWorker });
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: page });
    await clearStoredModels();
    assert.deepEqual(deleted, [{ key: K1, expectedDirName: copyOf(K1) }]);
  });
});

it('#14851 one file has one lock, whatever the load options', () => {
  assert.equal(storedModelLock('ifc-1001-ab1-v1-m0'), storedModelLock('ifc-1001-ab1-v2-m1-fast'));
  assert.notEqual(storedModelLock(K1), storedModelLock(K2));
});
