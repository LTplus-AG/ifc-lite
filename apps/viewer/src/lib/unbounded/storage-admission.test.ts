/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Who has the stored folder of a streamed file, asked before the open model goes (#14916). */

import '../../test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it, mock } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { MemoryOpfs, MemoryStorageWorker } from '../../test/memory-opfs.js';
import { __resetStaleDeploymentForTests } from '../stale-deployment.js';
import { noteOpenedHere, openHere } from './opfs-folder-owner.js';
import { OpfsStorageClient } from './opfs-storage-client.js';
import { MissingWorkerScriptError } from './opfs-storage-error.js';
import { admitStorage } from './storage-admission.js';
import { UnboundedPreAdmissionError } from './unbounded-layer-binding.js';
import { streamingFileKey } from './unbounded-warm-index.js';

const GIB = 1024 ** 3;
const storage = Object.getOwnPropertyDescriptor(navigator, 'storage');
afterEach(() => {
  if (storage) Object.defineProperty(navigator, 'storage', storage);
  else Reflect.deleteProperty(navigator, 'storage');
});

const room = (quota: number, usage = 0) => Object.defineProperty(navigator, 'storage', {
  configurable: true, value: { getDirectory: async () => ({}), estimate: async () => ({ quota, usage }) },
});
const admit = (client: OpfsStorageClient, file: File) => admitStorage(client, file, new AbortController().signal);
const reasonOf = (error: unknown) => (error instanceof UnboundedPreAdmissionError ? error.storage?.reason : String(error));

for (const taken of [false, true]) {
  it(`${taken ? 'refuses a file that another tab took' : 'waits for a file that is not free yet'} just after this tab closed it (#14916)`, async () => {
    room(80 * GIB);
    const opfs = new MemoryOpfs(), storage = new MemoryStorageWorker(opfs), client = new OpfsStorageClient(undefined, storage);
    const holder = new OpfsStorageClient(undefined, new MemoryStorageWorker(opfs));
    await holder.beginCold('any key: the storage in memory has one folder');
    const file = new File([`ISO-10303-21; closed ${taken}`], 'closed.ifc', { lastModified: 1 }), key = await streamingFileKey(file);
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
    try {
      noteOpenedHere(key)();
      let outcome: unknown;
      void admitStorage(client, file, new AbortController().signal).then(() => { outcome = 'let in'; }, (error: unknown) => { outcome = error; });
      while (!storage.received.includes('isInUse')) await setImmediate();
      let waited = 0;
      for (; !outcome && waited < 10_000; waited += 100) {
        if (!taken && waited === 300) holder.dispose();
        for (let i = 0; i < 20; i++) await setImmediate();
        mock.timers.tick(100);
      }
      if (taken) assert.ok(outcome instanceof UnboundedPreAdmissionError && outcome.storage?.reason === 'already-open', String(outcome));
      else assert.equal(outcome, 'let in');
      assert.ok(waited > 200 && waited < (taken ? 6000 : 1000), `after ${waited} ms`);
    } finally {
      mock.timers.reset();
      holder.dispose();
      client.dispose();
    }
  });
}

it('lets a file in again while the session of this tab is still opening it (#14916)', async () => {
  room(80 * GIB);
  const opfs = new MemoryOpfs(), first = new OpfsStorageClient(undefined, new MemoryStorageWorker(opfs)), second = new OpfsStorageClient(undefined, new MemoryStorageWorker(opfs));
  const file = new File(['ISO-10303-21; again'], 'again.ifc', { lastModified: 1 }), key = await streamingFileKey(file);
  let reached = false;
  opfs.onOpen = name => { if (name === 'types.sst' && !reached) { reached = true; return new Promise(() => {}); } };
  const opening = first.beginCold(key).catch((error: unknown) => error);
  while (!reached) await setImmediate();
  const { open } = await admit(second, file);
  first.dispose();
  await opening;
  assert.equal((await open()).hit, false, 'the first session has freed it');
  assert.equal(openHere(key), false);
  second.dispose();
});

it('does not count a file as open here when another tab has it (#14916)', async () => {
  const opfs = new MemoryOpfs(), other = new MemoryStorageWorker(opfs), client = new OpfsStorageClient(undefined, new MemoryStorageWorker(opfs));
  other.postMessage({ id: 1, kind: 'beginCold', key: 'theirs', requiredBytes: 0 }, []);
  await assert.rejects(client.beginCold('theirs'), { name: 'NoModificationAllowedError' });
  assert.equal(openHere('theirs'), false);
  client.dispose();
});

it('says that a file is open already, not that space is missing, when this tab has it open (#14916)', async () => {
  room(0.9 * GIB, 0.7 * GIB);
  const opfs = new MemoryOpfs(), first = new OpfsStorageClient(undefined, new MemoryStorageWorker(opfs)), second = new OpfsStorageClient(undefined, new MemoryStorageWorker(opfs));
  const file = new File(['ISO-10303-21; full'], 'full.ifc', { lastModified: 1 });
  await first.beginCold(await streamingFileKey(file));
  assert.equal(reasonOf(await admit(second, file).catch((error: unknown) => error)), 'already-open');
  first.dispose();
  second.dispose();
});

/** A worker that is lost when it is asked whether the file is open. */
class LostWorker extends MemoryStorageWorker {
  constructor(private readonly event: Event) { super(new MemoryOpfs()); }
  override postMessage(...[message, transfer]: Parameters<MemoryStorageWorker['postMessage']>) {
    if (message.kind === 'isInUse') this.onerror?.(this.event as ErrorEvent);
    else super.postMessage(message, transfer);
  }
}

it('refuses while the open model is still there when the storage worker is lost meanwhile (#14916)', async () => {
  room(80 * GIB);
  const client = new OpfsStorageClient(undefined, new LostWorker(new ErrorEvent('error', { message: 'crashed' })));
  assert.equal(reasonOf(await admit(client, new File(['ISO-10303-21; lost'], 'lost.ifc')).catch((error: unknown) => error)), 'storage-failed');
});

it('says that the script of the worker is missing, also when space is missing too (#14928)', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 503 }));
  t.after(__resetStaleDeploymentForTests);
  room(0.9 * GIB, 0.7 * GIB);
  const client = new OpfsStorageClient(undefined, new LostWorker(new Event('error')));
  await assert.rejects(admit(client, new File(['ISO-10303-21; missing'], 'missing.ifc')), MissingWorkerScriptError);
});
