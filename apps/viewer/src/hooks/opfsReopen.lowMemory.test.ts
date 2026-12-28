/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { it, type TestContext } from 'node:test';
import { NOOP_LOAD_TRACE } from '@ifc-lite/load-trace';
import { clearDirectSnapshotOwner } from '../components/viewer/sceneSnapshotOwnership.js';
import { acknowledgeSnapshotTypeIndex, snapshotTypeIndex, subscribeSnapshotTypeIndex } from '../components/viewer/snapshot-type-index.js';
import { useViewerStore } from '../store/index.js';
import { markModelLoadEnded } from './modelLoadEnd.js';
import { getOpfsAnalysisBacking } from '../services/opfs-cache/opfs-analysis-backing.js';
import type { OpfsWorkerRequest, OpfsWorkerResponse } from '../services/opfs-cache/opfs-io.worker.js';
import { disk, SnapshotWorker, storedSceneRenderer, storeOnDisk } from '../test/stored-snapshot.js';
import { tryOpfsFastReopen } from './opfsReopen.js';
import { setGlobalRendererRef } from './useBCF.js';

function replace(t: TestContext, target: object, key: PropertyKey, value: unknown): void {
  const previous = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, value });
  t.after(() => {
    if (previous) Object.defineProperty(target, key, previous);
    else Reflect.deleteProperty(target, key);
  });
}

it('#15335 reopening with too little memory preserves the stored copy', async t => {
  const file = new File([`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('first.ifc','',(),(),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Proj00000000000000001',$,'First',$,$,$,$,$,$);
/*${' '.repeat(8192)}*/
ENDSEC;
END-ISO-10303-21;`], 'first.ifc');
  let readFromWorker: ((event: Pick<MessageEvent<OpfsWorkerRequest>, 'data'>) => void) | undefined;
  let deliver: ((response: OpfsWorkerResponse) => void) | undefined;
  let cpuFailure: Error | undefined;
  let backing: ReturnType<typeof getOpfsAnalysisBacking>;
  let readFailure: Error | undefined;
  let readMetadata: (() => Promise<void>) | undefined;
  let afterAdoption: (() => void) | undefined;
  let holdLocks: Promise<void> | undefined;
  let waitBeforeDelete: Promise<void> | undefined;
  let onWorkerError: (() => void) | undefined;
  let superseded = false;
  let gpuReads = 0;
  const generationDirectory = {
    async getFileHandle(name: string) {
      if (name === 'cpu.bin' && cpuFailure) throw cpuFailure;
      const buffer = disk.files.get(name);
      if (!buffer) throw new DOMException(name, 'NotFoundError');
      return {
        async getFile() {
          return {
            async arrayBuffer() {
              if (name === 'gpu.bin') {
                gpuReads++;
                if (readFailure) throw readFailure;
              }
              if (name === 'meta.bin') await readMetadata?.();
              return buffer.slice(0);
            },
          };
        },
      };
    },
  };

  replace(t, globalThis, 'self', {
    addEventListener(_kind: string, listener: typeof readFromWorker) { readFromWorker = listener; },
  });
  replace(t, globalThis, 'postMessage', (response: OpfsWorkerResponse) => deliver?.(response));
  replace(t, navigator, 'gpu', {});
  replace(t, navigator, 'storage', {
    async getDirectory() {
      return { async getDirectoryHandle() { return { async getDirectoryHandle() { return generationDirectory; } }; } };
    },
  });
  replace(t, navigator, 'locks', {
    request: async (_name: string, options: object | (() => Promise<void>), callback?: () => Promise<void>) => {
      await holdLocks;
      return (typeof options === 'function' ? options : callback!)();
    },
  });
  await import(new URL('../services/opfs-cache/opfs-io.worker.ts?reopen-15335', import.meta.url).href);
  assert.ok(readFromWorker, 'the actual OPFS worker registered its read handler');
  class WorkerWithDiskRead extends SnapshotWorker {
    postMessage(request: OpfsWorkerRequest) {
      if (request.kind === 'deleteEntry' && waitBeforeDelete) {
        const pending = waitBeforeDelete;
        waitBeforeDelete = undefined;
        void pending.then(() => super.postMessage(request));
        return;
      }
      if (request.kind !== 'readFiles') return super.postMessage(request);
      deliver = response => {
        this.onmessage?.({ data: response });
        if (response.kind === 'error') onWorkerError?.();
      };
      readFromWorker!({ data: request });
    }
  }
  replace(t, globalThis, 'Worker', WorkerWithDiskRead);

  const drawn = storedSceneRenderer();
  setGlobalRendererRef({ current: drawn.renderer });
  t.after(() => setGlobalRendererRef(null));
  t.after(subscribeSnapshotTypeIndex(() => acknowledgeSnapshotTypeIndex(snapshotTypeIndex())));
  const reset = () => {
    clearDirectSnapshotOwner();
    useViewerStore.setState({ ifcDataStore: null, models: new Map() });
  };
  t.after(reset);
  let published = 0, kept = 0;
  const reopen = (open = tryOpfsFastReopen, source = file) => open({
    file: source, fileSizeMB: source.size / 1024 ** 2, target: { kind: 'primary' }, modelId: 'first',
    totalStartTime: 0, wasHidden: () => false, isResourceRetryLoad: false, isStale: () => superseded, trace: NOOP_LOAD_TRACE,
    preflightReplacement: () => true,
    keepStoredCopy: () => { kept++; },
    beginLoad() {
      useViewerStore.setState({ models: new Map([['first', { id: 'first', visible: true }]]) as never });
    },
    setProgress() {}, setGeometryResult() {}, updateModel() { afterAdoption?.(); },
    async finalizeModel(store, _geometry, _schema, patch) {
      backing = store ? getOpfsAnalysisBacking(store) : undefined;
      patch.publishWith?.(() => { published++; });
    },
    settleLoadUi() { markModelLoadEnded('first'); },
    async revalidateServedCacheHit() {}, watchLoadSupersession: () => ({ signal: new AbortController().signal, stop() {} }),
  });

  await t.test('#15335 non-memory disk errors retire the copy and let the IFC rebuild it', async () => {
    const key = await storeOnDisk(file, {});
    readFailure = new DOMException('Could not read snapshot', 'NotReadableError');
    assert.equal(await reopen(), 'miss');
    assert.deepEqual(disk.purged, [key]);
    assert.equal(disk.entries[key], undefined);
    assert.equal(kept, 0);
  });

  await t.test('#15335 a wrapped allocation failure keeps the same copy for the next opening', async () => {
    const key = await storeOnDisk(file, {});
    readFailure = new Error('Read failed', { cause: new RangeError('Array buffer allocation failed') });
    assert.equal(await reopen(), 'miss');
    assert.deepEqual(disk.purged, []);
    assert.ok(disk.entries[key]);
    assert.equal(kept, 1, 'the cold load must not rewrite the preserved generation');
    assert.equal(published, 0);
    readFailure = undefined;
    reset();
    assert.equal(await reopen(), 'served');
    assert.equal(published, 1);
    assert.deepEqual(disk.purged, []);
    reset();
  });

  await t.test('#15335 running out of memory while decoding the GPU frame preserves the same generation', async ({ mock }) => {
    reset();
    const key = await storeOnDisk(file, {});
    const before = kept;
    const parse = JSON.parse;
    const failure = mock.method(JSON, 'parse', (text: string, reviver?: Parameters<typeof parse>[1]) => {
      if (text.includes('"sceneSnapshotKey"') && text.includes('"instancedShards"')) throw new RangeError('Array buffer allocation failed');
      return parse(text, reviver);
    });
    try {
      assert.equal(await reopen(), 'miss');
    } finally { failure.mock.restore(); }
    assert.equal(kept, before + 1);
    assert.deepEqual(disk.purged, []);
    assert.ok(disk.entries[key]);
    reset();
    assert.equal(await reopen(), 'served');
    reset();
  });

  await t.test('a truncated GPU file falls back and deletes the corrupt generation', async () => {
    const otherFile = new File([file, '\n'], 'second.ifc');
    const key = await storeOnDisk(otherFile, {});
    disk.files.set('gpu.bin', disk.files.get('gpu.bin')!.slice(0, 12));
    assert.equal(await reopen(tryOpfsFastReopen, otherFile), 'miss');
    assert.deepEqual(disk.purged, [key]);
    assert.equal(disk.entries[key], undefined);
  });

  await t.test('#15335 an aborted read keeps the generation usable on the next open in this session', async () => {
    const source = new File([file, '\n\n'], 'interrupted.ifc');
    const key = await storeOnDisk(source, { worldView: false });
    const generation = disk.entries[key].dirName;
    const before = { published, kept, gpuReads };
    const open = () => reopen(tryOpfsFastReopen, source);
    readFailure = new DOMException('Read interrupted', 'AbortError');
    assert.equal(await open(), 'miss');
    assert.equal(kept, before.kept + 1, 'the ordinary load must not replace the copy');
    assert.deepEqual(disk.purged, []);
    readFailure = undefined;
    reset();

    // Let GPU adoption finish before a superseding load interrupts the remaining read.
    let release!: () => void;
    const adopted = new Promise<void>(resolve => { release = resolve; });
    let didAdopt = false;
    afterAdoption = () => { didAdopt = true; release(); };
    readMetadata = async () => {
      await adopted;
      superseded = true;
      throw new DOMException('Read interrupted', 'AbortError');
    };
    // Unblock the worker even if the viewer regresses to awaiting metadata before the draw.
    const timeout = setTimeout(release, 5000);
    try {
      assert.equal(await open(), 'stale');
      assert.ok(didAdopt);
    } finally {
      clearTimeout(timeout);
      release();
    }
    assert.ok(superseded);
    assert.equal(drawn.state.direct, false, 'the abandoned scene was withdrawn');
    assert.equal(snapshotTypeIndex(), null);
    assert.equal(published, before.published);
    assert.deepEqual(disk.purged, []);
    assert.equal(disk.entries[key]?.dirName, generation);
    readMetadata = undefined;
    afterAdoption = undefined;
    superseded = false;
    reset();

    assert.equal(await open(), 'served');
    assert.equal(gpuReads, before.gpuReads + 3, 'cancellation must not blacklist the generation');
    assert.equal(published, before.published + 1);
    assert.deepEqual(disk.purged, []);
  });

  await t.test('#15335 an interrupted CPU read preserves the copy while a missing frame retires it', async () => {
    reset();
    const source = new File([file, '\n\n\n'], 'cpu.ifc');
    const key = await storeOnDisk(source, {});
    const generation = disk.entries[key].dirName;
    assert.equal(await reopen(tryOpfsFastReopen, source), 'served');
    assert.ok(backing);
    cpuFailure = new DOMException('Read interrupted', 'AbortError');
    await assert.rejects(backing.readMeshes(), { name: 'AbortError' });
    assert.deepEqual(disk.purged, []);
    assert.equal(disk.entries[key]?.dirName, generation);

    cpuFailure = undefined; // the fixture has no cpu.bin
    await assert.rejects(backing.readMeshes(), /could not be restored/);
    assert.deepEqual(disk.purged, [key]);
  });

  await t.test('#15335 purging a stale !serve entry does not suppress replacement caching', async () => {
    // 1) Speculative read has not started yet when !serve purges the entry (started === null).
    reset();
    const pendingSource = new File([file, '\n\n\n\n'], 'stale-pending.ifc', { lastModified: 1_700_000_000_000 });
    const pendingKey = await storeOnDisk(pendingSource, {});
    disk.entries[pendingKey].fullSourceHash = 'legacy-bare-sha256';
    const beforePending = { kept, gpuReads };
    let releaseLocks!: () => void;
    holdLocks = new Promise<void>(resolve => { releaseLocks = resolve; });
    try {
      assert.equal(await reopen(tryOpfsFastReopen, pendingSource), 'miss');
      assert.deepEqual(disk.purged, [pendingKey]);
      assert.equal(disk.entries[pendingKey], undefined);
      assert.equal(kept, beforePending.kept, 'purging a stale entry must not suppress replacement caching');
      assert.equal(gpuReads, beforePending.gpuReads, 'the speculative read had not started yet');
      disk.files.delete('gpu.bin');
    } finally {
      holdLocks = undefined;
      releaseLocks();
    }
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(disk.purged, [pendingKey], 'endUnusedOpfsRead must not re-delete the purged entry');

    // 2) Speculative read started and was interrupted (AbortError) before !serve finishes purging.
    reset();
    const abortedSource = new File([file, '\n\n\n\n\n'], 'stale-aborted.ifc', { lastModified: 1_700_000_000_001 });
    const abortedKey = await storeOnDisk(abortedSource, {});
    disk.entries[abortedKey].fullSourceHash = 'legacy-bare-sha256';
    const beforeAborted = { kept, gpuReads };
    let markFailed!: () => void;
    const failed = new Promise<void>(resolve => { markFailed = resolve; });
    onWorkerError = markFailed;
    // Let the worker error handler mark `started.interrupted() === true` before deleteEntry completes.
    waitBeforeDelete = failed.then(() => undefined);
    readFailure = new DOMException('Read interrupted', 'AbortError');
    const timeout = setTimeout(markFailed, 5000);
    try {
      assert.equal(await reopen(tryOpfsFastReopen, abortedSource), 'miss');
    } finally {
      clearTimeout(timeout);
      markFailed();
      readFailure = undefined;
      onWorkerError = undefined;
      waitBeforeDelete = undefined;
    }
    assert.deepEqual(disk.purged, [abortedKey]);
    assert.equal(disk.entries[abortedKey], undefined);
    assert.equal(gpuReads, beforeAborted.gpuReads + 1, 'the speculative read ran and hit AbortError');
    assert.equal(kept, beforeAborted.kept, 'an interrupted speculative read must not suppress replacement caching after !serve purge');
  });
});
