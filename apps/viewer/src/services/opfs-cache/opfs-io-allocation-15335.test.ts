/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { GPU_MAGIC, OPFS_MANIFEST_FILE, OPFS_SNAPSHOT_FORMAT_VERSION, packFramedSection, PayloadPacker } from './opfs-format.js';
import type { OpfsWorkerCall, OpfsWorkerRequest, OpfsWorkerResponse } from './opfs-io.worker.js';
import { isOutOfMemory } from './out-of-memory.js';

it('#15335 keeps a readable generation when OPFS runs out of memory', async (t) => {
  const gpu = packFramedSection(GPU_MAGIC, OPFS_SNAPSHOT_FORMAT_VERSION, {}, new PayloadPacker());
  const allocation = new RangeError('Array buffer allocation failed');
  let fault = '';
  const removed: string[] = [];
  const saved = {
    key: 'model', dirName: 'e_saved', fileName: 'a.ifc', optionsKey: '', headHash: '',
    sampledFingerprint: '', sceneSnapshotKey: '', fileSize: 1, lastModified: 1,
    totalBytes: gpu.byteLength, createdAt: 1, lastAccessedAt: 1,
  };
  const manifest = new TextEncoder().encode(JSON.stringify({
    version: OPFS_SNAPSHOT_FORMAT_VERSION, entries: { model: saved },
  })).buffer;
  const writable = { createWritable: async () => ({ write: async () => {}, close: async () => {} }) };
  let staged = false;
  const dir = {
    async getFileHandle(name: string) {
      if (fault === 'lookup') throw allocation;
      if (fault === 'missing' || name !== 'gpu.bin') throw new DOMException(name, 'NotFoundError');
      if (fault === 'sync') return {
        createSyncAccessHandle: async () => ({ getSize: () => gpu.byteLength, read() { throw allocation; }, close() {} }),
      };
      return {
        async getFile() {
          return { async arrayBuffer() {
            if (fault === 'wrapped') throw new Error('Read failed', { cause: allocation });
            return fault === 'corrupt' ? gpu.slice(0, 4) : gpu.slice(0);
          } };
        },
      };
    },
  };
  const root = {
    async getFileHandle(name: string, options?: { create?: boolean }) {
      if (name === 'manifest.tmp') staged = true;
      if (options?.create || name === 'manifest.tmp') return writable;
      assert.equal(name, OPFS_MANIFEST_FILE);
      if (staged) throw allocation; // backup read after staging the replacement
      return { getFile: async () => ({ arrayBuffer: async () => manifest }) };
    },
    async getDirectoryHandle(name: string) {
      if (name === 'e_new') return { getFileHandle: async () => writable };
      if (fault === 'directory') throw allocation;
      return dir;
    },
    async removeEntry(name: string) { removed.push(name); },
  };
  let dispatch: (event: { data: OpfsWorkerRequest }) => void;
  let finish: () => void;
  const replies: OpfsWorkerResponse[] = [];
  const globals = {
    self: { addEventListener: (_: string, listener: typeof dispatch) => { dispatch = listener; } },
    navigator: {
      storage: { getDirectory: async () => ({ getDirectoryHandle: async () => root }) },
      locks: { query: async () => ({ held: [] }), request: (_: string, run: () => Promise<void>) => run() },
    },
    postMessage(reply: OpfsWorkerResponse) {
      replies.push(reply);
      if (reply.kind !== 'fileReady') finish();
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (old) Object.defineProperty(globalThis, key, old);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  await import('./opfs-io.worker.js');
  const send = async (request: OpfsWorkerCall) => {
    replies.length = 0;
    await new Promise<void>(resolve => { finish = resolve; dispatch({ data: { ...request, id: 1 } }); });
    return replies[0];
  };
  const read = () => send({ kind: 'readFiles', dirName: 'e_saved', files: ['gpu.bin'] });
  for (const step of ['directory', 'lookup', 'sync', 'wrapped']) {
    await t.test(step, async () => {
      fault = step;
      const reply = await read();
      assert.ok(reply.kind === 'error' && isOutOfMemory(new Error(reply.message)));
      assert.equal(replies.length, 1);
      fault = '';
      assert.deepEqual(await read(), { kind: 'fileReady', id: 1, name: 'gpu.bin', buffer: gpu });
    });
  }
  for (fault of ['missing', 'corrupt']) {
    assert.deepEqual(await read(), { kind: 'fileReady', id: 1, name: 'gpu.bin', buffer: null });
  }
  fault = '';
  const replacement = await send({
    kind: 'writeEntry', entry: { ...saved, dirName: 'e_new' }, files: [{ name: 'gpu.bin', buffer: gpu }],
  });
  assert.ok(replacement.kind === 'error' && isOutOfMemory(new Error(replacement.message)));
  assert.deepEqual(removed, ['e_new']);
});
