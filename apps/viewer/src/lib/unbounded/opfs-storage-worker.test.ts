/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { indexStreamed, MemoryOpfs, MemoryStorageWorker, STREAMED } from '../../test/memory-opfs.js';
import { streamTiles } from '../../test/streamed-tiles.js';
import { OpfsStorageClient } from './opfs-storage-client.js';
import { isStorageLost, storageFailure } from './opfs-storage-error.js';
import { createBrowserOpfsHost, reportSteps, signsOfLife } from './opfs-storage-host.js';
import type { UnboundedManifest } from './opfs-storage-session.js';
import { SHADOWED_PAGE_BYTES, SHADOWED_RECORD_BYTES, SHADOWED_RECORDS_NAME } from './shadowed-record-file.js';

const worker = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
afterEach(() => {
  if (worker) Object.defineProperty(globalThis, 'Worker', worker);
  else Reflect.deleteProperty(globalThis, 'Worker');
});

/** Every request answered or stuck: nothing here waits for a timer. */
async function settled() { for (let i = 0; i < 400; i++) await setImmediate(); }

function tab(opfs: MemoryOpfs) {
  const storage = new MemoryStorageWorker(opfs);
  return { storage, client: new OpfsStorageClient(undefined, storage) };
}
const reopen = (client: OpfsStorageClient) => client.checkWarm(STREAMED.key, STREAMED.fileSize, STREAMED.lastModified);
const tile = (byte: number, size = 4) => new Uint8Array(size).fill(byte).buffer;

describe('storage worker while tiles load (#14653)', () => {
  it('keeps loading tiles when the browser never answers another open of manifest.json', async () => {
    const opfs = new MemoryOpfs();
    const { client } = tab(opfs);
    await indexStreamed(client, 300);
    let opens = 0;
    opfs.onOpen = name => (name === 'manifest.json' && ++opens === 10 ? new Promise(() => {}) : undefined);
    const view = streamTiles(client, 300);
    view.lookAt(0);
    await settled();
    const home = new Set(view.shown);
    assert.ok(home.size > 10, `only ${home.size} tiles in the first view`);
    view.lookAt(2990);
    await settled();
    assert.ok([...view.shown].some(id => !home.has(id)), 'no tile loaded after the camera moved');
    assert.deepEqual(view.warnings, []);
    view.stop();
  });

  it('serves every saved tile after the tab was closed without a goodbye', async () => {
    const opfs = new MemoryOpfs();
    const first = tab(opfs);
    await indexStreamed(first.client, 3);
    for (const id of [1, 2, 3]) assert.equal(await first.client.writeCachedTile(id, tile(id), true), true);
    first.client.dispose();
    const second = tab(opfs);
    assert.equal((await reopen(second.client)).hit, true);
    for (const id of [1, 2, 3]) assert.deepEqual(await second.client.readCachedTile(id), tile(id));
  });

  it('never trusts a tile list that was cut off while it was saved', async () => {
    const opfs = new MemoryOpfs();
    const { client } = tab(opfs);
    await indexStreamed(client, 3);
    assert.equal(await client.writeCachedTile(1, tile(1), true), true);
    // What a crash can leave behind: the files after each step of the next save, and the new list cut anywhere.
    const crashes: Map<string, Uint8Array>[] = [];
    opfs.onChange = () => { crashes.push(new Map(opfs.files)); };
    assert.equal(await client.writeCachedTile(2, tile(2), true), true);
    opfs.onChange = undefined;
    client.dispose();
    const list = opfs.files.get('manifest.json')!;
    for (let end = 0; end < list.byteLength; end += 7) crashes.push(new Map(opfs.files).set('manifest.json', list.subarray(0, end)));
    const zeros = list.slice().fill(0, list.byteLength >> 1);
    crashes.push(new Map(opfs.files).set('manifest.json', zeros));
    let hits = 0;
    for (const files of crashes) {
      const disk = new MemoryOpfs();
      for (const [name, bytes] of files) disk.files.set(name, bytes);
      const after = tab(disk);
      if ((await reopen(after.client)).hit) {
        hits++;
        assert.deepEqual(await after.client.readCachedTile(1), tile(1));
        const second = await after.client.readCachedTile(2);
        assert.ok(second === null || Buffer.from(second).equals(Buffer.from(tile(2))), 'a tile that is not on disk was served');
      } else {
        assert.ok(!Buffer.from(files.get('manifest.json')!).equals(Buffer.from(list)), 'a complete list must be served');
        // The file is indexed again, so the damaged list goes away.
        await indexStreamed(after.client, 3);
      }
      after.client.dispose();
    }
    assert.ok(hits >= 2 && hits < crashes.length, `${hits} of ${crashes.length} were served`);
  });

  it('rejects same-size warm masks with damaged ranges or ordering across pages (#14979)', async t => {
    const opfs = new MemoryOpfs();
    const first = tab(opfs);
    t.after(() => first.client.dispose());
    await indexStreamed(first.client, 1);
    first.client.dispose();

    const entries = SHADOWED_PAGE_BYTES / SHADOWED_RECORD_BYTES + 1;
    const fileSize = entries * 2;
    const mask = new DataView(new ArrayBuffer(entries * SHADOWED_RECORD_BYTES));
    for (let i = 0; i < entries; i++) {
      const end = fileSize - i * 2;
      mask.setFloat64(i * SHADOWED_RECORD_BYTES, end - 2, true);
      mask.setFloat64(i * SHADOWED_RECORD_BYTES + 8, end, true);
    }
    const manifest = JSON.parse(new TextDecoder().decode(opfs.files.get('manifest.json'))) as UnboundedManifest;
    opfs.files.set('manifest.json', new TextEncoder().encode(JSON.stringify({
      ...manifest, fileSize, shadowedRecordBytes: mask.byteLength,
    })));
    opfs.files.set(SHADOWED_RECORDS_NAME, new Uint8Array(mask.buffer));
    const check = async () => {
      const { client } = tab(opfs);
      try {
        return (await client.checkWarm(STREAMED.key, fileSize, STREAMED.lastModified)).hit;
      } finally {
        client.dispose();
      }
    };
    assert.equal(await check(), true, 'adjacent ranges at the page boundary do not overlap');

    const nextPage = SHADOWED_PAGE_BYTES;
    mask.setFloat64(nextPage, 4, true);
    mask.setFloat64(nextPage + 8, 6, true);
    assert.equal(await check(), false, 'the second page starts higher than the first page ends');

    mask.setFloat64(nextPage, 0, true);
    mask.setFloat64(nextPage + 8, 3, true);
    assert.equal(await check(), false, 'the ranges are descending but overlap across the page boundary');

    mask.setFloat64(nextPage + 8, 2, true);
    mask.setFloat64(8, fileSize + 1, true);
    assert.equal(await check(), false, 'the first range extends past the IFC file');
  });

  it('leaves no old bytes behind when the tile list gets shorter', async () => {
    const opfs = new MemoryOpfs();
    const { client } = tab(opfs);
    await indexStreamed(client, 400);
    // Out of space: the oldest tiles go, and their entries leave the list.
    opfs.segmentQuota = 1000;
    let longest = 0, shorter = 0;
    for (let id = 1; id <= 400; id++) {
      assert.equal(await client.writeCachedTile(id, tile(id % 256, 40), true), true);
      const size = opfs.files.get('manifest.json')!.byteLength;
      longest = Math.max(longest, size);
      if (size < longest) {
        shorter++;
        assert.doesNotThrow(() => JSON.parse(new TextDecoder().decode(opfs.files.get('manifest.json'))), `list after tile ${id}`);
      }
    }
    assert.ok(shorter > 0, 'the list never got shorter');
    client.dispose();
    const next = tab(opfs);
    assert.equal((await reopen(next.client)).hit, true);
    assert.deepEqual(await next.client.readCachedTile(400), tile(400 % 256, 40));
    assert.equal(await next.client.readCachedTile(1), null);
  });

  it('opens the tile list once while an index is published, and leaves no list behind if that fails', async () => {
    const opfs = new MemoryOpfs();
    let opens = 0;
    opfs.onOpen = name => { if (name === 'manifest.json') opens++; };
    const first = tab(opfs);
    await indexStreamed(first.client, 3);
    // No moment between publishing and keeping it open in which another tab could take it.
    assert.equal(opens, 1);
    first.client.dispose();
    opfs.onOpen = name => { if (name === 'manifest.json') throw new Error('no handle left'); };
    const second = tab(opfs);
    await assert.rejects(indexStreamed(second.client, 3), /no handle left/);
    second.client.dispose();
    opfs.onOpen = undefined;
    assert.equal((await reopen(tab(opfs).client)).hit, false);
  });

  it('leaves the first tab and its saved tiles alone when a second tab opens the same file', async () => {
    const opfs = new MemoryOpfs();
    const first = tab(opfs), second = tab(opfs);
    await indexStreamed(first.client, 3);
    await first.client.writeCachedTile(1, tile(1), true);
    const { hit, inUse } = await reopen(second.client);
    assert.deepEqual([hit, inUse], [false, true]);
    const refused = await second.client.beginCold(STREAMED.key).catch((error: unknown) => error);
    assert.equal(storageFailure(refused)?.code, 'unbounded_already_open', String(refused));
    second.client.dispose();
    assert.equal(await first.client.writeCachedTile(2, tile(2), true), true);
    first.client.dispose();
    const third = tab(opfs);
    assert.equal((await reopen(third.client)).hit, true);
    assert.deepEqual(await third.client.readCachedTile(1), tile(1));
    assert.deepEqual(await third.client.readCachedTile(2), tile(2));
  });

  it('keeps the index the first tab is saving when a second tab opens the same file at that moment (#14916)', async () => {
    const opfs = new MemoryOpfs(), first = tab(opfs), second = tab(opfs);
    let refused: unknown;
    // blocks.bin and tiles_meta.bin are written and closed by now, and manifest.json is about to be.
    opfs.onOpen = async name => {
      if (name !== 'manifest.json' || refused) return;
      refused = 'pending';
      refused = await second.client.beginCold(STREAMED.key).catch((error: unknown) => error);
    };
    await indexStreamed(first.client, 3);
    assert.equal(storageFailure(refused)?.code, 'unbounded_already_open', String(refused));
    second.client.dispose();
    first.client.dispose();
    assert.equal((await reopen(tab(opfs).client)).hit, true, 'the file opens from its stored index afterwards');
  });

  for (const [what, act] of [
    ['builds a new index', (client: OpfsStorageClient) => client.beginCold(STREAMED.key)],
    ['discards the index', (client: OpfsStorageClient) => client.invalidate(STREAMED.key)],
  ] as const) it(`keeps the index the first tab is opening when a second tab ${what} at that moment (#14916)`, async () => {
    const opfs = new MemoryOpfs(), first = tab(opfs), second = tab(opfs), stored = tab(opfs);
    await indexStreamed(stored.client, 3);
    stored.client.dispose();
    let seen: unknown[] | undefined;
    // The tables are open by now, and manifest.json is about to be.
    opfs.onOpen = async name => {
      if (name !== 'manifest.json' || seen) return;
      seen = [];
      const { hit, inUse } = await reopen(second.client);
      seen = [hit, inUse, storageFailure(await act(second.client).catch((error: unknown) => error))?.code];
    };
    assert.equal((await reopen(first.client)).hit, true);
    assert.deepEqual(seen, [false, true, 'unbounded_already_open']);
    second.client.dispose();
    first.client.dispose();
    assert.equal((await reopen(tab(opfs).client)).hit, true, 'the first tab saved no tile, and the index is still there');
  });

  it('discards no index when it cannot tell who has the file (#14916)', async () => {
    const opfs = new MemoryOpfs(), first = tab(opfs), second = tab(opfs), stored = tab(opfs);
    await indexStreamed(stored.client, 3);
    stored.client.dispose();
    let refused: unknown;
    opfs.onOpen = async name => {
      if (name !== 'manifest.json' || refused) return;
      opfs.onOpen = () => { throw Object.assign(new Error('the disk is busy'), { name: 'NotReadableError' }); };
      refused = await second.client.invalidate(STREAMED.key).catch((error: unknown) => error);
      opfs.onOpen = undefined;
    };
    assert.equal((await reopen(first.client)).hit, true);
    assert.match(String(refused), /the disk is busy/);
    first.client.dispose();
    assert.equal((await reopen(second.client)).hit, true);
  });

  it('knows that a file is open while its index is built, opened and used, and reads nothing for it (#14916)', async () => {
    const opfs = new MemoryOpfs(), first = tab(opfs), second = tab(opfs);
    const reads: string[] = [];
    opfs.onRead = name => { reads.push(name); };
    assert.equal(await second.client.isInUse(STREAMED.key), false, 'never stored');
    await first.client.beginCold(STREAMED.key);
    assert.equal(await second.client.isInUse(STREAMED.key), true, 'no manifest yet');
    first.client.dispose();
    const next = tab(opfs);
    await indexStreamed(next.client, 3);
    reads.length = 0;
    assert.equal(await second.client.isInUse(STREAMED.key), true);
    next.client.dispose();
    assert.equal(await second.client.isInUse(STREAMED.key), false);
    assert.deepEqual(reads, []);
    assert.equal((await reopen(second.client)).hit, true, 'asking changed nothing');
  });

  it('leaves no gap in which another tab opens the index that the first one is discarding (#14916)', async () => {
    const opfs = new MemoryOpfs(), first = tab(opfs), second = tab(opfs);
    await indexStreamed(first.client, 3);
    const discarded = first.client.invalidate(STREAMED.key), taken = reopen(second.client);
    await discarded;
    assert.equal((await taken).hit, false);
    assert.ok(!opfs.files.has('manifest.json'));
    assert.equal(await second.client.isInUse(STREAMED.key), false, 'and it is free afterwards');
  });

  for (const [what, act] of [
    ['discards', async () => {}],
    ['replaces', (client: OpfsStorageClient) => indexStreamed(client, 5)],
  ] as const) it(`does not open an index that another tab ${what} after it was read (#14916)`, async () => {
    const opfs = new MemoryOpfs(), first = tab(opfs), second = tab(opfs);
    await indexStreamed(first.client, 3);
    // The manifest has been read by now, and no table is open yet.
    opfs.onRead = async name => {
      if (name !== 'blocks.bin') return;
      opfs.onRead = undefined;
      await first.client.invalidate(STREAMED.key);
      await act(first.client);
      first.client.dispose();
    };
    const { hit, inUse } = await reopen(second.client);
    assert.deepEqual([hit, inUse], [false, false]);
    assert.equal(await second.client.isInUse(STREAMED.key), false, 'nothing stays open');
    await indexStreamed(second.client, 4);
  });

  it('frees every file when a new index cannot replace the old one (#14916)', async () => {
    const opfs = new MemoryOpfs(), first = tab(opfs), second = tab(opfs), folder = opfs.folder.bind(opfs);
    opfs.folder = owner => Object.assign(folder(owner), {
      removeEntry: async (name: string) => { if (name === 'hlod.bin') throw Object.assign(new Error('no access'), { name: 'NoAccessError' }); },
    });
    const failing = new OpfsStorageClient(undefined, new MemoryStorageWorker(opfs));
    await assert.rejects(failing.beginCold(STREAMED.key), /no access/);
    assert.equal(await second.client.isInUse(STREAMED.key), false);
    await first.client.beginCold(STREAMED.key);
  });

  it('keeps a cold scan’s duplicate mask when a second cold open loses the writer lock (#14979)', async t => {
    const opfs = new MemoryOpfs();
    const first = tab(opfs), second = tab(opfs);
    t.after(() => { first.client.dispose(); second.client.dispose(); });
    await first.client.beginCold(STREAMED.key);
    const mask = Uint8Array.of(10, 20);
    opfs.files.set('shadowed.bin', mask);
    const refused = await second.client.beginCold(STREAMED.key).catch((error: unknown) => error);
    assert.equal(storageFailure(refused)?.code, 'unbounded_already_open', String(refused));
    assert.deepEqual(opfs.files.get('shadowed.bin'), mask);
  });

  it('keeps ownership until a failed cold open has finished removing sidecars (#14979, #14916)', async t => {
    const opfs = new MemoryOpfs();
    const folder = opfs.folder.bind(opfs);
    let removingMask!: () => void, finishRemoval!: () => void;
    const started = new Promise<void>(resolve => { removingMask = resolve; });
    const release = new Promise<void>(resolve => { finishRemoval = resolve; });
    opfs.folder = owner => {
      const dir = folder(owner);
      const remove = dir.removeEntry.bind(dir);
      return Object.assign(dir, {
        async removeEntry(name: string) {
          if (name === 'hlod.bin') throw new Error('cannot remove HLOD');
          if (name === 'shadowed.bin') { removingMask(); await release; }
          await remove(name);
        },
      });
    };
    const first = tab(opfs), second = tab(opfs);
    t.after(() => { first.client.dispose(); second.client.dispose(); });
    const opening = assert.rejects(first.client.beginCold(STREAMED.key), /cannot remove HLOD/);
    try {
      await Promise.race([started, opening.then(() => assert.fail('open ended before removing its mask'))]);
      await setImmediate();
      assert.equal(await second.client.isInUse(STREAMED.key), true, 'the first tab is still removing its mask');
    } finally {
      finishRemoval();
      await opening;
    }
    assert.equal(await second.client.isInUse(STREAMED.key), false);
  });

  it('reports lost storage when another sidecar removal also failed (#14979, #14704)', async t => {
    const opfs = new MemoryOpfs();
    const folder = opfs.folder.bind(opfs);
    opfs.folder = owner => {
      const dir = folder(owner);
      const remove = dir.removeEntry.bind(dir);
      return Object.assign(dir, {
        async removeEntry(name: string) {
          if (name === 'hlod.bin') throw new Error('cannot remove HLOD');
          if (name === 'shadowed.bin') {
            opfs.dropped = 'normal';
            throw Object.assign(new Error('storage was dropped'), { name: 'NotReadableError' });
          }
          await remove(name);
        },
      });
    };
    const { client } = tab(opfs);
    t.after(() => client.dispose());
    const opening = client.beginCold(STREAMED.key).catch((error: unknown) => error);
    const result = await Promise.race([opening, settled().then(() => 'no answer')]);
    assert.ok(isStorageLost(result), String(result));
  });

  it('invalidates a saved index before clearing its tile segments during a cold open (#14979)', async t => {
    const opfs = new MemoryOpfs();
    const first = tab(opfs), restart = tab(opfs), reopenTab = tab(opfs);
    t.after(() => { restart.client.dispose(); reopenTab.client.dispose(); });
    await indexStreamed(first.client, 3);
    await first.client.writeCachedTile(1, tile(1), true);
    first.client.dispose();
    opfs.onOpen = name => { if (name === 'tiles_cache_1.bin') throw new Error('cannot open the next segment'); };
    await assert.rejects(restart.client.beginCold(STREAMED.key), /cannot open the next segment/);
    opfs.onOpen = undefined;
    assert.equal((await reopen(reopenTab.client)).hit, false);
  });

  for (const dropped of ['normal', 'private'] as const) {
    it(`says that the storage is lost, and does not hang, when the browser drops it while a file is indexed in a ${dropped} window (#14704)`, async () => {
      const opfs = new MemoryOpfs();
      const { client } = tab(opfs);
      opfs.onOpen = name => { if (name === 'blocks.bin') opfs.dropped = dropped; };
      const result = await Promise.race([indexStreamed(client, 3).catch((error: unknown) => error), settled().then(() => 'no answer')]);
      assert.ok(isStorageLost(result), String(result));
      client.dispose();
    });
  }

  for (const dropped of ['normal', 'private'] as const) {
    for (const request of ['checkWarm', 'beginCold'] as const) {
      it(`answers ${request} with an error when the browser drops the files while they are opened in a ${dropped} window (#14704)`, async () => {
        const opfs = new MemoryOpfs();
        const first = tab(opfs);
        await indexStreamed(first.client, 3);
        first.client.dispose();
        // In the middle of the files, and for a saved index also with the last one.
        for (const file of request === 'checkWarm' ? ['styles.sst', 'manifest.json'] : ['styles.sst']) {
          opfs.dropped = undefined;
          opfs.onOpen = name => { if (name === file) opfs.dropped = dropped; };
          const { client } = tab(opfs);
          const answer = (request === 'checkWarm' ? reopen(client) : client.beginCold(STREAMED.key)).then(() => 'no error', (error: unknown) => error);
          const result = await Promise.race([answer, settled().then(() => 'no answer')]);
          assert.ok(isStorageLost(result), `${file}: ${String(result)}`);
          client.dispose();
        }
      });
    }
  }

  describe('when the browser never answers (#14704)', () => {
    beforeEach(() => { mock.timers.enable({ apis: ['setInterval', 'Date'] }); });
    afterEach(() => { mock.timers.reset(); });
    /** What became of `request` after so many seconds, and when it got there. */
    async function outcome(request: Promise<unknown>, seconds: number) {
      let result: { after: number; error?: unknown } | undefined, after = 0;
      request.then(() => { result = { after }; }, (error: unknown) => { result = { after, error }; });
      for (await settled(); !result && after < seconds; await settled()) { after += 5; mock.timers.tick(5000); }
      return result;
    }

    for (const [step, changes] of [['open', 1], ['written', 2]] as const) {
      it(`reports the loss when the files go while blocks.bin is ${step}`, async () => {
        const opfs = new MemoryOpfs(), { storage, client } = tab(opfs);
        // It is emptied, then written. Both still succeed, and then the file does not close.
        let seen = 0;
        opfs.onChange = name => { if (name === 'blocks.bin' && ++seen === changes) opfs.dropped = 'normal'; };
        const result = await outcome(indexStreamed(client, 3), 100);
        assert.ok(isStorageLost(result?.error), String(result?.error));
        assert.ok(storage.terminated);
        assert.equal(result?.after, 35, 'closing a file has 30 seconds, and never less');
        await assert.rejects(client.readCachedTile(1), isStorageLost);
      });
    }

    it('reports the loss when a saved index cannot be read to its end', async () => {
      const opfs = new MemoryOpfs(), first = tab(opfs);
      await indexStreamed(first.client, 3);
      first.client.dispose();
      opfs.onRead = name => (name === 'tiles_meta.bin' ? new Promise(() => {}) : undefined);
      const result = await outcome(reopen(tab(opfs).client), 1000);
      assert.ok(isStorageLost(result?.error), String(result?.error));
    });

    it('reports the loss when the worker is gone, whatever waits for it', async () => {
      const { storage, client } = tab(new MemoryOpfs());
      await indexStreamed(client, 3);
      storage.stuck = true;
      const results = await Promise.all([client.writeCachedTile(1, tile(1), true), client.readTileProducts(2)].map(request => outcome(request, 1000)));
      for (const result of results) assert.ok(isStorageLost(result?.error));
    });

    it('gives a worker 30 seconds for its first sign of life, whatever was asked first (#14797)', async () => {
      for (const ask of [(client: OpfsStorageClient) => client.probeSyncAccessHandle(), reopen]) {
        const { storage, client } = tab(new MemoryOpfs());
        // Its script never starts to run.
        storage.stuck = true;
        const result = await outcome(ask(client), 1000);
        assert.deepEqual([(result?.error as Error)?.name, result?.after], ['TimeoutError', 35], 'never less than its 30 seconds');
        assert.ok(storage.terminated);
      }
    });

    it('takes silence for nothing while no request waits, also after one that could not be sent', async () => {
      const { storage, client } = tab(new MemoryOpfs());
      await indexStreamed(client, 3);
      mock.timers.tick(3_600_000);
      assert.equal((await client.readTileProducts(1)).length, 1);
      const sent = mock.method(storage, 'postMessage', () => { throw new DOMException('could not be cloned', 'DataCloneError'); });
      await assert.rejects(client.readTileProducts(2), { name: 'DataCloneError' });
      sent.mock.restore();
      mock.timers.tick(3_600_000);
      assert.equal((await client.readTileProducts(2)).length, 1);
      assert.equal(storage.terminated, false);
    });

    // Any one step can be slow, and says nothing until it ends.
    for (const restore of [false, true]) {
      it(`waits for a worker whose steps are slow, ${restore ? 'restoring' : 'writing'} an index`, async () => {
        const opfs = new MemoryOpfs(), first = tab(opfs);
        if (restore) await indexStreamed(first.client, 3);
        first.client.dispose();
        const { storage, client } = tab(opfs), waiting: Array<() => void> = [];
        const slow = () => new Promise<void>(resolve => { waiting.push(resolve); });
        opfs.onOpen = slow;
        opfs.onRead = slow;
        let ended = false, steps = 0;
        const work = (restore ? reopen(client) : indexStreamed(client, 3)).finally(() => { ended = true; });
        work.catch(() => {});
        for (await settled(); !ended; await settled()) {
          assert.ok(waiting.length, 'a step is open');
          for (let seconds = 0; seconds < 540; seconds += 5) mock.timers.tick(5000);
          steps++;
          waiting.shift()!();
        }
        await work;
        assert.equal(storage.terminated, false);
        assert.ok(steps > 10, `${steps} steps of nine minutes`);
      });
    }

    // Every step of the first test, which has no files to show for itself yet, may take nearly its 30 seconds.
    for (const stuck of ['', 'getDirectory', 'createSyncAccessHandle']) {
      it(stuck ? `gives up the first test of the storage when ${stuck} never ends` : 'waits for a first test of the storage whose steps are all slow', async () => {
        const opfs = new MemoryOpfs(), host = opfs.host.bind(opfs), steps: string[] = [];
        const slow = (step: string) => { steps.push(step); for (let seconds = 0; seconds < 25; seconds += 5) mock.timers.tick(5000); };
        const answer = async (step: string, value: unknown) => { slow(step); return step === stuck ? new Promise(() => {}) : value; };
        const file = Object.fromEntries(['truncate', 'write', 'flush', 'close'].map(step => [step, () => { slow(step); return 1; }]));
        const root = {
          getFileHandle: () => answer('getFileHandle', { createSyncAccessHandle: () => answer('createSyncAccessHandle', file) }),
          removeEntry: () => answer('removeEntry', undefined),
        };
        opfs.host = (owner, alive) => ({ ...host(owner, alive), probeSyncAccessHandle: createBrowserOpfsHost(alive).probeSyncAccessHandle });
        const { client } = tab(opfs), before = Object.getOwnPropertyDescriptor(navigator, 'storage');
        Object.defineProperty(navigator, 'storage', { configurable: true, value: { getDirectory: () => answer('getDirectory', root) } });
        try {
          const result = await outcome(client.probeSyncAccessHandle(), 100);
          if (stuck) assert.deepEqual([(result?.error as Error)?.name, result?.after], ['TimeoutError', 10], 'after 25 of its 30 seconds, and never less');
          else {
            assert.deepEqual(result, { after: 0 }, `ended during ${steps.at(-1)}`);
            assert.deepEqual(steps, ['getDirectory', 'getFileHandle', 'createSyncAccessHandle', 'truncate', 'write', 'flush', 'close', 'removeEntry']);
          }
        } finally {
          if (before) Object.defineProperty(navigator, 'storage', before); else Reflect.deleteProperty(navigator, 'storage');
        }
      });
    }

    it('reports each step once a second at most, and the short limit for closing at once', () => {
      const limits: number[] = [];
      const alive = signsOfLife(limitMs => { limits.push(limitMs); }, () => Date.now());
      const done = () => {}, h = reportSteps({ getSize: () => 0, read: () => 0, write: () => 0, truncate: done, flush: done, close: done }, alive);
      for (let i = 0; i < 300; i++) { h.write(new Uint8Array(1), { at: 0 }); mock.timers.tick(10); }
      assert.deepEqual(limits, [600_000, 600_000, 600_000]);
      h.flush();
      h.close();
      assert.deepEqual(limits.slice(3), [600_000, 30_000, 600_000]);
    });
  });

  describe('the browser itself (#14704)', () => {
    const storage = Object.getOwnPropertyDescriptor(navigator, 'storage');
    afterEach(() => { if (storage) Object.defineProperty(navigator, 'storage', storage); else Reflect.deleteProperty(navigator, 'storage'); });
    const serve = (getDirectory: () => Promise<FileSystemDirectoryHandle>) => Object.defineProperty(navigator, 'storage', { configurable: true, value: { getDirectory } });

    it('tests its files in two tabs at once and leaves none behind', async () => {
      const opfs = new MemoryOpfs();
      serve(async () => opfs.folder({}));
      const tests = [createBrowserOpfsHost(), createBrowserOpfsHost()].map(host => host.probeSyncAccessHandle());
      assert.deepEqual(await Promise.all(tests), [{ supported: true }, { supported: true }]);
      assert.deepEqual([...opfs.files.keys()], []);
    });

    it('removes test files of earlier days, and nothing else (#14797)', async () => {
      const opfs = new MemoryOpfs(), HOUR = 3_600_000;
      for (const [name, hours] of [
        ['_ifc_lite_sync_probe.old.tmp', 25], ['_ifc_lite_sync_probe.older.tmp', 900], ['_ifc_lite_sync_probe.other-tab.tmp', 23], ['somebody-elses.tmp', 900],
      ] as const) {
        opfs.files.set(name, Uint8Array.of(1));
        opfs.changedAt.set(name, Date.now() - hours * HOUR);
      }
      serve(async () => opfs.folder({}));
      assert.deepEqual(await createBrowserOpfsHost().probeSyncAccessHandle(), { supported: true });
      await settled();
      assert.deepEqual([...opfs.files.keys()].sort(), ['_ifc_lite_sync_probe.other-tab.tmp', 'somebody-elses.tmp']);
    });

    it('goes on removing old test files when another tab was faster with one of them (#14797)', async () => {
      for (const gone of ['getFile', 'removeEntry']) {
        const opfs = new MemoryOpfs(), first = '_ifc_lite_sync_probe.1.tmp', second = '_ifc_lite_sync_probe.2.tmp';
        for (const name of [first, second]) { opfs.files.set(name, Uint8Array.of(1)); opfs.changedAt.set(name, 0); }
        const folder = opfs.folder({}), remove = folder.removeEntry;
        if (gone === 'getFile') opfs.onRead = name => { if (name === first) opfs.files.delete(name); };
        else folder.removeEntry = async name => { if (name === first) opfs.files.delete(name); await remove(name); };
        serve(async () => folder);
        await createBrowserOpfsHost().probeSyncAccessHandle();
        await settled();
        assert.deepEqual([...opfs.files.keys()], [], gone);
      }
    });

    it('fails the first test of the storage when its write is cut short (#14797)', async () => {
      for (const [reported, name] of [[0, 'QuotaExceededError'], [-4, 'NotReadableError']] as const) {
        const opfs = new MemoryOpfs();
        opfs.onWrite = () => reported;
        serve(async () => opfs.folder({}));
        await assert.rejects(createBrowserOpfsHost().probeSyncAccessHandle(), { name });
      }
    });

    it('lacks direct file access only when the browser says so', async () => {
      const opfs = new MemoryOpfs(), probe = () => createBrowserOpfsHost().probeSyncAccessHandle();
      serve(async () => opfs.folder({}));
      opfs.onOpen = () => { throw new DOMException('busy', 'UnknownError'); };
      await assert.rejects(probe(), { name: 'UnknownError' });
      serve(async () => { throw new DOMException('not in this window', 'SecurityError'); });
      assert.deepEqual(await probe(), { supported: false, reason: 'not in this window' });
      serve(async () => ({ getFileHandle: async () => ({}), removeEntry: async () => {} }) as unknown as FileSystemDirectoryHandle);
      assert.equal((await probe()).supported, false);
    });

    it('reports each folder on the way to an index', async () => {
      const opfs = new MemoryOpfs();
      let signs = 0;
      serve(async () => opfs.folder({}));
      await createBrowserOpfsHost(() => { signs++; }).getKeyDir('key', true);
      assert.equal(signs, 3);
    });
  });

  it('reports the loss when a stored table is shorter than it was written (#14704)', async () => {
    const opfs = new MemoryOpfs(), { client } = tab(opfs);
    await indexStreamed(client, 3);
    for (const name of ['tile_products.sst', 'guid.sst']) opfs.files.set(name, new Uint8Array(4));
    await assert.rejects(client.readTileProducts(2), isStorageLost);
  });

  it('closes the files of an index that failed for want of space (#14704)', async () => {
    const opfs = new MemoryOpfs();
    const { client } = tab(opfs);
    opfs.onOpen = name => { if (name === 'blocks.bin') throw new DOMException('full', 'QuotaExceededError'); };
    const error = await indexStreamed(client, 3).catch((reason: unknown) => reason);
    assert.equal((error as Error).name, 'QuotaExceededError');
    assert.equal(isStorageLost(error), false);
    opfs.onOpen = undefined;
    // Only files that are closed can be opened again.
    await indexStreamed(tab(opfs).client, 3);
  });

  for (const file of ['tile_products.run', 'tile_products.sst', 'guid.run', 'guid.sst', 'blocks.bin']) {
    it(`says that the disk is full, or the storage lost, when a write to ${file} is cut short (#14797)`, async () => {
      // Chromium answers -4 when the file is gone. As an unsigned number that is more than was to be written.
      for (const [reported, code] of [[0, 'unbounded_storage_full'], [-4, 'unbounded_storage_lost'], [2 ** 64 - 4, 'unbounded_storage_lost']] as const) {
        const opfs = new MemoryOpfs();
        opfs.onWrite = name => (name === file ? reported : undefined);
        const error = await indexStreamed(tab(opfs).client, 3).catch((reason: unknown) => reason);
        assert.equal(storageFailure(error)?.code, code, String(error));
      }
    });
  }

  it('answers a request it cannot read with an error, and only that one', async () => {
    const opfs = new MemoryOpfs();
    const { storage, client } = tab(opfs);
    await indexStreamed(client, 3);
    storage.unreadable = request => request.kind === 'readTileProducts' && request.tileId !== 3;
    const detached = new ArrayBuffer(4);
    structuredClone(detached, { transfer: [detached] });
    const results = await Promise.race([
      Promise.allSettled([
        client.readCachedTile(1), client.writeCachedTile(1, detached), // never sent
        client.readTileProducts(1), client.readTileProducts(2), client.readTileProducts(3),
      ]),
      settled().then(() => 'a request got no answer'),
    ]);
    assert.ok(Array.isArray(results), String(results));
    assert.deepEqual(results.map(r => r.status), ['fulfilled', 'rejected', 'rejected', 'rejected', 'fulfilled']);
    for (const unread of results.slice(2, 4)) assert.match(String((unread as PromiseRejectedResult).reason), /could not read a request/);
  });

  it('sends that error from the worker itself', async () => {
    const posted: unknown[] = [];
    const scope: { onmessageerror?: () => void; postMessage: (data: unknown) => void } = { postMessage: data => { posted.push(data); } };
    const self = Object.getOwnPropertyDescriptor(globalThis, 'self');
    Object.defineProperty(globalThis, 'self', { configurable: true, value: scope });
    try {
      await import('./opfs-storage.worker.js');
      assert.ok(scope.onmessageerror, 'the worker does not listen for messageerror');
      scope.onmessageerror();
      await settled();
    } finally {
      if (self) Object.defineProperty(globalThis, 'self', self);
      else Reflect.deleteProperty(globalThis, 'self');
    }
    assert.deepEqual(posted, [{ id: 1, ok: false, error: 'The OPFS worker could not read a request' }]);
  });
});
