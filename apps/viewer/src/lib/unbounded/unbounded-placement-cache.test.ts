/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { indexStreamed, MemoryOpfs, MemoryStorageWorker, STREAMED } from '../../test/memory-opfs.js';
import { OpfsStorageClient } from './opfs-storage-client.js';
import { UNBOUNDED_MANIFEST_VERSION, type UnboundedManifest } from './opfs-storage-host.js';

it('rebuilds an origin-based v8 index before reading any tile tables (#14994)', async t => {
  const disk = new MemoryOpfs();
  const { key, fileSize, lastModified } = STREAMED;
  const open = () => {
    const client = new OpfsStorageClient(undefined, new MemoryStorageWorker(disk));
    t.after(() => client.dispose());
    return client;
  };
  const first = open();
  await indexStreamed(first, 1);
  await first.close();

  // Keep the fingerprint and geometry revision valid so only the placement rule differs.
  const manifest: UnboundedManifest = JSON.parse(new TextDecoder().decode(disk.files.get('manifest.json')!));
  const stale = new TextEncoder().encode(JSON.stringify({ ...manifest, version: 8 }));
  disk.files.set('manifest.json', stale.slice());
  const reads: string[] = [];
  disk.onRead = name => { reads.push(name); };
  const opens: string[] = [];
  disk.onOpen = name => { opens.push(name); };
  const next = open();
  assert.equal((await next.checkWarm(key, fileSize, lastModified)).hit, false);
  assert.deepEqual(reads, ['manifest.json']);
  assert.deepEqual(opens, []);
  assert.deepEqual(disk.files.get('manifest.json'), stale);

  await indexStreamed(next, 2);
  await next.close();
  const last = open();
  const warm = await last.checkWarm(key, fileSize, lastModified);
  assert.equal(warm.hit, true);
  assert.equal(warm.manifest?.version, UNBOUNDED_MANIFEST_VERSION);
  assert.deepEqual(await last.readTileProducts(2), Uint32Array.of(1002));
});
