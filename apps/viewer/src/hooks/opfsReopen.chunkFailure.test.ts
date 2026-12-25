/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Regression test (#15338): the metadata decoder of an instant reopen is a chunk
 * of its own. When it does not load, the file is read instead, and the stored
 * copy, which is good, stays.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { registerHooks, type ResolveHookSync } from 'node:module';
import { it, type TestContext } from 'node:test';
import { NOOP_LOAD_TRACE } from '@ifc-lite/load-trace';
import { clearDirectSnapshotOwner, hasActiveDirectSnapshotOwner } from '../components/viewer/sceneSnapshotOwnership.js';
import { acknowledgeSnapshotTypeIndex, snapshotTypeIndex, subscribeSnapshotTypeIndex } from '../components/viewer/snapshot-type-index.js';
import { useViewerStore } from '../store/index.js';
import { disk, SnapshotWorker, storedSceneRenderer, storeOnDisk } from '../test/stored-snapshot.js';
import { markModelLoadEnded } from './modelLoadEnd.js';
import { tryOpfsFastReopen } from './opfsReopen.js';
import { setGlobalRendererRef } from './useBCF.js';

function replace(t: TestContext, target: object, key: PropertyKey, value: unknown): void {
  const before = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, value });
  t.after(() => { if (before) Object.defineProperty(target, key, before); else Reflect.deleteProperty(target, key); });
}

it('a decoder chunk that does not load is a miss that keeps the stored copy (#15338)', async t => {
  replace(t, globalThis, 'Worker', SnapshotWorker);
  replace(t, navigator, 'gpu', {});
  replace(t, navigator, 'storage', { getDirectory() {} });
  replace(t, navigator, 'locks', {
    request: async (_name: string, options: object | (() => Promise<void>), callback?: () => Promise<void>) => (typeof options === 'function' ? options : callback!)(),
  });
  let failures = 0, offline = true;
  function resolve(
    specifier: string,
    context: Parameters<ResolveHookSync>[1],
    nextResolve: Parameters<ResolveHookSync>[2],
  ) {
    if (offline && specifier.endsWith('/opfsReopenSections.js')) {
      failures++;
      throw new TypeError('Failed to fetch dynamically imported module');
    }
    return nextResolve(specifier, context);
  }
  const hooks = registerHooks({ resolve });
  t.after(() => hooks.deregister());
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
  process.on('unhandledRejection', onUnhandled);
  t.after(() => { process.off('unhandledRejection', onUnhandled); });

  const events: string[] = [];
  const { state: drawn, renderer } = storedSceneRenderer(events);
  t.after(() => { setGlobalRendererRef(null); clearDirectSnapshotOwner(); useViewerStore.setState({ models: new Map(), ifcDataStore: null }); });
  t.after(subscribeSnapshotTypeIndex(() => acknowledgeSnapshotTypeIndex(snapshotTypeIndex())));
  const text = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('first.ifc','',(),(),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Proj00000000000000001',$,'First',$,$,$,$,$,$);
/*${' '.repeat(4096)}*/
ENDSEC;
END-ISO-10303-21;`;
  const file = new File([text], 'first.ifc');
  let stale = false;
  const reopen = () => tryOpfsFastReopen({
    file, fileSizeMB: file.size / 1024 ** 2, target: { kind: 'primary' }, modelId: 'first',
    totalStartTime: 0, wasHidden: () => false, isResourceRetryLoad: false, isStale: () => stale, trace: NOOP_LOAD_TRACE,
    preflightReplacement: () => true, beginLoad: () => { useViewerStore.setState({ models: new Map([['first', { id: 'first', visible: true }]]) as never }); },
    setProgress() {}, setGeometryResult() {}, updateModel() {},
    finalizeModel: async (_store, _geometry, _schema, patch) => { patch.publishWith!(() => events.push('registered')); },
    settleLoadUi: () => { markModelLoadEnded('first'); },
    revalidateServedCacheHit: async () => {}, watchLoadSupersession: () => ({ signal: new AbortController().signal, stop() {} }),
  });
  const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

  for (const [entry, worldView] of [['draws first', false], ['is validated first', undefined]] as const) {
    await t.test(`an entry that ${entry}`, async () => {
      events.length = 0; failures = 0; drawn.direct = false; offline = true;
      useViewerStore.setState({ models: new Map() });
      setGlobalRendererRef({ current: renderer });
      const key = await storeOnDisk(file, { worldView });
      assert.equal(await reopen(), 'miss', 'the ordinary load reads the file');
      await pause(20);
      assert.equal(failures, 1, 'the chunk was asked for and did not load');
      assert.equal(hasActiveDirectSnapshotOwner(), false, 'nothing of the stored scene is left behind');
      assert.equal(events.includes('registered'), false);
      assert.deepEqual(disk.purged, []);
      assert.ok(disk.entries[key], 'the stored copy is good and stays');

      offline = false;
      useViewerStore.setState({ models: new Map() });
      assert.equal(await reopen(), 'served', 'and serves the next opening');
      clearDirectSnapshotOwner();
      useViewerStore.setState({ models: new Map(), ifcDataStore: null });
    });
  }

  await t.test('a load superseded while it waits for the 3D view', async () => {
    failures = 0; offline = true;
    setGlobalRendererRef(null);
    const key = await storeOnDisk(file);
    const reopening = reopen();
    for (let waited = 0; waited < 100 && failures === 0; waited++) await pause(5);
    await pause(20);
    assert.equal(failures, 1, 'the chunk failed during the wait');
    stale = true;
    assert.equal(await reopening, 'stale');
    await pause(20);
    assert.deepEqual(disk.purged, []);
    assert.ok(disk.entries[key]);
  });
  assert.deepEqual(unhandled, []);
});
