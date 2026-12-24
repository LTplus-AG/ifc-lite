/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { installCacheSizesWorker } from '../../test/cache-sizes-worker.js';
import { FolderOpfs } from '../../test/folder-opfs.js';
import { indexStreamed, MemoryStorageWorker, STREAMED } from '../../test/memory-opfs.js';
import { clearCache, getCached, setCached } from '../../services/ifc-cache.js';
import { entryDirName, OPFS_GENERATION_LOCK_PREFIX, OPFS_SNAPSHOT_FORMAT_VERSION, type OpfsManifestEntry } from '../../services/opfs-cache/opfs-format.js';
import { storedModelLock, takeStoredModel } from '../../services/stored-model-lock.js';
import { OpfsStorageClient } from '../unbounded/opfs-storage-client.js';
import { UNBOUNDED_OPFS_ROOT_DIR } from '../unbounded/opfs-storage-host.js';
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

/** Joins the page to the real worker module, which `useWorker` starts. */
let toWorker: ((event: { data: unknown }) => void) | undefined;
let workerPage: StorageWorker | undefined;
class StorageWorker {
  onmessage?: (event: { data: unknown }) => void;
  constructor() { workerPage = this; }
  postMessage(data: unknown) { toWorker!({ data: structuredClone(data) }); }
  terminate() {}
}

let removeWorker: () => void;
beforeEach(async () => { await clearCache(); localStorage.clear(); removeWorker = installCacheSizesWorker(); });
afterEach(() => removeWorker());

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

  /** The page's own storage worker, on the files of `opfs`. */
  async function useWorker(t: TestContext, opfs: FolderOpfs): Promise<void> {
    const page = opfs.env({});
    const globals = {
      Worker: StorageWorker, navigator: page, postMessage: (data: unknown) => workerPage?.onmessage?.({ data }),
      self: { addEventListener: (_type: string, listener: typeof toWorker) => { toWorker = listener; } },
    };
    const before = Object.keys(globals).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
    t.after(() => {
      for (const [name, own] of before) if (own) Object.defineProperty(globalThis, name, own); else Reflect.deleteProperty(globalThis, name);
    });
    for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { configurable: true, value });
    if (!toWorker) await import('../../services/opfs-cache/opfs-io.worker.js');
    workerPage?.onmessage?.({ data: { kind: 'manifestInvalidated' } }); // the page has not read the list yet
  }
  const file = (text: string) => ({ bytes: new TextEncoder().encode(text), padding: 0, date: 1 });
  const list = (keys: string[]) => file(JSON.stringify({ version: OPFS_SNAPSHOT_FORMAT_VERSION, entries: Object.fromEntries(keys.map(key => [key, {
    key, dirName: copyOf(key), fileName: 'model.ifc', optionsKey: 'o', headHash: 'h', sampledFingerprint: 's', sceneSnapshotKey: 'p',
    lastModified: 1, fileSize: 1, totalBytes: 8 * KB, createdAt: 1, lastAccessedAt: 1,
  } satisfies OpfsManifestEntry])) }));
  const listed = (opfs: FolderOpfs): string[] =>
    Object.keys((JSON.parse(new TextDecoder().decode((opfs.copies.get('manifest.json') as ReturnType<typeof file>).bytes)) as { entries: object }).entries);

  it('takes the deleted copies off the list for fast reopening, and only those', async t => {
    const opfs = new FolderOpfs();
    for (const key of [K1, K2]) opfs.seedCopy(copyOf(key), 8 * KB);
    opfs.copies.set('manifest.json', list([K1, K2]));
    await hold(opfs, OPFS_GENERATION_LOCK_PREFIX + copyOf(K2));
    await useWorker(t, opfs);
    assert.deepEqual(await clearStoredModels(), { freed: 8 * KB, inUse: 1, unchecked: 0, failed: 0 });
    assert.deepEqual([listed(opfs), opfs.copies.has(copyOf(K1)), opfs.copies.has(copyOf(K2))], [[K2], false, true]);
  });

  it('removes no other folder when the list for fast reopening cannot be read', async t => {
    const opfs = new FolderOpfs();
    for (const key of [K1, K2]) opfs.seedCopy(copyOf(key), 8 * KB);
    opfs.seedCopy(copyOf(K3), 8 * KB, ['gpu.bin', 'notes.txt']);
    opfs.copies.set('foreign', new Map([['notes.txt', file('mine')]]));
    opfs.copies.set('manifest.json', file('{"version":1,"entries":{}}'));
    await hold(opfs, storedModelLock(K2)); // its file is open, but nobody reads this copy
    await useWorker(t, opfs);
    assert.deepEqual(await clearStoredModels(), { freed: 8 * KB, inUse: 1, unchecked: 1, failed: 1 }, 'the list may still name the file');
    assert.deepEqual([...opfs.copies.keys()].sort(), [copyOf(K2), copyOf(K3), 'foreign', 'manifest.json'].sort());
    assert.equal(new TextDecoder().decode((opfs.copies.get('manifest.json') as ReturnType<typeof file>).bytes), '{"version":1,"entries":{}}');
  });

  for (const [fault, break_] of [
    ['written', (opfs: FolderOpfs) => { opfs.quota = 0; }],
    ['read', (opfs: FolderOpfs) => { Object.defineProperty(opfs.copies.get('manifest.json'), 'bytes', { get() { throw new Error('refused'); } }); }],
  ] as const) it(`says that something stayed when the list, which names the file, cannot be ${fault}`, async t => {
    const opfs = new FolderOpfs();
    opfs.seedCopy(copyOf(K1), 8 * KB);
    opfs.copies.set('manifest.json', list([K1]));
    await useWorker(t, opfs);
    break_(opfs);
    assert.deepEqual(await clearStoredModels(), { freed: 8 * KB, inUse: 0, unchecked: 0, failed: 1 });
    assert.equal(opfs.copies.has(copyOf(K1)), false);
  });

  it('says what is true when a file of a copy could not be deleted: nothing is tried again behind the result', async t => {
    const opfs = new FolderOpfs();
    opfs.seedCopy(copyOf(K1), 8 * KB);
    opfs.copies.set('manifest.json', list([K1]));
    let refusals = 0;
    opfs.onRemove = path => { if (path.endsWith('/meta.bin') && !refusals++) throw new Error('refused'); };
    await useWorker(t, opfs);
    assert.deepEqual(await clearStoredModels(), { freed: 2 * KB, inUse: 0, unchecked: 0, failed: 1 });
    assert.deepEqual([listed(opfs), (await measureStoredModels()).used], [[], 6 * KB], 'the rest is still there, and no longer listed');
    assert.deepEqual(await clearStoredModels(), { freed: 6 * KB, inUse: 0, unchecked: 0, failed: 0 });
    assert.deepEqual([...opfs.copies.keys()], ['manifest.json']);
  });

  it('counts a folder created under a lock while folders are being listed as in use', async () => {
    const opfs = new FolderOpfs(), page = opfs.env({});
    await streamedVisit(opfs, A);
    const idleBytes = opfs.usage(opfs.folders);
    const releases: Array<() => void> = [];
    opfs.onList = async path => {
      if (releases.length || path !== `${UNBOUNDED_OPFS_ROOT_DIR}/`) return;
      releases.push(await hold(opfs, `ifc-lite:unbounded:m_${B}`));
      opfs.seed(B, 4 * KB, 10);
    };
    try {
      const space = await measureStoredModels(page);
      assert.equal(releases.length, 1, 'another tab locked and created the folder while listing');
      assert.deepEqual(space, { used: idleBytes + 4 * KB, free: idleBytes, inUse: 1, unchecked: 0 });
    } finally {
      for (const stop of releases) stop();
    }
  });
});

it('#14851 one file has one lock, whatever the load options', () => {
  assert.equal(storedModelLock('ifc-1001-ab1-v1-m0'), storedModelLock('ifc-1001-ab1-v2-m1-fast'));
  assert.notEqual(storedModelLock(K1), storedModelLock(K2));
});
