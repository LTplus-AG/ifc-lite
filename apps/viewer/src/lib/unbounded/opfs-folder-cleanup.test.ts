/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '../../test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import type { Renderer } from '@ifc-lite/renderer';
import { FolderOpfs } from '../../test/folder-opfs.js';
import { indexStreamed, MemoryStorageWorker, STREAMED } from '../../test/memory-opfs.js';
import { checkStorageAndMakeRoom } from './opfs-admission.js';
import { OpfsStorageClient } from './opfs-storage-client.js';
import { isStorageLost } from './opfs-storage-error.js';
import type { SignOfLife } from './opfs-storage-host.js';
import { UnboundedSessionCoordinator } from './unbounded-coordinator.js';
import type { UnboundedPreAdmissionError } from './unbounded-layer-binding.js';
import { streamingFileKey } from './unbounded-warm-index.js';

const GIB = 1024 ** 3, HALF_GIB = GIB / 2;
const key = (name: string) => Buffer.from(name).toString('hex').padEnd(64, '0');
const [A, B, C, D, NEW] = ['a', 'b', 'c', 'd', 'new'].map(key) as [string, string, string, string, string];
const tile = (byte: number) => new Uint8Array(4).fill(byte).buffer;

function tab(opfs: FolderOpfs, { old = false } = {}) {
  const owner = new MemoryStorageWorker(new Proxy(opfs, {
    get(target, name) {
      if (name === 'host') return (worker: object, alive?: SignOfLife) => { if (old) target.withoutLocks.add(worker); return target.host(worker, alive); };
      const value: unknown = Reflect.get(target, name);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }));
  return new OpfsStorageClient(undefined, owner);
}
const reopen = (client: OpfsStorageClient, name: string) => client.checkWarm(name, STREAMED.fileSize, STREAMED.lastModified);
async function settled() { for (let i = 0; i < 50; i++) await setImmediate(); }

/** A visit that stored one tile of file `name`, and is over. */
async function visit(opfs: FolderOpfs, name: string): Promise<void> {
  const client = tab(opfs);
  await indexStreamed(client, 3, name);
  await client.writeCachedTile(1, tile(1), true);
  client.dispose();
}
/** Let a real folder weigh more. */
function pad(opfs: FolderOpfs, name: string, bytes: number): void {
  const file = (opfs.folders.get(`m_${name}`) as Map<string, { padding: number }>).get('blocks.bin')!;
  file.padding = bytes;
}

/** A new file is indexed, which is when the limit for all folders is looked at. */
async function indexNew(opfs: FolderOpfs, name = NEW): Promise<void> {
  const client = tab(opfs);
  await indexStreamed(client, 3, name);
  await settled();
  client.dispose();
}
const filesOf = (opfs: FolderOpfs, name: string) => [...(opfs.folders.get(`m_${name}`) as Map<string, unknown>).keys()];

const before = ['storage', 'locks'].map(name => [name, Object.getOwnPropertyDescriptor(navigator, name)] as const);
const worker = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
afterEach(() => {
  for (const [name, own] of before) {
    if (own) Object.defineProperty(navigator, name, own);
    else Reflect.deleteProperty(navigator, name);
  }
  if (worker) Object.defineProperty(globalThis, 'Worker', worker);
  else Reflect.deleteProperty(globalThis, 'Worker');
});

/** What the page sees of the browser's storage. */
function installPage(opfs: FolderOpfs): void {
  const page = opfs.env({});
  for (const name of ['storage', 'locks'] as const) Object.defineProperty(navigator, name, { configurable: true, value: page[name] });
}
/** The storage check of a load of file `name`, which needs 512 MiB: true when it may go on, else the reason why not. */
async function check(opfs: FolderOpfs, name: string, client = tab(opfs)): Promise<true | string> {
  installPage(opfs);
  const { supported, reason } = await checkStorageAndMakeRoom(client, name, 1);
  return supported || String(reason);
}

describe('stored folders of streamed files (#14767)', () => {
  it('removes the folders opened longest ago above the limit and keeps the newest', async () => {
    const opfs = new FolderOpfs();
    opfs.seed(A, 3 * GIB, 30); opfs.seed(B, 3 * GIB, 10); opfs.seed(C, 3 * GIB, 20); opfs.seed(D, 2 * GIB, 40);
    await indexNew(opfs);
    assert.deepEqual(opfs.keys(), [A, C, D, NEW].sort());
    opfs.seed(B, 3 * GIB, 50);
    await indexNew(opfs);
    assert.deepEqual(opfs.keys(), [A, B, D, NEW].sort(), 'C is the oldest now');
  });

  it('removes nothing below the limit, nor before the new file is indexed', async () => {
    const opfs = new FolderOpfs();
    opfs.seed(A, 5 * GIB, 10); opfs.seed(B, 4.9 * GIB, 20);
    await indexNew(opfs);
    assert.deepEqual(opfs.keys(), [A, B, NEW].sort());
    opfs.seed(C, 5 * GIB, 30);
    const failed = tab(opfs);
    await failed.makeRoom(D, HALF_GIB);
    await failed.checkWarm(D, STREAMED.fileSize, STREAMED.lastModified);
    await failed.beginCold(D);
    await failed.invalidate(D);
    await settled();
    failed.dispose();
    assert.deepEqual(opfs.keys(), [A, B, C, D, NEW].sort(), 'a load that fails costs nobody their data');
  });

  it('starts an index without asking a second time how much room there is (#14797)', async () => {
    const opfs = new FolderOpfs(), env = opfs.env.bind(opfs);
    let silent = false;
    opfs.env = owner => {
      const { storage, locks } = env(owner);
      return { storage: Object.assign(storage, { estimate: silent ? () => new Promise<never>(() => {}) : storage.estimate }), locks };
    };
    assert.equal(await check(opfs, NEW), true);
    silent = true;
    const client = tab(opfs);
    let begun = false;
    void client.beginCold(NEW).then(() => { begun = true; });
    await settled();
    client.dispose();
    assert.equal(begun, true);
  });

  it('removes nothing for the limit when the open files alone are above it', async () => {
    const opfs = new FolderOpfs();
    await visit(opfs, A);
    const open = tab(opfs);
    assert.equal((await reopen(open, A)).hit, true);
    pad(opfs, A, 11 * GIB); opfs.seed(B, GIB, 10);
    await indexNew(opfs);
    assert.deepEqual(opfs.keys(), [A, B, NEW].sort());
  });

  it('counts opening a stored file as use, and an unfinished folder as the least useful', async () => {
    const opfs = new FolderOpfs();
    for (const name of [A, B, C]) await visit(opfs, name);
    const again = tab(opfs);
    assert.equal((await reopen(again, A)).hit, true);
    await settled();
    again.dispose();
    const stopped = tab(opfs);
    await stopped.checkWarm(D, 1, 1);
    await stopped.beginCold(D);
    await stopped.finalizeCold(null as never).catch(() => {});
    stopped.dispose();
    for (const name of [A, B, C]) pad(opfs, name, 3.3 * GIB);
    (opfs.folders.get(`m_${D}`) as Map<string, { padding: number }>).get('props.sst')!.padding = 2 * GIB;
    await indexNew(opfs);
    assert.deepEqual(opfs.keys(), [A, B, C, NEW].sort(), 'D has no finished index');
    opfs.seed(D, 3 * GIB, 1_000_000);
    await indexNew(opfs);
    assert.deepEqual(opfs.keys(), [A, C, D, NEW].sort(), 'A was opened again after B');
  });

  for (const old of [false, true]) {
    it(`keeps the folder of a model that is open in another tab${old ? ' of an older viewer' : ''}`, async () => {
      const opfs = new FolderOpfs();
      await visit(opfs, A);
      const second = tab(opfs, { old });
      assert.equal((await reopen(second, A)).hit, true);
      await settled();
      pad(opfs, A, 9 * GIB); opfs.seed(B, 2 * GIB, 1_000_000);
      const files = filesOf(opfs, A);
      await indexNew(opfs);
      assert.deepEqual(opfs.keys(), [A, NEW].sort(), 'the other folder goes instead');
      assert.deepEqual(filesOf(opfs, A), files);
      assert.deepEqual(await second.readCachedTile(1), tile(1));
      assert.equal(await second.writeCachedTile(2, tile(2), true), true);
      second.dispose();
      const third = tab(opfs);
      assert.equal((await reopen(third, A)).hit, true);
      assert.deepEqual(await third.readCachedTile(2), tile(2));
      third.dispose();
      opfs.seed(B, 2 * GIB, 1_000_000);
      await indexNew(opfs);
      assert.deepEqual(opfs.keys(), [B, NEW].sort(), 'closed, it can go');
    });

    it(`keeps the folder a scan is filling${old ? ' in an older viewer' : ''}`, async () => {
      const opfs = new FolderOpfs();
      const scan = tab(opfs, { old });
      await scan.checkWarm(A, STREAMED.fileSize, STREAMED.lastModified);
      await scan.beginCold(A);
      const files = filesOf(opfs, A);
      (opfs.folders.get(`m_${A}`) as Map<string, { padding: number }>).get('props.sst')!.padding = 9 * GIB;
      opfs.seed(B, 2 * GIB, 1_000_000);
      await indexNew(opfs);
      assert.deepEqual(opfs.keys(), [A, NEW].sort());
      assert.deepEqual(filesOf(opfs, A), files);
    });
  }

  it('keeps the folder of a load that has only looked at it so far', async () => {
    const opfs = new FolderOpfs();
    opfs.seed(A, 11 * GIB, 10); // its manifest is not readable: a miss, and the scan starts later
    const starting = tab(opfs);
    assert.equal((await reopen(starting, A)).hit, false);
    await indexNew(opfs);
    assert.deepEqual(opfs.keys(), [A, NEW].sort());
    await indexStreamed(starting, 3, A);
    assert.equal(await starting.writeCachedTile(1, tile(1), true), true);
  });

  it('keeps a folder that another tab opens while others are being removed', async () => {
    const opfs = new FolderOpfs();
    opfs.seed(A, GIB, 10); opfs.seed(B, 10 * GIB, 20); // A alone is not enough
    const starting = tab(opfs);
    let looked = false;
    opfs.onRemove = async () => {
      if (looked) return;
      looked = true;
      await reopen(starting, B);
    };
    await indexNew(opfs);
    assert.deepEqual(opfs.keys(), [B, NEW].sort());
    assert.ok(looked);
  });

  it('indexes a file again instead of reading a folder that another tab is removing', async t => {
    const opfs = new FolderOpfs();
    await visit(opfs, A);
    pad(opfs, A, 11 * GIB);
    // The other tab holds the folder and gets no answer from the browser for a long time.
    let goOn = () => {};
    opfs.onRemove = () => new Promise<void>(resolve => { goOn = resolve; });
    const remover = tab(opfs);
    await indexStreamed(remover, 3, NEW);
    await settled();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const client = tab(opfs);
    const opened = reopen(client, A);
    await settled();
    t.mock.timers.tick(5_000);
    assert.equal((await opened).hit, false, 'its files can go at any moment');
    await indexStreamed(client, 3, A);
    await client.writeCachedTile(1, tile(5), true);
    opfs.onRemove = undefined;
    goOn();
    await settled();
    assert.deepEqual(opfs.keys(), [NEW], 'the other tab has finished removing it');
    assert.deepEqual(await client.readCachedTile(1), tile(5), 'the open model has lost nothing');
    assert.deepEqual((await client.lookupGuid(1, 1)), [1001]);
    client.dispose();
    remover.dispose();
    t.mock.timers.reset();
    // The replacement is of no use to a later visit, so it goes first.
    const spare = [...opfs.folders.keys()].filter(name => name.startsWith('x_'));
    assert.equal(spare.length, 1);
    opfs.seed(B, 10 * GIB, 1);
    (opfs.folders.get(spare[0]!) as Map<string, { padding: number }>).get('blocks.bin')!.padding = GIB;
    await indexNew(opfs);
    assert.ok(!opfs.folders.has(spare[0]!));
  });

  it('removes only as much as needed when two tabs make room at once', async () => {
    const opfs = new FolderOpfs();
    opfs.quota = 9 * GIB;
    opfs.seed(A, 3 * GIB, 10); opfs.seed(B, 3 * GIB, 20); opfs.seed(C, 3 * GIB, 30);
    await Promise.all([tab(opfs).makeRoom(NEW, HALF_GIB), tab(opfs).makeRoom(D, HALF_GIB)]);
    assert.deepEqual(opfs.keys(), [B, C].sort());
  });

  it('makes room when the storage is nearly full, but never for a file that cannot fit', async () => {
    const opfs = new FolderOpfs();
    opfs.quota = 3 * GIB;
    opfs.root.set('ifc-lite-opfs', new Map([['x', { bytes: new Uint8Array(1), padding: GIB, date: 1 }]]));
    opfs.seed(A, GIB, 10); opfs.seed(B, 0.9 * GIB, 20);
    await tab(opfs).makeRoom(NEW, 2.5 * GIB);
    assert.deepEqual(opfs.keys(), [A, B].sort(), 'nothing helps, so nothing goes');
    await tab(opfs).makeRoom(NEW, HALF_GIB);
    assert.deepEqual(opfs.keys(), [B]);
    assert.ok(opfs.quota - opfs.usage() >= HALF_GIB);
    // B itself is in the way of opening B: it is indexed again.
    opfs.seed(B, 1.9 * GIB, 20);
    await tab(opfs).makeRoom(B, HALF_GIB);
    assert.deepEqual(opfs.keys(), []);
    assert.deepEqual([...opfs.root.keys()].sort(), ['ifc-lite-opfs', 'ifc-lite-unbounded-v1']);
    assert.ok(opfs.usage() > GIB, 'other data of the viewer is left alone');
  });

  it('makes room in a full storage that the browser does not report', async () => {
    const opfs = new FolderOpfs();
    opfs.hidesQuota = true;
    opfs.seed(A, 0.6 * GIB, 10); opfs.seed(B, 0.6 * GIB, 20); opfs.seed(C, 0.6 * GIB, 30);
    opfs.quota = opfs.usage() + 1;
    assert.equal(await check(opfs, NEW), true);
    await tab(opfs).makeRoom(NEW, HALF_GIB);
    assert.deepEqual(opfs.keys(), [A, B, C].sort(), 'no write has been refused');
    opfs.quota = opfs.usage();
    await tab(opfs).makeRoom(NEW, 2 * GIB);
    assert.deepEqual(opfs.keys(), [A, B, C].sort(), 'not enough, so nothing goes');
    assert.equal(await check(opfs, NEW), true);
    assert.deepEqual(opfs.keys(), [B, C].sort(), 'only as much as is missing');
    assert.deepEqual([...opfs.root.keys()], ['ifc-lite-unbounded-v1']);
  });

  it('removes other folders before the finished index of the file being opened, and that one only when it must', async () => {
    for (const hidesQuota of [true, false]) {
      const opfs = new FolderOpfs();
      opfs.hidesQuota = hidesQuota;
      for (const name of [A, B]) {
        await visit(opfs, name);
        pad(opfs, name, 0.6 * GIB);
      }
      opfs.quota = opfs.usage();
      const client = tab(opfs);
      assert.equal(await check(opfs, A, client), true);
      assert.deepEqual(opfs.keys(), [A], 'B goes, although it was opened later');
      assert.equal((await reopen(client, A)).hit, true);
      client.dispose();
      opfs.quota = opfs.usage();
      assert.equal(await check(opfs, A), true);
      assert.deepEqual(opfs.keys(), [], 'the file would be refused with it');
    }
  });

  it('never touches a folder with anything in it that the viewer cannot build again', async () => {
    const opfs = new FolderOpfs();
    opfs.seed(A, 9 * GIB, 10, ['manifest.json', 'notes.json', 'props.sst']);
    opfs.seed(B, 9 * GIB, 10);
    (opfs.folders.get(`m_${B}`) as Map<string, unknown>).set('reviews', new Map());
    opfs.seed('other', 9 * GIB, 10);
    opfs.seed(C, 9 * GIB, 10);
    opfs.quota = opfs.usage();
    await tab(opfs).makeRoom(NEW, HALF_GIB);
    assert.deepEqual(opfs.keys(), [A, B, 'other'].sort());
    assert.deepEqual(filesOf(opfs, A), ['manifest.json', 'notes.json', 'props.sst']);
  });

  it('never leaves a folder that reads as complete when removing it stops halfway', async () => {
    for (let steps = 0; ; steps++) {
      const opfs = new FolderOpfs();
      await visit(opfs, A);
      pad(opfs, A, 9 * GIB);
      opfs.quota = opfs.usage();
      let left = steps;
      opfs.onRemove = () => { if (left-- === 0) throw new Error('the tab crashed'); };
      await tab(opfs).makeRoom(NEW, HALF_GIB);
      opfs.onRemove = undefined;
      opfs.quota = 100 * GIB;
      const done = opfs.keys().length === 0;
      const next = tab(opfs);
      const { hit } = await reopen(next, A);
      assert.equal(hit, steps === 0, `after ${steps} steps`);
      if (hit) assert.deepEqual(await next.readCachedTile(1), tile(1));
      else {
        // It opens as if for the first time.
        await indexStreamed(next, 3, A);
        assert.equal(await next.readCachedTile(1), null);
        await next.writeCachedTile(1, tile(7), true);
        next.dispose();
        const later = tab(opfs);
        assert.equal((await reopen(later, A)).hit, true);
        assert.deepEqual(await later.readCachedTile(1), tile(7));
      }
      if (done) { assert.ok(steps > 10); break; }
    }
  });

  it('opens the file when old folders cannot be removed, or when the browser never answers', async t => {
    const opfs = new FolderOpfs();
    opfs.seed(A, 9 * GIB, 10);
    opfs.quota = opfs.usage() + GIB / 4;
    opfs.onRemove = () => { throw new Error('not now'); };
    const client = tab(opfs);
    await client.makeRoom(NEW, HALF_GIB);
    await indexStreamed(client, 3, NEW);
    client.dispose();
    opfs.onRemove = () => new Promise(() => {});
    t.mock.timers.enable({ apis: ['setTimeout'] });
    opfs.onLock = name => { if (name.includes('cleanup')) throw new Error('not now'); };
    await tab(opfs).makeRoom(NEW, HALF_GIB);
    opfs.onLock = undefined;
    const waiting = tab(opfs);
    const loaded = waiting.makeRoom(NEW, HALF_GIB).then(() => reopen(waiting, NEW));
    await settled();
    t.mock.timers.tick(5_000);
    assert.equal((await loaded).hit, true);
  });

  it('makes room after a scan ran out of space, so that the next try works', async () => {
    const opfs = new FolderOpfs();
    opfs.seed(A, 0.3 * GIB, 10); opfs.seed(B, 0.3 * GIB, 20); opfs.seed(C, 0.3 * GIB, 30);
    opfs.quota = opfs.usage() + 10; // less than the estimate had promised
    const first = tab(opfs);
    await assert.rejects(indexStreamed(first, 3, NEW), { message: 'QuotaExceededError' });
    await first.invalidate(NEW);
    first.dispose();
    assert.deepEqual(opfs.keys(), [C, NEW].sort(), 'no more than the file needs');
    await indexStreamed(tab(opfs), 3, NEW);
  });

  it('frees as much as the check asks for when the file has a finished index and the storage is full', async () => {
    const opfs = new FolderOpfs();
    await visit(opfs, A);
    pad(opfs, A, GIB);
    opfs.seed(B, GIB / 32, 10); opfs.seed(C, 0.6 * GIB, 20);
    opfs.quota = opfs.usage();
    assert.equal(await check(opfs, A), true);
    assert.deepEqual(opfs.keys(), [A], 'its own index stays');
    opfs.seed(B, GIB / 32, 10);
    opfs.quota = opfs.usage();
    const held = tab(opfs);
    assert.equal((await reopen(held, A)).hit, true);
    assert.equal(await check(opfs, NEW), 'insufficient-disk-quota');
    assert.deepEqual(opfs.keys(), [A, B].sort(), 'B alone is not enough');
  });

  for (const scan of [false, true]) {
    it(`removes one folder when two tabs find the storage full at the same time${scan ? ', during a scan' : ''}`, async () => {
      const opfs = new FolderOpfs();
      opfs.hidesQuota = true;
      for (const [name, date] of [[A, 10], [B, 20], [C, 30]] as const) opfs.seed(name, 0.6 * GIB, date);
      opfs.quota = opfs.usage() + (scan ? 10 : 0);
      const load = scan ? (name: string) => assert.rejects(indexStreamed(tab(opfs), 3, name), { message: 'QuotaExceededError' }) : (name: string) => check(opfs, name);
      const results = await Promise.all([load(D), load(NEW)]);
      if (!scan) assert.deepEqual(results, [true, true]);
      await settled();
      assert.deepEqual(opfs.keys().filter(name => name !== D && name !== NEW), [B, C].sort());
    });
  }

  it('counts what a removal that stopped halfway has freed', async () => {
    const opfs = new FolderOpfs();
    opfs.seed(A, GIB, 10, ['manifest.json', 'blocks.bin', 'props.sst']); opfs.seed(B, GIB, 20);
    opfs.quota = opfs.usage();
    opfs.onRemove = path => { if (path.endsWith('blocks.bin')) throw new Error('not now'); };
    assert.equal(await check(opfs, NEW), true);
    assert.deepEqual(filesOf(opfs, A), ['blocks.bin']);
    assert.deepEqual(opfs.keys(), [A, B].sort());
  });

  it('never uses a folder without its lock', async () => {
    const opfs = new FolderOpfs();
    await visit(opfs, A);
    opfs.onLock = (name, shared) => { if (shared && name.includes(A)) throw new Error('not now'); };
    const client = tab(opfs);
    assert.equal((await reopen(client, A)).hit, false, 'another tab may remove it');
    const files = filesOf(opfs, A);
    await indexStreamed(client, 3, A);
    assert.deepEqual(filesOf(opfs, A), files);
    assert.equal(opfs.folders.size, 2, 'it has a folder of its own');
    opfs.onLock = (_, shared) => { if (shared) throw new Error('not now'); };
    await assert.rejects(indexStreamed(tab(opfs), 3, B), isStorageLost);
    assert.equal(opfs.folders.size, 2);
  });

  it('goes on when the browser never answers a request for a lock', async t => {
    const opfs = new FolderOpfs();
    await visit(opfs, A);
    opfs.silentLocks = true;
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const opened = reopen(tab(opfs), A);
    for (let i = 0; i < 2; i++) { await settled(); t.mock.timers.tick(5_000); }
    assert.equal((await opened).hit, false);
  });

  it('decides again before each folder', async () => {
    const opfs = new FolderOpfs();
    for (const name of [A, B, C]) { await visit(opfs, name); pad(opfs, name, 0.3 * GIB); }
    opfs.quota = opfs.usage();
    let goOn = () => {};
    opfs.onRemove = () => new Promise<void>(resolve => { goOn = resolve; });
    const loading = check(opfs, NEW);
    await settled();
    const other = tab(opfs);
    assert.equal((await reopen(other, B)).hit, true);
    // The date of B, and that it is free again.
    opfs.quota += GIB;
    await settled();
    opfs.quota -= GIB;
    other.dispose();
    opfs.onRemove = undefined;
    goOn();
    assert.equal(await loading, true);
    assert.deepEqual(opfs.keys(), [B], 'C is the one opened longest ago now');
  });

  it('leaves a folder that was used after the clean-up had looked at it', async () => {
    const opfs = new FolderOpfs();
    opfs.seed(A, GIB, 10); opfs.seed(B, GIB, 20);
    opfs.quota = opfs.usage();
    opfs.onLock = (name, shared) => {
      if (!shared && name.includes(A)) (opfs.folders.get(`m_${A}`) as Map<string, { date: number }>).get('props.sst')!.date = 30;
    };
    assert.equal(await check(opfs, NEW), true);
    assert.deepEqual(opfs.keys(), [A]);
  });

  it('leaves a folder that another tab takes just before it', async () => {
    const opfs = new FolderOpfs();
    opfs.seed(A, GIB, 10); opfs.seed(B, GIB, 20);
    opfs.quota = opfs.usage();
    opfs.onLock = (name, shared) => {
      if (!shared && name.includes(A)) void opfs.env({}).locks.request(name, { mode: 'shared' }, () => new Promise(() => {}));
    };
    assert.equal(await check(opfs, NEW), true);
    assert.deepEqual(opfs.keys(), [A]);
  });

  it('removes nothing for a file that another tab has open or is just opening', async () => {
    const opfs = new FolderOpfs();
    opfs.seed(B, GIB, 10);
    for (const start of [() => visit(opfs, A), async () => { opfs.folders.delete(`m_${A}`); }]) {
      await start();
      const other = tab(opfs);
      await reopen(other, A);
      await settled();
      opfs.quota = opfs.usage();
      assert.equal(await check(opfs, A), 'insufficient-disk-quota');
      await tab(opfs).makeRoom(A, HALF_GIB);
      assert.ok(opfs.keys().includes(B), 'the files of A are locked, so it cannot open here');
      other.dispose();
    }
  });

  it('stops when another tab opens the same file while room is made for it', async () => {
    const opfs = new FolderOpfs();
    opfs.seed(A, 0.3 * GIB, 10); opfs.seed(B, 0.3 * GIB, 20);
    opfs.quota = opfs.usage();
    let goOn = () => {};
    opfs.onRemove = () => new Promise<void>(resolve => { goOn = resolve; });
    const loading = check(opfs, NEW);
    await settled();
    await reopen(tab(opfs), NEW);
    opfs.onRemove = undefined;
    goOn();
    assert.equal(await loading, 'insufficient-disk-quota');
    assert.ok(opfs.keys().includes(B), 'its files are locked now, so this load cannot open them');
    assert.ok(!opfs.keys().includes(A), 'A was begun');
  });

  for (const hidesQuota of [false, true]) {
    it(`opens a file for which another tab has just made room${hidesQuota ? ', with a full storage' : ''}`, async () => {
      const opfs = new FolderOpfs();
      opfs.hidesQuota = hidesQuota;
      opfs.seed(A, GIB, 10);
      opfs.quota = opfs.usage();
      opfs.onList = () => { opfs.folders.clear(); };
      assert.equal(await check(opfs, NEW), true, 'removed before this tab looked');
      opfs.onList = undefined;
      opfs.seed(A, GIB, 10);
      let goOn = () => {};
      opfs.onRemove = () => new Promise<void>(resolve => { goOn = resolve; });
      const first = check(opfs, D);
      await settled();
      const second = check(opfs, NEW);
      await settled();
      opfs.onRemove = undefined;
      goOn();
      assert.deepEqual(await Promise.all([first, second]), [true, true], 'still being removed when this tab looked');
    });
  }

  it('undoes a scan in time when the browser never lists the stored folders', async t => {
    const opfs = new FolderOpfs();
    opfs.seed(A, GIB, 10);
    opfs.quota = opfs.usage() + 10;
    opfs.onList = () => new Promise(() => {});
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const client = tab(opfs);
    await assert.rejects(indexStreamed(client, 3, NEW), { message: 'QuotaExceededError' });
    const undone = client.invalidate(NEW, 10_000).then(() => 'undone', (error: Error) => error.name);
    for (let i = 0; i < 2; i++) { await settled(); t.mock.timers.tick(5_000); }
    assert.equal(await undone, 'undone');
  });

  it('begins no removal once the load has gone on, wherever it was looking then', async t => {
    // Listed are all folders, A and B: for the plan, before the first removal, and A again under its lock.
    t.mock.timers.enable({ apis: ['setTimeout'] });
    for (let stopAt = 1; stopAt <= 7; stopAt++) {
      const opfs = new FolderOpfs();
      opfs.seed(A, GIB, 10); opfs.seed(B, GIB, 20);
      opfs.quota = opfs.usage();
      let goOn: (() => void) | undefined, looks = 0;
      opfs.onList = () => (++looks === stopAt ? new Promise<void>(resolve => { goOn = resolve; }) : undefined);
      const loading = tab(opfs).makeRoom(NEW, HALF_GIB);
      await settled();
      t.mock.timers.tick(5_000);
      await loading;
      assert.ok(goOn, `look ${stopAt}`);
      goOn();
      await settled();
      assert.deepEqual(opfs.keys(), [A, B].sort(), `look ${stopAt}`);
    }
  });

  it('removes no more folders once the load has gone on without them', async t => {
    const opfs = new FolderOpfs();
    opfs.seed(A, 0.3 * GIB, 10); opfs.seed(B, 0.3 * GIB, 20);
    opfs.quota = opfs.usage();
    let goOn = () => {};
    opfs.onRemove = () => new Promise<void>(resolve => { goOn = resolve; });
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const first = tab(opfs).makeRoom(NEW, HALF_GIB), second = tab(opfs).makeRoom(D, HALF_GIB);
    await settled();
    t.mock.timers.tick(5_000);
    await Promise.all([first, second]);
    opfs.onRemove = undefined;
    goOn();
    await settled();
    assert.deepEqual(opfs.keys(), [B], 'A was begun');
  });

  it('goes on when the browser has cleared the stored files itself (#14704)', async () => {
    const opfs = new FolderOpfs();
    await visit(opfs, A);
    const open = tab(opfs);
    assert.equal((await reopen(open, A)).hit, true);
    opfs.root.clear();
    opfs.quota = HALF_GIB / 2;
    const next = tab(opfs);
    await next.makeRoom(A, HALF_GIB);
    opfs.quota = 0;
    await next.makeRoom(A, HALF_GIB);
    opfs.quota = 100 * GIB;
    assert.equal((await reopen(next, A)).hit, false);
    await indexStreamed(next, 3, A);
    await settled();
    open.dispose();
    opfs.seed(B, 11 * GIB, 1);
    await indexNew(opfs);
    assert.deepEqual(opfs.keys(), [A, NEW].sort(), 'the folder made again is in use like any other');
  });

  it('removes nothing when a write is refused after the index is complete', async () => {
    const opfs = new FolderOpfs();
    const client = tab(opfs);
    await indexStreamed(client, 3, NEW);
    await client.writeCachedTile(1, tile(1));
    opfs.seed(A, GIB, 10); opfs.seed(B, GIB, 20);
    opfs.quota = opfs.usage() - 1000;
    await assert.rejects(client.flushManifest(), { message: 'QuotaExceededError' });
    await settled();
    assert.deepEqual(opfs.keys(), [A, B, NEW].sort());
  });
});

describe('opening a large file with little space left (#14767)', () => {
  let storage: MemoryStorageWorker;
  /** True when the load passed the storage check, else the reason why not. */
  async function admitted(opfs: FolderOpfs, fileBytes?: number, file = new File(['ISO-10303-21;'], 'new.ifc')): Promise<true | string> {
    installPage(opfs);
    Object.defineProperty(globalThis, 'Worker', { configurable: true, value: class { constructor() { return storage = new MemoryStorageWorker(opfs); } } });
    const renderer = { getGPUDevice: () => ({}), getExternalTileLayer: () => null } as unknown as Renderer;
    if (fileBytes) Object.defineProperty(file, 'size', { value: fileBytes });
    const session = new UnboundedSessionCoordinator(file, renderer);
    let passed = false, reason = '';
    const unused = () => { throw new Error('unexpected'); };
    await assert.rejects(session.start({
      onAdmitted: () => { passed = true; session.dispose(); },
      onProgress: unused, onReady: unused, onIndexComplete: unused, onWarning: unused, onError: unused,
    }), (error: UnboundedPreAdmissionError) => { reason = error.storage?.reason ?? ''; return true; });
    return passed || reason;
  }

  it('opens it after removing old folders, and still refuses it when that cannot help', async () => {
    const opfs = new FolderOpfs();
    opfs.quota = 2 * GIB;
    opfs.seed(A, GIB, 10); opfs.seed(B, 0.9 * GIB, 20);
    assert.equal(await admitted(opfs), true);
    assert.deepEqual(opfs.keys(), [B]);
    opfs.root.set('ifc-lite-opfs', new Map([['x', { bytes: new Uint8Array(1), padding: 1.6 * GIB, date: 1 }]]));
    opfs.seed(B, 0.05 * GIB, 20);
    assert.equal(await admitted(opfs), 'insufficient-disk-quota');
    assert.deepEqual(opfs.keys(), [B]);
  });

  it('removes nothing for a file that would still be refused, and does not even test the storage', async () => {
    const opfs = new FolderOpfs();
    opfs.quota = 10 * GIB;
    await visit(opfs, A);
    pad(opfs, A, 6 * GIB);
    const open = tab(opfs);
    assert.equal((await reopen(open, A)).hit, true);
    opfs.seed(B, 3 * GIB, 10);
    assert.equal(await admitted(opfs, 100 * GIB), 'insufficient-disk-quota', 'it needs 8 GiB, and 6 are in use');
    assert.deepEqual(opfs.keys(), [A, B].sort());
    assert.deepEqual(storage.received, ['isInUse'], 'only whether the file is open already (#14916)');
    open.dispose();
    assert.equal(await admitted(opfs, 100 * GIB), true, 'closed, the 6 can go');
    assert.deepEqual(opfs.keys(), []);
  });

  it('says that another tab has the file open and removes nothing for it, and makes room once it is closed (#14916)', async () => {
    const opfs = new FolderOpfs(), file = new File(['ISO-10303-21;'], 'open.ifc', { lastModified: 1 });
    opfs.quota = 2 * GIB;
    opfs.seed(A, 1.9 * GIB, 10);
    // Not through a client: that would count as this tab.
    const other = new MemoryStorageWorker(opfs), fileKey = await streamingFileKey(file);
    other.postMessage({ id: 1, kind: 'beginCold', key: fileKey, requiredBytes: 0 }, []);
    await settled();
    assert.equal(await admitted(opfs, undefined, file), 'already-open');
    assert.deepEqual(opfs.keys(), [A, fileKey].sort());
    other.terminate();
    assert.equal(await admitted(opfs, undefined, file), true, 'the question came after the room was made');
    assert.ok(!opfs.keys().includes(A));
  });

  it('removes nothing in a browser that cannot store the file anyway', async () => {
    const opfs = new FolderOpfs();
    opfs.quota = 2 * GIB;
    opfs.seed(A, 1.9 * GIB, 10);
    opfs.noSyncFiles = true;
    assert.equal(await admitted(opfs), 'sync-access-unsupported', 'more space would not help');
    assert.deepEqual(opfs.keys(), [A]);
  });

  it('opens it when not a byte can be written although the browser reports free space', async () => {
    const opfs = new FolderOpfs();
    opfs.hidesQuota = true;
    opfs.seed(A, GIB, 10); opfs.seed(B, GIB, 20);
    opfs.quota = opfs.usage();
    assert.equal(await admitted(opfs), true);
    assert.deepEqual(opfs.keys(), [B]);
    opfs.root.set('ifc-lite-opfs', new Map([['x', { bytes: new Uint8Array(1), padding: GIB, date: 1 }]]));
    opfs.seed(B, 0.1 * GIB, 20);
    opfs.quota = opfs.usage();
    assert.equal(await admitted(opfs, 3 * GIB), 'storage-full');
    assert.deepEqual(opfs.keys(), [B], 'removing it would not be enough');
  });

  it('does not test a full storage again when it could not look at the old folders', async () => {
    const opfs = new FolderOpfs();
    opfs.hidesQuota = true;
    opfs.seed(A, GIB, 10);
    opfs.quota = opfs.usage();
    opfs.onLock = name => { if (name.includes('cleanup')) throw new Error('not now'); };
    assert.equal(await admitted(opfs), 'storage-full');
    assert.deepEqual(storage.received, ['probeSyncAccessHandle', 'isInUse']);
    assert.deepEqual(opfs.keys(), [A]);
  });

  it('says that the storage is full when the old folders could not be removed', async () => {
    const opfs = new FolderOpfs();
    opfs.hidesQuota = true;
    opfs.seed(A, GIB, 10);
    opfs.quota = opfs.usage();
    opfs.onRemove = path => { if (path.includes(A)) throw new Error('not now'); };
    assert.equal(await admitted(opfs), 'storage-full');
    assert.deepEqual(opfs.keys(), [A]);
  });
});
