/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import { createStore } from 'zustand/vanilla';
import type { BCFProject, BCFTopic } from '@ifc-lite/bcf';
import { createBcfSlice } from '../../store/slices/bcfSlice.js';
import { requestValue, transactionDone } from '../storage/content-database.js';
import { decodeBcfProject, encodeBcfProject } from './project-codec.js';

function makeBytes(length: number, seedInit = 1): Uint8Array {
  const bytes = new Uint8Array(length);
  let seed = seedInit >>> 0;
  for (let i = 0; i < length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    bytes[i] = (seed >>> 24) & 0xff;
  }
  return bytes;
}

function makeProject(topicCount: number, snapshotSize: number): BCFProject {
  const topics = new Map<string, BCFTopic>();
  for (let i = 0; i < topicCount; i++) {
    const guid = `topic-${i.toString().padStart(4, '0')}`;
    topics.set(guid, {
      guid,
      title: `Clash #${i}`,
      description: 'Duct vs beam',
      topicType: 'Clash',
      topicStatus: 'Open',
      priority: 'High',
      creationDate: '2026-12-20T10:00:00Z',
      creationAuthor: 'coord@example.com',
      comments: [{ guid: `comment-${i}`, date: '2026-12-20T10:05:00Z', author: 'coord@example.com', comment: 'Initial' }],
      viewpoints: [{
        guid: `vp-${i}`,
        snapshot: 'snapshot.png',
        snapshotData: makeBytes(snapshotSize, i + 1),
        perspectiveCamera: {
          cameraViewPoint: { x: 1, y: 2, z: 3 },
          cameraDirection: { x: 0, y: -1, z: 0 },
          cameraUpVector: { x: 0, y: 0, z: 1 },
          fieldOfView: 60,
        },
      }],
    });
  }
  return { version: '2.1', projectId: 'proj-1', name: 'Coordination', topics };
}

async function openDb(): Promise<IDBDatabase> {
  const req = indexedDB.open('ifc-lite-bcf-project', 1);
  req.onupgradeneeded = () => req.result.createObjectStore('project');
  return requestValue(req);
}

beforeEach(async () => {
  const db = await openDb();
  const tx = db.transaction('project', 'readwrite');
  const done = transactionDone(tx);
  tx.objectStore('project').clear();
  await done;
  db.close();
});

function projectWithImage(snapshotData: Uint8Array): BCFProject {
  return { version: '2.1', topics: new Map([['t', { guid: 't', title: 'T', comments: [], viewpoints: [{ guid: 'v', snapshotData }] }]]) };
}

async function reloadedProject(): Promise<BCFProject | null> {
  const { getState } = createStore(createBcfSlice);
  await getState().initializeBcfAutosave();
  return getState().bcfProject;
}

test('an autosave encodes only the images that changed since the last one', async ({ mock }) => {
  const { getState } = createStore(createBcfSlice);
  await getState().initializeBcfAutosave();
  getState().setBcfProject(makeProject(20, 4096));
  assert.equal(await getState().flushBcfAutosave(), true);
  const encode = mock.method(globalThis, 'btoa');

  for (let edit = 1; edit <= 5; edit++) {
    getState().updateTopic('topic-0000', { title: `Title ${edit}` });
    assert.equal(await getState().flushBcfAutosave(), true);
  }
  assert.equal(encode.mock.callCount(), 0);

  const replacement = makeBytes(4096, 999);
  getState().updateViewpoint('topic-0000', 'vp-0', { snapshotData: replacement });
  assert.equal(await getState().flushBcfAutosave(), true);
  assert.equal(encode.mock.callCount(), 1);

  const saved = await reloadedProject();
  assert.equal(saved?.topics.get('topic-0000')?.title, 'Title 5');
  assert.deepEqual(saved?.topics.get('topic-0000')?.viewpoints[0]?.snapshotData, replacement);
  assert.deepEqual(saved?.topics.get('topic-0019')?.viewpoints[0]?.snapshotData, makeBytes(4096, 20));
});

test('an image changed in place is saved with its new bytes', async () => {
  const { getState } = createStore(createBcfSlice);
  await getState().initializeBcfAutosave();
  // Aligned and unaligned, changed in the first, a middle and the last byte.
  for (const image of [makeBytes(4099), makeBytes(4100).subarray(1)]) {
    getState().setBcfProject(projectWithImage(image));
    for (const at of [0, 2049, image.length - 1]) {
      assert.equal(await getState().flushBcfAutosave(), true);
      image[at] ^= 0x80;
      getState().updateViewpoint('t', 'v', { snapshotData: image });
      assert.equal(await getState().flushBcfAutosave(), true);
      assert.deepEqual((await reloadedProject())?.topics.get('t')?.viewpoints[0]?.snapshotData, new Uint8Array(image));
    }
  }
});

test('the top bit of two words changed together is noticed', () => {
  const image = new Uint8Array(64);
  const before = encodeBcfProject(projectWithImage(image));
  for (let word = 1; word < 16; word++) {
    image.fill(0);
    image[3] = 0x80;
    image[word * 4 + 3] = 0x80;
    const after = encodeBcfProject(projectWithImage(image));
    assert.notDeepEqual(after, before);
    assert.deepEqual(decodeBcfProject(after.ok ? after.data : '')?.topics.get('t')?.viewpoints[0]?.snapshotData, image);
  }
});

function savedImage(image: Uint8Array): Uint8Array | undefined {
  const saved = encodeBcfProject(projectWithImage(image));
  return decodeBcfProject(saved.ok ? saved.data : '')?.topics.get('t')?.viewpoints[0]?.snapshotData;
}

test('an image that shrinks to nothing or loses its buffer is saved empty, not from the last save', () => {
  // The compiler's library predates resizable buffers.
  const shrinking: ArrayBuffer & { resize(length: number): void } = Reflect.construct(ArrayBuffer, [4, { maxByteLength: 16 }]);
  const view = new Uint8Array(shrinking);
  view.set([4, 0, 0, 0]);
  assert.deepEqual(savedImage(view), Uint8Array.of(4, 0, 0, 0));
  shrinking.resize(0);
  assert.deepEqual(savedImage(view), new Uint8Array(0));

  for (const image of [makeBytes(16), makeBytes(17).subarray(1)]) {
    assert.equal(savedImage(image)?.length, 16);
    structuredClone(image.buffer, { transfer: [image.buffer as ArrayBuffer] });
    assert.deepEqual(savedImage(image), new Uint8Array(0));
  }
});

test('images around and beyond the encoding chunk are saved byte for byte', () => {
  for (const size of [0, 1, 2, 3, 12_287, 12_288, 12_289, 24_577, 100_000]) {
    const image = makeBytes(size, size + 1);
    assert.deepEqual(savedImage(image), image);
  }
});

test('a project that cannot be read back is refused and the last good save stays', async () => {
  const { getState } = createStore(createBcfSlice);
  await getState().initializeBcfAutosave();
  getState().setBcfProject(projectWithImage(makeBytes(10)));
  assert.equal(await getState().flushBcfAutosave(), true);

  getState().updateTopic('t', { title: 'Broken', labels: new Array<string>(1) });

  assert.equal(await getState().flushBcfAutosave(), false);
  assert.equal(getState().bcfAutosaveStatus, 'invalid');
  assert.equal((await reloadedProject())?.topics.get('t')?.title, 'T');
});
