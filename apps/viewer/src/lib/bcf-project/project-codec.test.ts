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
import { BCF_PROJECT_LIMIT, decodeBcfProject, encodeBcfProject } from './project-codec.js';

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

async function readStoredSlot(): Promise<unknown> {
  const db = await openDb();
  try {
    const tx = db.transaction('project', 'readonly');
    const done = transactionDone(tx);
    const [value] = await Promise.all([requestValue(tx.objectStore('project').get('open')), done]);
    return value;
  } finally { db.close(); }
}

beforeEach(async () => {
  const db = await openDb();
  const tx = db.transaction('project', 'readwrite');
  const done = transactionDone(tx);
  tx.objectStore('project').clear();
  await done;
  db.close();
});

test('repeated BCF autosaves reuse cached snapshot base64 and skip re-parsing valid projects', async ({ mock }) => {
  const { getState } = createStore(createBcfSlice);
  await getState().initializeBcfAutosave();
  const project = makeProject(20, 4096);
  getState().setBcfProject(project);
  assert.equal(await getState().flushBcfAutosave(), true);

  let btoaCalls = 0;
  let bufferFromCalls = 0;
  let jsonParseCalls = 0;
  const realBtoa = globalThis.btoa;
  const realBufferFrom = Buffer.from;
  const realJsonParse = JSON.parse;
  mock.method(globalThis, 'btoa', (data: string) => {
    btoaCalls++;
    return realBtoa(data);
  });
  mock.method(Buffer, 'from', (...args: Parameters<typeof Buffer.from>) => {
    bufferFromCalls++;
    return (realBufferFrom as (...a: unknown[]) => Buffer)(...args);
  });
  mock.method(JSON, 'parse', (...args: Parameters<typeof JSON.parse>) => {
    jsonParseCalls++;
    return realJsonParse(...args);
  });

  for (let edit = 1; edit <= 5; edit++) {
    getState().updateTopic('topic-0000', { title: `Updated title #${edit}` });
    assert.equal(await getState().flushBcfAutosave(), true);
  }

  // On main, every save re-encoded all 20 snapshots (100+ btoa calls) and re-parsed JSON 5 times.
  assert.equal(btoaCalls + bufferFromCalls, 0, 'unchanged snapshots must not be re-encoded across saves');
  assert.equal(jsonParseCalls, 0, 'schema-verified in-memory projects must not be re-parsed on save');

  // Replacing one viewpoint snapshot encodes only that new Uint8Array.
  const replacement = makeBytes(4096, 999);
  getState().updateViewpoint('topic-0000', 'vp-0', { snapshotData: replacement });
  assert.equal(await getState().flushBcfAutosave(), true);
  assert.equal(btoaCalls + bufferFromCalls, 1, 'replacing one snapshot should encode only the new image');
  assert.equal(jsonParseCalls, 0);

  mock.restoreAll();
  const reloaded = createStore(createBcfSlice).getState;
  await reloaded().initializeBcfAutosave();
  assert.equal(reloaded().bcfProject?.topics.get('topic-0000')?.title, 'Updated title #5');
  assert.deepEqual(reloaded().bcfProject?.topics.get('topic-0000')?.viewpoints[0]?.snapshotData, replacement);
  assert.deepEqual(
    reloaded().bcfProject?.topics.get('topic-0019')?.viewpoints[0]?.snapshotData,
    project.topics.get('topic-0019')?.viewpoints[0]?.snapshotData,
  );
});

test('encodeBcfProject preserves exact round-trip equivalence across edge cases, invalid inputs, and browser fallback', ({ mock }) => {
  // Empty project
  const empty: BCFProject = { version: '3.0', topics: new Map() };
  const emptyEnc = encodeBcfProject(empty);
  assert.equal(emptyEnc.ok, true);
  assert.deepEqual(decodeBcfProject(emptyEnc.ok ? emptyEnc.data : ''), empty);

  // Non-aligned snapshot sizes around 3-byte and 24,576-byte boundaries on both Buffer and browser fallback
  const sizes = [0, 1, 2, 3, 24_575, 24_576, 24_577, 50_000];
  for (const size of sizes) {
    const bytesA = makeBytes(size, size + 7);
    const bytesB = new Uint8Array(bytesA);
    const projA: BCFProject = {
      version: '2.1',
      topics: new Map([['t', { guid: 't', title: 'T', comments: [], viewpoints: [{ guid: 'v', snapshotData: bytesA }] }]]),
    };
    const projB: BCFProject = {
      version: '2.1',
      topics: new Map([['t', { guid: 't', title: 'T', comments: [], viewpoints: [{ guid: 'v', snapshotData: bytesB }] }]]),
    };

    const encNode = encodeBcfProject(projA);
    assert.equal(encNode.ok, true);

    const realReflectGet = Reflect.get;
    mock.method(Reflect, 'get', (target: object, key: PropertyKey, receiver?: unknown) => {
      if (target === globalThis && key === 'Buffer') return undefined;
      return realReflectGet(target, key, receiver);
    });
    const encBrowser = encodeBcfProject(projB);
    mock.restoreAll();

    assert.equal(encBrowser.ok, true);
    assert.equal(encBrowser.ok ? encBrowser.data : '', encNode.ok ? encNode.data : '');
    const decoded = decodeBcfProject(encBrowser.ok ? encBrowser.data : '');
    assert.deepEqual(decoded?.topics.get('t')?.viewpoints[0]?.snapshotData, bytesA);
  }

  // Invalid inputs still rejected identically
  const invalidCases: unknown[] = [
    { version: '4.0', topics: new Map() },
    { version: '2.1', topics: new Map([['a', { guid: 'b', title: 'Mismatch', comments: [], viewpoints: [] }]]) },
    { version: '2.1', topics: new Map([['', { guid: '', title: 'Empty guid', comments: [], viewpoints: [] }]]) },
    { version: '2.1', topics: new Map([['t', { guid: 't', title: 'NaN index', index: Number.NaN, comments: [], viewpoints: [] }]]) },
    {
      version: '2.1',
      topics: new Map([['t', {
        guid: 't',
        title: 'Inf fov',
        comments: [],
        viewpoints: [{
          guid: 'v',
          perspectiveCamera: {
            cameraViewPoint: { x: 0, y: 0, z: 0 },
            cameraDirection: { x: 1, y: 0, z: 0 },
            cameraUpVector: { x: 0, y: 0, z: 1 },
            fieldOfView: Number.POSITIVE_INFINITY,
          },
        }],
      }]]),
    },
    { version: '2.1', topics: new Map([['t', { guid: 't', title: 'Bad b64', comments: [], viewpoints: [{ guid: 'v', snapshotData: '===' }] }]]) },
  ];
  for (const bad of invalidCases) {
    assert.deepEqual(encodeBcfProject(bad as BCFProject), { ok: false, reason: 'invalid' });
  }

  // Non-enumerable version is dropped by JSON.stringify and must still be rejected
  const nonEnum = { topics: new Map() };
  Object.defineProperty(nonEnum, 'version', { value: '2.1', enumerable: false });
  assert.deepEqual(encodeBcfProject(nonEnum as unknown as BCFProject), { ok: false, reason: 'invalid' });

  // Exotic valid inputs (extra key, toJSON) fall back cleanly and still succeed
  const withToJson = {
    version: '2.1',
    topics: new Map([['t', {
      guid: 't',
      toJSON: () => ({ guid: 't', title: 'From toJSON', comments: [], viewpoints: [] }),
    }]]),
  };
  const exotic = encodeBcfProject(withToJson as unknown as BCFProject);
  assert.equal(exotic.ok, true);
  assert.equal(decodeBcfProject(exotic.ok ? exotic.data : '')?.topics.get('t')?.title, 'From toJSON');
});

test('encodeBcfProject rejects oversized single image without encoding and enforces UTF-8 limit; quota error preserves prior save', async ({ mock }) => {
  // 1. Oversized single image (> 32 MiB after base64 expansion) fails before base64 encoding
  let encodedAny = false;
  const realBtoa = globalThis.btoa;
  const realBufferFrom = Buffer.from;
  mock.method(globalThis, 'btoa', (data: string) => { encodedAny = true; return realBtoa(data); });
  mock.method(Buffer, 'from', (...args: Parameters<typeof Buffer.from>) => {
    encodedAny = true;
    return (realBufferFrom as (...a: unknown[]) => Buffer)(...args);
  });
  const huge: BCFProject = {
    version: '2.1',
    topics: new Map([['t', { guid: 't', title: 'Huge', comments: [], viewpoints: [{ guid: 'v', snapshotData: new Uint8Array(25 * 1024 * 1024) }] }]]),
  };
  assert.deepEqual(encodeBcfProject(huge), { ok: false, reason: 'too-large' });
  assert.equal(encodedAny, false, 'oversized image must be rejected before base64 encoding');
  mock.restoreAll();

  // 2. Multibyte UTF-8 text whose UTF-16 length is < 32 MiB but UTF-8 size is > 32 MiB
  const multiByteCount = Math.floor(BCF_PROJECT_LIMIT / 3) + 1000;
  const unicodeProject: BCFProject = {
    version: '2.1',
    topics: new Map([['t', { guid: 't', title: '€'.repeat(multiByteCount), comments: [], viewpoints: [] }]]),
  };
  assert.deepEqual(encodeBcfProject(unicodeProject), { ok: false, reason: 'too-large' });

  // 3. Quota error during autosave preserves previous commit and recovers on retry
  const { getState } = createStore(createBcfSlice);
  await getState().initializeBcfAutosave();
  getState().setBcfProject(makeProject(5, 2048));
  assert.equal(await getState().flushBcfAutosave(), true);
  const committedSlot = await readStoredSlot();

  const putMock = mock.method(IDBObjectStore.prototype, 'put', function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
    const req = this.add(value, key);
    req.addEventListener('error', () => {
      Object.defineProperty(req, 'error', { value: new DOMException('Quota exceeded', 'QuotaExceededError') });
    });
    return req;
  });
  try {
    getState().updateTopic('topic-0000', { title: 'Blocked by quota' });
    assert.equal(await getState().flushBcfAutosave(), false);
    assert.equal(getState().bcfAutosaveStatus, 'quota');
    assert.deepEqual(await readStoredSlot(), committedSlot);
  } finally { putMock.mock.restore(); }

  // After quota clears, retry succeeds and persists the pending edit
  getState().updateTopic('topic-0000', { title: 'Recovered after quota' });
  assert.equal(await getState().flushBcfAutosave(), true);
  assert.equal(getState().bcfAutosaveStatus, 'saved');
  const reloaded = createStore(createBcfSlice).getState;
  await reloaded().initializeBcfAutosave();
  assert.equal(reloaded().bcfProject?.topics.get('topic-0000')?.title, 'Recovered after quota');
});
