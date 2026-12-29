/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14787: memory that runs out while a stored copy is read says nothing about the copy, so it is kept for the next opening. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, it } from 'node:test';
import { readOpfsSnapshotFiles } from '../services/opfs-cache/opfs-store.js';
import { discardInstancedShards } from '../store/instancedShardQueue.js';
import { disk, firstOpening, installBrowser, reopen, restoreBrowser, tryReopen } from '../test/reopened-model-fixture.js';
import { endUnusedOpfsRead } from './opfsReopenRead.js';

before(installBrowser);
after(restoreBrowser);
beforeEach(async () => { discardInstancedShards(); await firstOpening(); disk.deleted.length = 0; });
afterEach(() => { disk.tooLarge = ''; });
const pause = () => new Promise((resolve) => setTimeout(resolve, 20));

for (const name of ['gpu.bin', 'meta.bin', 'source.bin']) {
  it(`memory that runs out on ${name} reads the file instead and keeps the stored copy`, async () => {
    for (const drawFirst of [true, false]) {
      disk.tooLarge = name;
      assert.equal((await tryReopen({ drawFirst })).outcome, 'miss');
      await pause();
      assert.deepEqual(disk.deleted, []);
      disk.tooLarge = '';
      await reopen({ drawFirst }); // and it serves the next opening
    }
  });

  it(`a missing ${name} still deletes the copy`, async () => {
    const file = disk.files.get(name);
    assert.ok(file);
    disk.files.delete(name);
    assert.equal((await tryReopen()).outcome, 'miss');
    await pause();
    assert.equal(disk.deleted.length, 1);
  });

  it(`a copy that was let go of unused is kept when memory ran out on ${name}, and deleted when it is missing`, async () => {
    const [entry] = Object.values(disk.entries);
    disk.tooLarge = name;
    endUnusedOpfsRead(readOpfsSnapshotFiles(entry), entry);
    await pause();
    assert.deepEqual(disk.deleted, []);
    disk.tooLarge = '';
    disk.files.delete(name);
    endUnusedOpfsRead(readOpfsSnapshotFiles(entry), entry);
    await pause();
    assert.deepEqual(disk.deleted, [entry.dirName]);
  });
}
