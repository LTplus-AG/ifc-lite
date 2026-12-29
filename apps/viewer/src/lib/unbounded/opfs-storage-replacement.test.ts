/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { FolderOpfs } from '../../test/folder-opfs.js';
import { indexStreamed, MemoryOpfs, MemoryStorageWorker, STREAMED } from '../../test/memory-opfs.js';
import { streamTiles } from '../../test/streamed-tiles.js';
import { clearFolders } from './opfs-folder-cleanup.js';
import { OpfsStorageClient } from './opfs-storage-client.js';
import { isStorageLost } from './opfs-storage-error.js';
import { UNBOUNDED_OPFS_ROOT_DIR } from './opfs-storage-host.js';

/** Seconds without a sign of life after which the worker of an open index counts as stuck. */
const LIMIT = 10;
const GIB = 1024 ** 3;

const saved = (['Worker', 'document', 'navigator'] as const).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
const { warn } = console;
let warnings: string[] = [];
beforeEach(() => { warnings = []; console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(' ')); }; });
afterEach(() => {
  console.warn = warn;
  for (const [name, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

const settled = async () => { for (let i = 0; i < 60; i++) await setImmediate(); };
const tile = (byte: number) => new Uint8Array(8).fill(byte).buffer;
const sign = (data: object) => new MessageEvent('message', { data });
/** The page is shown or hidden, and the browser says so. */
function show(visibilityState: 'visible' | 'hidden'): void {
  const page: EventTarget = globalThis.document ?? new EventTarget();
  Object.defineProperty(page, 'visibilityState', { configurable: true, value: visibilityState });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: page });
  page.dispatchEvent(new Event('visibilitychange'));
}

interface Setup {
  tiles?: number;
  opfs?: MemoryOpfs;
  key?: string;
  prepare?: (worker: MemoryStorageWorker, nth: number) => void;
}

/** An indexed file on a clock the test drives. `workers` holds every storage worker started so far. */
async function streamed(t: TestContext, { tiles = 5, opfs = new MemoryOpfs(), key = STREAMED.key, prepare = () => {} }: Setup = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const workers: MemoryStorageWorker[] = [];
  const spawn = () => {
    const worker = new MemoryStorageWorker(opfs);
    workers.push(worker);
    prepare(worker, workers.length);
    return worker;
  };
  const abort = new AbortController();
  const client = new OpfsStorageClient(abort.signal, spawn(), spawn);
  const failures: Error[] = [];
  client.onFailure = failure => { failures.push(failure); };
  await indexStreamed(client, tiles, key);
  await settled();
  const awake = async (seconds: number) => { for (let i = 0; i < seconds; i++) { t.mock.timers.tick(1000); await settled(); } };
  return { opfs, workers, client, abort, failures, awake };
}

/** What became of a request, without waiting for it. */
function outcome<T>(request: Promise<T>) {
  const seen: { value?: T; error?: Error } = {};
  request.then(value => { seen.value = value; }, (reason: Error) => { seen.error = reason; });
  return seen;
}

/** Hold back the next open of a file until the returned function is called. */
function holdNextOpen(opfs: MemoryOpfs): () => void {
  let open = () => {};
  opfs.onOpen = () => { opfs.onOpen = undefined; return new Promise<void>(resolve => { open = resolve; }); };
  return () => open();
}

describe('a storage worker that stops answering while a model streams (#14653)', () => {
  it('is replaced once, and the tiles go on loading', async t => {
    const { workers, client, failures, awake } = await streamed(t, { tiles: 300 });
    const view = streamTiles(client, 300);
    view.lookAt(0);
    for (let i = 0; i < 6; i++) await settled();
    const home = view.shown.size;
    assert.ok(home > 10);
    workers[0]!.stuck = true;
    view.lookAt(2990);
    await settled();
    assert.equal(view.shown.size, home);
    await awake(LIMIT - 1);
    assert.equal(workers.length, 1, 'replaced too early');
    await awake(1);
    for (let i = 0; i < 6; i++) await settled();
    assert.equal(workers.length, 2);
    assert.equal(workers[0]!.terminated, true);
    assert.ok(view.shown.size > home, 'no tile loaded with the new worker');
    assert.deepEqual([view.warnings, failures], [[], []]);
    view.stop();
  });

  it('gets its open reads answered by the new one, an unanswered save counts as not saved, and the log says what waited', async t => {
    const { workers, client, awake } = await streamed(t);
    assert.equal(await client.writeCachedTile(1, tile(1), true), true);
    workers[0]!.stuck = true;
    const save = outcome(client.writeCachedTile(2, tile(2), true)), flush = outcome(client.flushManifest());
    const products = outcome(client.readTileProducts(3)), side = outcome(client.lookupTileSideData(Uint32Array.of(3)));
    const cached = outcome(client.readCachedTile(1));
    await awake(LIMIT);
    assert.deepEqual(save, { value: false });
    assert.match(String(flush.error), /not saved/);
    assert.equal(isStorageLost(flush.error), false);
    assert.deepEqual(products, { value: Uint32Array.of(1003) });
    assert.ok(side.value);
    assert.deepEqual(cached, { value: tile(1) });
    // The reads only: what was not saved is not sent again.
    assert.deepEqual(workers[1]!.received, ['checkWarm', 'readTileProducts', 'lookupTileSideData', 'readCachedTile']);
    assert.equal(await client.writeCachedTile(2, tile(2), true), true);
    const logged = warnings.filter(text => text.includes('Starting a new worker'));
    assert.equal(logged.length, 1);
    assert.match(logged[0]!, /not answered for 10 s.*"writeCachedTile" is waiting/);
  });

  it('keeps requests that arrive during the change for the new worker, saves too', async t => {
    const { opfs, workers, client, awake } = await streamed(t);
    workers[0]!.stuck = true;
    const first = outcome(client.readTileProducts(1));
    const open = holdNextOpen(opfs);
    await awake(LIMIT);
    const later = outcome(client.readTileProducts(2)), save = outcome(client.writeCachedTile(2, tile(2), true));
    await settled();
    assert.deepEqual([first, later, save], [{}, {}, {}]);
    assert.deepEqual(workers[1]!.received, ['checkWarm']);
    open();
    await settled();
    assert.deepEqual([first.value, later.value, save.value], [Uint32Array.of(1001), Uint32Array.of(1002), true]);
    assert.deepEqual(await client.readCachedTile(2), tile(2));
  });

  it('is not heard any more once it is replaced', async t => {
    const { opfs, workers, client, awake } = await streamed(t);
    const old = workers[0]!;
    old.stuck = true;
    const products = outcome(client.readTileProducts(3));
    const open = holdNextOpen(opfs);
    await awake(LIMIT);
    assert.equal(workers.length, 2);
    // The ids of the new worker start at 1 again, so each of these names one of its open requests.
    const late = () => { for (let id = 1; id < 9; id++) old.onmessage?.(sign({ id, ok: true, hit: true, productIds: Uint32Array.of(id) })); };
    late();
    open();
    await settled();
    assert.deepEqual(products, { value: Uint32Array.of(1003) });
    workers[1]!.stuck = true;
    const next = outcome(client.readTileProducts(4));
    late();
    old.onerror?.({ message: 'late' } as ErrorEvent);
    await settled();
    assert.deepEqual(next, {});
  });

  it('leaves the new one a little time until its files are free', async t => {
    const { opfs, workers, client, failures, awake } = await streamed(t);
    workers[0]!.keepsLocks = workers[0]!.stuck = true;
    const products = outcome(client.readTileProducts(3));
    await awake(LIMIT + 1);
    assert.deepEqual(products, {});
    opfs.release(workers[0]!);
    await awake(2);
    assert.deepEqual(products, { value: Uint32Array.of(1003) });
    assert.deepEqual([workers.length, failures.length], [2, 0]);
  });

  it('ends the session with an error when its files stay locked', async t => {
    const { workers, client, failures, awake } = await streamed(t);
    workers[0]!.keepsLocks = workers[0]!.stuck = true;
    const products = outcome(client.readTileProducts(3)), save = outcome(client.writeCachedTile(1, tile(1), true));
    await awake(LIMIT + 5);
    for (const { error } of [products, save]) {
      assert.match(String(error), /could not open the index/);
      assert.ok(isStorageLost(error));
    }
    assert.deepEqual([workers.length, failures.length], [2, 1]);
    assert.equal(workers[1]!.received.filter(kind => kind === 'checkWarm').length, 5);
    assert.equal(workers[1]!.terminated, true);
    await awake(60);
    assert.deepEqual([workers.length, failures.length], [2, 1]);
    await assert.rejects(client.readTileProducts(1), isStorageLost);
  });

  it('ends the session with an error when the new one cannot be started', async t => {
    const { workers, client, failures, awake } = await streamed(t, { prepare: (_, nth) => { if (nth > 1) throw new Error('no worker'); } });
    workers[0]!.stuck = true;
    const products = outcome(client.readTileProducts(3));
    await awake(LIMIT);
    assert.ok(isStorageLost(products.error), String(products.error));
    assert.match(String(products.error), /no worker/);
    assert.deepEqual(failures, [products.error]);
  });

  it('ends the session with an error when the new one does not answer either', async t => {
    const { workers, client, failures, awake } = await streamed(t, { prepare: (worker, nth) => { worker.stuck = nth > 1; } });
    workers[0]!.stuck = true;
    const products = outcome(client.readTileProducts(3));
    await awake(2 * LIMIT);
    assert.ok(isStorageLost(products.error), String(products.error));
    assert.deepEqual([workers.length, failures.length], [2, 1]);
    assert.equal(workers[1]!.terminated, true);
  });

  it('is not replaced a second time when the new one stops later', async t => {
    const { workers, client, failures, awake } = await streamed(t);
    workers[0]!.stuck = true;
    const first = outcome(client.readTileProducts(3));
    await awake(LIMIT);
    assert.ok(first.value);
    workers[1]!.stuck = true;
    const second = outcome(client.readTileProducts(4));
    await awake(LIMIT);
    assert.ok(isStorageLost(second.error), String(second.error));
    assert.deepEqual([workers.length, failures.length], [2, 1]);
  });

  for (const when of ['in use', 'opening the index again'] as const) {
    it(`is not replaced when it crashes while ${when}: the session ends at once`, async t => {
      const { opfs, workers, client, failures, awake } = await streamed(t);
      const products = outcome(client.readTileProducts(3));
      if (when !== 'in use') {
        await settled();
        workers[0]!.stuck = true;
        outcome(client.readTileProducts(4));
        holdNextOpen(opfs);
        await awake(LIMIT);
      }
      const started = workers.length, waiting = when === 'in use' ? products : outcome(client.readTileProducts(5));
      workers.at(-1)!.onerror?.({ message: 'gone' } as ErrorEvent);
      await settled();
      assert.ok(isStorageLost(waiting.error), String(waiting.error));
      assert.deepEqual(failures.map(error => error.message), ['gone']);
      await awake(60);
      assert.deepEqual([workers.length, failures.length], [started, 1]);
    });
  }

  it('keeps the message of a crash while an index is built', async () => {
    const worker = new MemoryStorageWorker(new MemoryOpfs()), client = new OpfsStorageClient(undefined, worker);
    const begun = outcome(client.beginCold('streamed'));
    worker.onerror?.({ message: 'gone' } as ErrorEvent);
    await settled();
    assert.equal(begun.error?.message, 'gone');
    assert.equal(isStorageLost(begun.error), false);
  });

  it('is not suspected while a slow disk keeps answering', async t => {
    const { workers, client, failures, awake } = await streamed(t);
    const deliver = workers[0]!.onmessage!;
    const replies: MessageEvent[] = [];
    workers[0]!.onmessage = event => { if ('id' in event.data) replies.push(event); };
    const reads = [1, 2, 3, 4, 5].map(id => outcome(client.readTileProducts(id)));
    for (let i = 0; i < reads.length; i++) {
      await awake(LIMIT - 1);
      deliver(replies[i]!);
    }
    await settled();
    assert.deepEqual(reads.map(read => read.value?.[0]), [1001, 1002, 1003, 1004, 1005]);
    assert.deepEqual([workers.length, failures.length], [1, 0]);
  });

  it('is not suspected during a long request while it gives signs of life, and these do not lengthen the limit', async t => {
    const { workers, client, awake } = await streamed(t);
    const old = workers[0]!;
    old.stuck = true;
    const found = outcome(client.findTileForProduct(1003));
    for (let i = 0; i < 5; i++) {
      await awake(LIMIT - 2);
      old.onmessage?.(sign({ alive: 600_000 }));
    }
    await awake(LIMIT - 1);
    assert.deepEqual([workers.length, found], [1, {}]);
    await awake(6); // Silence is looked at every five seconds.
    assert.equal(workers.length, 2);
    assert.deepEqual(found, { value: 3 });
  });

  it('is found although new requests keep arriving', async t => {
    const { workers, client, awake } = await streamed(t);
    workers[0]!.stuck = true;
    for (let i = 0; i < LIMIT; i++) {
      outcome(client.readTileProducts(1));
      await awake(1);
    }
    assert.equal(workers.length, 2);
  });

  it('is only suspected while the page is awake and visible', async t => {
    show('visible');
    const { workers, client, awake } = await streamed(t);
    workers[0]!.stuck = true;
    outcome(client.readTileProducts(1));
    await awake(5);
    // The computer sleeps for an hour: the clock has moved on, and the timer is late once.
    const clock = Date.now;
    t.mock.method(Date, 'now', () => clock() + 3_600_000);
    await awake(5);
    show('hidden');
    await awake(60);
    show('visible');
    await awake(4);
    assert.equal(workers.length, 1, 'time asleep or hidden was counted');
    await awake(1);
    assert.equal(workers.length, 2);
  });

  it('is not suspected for hidden time, however long, and neither is the new one', async t => {
    show('visible');
    const { workers, client, failures, awake } = await streamed(t, { prepare: (worker, nth) => { worker.stuck = nth > 1; } });
    workers[0]!.stuck = true;
    const products = outcome(client.readTileProducts(3));
    show('hidden');
    await awake(700); // Longer than the limit of any step.
    assert.deepEqual([workers.length, failures.length], [1, 0]);
    show('visible');
    await awake(LIMIT);
    assert.equal(workers.length, 2);
    show('hidden');
    await awake(700);
    assert.deepEqual([workers.length, failures.length, products], [2, 0, {}]);
    show('visible');
    await awake(LIMIT);
    assert.ok(isStorageLost(products.error), String(products.error));
    assert.deepEqual([workers.length, failures.length], [2, 1]);
  });

  it('is not suspected at the first look after the page comes back', async t => {
    show('visible');
    const { workers, client, awake } = await streamed(t);
    workers[0]!.stuck = true;
    outcome(client.readTileProducts(1));
    await awake(5);
    show('hidden');
    await awake(4);
    show('visible');
    await awake(1);
    assert.equal(workers.length, 1, 'hidden time was counted');
    await awake(5);
    assert.equal(workers.length, 2);
  });

  it('keeps the 10 minutes of each step while an index is built, and is not replaced then', async t => {
    const { workers, client, failures, awake } = await streamed(t);
    await client.beginCold(STREAMED.key);
    workers[0]!.stuck = true;
    const batch = outcome(client.appendScan({}));
    await awake(600);
    assert.deepEqual([workers.length, failures.length, batch], [1, 0, {}]);
    await awake(5);
    assert.ok(isStorageLost(batch.error), String(batch.error));
    assert.match(String(batch.error), /600 s/);
    assert.deepEqual([workers.length, failures.length], [1, 1]);
  });

  it('keeps the 30 seconds for closing its files, and is not replaced then', async t => {
    const { opfs, workers, client, awake } = await streamed(t);
    opfs.dropped = 'normal'; // The first file never closes.
    const closed = outcome(client.close());
    await awake(30);
    assert.deepEqual([workers.length, closed], [1, {}]);
    await awake(5);
    assert.match(String(closed.error), /30 s/);
    assert.equal(workers.length, 1);
  });

  for (const when of ['waiting', 'reopening'] as const) {
    it(`is left alone when the model is closed while it is ${when}`, async t => {
      const { opfs, workers, client, abort, failures, awake } = await streamed(t);
      workers[0]!.stuck = true;
      workers[0]!.keepsLocks = when === 'reopening';
      const products = outcome(client.readTileProducts(3));
      await awake(when === 'waiting' ? 5 : LIMIT + 1);
      const started = when === 'waiting' ? 1 : 2;
      const later = outcome(client.readTileProducts(4));
      const received = workers[1]?.received.length;
      abort.abort();
      await awake(60);
      assert.deepEqual([products.error?.name, later.error?.name], ['AbortError', 'AbortError']);
      assert.deepEqual([workers.length, failures], [started, []]);
      assert.equal(workers[1]?.received.length, received, 'the new worker got a request');
      assert.ok(workers.every(worker => worker.terminated));
      // The model that takes its place can use the files.
      opfs.release(workers[0]!);
      await indexStreamed(new OpfsStorageClient(undefined, new MemoryStorageWorker(opfs)), 2);
    });
  }

  describe('and the stored folders (#14767)', () => {
    const [A, B] = ['a', 'b'].map(name => name.repeat(64)) as [string, string];
    const holders = async (opfs: FolderOpfs) =>
      ((await opfs.env({}).locks.query()).held ?? []).filter(lock => lock.name === `ifc-lite:unbounded:m_${A}`).length;

    it('hands its hold on the folder to the new one, which also removes old folders after a new scan', async t => {
      const opfs = new FolderOpfs();
      const { workers, client, awake } = await streamed(t, { opfs, key: A });
      assert.equal(await client.writeCachedTile(1, tile(1), true), true);
      workers[0]!.stuck = true;
      const cached = outcome(client.readCachedTile(1));
      await awake(LIMIT);
      assert.equal(workers.length, 2);
      assert.deepEqual(cached, { value: tile(1) });
      assert.equal(await holders(opfs), 1);
      opfs.seed(B, 11 * GIB, 1);
      await client.invalidate(A);
      await indexStreamed(client, 5, A);
      await settled();
      assert.deepEqual(opfs.keys(), [A]);
      client.dispose();
      assert.equal(await holders(opfs), 0);
    });

    it('opens the spare folder of a load that found the usual one being removed', async t => {
      const opfs = new FolderOpfs();
      // Another tab removes the folder of this file and takes longer than a load waits for it.
      let removed = () => {};
      void opfs.env({}).locks.request(`ifc-lite:unbounded:m_${A}`, () => new Promise<void>(resolve => { removed = resolve; }));
      const opening = streamed(t, { opfs, key: A });
      await settled();
      t.mock.timers.tick(5_000);
      const { workers, client, failures, awake } = await opening;
      removed();
      assert.equal(await client.writeCachedTile(1, tile(1), true), true);
      const folders = [...opfs.folders.keys()];
      assert.match(folders.join(), /^x_[0-9a-f]{64}$/);
      workers[0]!.stuck = true;
      const cached = outcome(client.readCachedTile(1));
      await awake(LIMIT + 5);
      assert.deepEqual([workers.length, failures], [2, []]);
      assert.deepEqual(cached, { value: tile(1) });
      assert.deepEqual([...opfs.folders.keys()], folders);
      assert.deepEqual((await opfs.env({}).locks.query()).held?.map(lock => lock.name), [`ifc-lite:unbounded:${folders[0]}`], 'no other tab may remove it');
      client.dispose();
    });

    for (const spare of [false, true]) it(`#14851 clearing the stored models in another tab leaves the ${spare ? 'spare ' : ''}folder alone while the new one is still starting`, async t => {
      const opfs = new FolderOpfs();
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: opfs.env({}) });
      const users = async () => ((await opfs.env({}).locks.query()).held ?? []).map(lock => lock.name);
      // As above: another tab removes the usual folder for longer than the load waits.
      let removed = () => {};
      if (spare) void opfs.env({}).locks.request(`ifc-lite:unbounded:m_${A}`, () => new Promise<void>(resolve => { removed = resolve; }));
      let cleared: ReturnType<typeof clearFolders> | undefined;
      const opening = streamed(t, { opfs, key: A, prepare: (worker, nth) => {
        if (nth === 1) return;
        const post = worker.postMessage.bind(worker), done = cleared = clearFolders(opfs.env({}), UNBOUNDED_OPFS_ROOT_DIR);
        worker.postMessage = (...message) => { void done.then(() => post(...message)); };
      } });
      if (spare) { await settled(); t.mock.timers.tick(5_000); }
      const { workers, client, failures, awake } = await opening;
      removed();
      await settled();
      const folders = [...opfs.folders.keys()];
      assert.match(folders.join(), spare ? /^x_[0-9a-f]{64}$/ : /^m_a{64}$/);
      workers[0]!.stuck = true;
      const products = outcome(client.readTileProducts(3));
      await awake(LIMIT + 5);
      assert.equal((await cleared)?.inUse, 1);
      assert.deepEqual([products, failures], [{ value: Uint32Array.of(1003) }, []]);
      assert.deepEqual(await users(), [`ifc-lite:unbounded:${folders[0]}`], 'only the new worker holds it now');
      client.dispose();
      assert.deepEqual(await users(), []);
    });

    it('ends the session with an error when another tab removes the folder during the change', async t => {
      const opfs = new FolderOpfs();
      const { workers, client, failures, awake } = await streamed(t, { opfs, key: A, prepare: (_, nth) => { if (nth > 1) opfs.folders.delete(`m_${A}`); } });
      workers[0]!.stuck = true;
      const products = outcome(client.readTileProducts(3));
      await awake(LIMIT + 5);
      assert.ok(isStorageLost(products.error), String(products.error));
      assert.deepEqual([workers.length, failures.length], [2, 1]);
      assert.deepEqual(opfs.keys(), [], 'an empty folder was left behind');
    });
  });
});
