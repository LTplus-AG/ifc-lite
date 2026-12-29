/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12980: into an empty viewer, a stored scene its writer cleared of World View
 * draws while the metadata is still being read. What the metadata then says can
 * still withdraw it, and nothing is published before it has been checked.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { File as NativeFile } from 'node:buffer';
import { it, type TestContext } from 'node:test';
import { NOOP_LOAD_TRACE } from '@ifc-lite/load-trace';
import { hasActiveDirectSnapshotOwner, clearDirectSnapshotOwner } from '../components/viewer/sceneSnapshotOwnership.js';
import { acknowledgeSnapshotTypeIndex, snapshotTypeIndex, subscribeSnapshotTypeIndex } from '../components/viewer/snapshot-type-index.js';
import { useViewerStore } from '../store/index.js';
import { deferred } from '../test/race.js';
import { buildShardBytes } from '../test/instanced-shard-fixture.js';
import { blobChunks, hashSource } from '../lib/model-placement/source-identity-hash.js';
import { disk, SnapshotWorker, storedSceneRenderer, storeOnDisk } from '../test/stored-snapshot.js';
import { markModelLoadEnded } from './modelLoadEnd.js';
import { tryOpfsFastReopen } from './opfsReopen.js';
import type { OpfsFastReopenHookParams } from './opfsReopenBridge.js';
import { setGlobalRendererRef } from './useBCF.js';

function replace(t: TestContext, target: object, key: PropertyKey, value: unknown): void {
  const before = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, value });
  t.after(() => { if (before) Object.defineProperty(target, key, before); else Reflect.deleteProperty(target, key); });
}

async function storeModel(worldView: false | undefined, crs = '', shards: ArrayBuffer[] = []): Promise<{ file: File; key: string }> {
  const text = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('first.ifc','',(),(),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Proj00000000000000001',$,'First',$,$,$,$,$,$);
${crs}/*${' '.repeat(4096)}*/
ENDSEC;
END-ISO-10303-21;`;
  const file = new File([text], 'first.ifc');
  return { file, key: await storeOnDisk(file, { worldView, shards }) };
}

it('#12980 the stored scene of an empty viewer draws before its metadata, which can still withdraw it', async t => {
  replace(t, globalThis, 'Worker', SnapshotWorker);
  replace(t, navigator, 'gpu', {});
  replace(t, navigator, 'storage', { getDirectory() {} });
  replace(t, navigator, 'locks', {
    request: async (_name: string, options: object | (() => Promise<void>), callback?: () => Promise<void>) => (typeof options === 'function' ? options : callback!)(),
  });
  const events: string[] = [];
  const { state: drawn, renderer } = storedSceneRenderer(events);
  setGlobalRendererRef({ current: renderer });
  t.after(() => setGlobalRendererRef(null));
  t.after(() => useViewerStore.setState({ models: new Map() }));
  t.after(subscribeSnapshotTypeIndex(() => acknowledgeSnapshotTypeIndex(snapshotTypeIndex())));

  const reopen = (file: File, finalizeModel: OpfsFastReopenHookParams['finalizeModel'], isStale = () => false) => tryOpfsFastReopen({
    file, fileSizeMB: file.size / 1024 ** 2, target: { kind: 'primary' }, modelId: 'first',
    totalStartTime: 0, wasHidden: () => false, isResourceRetryLoad: false, isStale, trace: NOOP_LOAD_TRACE,
    preflightReplacement: () => true, beginLoad: () => { events.push('begin'); useViewerStore.setState({ models: new Map([['first', { id: 'first', visible: true }]]) as never }); },
    setProgress() {}, setGeometryResult: (g) => { if (g) events.push('geometry'); }, updateModel() {},
    finalizeModel, settleLoadUi: () => { events.push('settled'); markModelLoadEnded('first'); },
    revalidateServedCacheHit: async () => {}, watchLoadSupersession: () => ({ signal: new AbortController().signal, stop() {} }),
  });
  const neverPublished = async () => { events.push('PUBLISHED'); }; // recorded, not thrown: the reopen would catch it and withdraw
  const holdMetadata = () => {
    let release!: () => void;
    disk.metadata = new Promise<void>((done) => { release = () => { events.push('metadata'); done(); }; });
    return release;
  };
  /** Release the metadata once `event` happened, or after 300 ms, so a path that waits for it still ends. */
  const releaseAfter = async (event: string, release: () => void) => {
    for (let waited = 0; waited < 60 && !events.includes(event); waited++) await new Promise((done) => setTimeout(done, 5));
    release();
  };
  const reset = () => { events.length = 0; drawn.direct = false; useViewerStore.setState({ models: new Map() }); };

  for (const scenario of ['changed', 'superseded', 'same'] as const) await t.test(`#15259 verifies a download before the first OPFS frame (${scenario})`, async t => {
    replace(t, globalThis, 'File', NativeFile); // happy-dom substitutes Date.now() for zero
    t.after(() => { clearDirectSnapshotOwner(); useViewerStore.setState({ ifcDataStore: null }); });
    reset();
    const { file, key } = await storeModel(false);
    const downloaded = new File([await file.arrayBuffer()], file.name, { lastModified: 0 });
    const hash = await hashSource(file.size, blobChunks(file));
    assert.ok(hash);
    disk.entries[key].fullSourceHash = scenario === 'changed' ? hash + 'changed' : hash;
    const started = deferred(), release = deferred();
    class IdentityWorker {
      onmessage?: (message: { data: string | undefined }) => void;
      async postMessage(request: { file: File }) {
        started.resolve();
        await release.promise;
        this.onmessage?.({ data: await hashSource(request.file.size, blobChunks(request.file)) });
      }
      terminate() {}
    }
    replace(t, globalThis, 'Worker', function worker(url: URL) {
      return url.pathname.includes('source-identity') ? new IdentityWorker() : new SnapshotWorker();
    });
    let stale = false;
    const pending = reopen(downloaded, async (_store, _geometry, _schema, patch) => {
      patch.publishWith!(() => events.push('published'));
    }, () => stale);
    await Promise.race([pending, started.promise]);
    stale = scenario === 'superseded';
    release.resolve();
    assert.equal(events.length, 0, 'nothing was adopted while the hash was pending');
    assert.equal(started.settled(), true);
    if (scenario === 'same') {
      assert.equal(await pending, 'served');
      assert.ok(events.includes('drawn') && events.includes('published'));
    } else {
      assert.equal(await pending, stale ? 'stale' : 'miss');
      assert.deepEqual(events, []);
    }
    assert.deepEqual(disk.purged, scenario === 'changed' ? [key] : []);
  });

  await t.test('draws first, then publishes everything in one synchronous block', async t => {
    reset();
    t.after(() => { clearDirectSnapshotOwner(); useViewerStore.setState({ ifcDataStore: null }); });
    const { file } = await storeModel(false);
    const release = holdMetadata();
    const reopening = reopen(file, async (_store, _geometry, _schema, patch) => {
      assert.ok(patch.publishWith, 'the finalizer is handed the publication');
      patch.publishWith(() => events.push('registered'));
      events.push('block-end');
    });
    await releaseAfter('drawn', release);
    assert.equal(await reopening, 'served');
    assert.deepEqual(events, ['begin', 'drawn', 'metadata', 'geometry', 'registered', 'settled', 'block-end']);
    assert.deepEqual(disk.purged, []);
  });

  await t.test('a corrupt meta.bin found after the draw clears the scene, purges the entry and falls back', async () => {
    reset();
    const { file, key } = await storeModel(false);
    disk.files.set('meta.bin', disk.files.get('meta.bin')!.slice(0, 40));
    const release = holdMetadata();
    const reopening = reopen(file, neverPublished);
    await releaseAfter('drawn', release);
    assert.equal(await reopening, 'miss', 'the ordinary load takes over');
    assert.deepEqual(events, ['begin', 'drawn', 'metadata', 'cleared']);
    assert.equal(hasActiveDirectSnapshotOwner(), false);
    assert.equal(snapshotTypeIndex(), null);
    assert.deepEqual(disk.purged, [key]);
  });

  await t.test('a World View model whose entry claims otherwise is withdrawn, and the entry purged', async () => {
    reset();
    const { file, key } = await storeModel(false, "#7=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,$);\n");
    const release = holdMetadata();
    const reopening = reopen(file, neverPublished);
    await releaseAfter('drawn', release);
    assert.equal(await reopening, 'miss');
    assert.deepEqual(events, ['begin', 'drawn', 'metadata', 'cleared']);
    assert.deepEqual(disk.purged, [key], 'kept, it would draw and withdraw again on every open');
  });

  for (const [entry, worldView, before] of [['draws first', false, ['begin']], ['is validated first', undefined, []]] as const) {
    await t.test(`a stored model with a part that cannot be read is never drawn, and is read from the file again (an entry that ${entry})`, async () => {
      reset();
      disk.metadata = Promise.resolve();
      const { file, key } = await storeModel(worldView, '', [buildShardBytes(7), new ArrayBuffer(12)]);
      assert.equal(await reopen(file, neverPublished), 'miss', 'the ordinary load reads the file, and tells the user if the part is still missing');
      assert.deepEqual(events, before, 'nothing of the stored scene was drawn');
      assert.equal(hasActiveDirectSnapshotOwner(), false);
      assert.deepEqual(disk.purged, [key], 'kept, it would be refused on every open');
    });
  }

  await t.test('an entry without the World View record validates its metadata before it resets or draws', async t => {
    reset();
    t.after(() => { clearDirectSnapshotOwner(); useViewerStore.setState({ ifcDataStore: null }); });
    const { file } = await storeModel(undefined);
    const release = holdMetadata();
    const reopening = reopen(file, async (_store, _geometry, _schema, patch) => { patch.publishWith!(() => events.push('registered')); });
    await releaseAfter('drawn', release);
    assert.equal(await reopening, 'served');
    assert.deepEqual(events, ['metadata', 'begin', 'drawn', 'geometry', 'registered', 'settled']);
  });
});
