/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Who has the stored folder of a streamed file, asked before the open model goes (#14916). */

import '../../test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it, mock, type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Blob as NativeBlob, File as NativeFile } from 'node:buffer';
import { FolderOpfs } from '../../test/folder-opfs.js';
import { createViewerOpenModel } from '../flow/open-model.js';
import { STRIPE_SAMPLE_BYTES } from './unbounded-stripe-hash.js';
import { indexStreamed, MemoryOpfs, MemoryStorageWorker, STREAMED } from '../../test/memory-opfs.js';
import { __resetStaleDeploymentForTests } from '../stale-deployment.js';
import { noteOpenedHere, openHere } from './opfs-folder-owner.js';
import { OpfsStorageClient } from './opfs-storage-client.js';
import { MissingWorkerScriptError } from './opfs-storage-error.js';
import { admitStorage } from './storage-admission.js';
import { UnboundedPreAdmissionError } from './unbounded-layer-binding.js';
import { streamingFileKey } from './unbounded-warm-index.js';

const GIB = 1024 ** 3;
const storage = Object.getOwnPropertyDescriptor(navigator, 'storage');
/** Ended after each test, also after a failed one: a request that waits keeps the process alive. */
const clients: OpfsStorageClient[] = [];
function open(worker: MemoryStorageWorker): OpfsStorageClient {
  const client = new OpfsStorageClient(undefined, worker);
  clients.push(client);
  return client;
}
afterEach(() => {
  for (const client of clients.splice(0)) client.dispose();
  if (storage) Object.defineProperty(navigator, 'storage', storage);
  else Reflect.deleteProperty(navigator, 'storage');
});

const room = (quota: number, usage = 0) => Object.defineProperty(navigator, 'storage', {
  configurable: true, value: { getDirectory: async () => ({}), estimate: async () => ({ quota, usage }) },
});
const admit = (client: OpfsStorageClient, file: File) => admitStorage(client, file, new AbortController().signal);
const reasonOf = (error: unknown) => (error instanceof UnboundedPreAdmissionError ? error.storage?.reason : String(error));

function useNativeFiles(t: TestContext) {
  const prior = { File, Blob };
  Object.assign(globalThis, { File: NativeFile, Blob: NativeBlob }); // happy-dom replaces a zero date with now
  t.after(() => { Object.assign(globalThis, prior); });
}

// Use the Flow download entry point, which hands the loader a downloadedModelFile.
async function download(bytes: Uint8Array<ArrayBuffer>): Promise<File> {
  const files: File[] = [];
  await createViewerOpenModel(async file => { files.push(file); return 'loaded'; })(bytes, 'streamed.ifc');
  return files[0];
}

for (const kind of ['dated', 'identical download', 'changed download'] as const) {
  it(`#15259 a second tab can open its own streamed file (${kind})`, async t => {
    room(80 * GIB);
    useNativeFiles(t);
    const bytes = new Uint8Array(2 * STRIPE_SAMPLE_BYTES + 1);
    const first = kind === 'dated' ? new File([bytes], 'streamed.ifc', { lastModified: 1 }) : await download(bytes);
    if (kind === 'changed download') bytes[STRIPE_SAMPLE_BYTES] = 1; // the only byte outside the key samples
    const second = kind === 'dated' ? new File([bytes], first.name, { lastModified: 2 }) : await download(bytes);
    const opfs = new FolderOpfs(), other = new MemoryStorageWorker(opfs);
    t.after(() => other.terminate());
    const key = await streamingFileKey(first);
    // A client would register the first open in this tab, hiding the cross-tab conflict.
    await new Promise<void>((resolve, reject) => {
      other.onmessage = ({ data }) => {
        if (data.id === 1) {
          if (data.ok) resolve();
          else reject(new Error(data.error));
        }
      };
      other.postMessage({ id: 1, kind: 'beginCold', key, requiredBytes: 0 }, []);
    });
    const client = open(new MemoryStorageWorker(opfs));
    assert.ok(await client.isInUse(key), 'the first worker holds the original folder');
    const admission = await admit(client, second).catch(reasonOf);
    assert.notEqual(admission, 'already-open', 'the other tab owns a different file');
    assert.ok(admission && typeof admission !== 'string', String(admission));
    assert.equal((await admission.open()).hit, false);
    await client.beginCold(admission.fingerprint);
    assert.deepEqual(opfs.keys(), [key, admission.fingerprint].sort());
  });
}

it('#15259 the same undated File can reuse its own completed scan', async t => {
  room(80 * GIB);
  useNativeFiles(t);
  const opfs = new MemoryOpfs(), client = open(new MemoryStorageWorker(opfs));
  const file = await download(new Uint8Array(STREAMED.fileSize));
  assert.equal(file.lastModified, 0);
  const key = await streamingFileKey(file);
  await indexStreamed(client, 1, key);
  await client.close();
  const manifest = JSON.parse(new TextDecoder().decode(opfs.files.get('manifest.json')));
  opfs.files.set('manifest.json', new TextEncoder().encode(JSON.stringify({ ...manifest, fingerprint: key, lastModified: 0 })));
  const admission = await admit(open(new MemoryStorageWorker(opfs)), file);
  assert.equal(admission.fingerprint, key);
  assert.equal((await admission.open()).hit, true);
});

for (const taken of [false, true]) {
  it(`${taken ? 'refuses a file that another tab took' : 'waits for a file that is not free yet'} just after this tab closed it (#14916)`, async () => {
    room(80 * GIB);
    const opfs = new MemoryOpfs(), storage = new MemoryStorageWorker(opfs), client = open(storage);
    const holder = open(new MemoryStorageWorker(opfs));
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
    }
  });
}

it('lets a file in again while the session of this tab is still opening it (#14916)', async () => {
  room(80 * GIB);
  const opfs = new MemoryOpfs(), first = open(new MemoryStorageWorker(opfs)), second = open(new MemoryStorageWorker(opfs));
  const file = new File(['ISO-10303-21; again'], 'again.ifc', { lastModified: 1 }), key = await streamingFileKey(file);
  let reached = false;
  opfs.onOpen = name => { if (name === 'types.sst' && !reached) { reached = true; return new Promise(() => {}); } };
  const opening = first.beginCold(key).catch((error: unknown) => error);
  while (!reached) await setImmediate();
  const admission = await admit(second, file);
  first.dispose();
  await opening;
  assert.equal((await admission.open()).hit, false, 'the first session has freed it');
  assert.equal(openHere(key), false);
});

it('does not count a file as open here when another tab has it (#14916)', async () => {
  const opfs = new MemoryOpfs(), other = new MemoryStorageWorker(opfs), client = open(new MemoryStorageWorker(opfs));
  other.postMessage({ id: 1, kind: 'beginCold', key: 'theirs', requiredBytes: 0 }, []);
  await assert.rejects(client.beginCold('theirs'), { name: 'NoModificationAllowedError' });
  assert.equal(openHere('theirs'), false);
});

it('says that a file is open already, not that space is missing, when this tab has it open (#14916)', async () => {
  room(0.9 * GIB, 0.7 * GIB);
  const opfs = new MemoryOpfs(), first = open(new MemoryStorageWorker(opfs)), second = open(new MemoryStorageWorker(opfs));
  const file = new File(['ISO-10303-21; full'], 'full.ifc', { lastModified: 1 });
  await first.beginCold(await streamingFileKey(file));
  assert.equal(reasonOf(await admit(second, file).catch((error: unknown) => error)), 'already-open');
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
  const client = open(new LostWorker(new ErrorEvent('error', { message: 'crashed' })));
  assert.equal(reasonOf(await admit(client, new File(['ISO-10303-21; lost'], 'lost.ifc')).catch((error: unknown) => error)), 'storage-failed');
});

it('says that the script of the worker is missing, also when space is missing too (#14928)', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 503 }));
  t.after(__resetStaleDeploymentForTests);
  room(0.9 * GIB, 0.7 * GIB);
  const client = open(new LostWorker(new Event('error')));
  await assert.rejects(admit(client, new File(['ISO-10303-21; missing'], 'missing.ifc')), MissingWorkerScriptError);
});
