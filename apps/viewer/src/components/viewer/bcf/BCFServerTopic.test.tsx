/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// #15513. Exercise the panel, the actual REST client and the durable outbox.
// The fetch boundary simulates replacement PUT, vendor fields and lost receipts.
import '@/test/setup-dom.js';
import '@/test/content-backup-fixture.js';
import { installLayout } from '@/test/dom-layout.js';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { readBCF, writeBCF } from '@ifc-lite/bcf';
import { cleanup, click, render, type, waitFor } from '@/test/render.js';
import { decodeBcfProject, encodeBcfProject } from '@/lib/bcf-project/project-codec';
import { decodePublication } from '@/lib/bcf-publication/outbox-codec';
import type { ContentRow } from '@/lib/storage/content-database';
import { FolderOpfs } from '@/test/folder-opfs';
import { checkEntry, requeueAfterCheck } from '@/lib/bcf-publication/outbox-check';
import { inFlightEntries, initializeBcfOutbox, readPublications, useBcfOutbox } from '@/lib/bcf-publication/outbox-store';
import { clearBcfServerConfig, createConnectedClient, saveBcfServerConfig } from '@/services/bcf-server';
import { useViewerStore } from '@/store';
import { BCFPanel } from '../BCFPanel.js';
import { BCFDraftsDialog } from './BCFDraftsDialog.js';
import { BCFServerDialog } from './BCFServerDialog.js';

installLayout();

const realFetch = globalThis.fetch;
const realLocks = Object.getOwnPropertyDescriptor(navigator, 'locks');
function switchTab(locks: LockManager) {
  Object.defineProperty(navigator, 'locks', { configurable: true, value: locks });
}
const config = {
  serverUrl: 'https://test.bimcollab.com/bcf', bcfVersion: '2.1', userId: 'reviewer@example.org',
  clientId: '', clientSecret: '', tokenRelay: '', accessToken: 'fixture', refreshToken: '',
  tokenExpiresAt: 0, projectId: 'p', projectName: 'Coordination',
};
const text = () => document.body.textContent ?? '';
const state = useViewerStore.getState;
const find = (label: string) => [...document.body.querySelectorAll('button')].find(b => b.textContent?.trim() === label);
function press(label: string) {
  const button = find(label);
  assert.ok(button && !button.disabled, label);
  click(button);
}
const create = 'Create on BIMcollab';
const update = 'Publish changes to BIMcollab';

afterEach(async () => {
  cleanup();
  globalThis.fetch = realFetch;
  if (realLocks) Object.defineProperty(navigator, 'locks', realLocks);
  else Reflect.deleteProperty(navigator, 'locks');
  clearBcfServerConfig();
  await state().clearBcfProject();
});

async function load(remote: Record<string, unknown> = {}, beforeCreate?: Promise<void>) {
  const tabs = new FolderOpfs();
  switchTab(tabs.env({}).locks);
  const topics = new Map<string, Record<string, unknown>>();
  topics.set('a', { guid: 'a', title: 'Wall', description: 'Review', topic_status: 'Active', topic_type: 'Query',
    priority: 'LegacyPriority', assigned_to: 'former@example.org', labels: ['legacy-tag'],
    custom_fields: [{ id: 8, value: 'Fire' }], reference_links: ['https://example.org/spec'], ...remote });
  const peer = { tabs, topics, createAllowed: true, editAllowed: true, closeAllowed: true, loseResponse: false, dropBeforeCommit: false, refuse: false, repeatPages: false, writes: [] as string[],
    bodies: [] as Record<string, unknown>[], nextNumber: {} as Record<string, unknown> };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
    status, headers: { 'Content-Type': 'application/json' },
  });
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, 'https://test.bimcollab.com');
    const route = url.pathname;
    const project = { project_id: 'p', name: 'Coordination', authorization: { project_actions: peer.createAllowed ? ['createTopic'] : [] } };
    if (route === '/bcf/2.1/projects') return json([project]);
    if (route === '/bcf/2.1/projects/p') return json(project);
    if (route === '/bcf/2.1/projects/p/extensions') {
      return json({
        topic_type: ['Query'],
        topic_status: ['Active', 'Closed'],
        priority: ['High'],
        topic_label: ['Fire'],
        user_id_type: [config.userId, 'triage@example.org'],
      });
    }
    if (route.endsWith('/comments') || route.endsWith('/viewpoints')) return json([]);
    const match = /^\/bcf\/2\.1\/projects\/p\/topics(?:\/([^/]+))?$/.exec(route);
    assert.ok(match, route);
    const guid = match[1];
    if (init?.method === 'POST' || init?.method === 'PUT') {
      peer.writes.push(init.method + ' ' + (guid ?? ''));
      if (!guid && beforeCreate) await beforeCreate;
      if (peer.refuse) return json({ message: 'denied' }, 403);
      if (peer.dropBeforeCommit) {
        peer.dropBeforeCommit = false;
        throw new TypeError('connection dropped before commit');
      }
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      peer.bodies.push(body);
      const id = guid ?? 'server-' + topics.size;
      const bodyLabels = Array.isArray(body.labels) ? body.labels.map(String) : [];
      const stored = {
        ...body,
        guid: id,
        creation_author: config.userId,
        ...(!guid ? {
          assigned_to: body.assigned_to ?? 'triage@example.org',
          labels: bodyLabels.includes('server-default') ? bodyLabels : [...bodyLabels, 'server-default'],
          ...peer.nextNumber,
        } : {}),
      };
      topics.set(id, stored);
      if (peer.loseResponse) {
        peer.loseResponse = false;
        throw new TypeError('response lost after commit');
      }
      return json(stored, guid ? 200 : 201);
    }
    if (!guid) return json(Number(url.searchParams.get('$skip')) && !peer.repeatPages ? [] : [...topics.values()]);
    return json({ ...topics.get(guid), authorization: {
      topic_actions: peer.editAllowed ? ['update'] : [],
      topic_status: peer.closeAllowed ? ['Active', 'Closed'] : ['Active'],
    } });
  };
  saveBcfServerConfig(config);
  await initializeBcfOutbox();
  render(<BCFServerDialog open onOpenChange={() => undefined} />);
  await waitFor(() => !!find('Load topics') && !find('Load topics')?.disabled, 'project loaded');
  press('Load topics');
  await waitFor(() => !!state().bcfProject?.topics.has('a'), 'topics pulled');
  cleanup();
  state().setActiveTopic('a');
  render(<BCFPanel onClose={() => undefined} />);
  return peer;
}

function addTopic(extra: { title?: string; description?: string; labels?: string[] } = {}) {
  act(() => state().addTopic({ guid: 'local', title: extra.title ?? 'Door', topicType: 'Query', topicStatus: 'Active',
    ...(extra.description !== undefined ? { description: extra.description } : {}),
    ...(extra.labels !== undefined ? { labels: extra.labels } : {}),
    creationAuthor: config.userId, creationDate: new Date().toISOString(), comments: [], viewpoints: [] }));
}

test('#15513 explicit edit and close keep fresh server-only fields and unchanged legacy values, while file imports stay local', async () => {
  const peer = await load();
  peer.topics.set('a', { ...peer.topics.get('a'), area: 'North' });
  act(() => state().updateTopic('a', { title: 'Wall reviewed', description: undefined, topicStatus: 'Closed' }));
  assert.deepEqual(peer.writes, []);
  press(update);
  await waitFor(() => text().includes('Server receipt a'), 'update confirmed');
  assert.deepEqual(peer.writes, ['PUT a']);
  const stored = peer.topics.get('a');
  assert.equal(stored?.title, 'Wall reviewed');
  assert.equal(stored?.topic_status, 'Closed');
  assert.equal(stored?.description, null);
  assert.equal(stored?.priority, 'LegacyPriority');
  assert.equal(stored?.assigned_to, 'former@example.org');
  assert.deepEqual(stored?.labels, ['legacy-tag']);
  assert.equal(stored?.area, 'North');
  assert.deepEqual(stored?.custom_fields, [{ id: 8, value: 'Fire' }]);
  assert.deepEqual(stored?.reference_links, ['https://example.org/spec']);
  assert.equal(Object.hasOwn(stored ?? {}, 'authorization'), false);
  const local = state().bcfProject;
  act(() => { state().setBcfProject(local); state().setActiveTopic('a'); });
  assert.equal(find(update), undefined);
  assert.equal(find(create), undefined);
});

test('#15513 lost POST receipt requires a server check and explicit match, and a title-only edit preserves colleague and server-added fields', async () => {
  const peer = await load();
  addTopic({ description: 'My text', labels: ['Fire'] });
  peer.loseResponse = true;
  press(create);
  await waitFor(() => !!find('Check server') && !find('Check server')?.disabled, 'decision available');
  assert.equal(find(create)?.disabled, true);
  assert.equal((await readPublications())[0]?.entries[0]?.state, 'uncertain');
  // A colleague edits the non-empty description on the server before reconciliation.
  peer.topics.set('server-1', { ...peer.topics.get('server-1'), description: 'Colleague text' });
  press('Check server');
  await waitFor(() => !!find('This is ours'), 'candidate from the project');
  press('This is ours');
  await waitFor(() => text().includes('Chosen by you'), 'receipt saved');
  act(() => state().updateTopic('local', { title: 'Door fixed' }));
  press(update);
  await waitFor(() => text().includes('Server receipt server-1'), 'updated the created topic');
  const stored = peer.topics.get('server-1');
  assert.equal(stored?.title, 'Door fixed');
  assert.equal(stored?.description, 'Colleague text');
  assert.equal(stored?.assigned_to, 'triage@example.org');
  assert.deepEqual(stored?.labels, ['Fire', 'server-default']);
  assert.equal(Object.hasOwn(stored ?? {}, 'authorization'), false);
  assert.deepEqual(peer.writes, ['POST ', 'PUT server-1']);
});

test('#15513 project permission and vocabulary prevent POST, 403 and refused updates retry cleanly, and unchanged fields keep server defaults', async () => {
  const peer = await load();
  addTopic({ description: 'My text', labels: ['Fire'] });
  peer.createAllowed = false;
  press(create);
  await waitFor(() => text().includes('createTopic'), 'permission explained');
  peer.createAllowed = true;
  act(() => state().updateTopic('local', { topicStatus: 'Unknown' }));
  press(create);
  await waitFor(() => text().includes('topic_status'), 'server list explained');
  assert.deepEqual(peer.writes, []);
  act(() => state().updateTopic('local', { topicStatus: 'Active' }));
  peer.refuse = true;
  press(create);
  await waitFor(() => text().includes('Refused'), 'write refusal');
  assert.equal(peer.topics.size, 1);
  peer.refuse = false;
  press(create);
  await waitFor(() => text().includes('Server receipt server-1'), 'creation confirmed');
  assert.equal(peer.topics.size, 2);
  press(update);
  await waitFor(() => text().includes('No topic field changes'), 'unchanged topic');
  act(() => state().updateTopic('local', { title: 'Door renamed' }));
  press(update);
  await waitFor(() => useBcfOutbox.getState().entries.some(
    record => record.entries[0]?.operation === 'updateTopic' && record.entries[0]?.state === 'done',
  ), 'title-only update confirmed');
  const stored = peer.topics.get('server-1');
  assert.equal(stored?.title, 'Door renamed');
  assert.equal(stored?.description, 'My text');
  assert.equal(stored?.assigned_to, 'triage@example.org');
  assert.deepEqual(stored?.labels, ['Fire', 'server-default']);
  assert.equal(Object.hasOwn(stored ?? {}, 'authorization'), false);
  press(update);
  await waitFor(() => text().includes('No topic field changes'), 'unchanged after merged update');
  // Refused then retried update clears locally removed description while keeping server defaults.
  act(() => state().updateTopic('local', { description: undefined, topicStatus: 'Closed' }));
  peer.closeAllowed = false;
  press(update);
  await waitFor(() => text().includes('Refused'), 'update transition refused before PUT');
  assert.equal(peer.writes.length, 3);
  peer.closeAllowed = true;
  press(update);
  await waitFor(() => useBcfOutbox.getState().entries.some(
    record => record.entries[0]?.operation === 'updateTopic'
      && record.entries[0]?.state === 'done'
      && record.entries[0]?.payload.topic_status === 'Closed',
  ), 'retried update confirmed');
  const retried = peer.topics.get('server-1');
  assert.equal(retried?.title, 'Door renamed');
  assert.equal(retried?.topic_status, 'Closed');
  assert.equal(retried?.description, null);
  assert.equal(retried?.assigned_to, 'triage@example.org');
  assert.deepEqual(retried?.labels, ['Fire', 'server-default']);
  assert.deepEqual(peer.writes, ['POST ', 'POST ', 'PUT server-1', 'PUT server-1']);
});

test('#15513 per-topic status refusal preserves a pending local clear across retry and changed invalid assignees stay blocked', async () => {
  const peer = await load();
  act(() => state().updateTopic('a', { topicStatus: 'Closed', description: undefined }));
  peer.closeAllowed = false;
  press(update);
  await waitFor(() => text().includes('Refused'), 'transition refused before PUT');
  assert.deepEqual(peer.writes, []);
  peer.closeAllowed = true;
  press(update);
  await waitFor(() => text().includes('Server receipt a'), 'transition allowed');
  assert.equal(peer.topics.get('a')?.topic_status, 'Closed');
  assert.equal(peer.topics.get('a')?.description, null);
  act(() => state().updateTopic('a', { assignedTo: 'unknown@example.org' }));
  press(update);
  await waitFor(() => text().includes('unknown@example.org'), 'changed invalid assignee blocked by preflight');
  assert.deepEqual(peer.writes, ['PUT a']);
});

test('#15513 denied update, concurrent edit and account switch cannot silently overwrite the server', async () => {
  const peer = await load();
  act(() => state().updateTopic('a', { title: 'Local' }));
  peer.editAllowed = false;
  press(update);
  await waitFor(() => text().includes('Refused'), 'topic permission refused');
  peer.editAllowed = true;
  peer.topics.set('a', { ...peer.topics.get('a'), title: 'Remote' });
  press(update);
  await waitFor(() => text().includes('Overwrite with my update'), 'remote edit detected');
  assert.equal(peer.topics.get('a')?.title, 'Remote');
  act(() => saveBcfServerConfig({ ...config, userId: 'other@example.org' }));
  await waitFor(() => text().includes('Reconnect to the original'), 'account mismatch explained');
  assert.equal(find(update)?.disabled, true);
  assert.deepEqual(peer.writes, []);
});

async function authorizeOverwrite() {
  press(update);
  await waitFor(() => find('Overwrite with my update')?.disabled === false, 'conflict detected');
  press('Overwrite with my update');
  await waitFor(() => find(update)?.disabled === false, 'overwrite authorized');
}

test('#15513 overwriting a title keeps a colleague’s latest description even if the PUT receipt is lost', async () => {
  const peer = await load();
  act(() => state().updateTopic('a', { title: 'Local title' }));
  peer.topics.set('a', { ...peer.topics.get('a'), description: 'Colleague edit' });
  await authorizeOverwrite();
  assert.deepEqual(peer.writes, []);
  peer.topics.set('a', { ...peer.topics.get('a'), description: 'Latest edit' });
  peer.loseResponse = true;
  press(update);
  await waitFor(() => find('Check server')?.disabled === false, 'lost PUT receipt');
  assert.equal(peer.topics.get('a')?.title, 'Local title');
  assert.equal(peer.topics.get('a')?.description, 'Latest edit');
  press('Check server');
  await waitFor(() => text().includes('Found on the server: a'), 'merged fields identify the committed update');
  assert.deepEqual(peer.writes, ['PUT a']);
});

test('#15513 overwriting an explicit clear takes the title and unchanged status from the fresh GET', async () => {
  const peer = await load();
  act(() => state().updateTopic('a', { description: undefined }));
  peer.topics.set('a', { ...peer.topics.get('a'), title: 'Remote title', topic_status: 'Closed' });
  await authorizeOverwrite();
  press(update);
  await waitFor(() => text().includes('Server receipt a'), 'clear confirmed');
  assert.equal(peer.topics.get('a')?.description, null);
  assert.equal(peer.topics.get('a')?.title, 'Remote title');
  assert.equal(peer.topics.get('a')?.topic_status, 'Closed');
  assert.deepEqual(peer.writes, ['PUT a']);
});

test('#15513 a restored absent create survives a same-project pull and can be published explicitly', async () => {
  const peer = await load();
  addTopic();
  peer.dropBeforeCommit = true;
  press(create);
  await waitFor(() => !!find('Check server') && !find('Check server')?.disabled, 'uncertain panel write');
  act(() => state().updateTopic('local', { description: 'Edited after sending' }));
  cleanup();
  const project = state().bcfProject;
  assert.ok(project);
  const encoded = encodeBcfProject(project);
  assert.ok(encoded.ok);
  const restored = decodeBcfProject(encoded.data);
  assert.ok(restored);
  state().setBcfProject(restored);
  assert.equal(state().bcfServerSource, null);
  await initializeBcfOutbox();
  render(<BCFDraftsDialog open onOpenChange={() => undefined} />);
  await waitFor(() => !!find('Check server') && !find('Check server')?.disabled, 'outbox attention ready');
  assert.ok(text().includes('BCF topic Door'));
  assert.ok(text().includes('load the same project with the same account'));
  press('Check server');
  await waitFor(() => !!find('Clear pending write (no trace found)'), 'absent write can be cleared');
  assert.equal(find('Send again (no trace found)'), undefined);
  press('Clear pending write (no trace found)');
  await waitFor(() => !text().includes('Other writes waiting for a decision'), 'attention cleared');
  const cleared = (await readPublications())[0]?.entries[0];
  assert.equal(cleared?.state, 'failed');
  assert.equal(cleared?.failure?.code, 'confirmed-absent');
  cleanup();
  render(<BCFServerDialog open onOpenChange={() => undefined} />);
  await waitFor(() => find('Load topics')?.disabled === false, 'same project available');
  press('Load topics');
  press('Replace and load');
  await waitFor(() => !!state().bcfServerSource, 'live project loaded');
  cleanup();
  assert.equal(state().bcfProject?.topics.get('local')?.description, 'Edited after sending');
  assert.deepEqual(peer.writes, ['POST ']);
  state().setActiveTopic('local');
  render(<BCFPanel onClose={() => undefined} />);
  press(create);
  await waitFor(() => text().includes('Server receipt server-1'), 'restored topic published');
  assert.equal(peer.topics.get('server-1')?.description, 'Edited after sending');
  assert.deepEqual(peer.writes, ['POST ', 'POST ']);
});

test('#15513 titles over 200 characters publish cleanly with a clipped outbox batchName', async () => {
  const peer = await load();
  const longTitle = 'Coordination issue ' + 'x'.repeat(230);
  addTopic({ title: longTitle });
  press(create);
  await waitFor(() => text().includes('Server receipt server-1'), 'long title created');
  assert.equal(peer.topics.get('server-1')?.title, longTitle);
  const record = (await readPublications())[0];
  assert.equal(record?.batchName?.length, 200);
  assert.equal(record?.batchName?.endsWith('…'), true);
  assert.deepEqual(peer.writes, ['POST ']);
});

/** Older topics by another user with the same title, and a create that never reached the server. */
async function createBesideNamesake(others = 1) {
  const peer = await load();
  peer.topics.set('older', { guid: 'older', title: 'Door', creation_author: 'colleague@example.org',
    creation_date: '2026-01-05T08:00:00Z', topic_type: 'Query', topic_status: 'Active' });
  for (let i = 1; i < others; i++) {
    peer.topics.set('older-' + i, { guid: 'older-' + i, title: 'Door', creation_author: 'colleague@example.org', topic_type: 'Query', topic_status: 'Active' });
  }
  addTopic();
  peer.dropBeforeCommit = true;
  press(create);
  await waitFor(() => !!find('Check server') && !find('Check server')?.disabled, 'uncertain create');
  press('Check server');
  await waitFor(() => !!find('None of these is ours') && !find('None of these is ours')?.disabled, 'matches can be ruled out');
  return peer;
}

const pendingWrite = async () => (await readPublications()).find(record => record.origin === 'panel')?.entries[0];

test('#15513 another tab cannot clear a live POST before its late receipt', async () => {
  let release!: () => void;
  const peer = await load({}, new Promise<void>(resolve => { release = resolve; }));
  addTopic();
  const connection = { client: await createConnectedClient(), serverUrl: config.serverUrl, userId: config.userId };
  const firstTab = navigator.locks;
  press(create);
  try {
    await waitFor(() => peer.writes.length === 1, 'POST reached the server');
    const [record] = await readPublications();
    const entry = record.entries[0];
    // The two tabs share IndexedDB and the lock manager, but not their JS sets.
    switchTab(peer.tabs.env({}).locks);
    inFlightEntries.delete(entry.id);
    await initializeBcfOutbox();
    // Even a stale clear action must refuse while the server still shows no match.
    await requeueAfterCheck(record.id, entry.id, connection);
    assert.equal((await pendingWrite())?.state, 'sending');
  } finally {
    switchTab(firstTab);
    release();
  }
  await waitFor(() => text().includes('Server receipt server-1') && find(update)?.disabled === false, 'late receipt confirmed');
  assert.equal((await pendingWrite())?.receipt?.remoteGuid, 'server-1');
  act(() => state().updateTopic('local', { title: 'Door moved' }));
  press(update);
  await waitFor(() => useBcfOutbox.getState().entries.some(
    record => record.entries[0]?.operation === 'updateTopic' && record.entries[0]?.state === 'done',
  ), 'update confirmed after late receipt');
  assert.deepEqual(peer.writes, ['POST ', 'PUT server-1']);
  assert.equal(peer.topics.get('server-1')?.title, 'Door moved');
});

test('#15513 without cross-tab exclusion a panel publish leaves the outbox and server untouched', async () => {
  const peer = await load();
  addTopic();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });
  press(create);
  await waitFor(() => text().includes('The publication plan could not be saved, so nothing was sent.'), 'storage refusal');
  assert.equal(await pendingWrite(), undefined);
  assert.deepEqual(peer.writes, []);
});

test('#15513 update recovery rejects a different GUID even with the same fields', async () => {
  const peer = await load();
  addTopic();
  press(create);
  await waitFor(() => text().includes('Server receipt server-1'), 'created on server');
  act(() => state().updateTopic('local', { title: 'Door moved' }));
  peer.loseResponse = true;
  press(update);
  await waitFor(() => !!find('Check server'), 'lost update');
  const connection = { client: await createConnectedClient(), serverUrl: config.serverUrl, userId: config.userId };
  const [record] = await readPublications();
  const check = () => checkEntry(record.id, record.entries[0].id, connection);
  const stored = peer.topics.get('server-1');
  assert.ok(stored);
  for (const title of ['Door moved', 'Another door']) {
    peer.topics.set('server-1', { ...stored, guid: 'server-2', title });
    await check();
    const pending = await pendingWrite();
    assert.equal(pending?.state, 'uncertain');
    assert.equal(pending?.check?.result, 'unavailable');
    assert.deepEqual(pending?.check?.candidates, []);
    assert.equal(pending?.receipt, undefined);
  }
  peer.topics.set('server-1', stored);
  await check();
  assert.equal((await pendingWrite())?.receipt?.remoteGuid, 'server-1');
  assert.deepEqual(peer.writes, ['POST ', 'PUT server-1']);
});

test('#15513 ruling out every match closes a lost create without sending, and only a new click publishes it', async () => {
  const peer = await createBesideNamesake();
  assert.ok(text().includes('colleague@example.org'));
  assert.ok(text().includes('sends nothing'));
  assert.equal(find(create)?.disabled, true);
  // A local rename does not change what was sent, so the older topic still matches.
  act(() => state().updateTopic('local', { title: 'Door level 2' }));
  await waitFor(() => !!find('Check server') && !find('Check server')?.disabled, 'check after the rename');
  press('Check server');
  await waitFor(() => !!find('None of these is ours') && !find('None of these is ours')?.disabled, 'still ambiguous');
  press('None of these is ours');
  await waitFor(() => find(create)?.disabled === false, 'topic can be published again');
  const closed = await pendingWrite();
  assert.equal(closed?.state, 'failed');
  assert.equal(closed?.failure?.code, 'discarded');
  assert.equal(closed?.failure?.cause, 'matches-rejected');
  assert.ok(text().includes('Every possible match was ruled out'));
  assert.equal(find('This is ours'), undefined);
  assert.equal(find('None of these is ours'), undefined);
  assert.deepEqual(peer.writes, ['POST ']);
  press(create);
  await waitFor(() => text().includes('Server receipt server-2'), 'published by the new click');
  assert.deepEqual(peer.writes, ['POST ', 'POST ']);
  assert.equal(peer.topics.get('server-2')?.title, 'Door level 2');
  assert.equal(peer.topics.get('older')?.title, 'Door');
  assert.equal(peer.topics.get('older')?.creation_author, 'colleague@example.org');
});

test('#15513 another tab can replace the candidate list within the same millisecond', async (t) => {
  const peer = await createBesideNamesake();
  const put = IDBObjectStore.prototype.put;
  let replacedAt: string | undefined;
  // Queue a second transaction behind the recheck, ahead of the closing read.
  // Keep its timestamp identical and add a candidate the reviewer never saw.
  t.mock.method(IDBObjectStore.prototype, 'put', function (this: IDBObjectStore, row: ContentRow, key?: IDBValidKey) {
    const request = put.call(this, row, key);
    const record = row.kind === 'bcfOutbox' && !replacedAt ? decodePublication(row.payload) : null;
    const check = record?.entries[0]?.check;
    if (check?.result === 'ambiguous') {
      replacedAt = check.at;
      check.candidates.push({ guid: 'newer', title: 'Door' });
      const other = this.transaction.db.transaction('items', 'readwrite').objectStore('items');
      put.call(other, { ...row, revision: row.revision + 1, payload: record });
    }
    return request;
  });
  press('None of these is ours');
  await waitFor(() => text().includes('The matches on the server have changed') || find(create)?.disabled === false,
    'decision on the replaced list');
  const pending = await pendingWrite();
  assert.ok(replacedAt);
  assert.equal(pending?.state, 'uncertain');
  assert.equal(pending?.check?.at, replacedAt);
  assert.deepEqual(pending?.check?.candidates.map(item => item.guid), ['older', 'newer']);
  assert.equal(find(create)?.disabled, true);
  assert.deepEqual(peer.writes, ['POST ']);
});

test('#15513 a match that appears during the review keeps the write open until it was compared too', async () => {
  const peer = await createBesideNamesake();
  // The lost create reaches the server after the check the user is looking at.
  peer.topics.set('late', { guid: 'late', title: 'Door', creation_author: config.userId, topic_type: 'Query', topic_status: 'Active' });
  press('None of these is ours');
  await waitFor(() => text().includes('The matches on the server have changed'), 'new match reported');
  assert.equal((await pendingWrite())?.state, 'uncertain');
  assert.equal(find(create)?.disabled, true);
  await waitFor(() => [...document.body.querySelectorAll('button')].filter(b => b.textContent?.trim() === 'This is ours').length === 2, 'both matches listed');
  assert.deepEqual(peer.writes, ['POST ']);
});

/** The write is still open, the reason is shown, and no button claims that every match was ruled out. */
async function assertKeptOpen(writes: string[]) {
  await waitFor(() => text().includes('There may be more matches than are listed here'), 'incomplete list explained');
  assert.equal(find('None of these is ours'), undefined);
  assert.equal(text().includes('Every possible match was ruled out'), false);
  const entry = await pendingWrite();
  assert.equal(entry?.state, 'uncertain');
  assert.equal(entry?.check?.noteCode, 'list-incomplete');
  assert.equal(find(create)?.disabled, true);
  assert.deepEqual(writes, ['POST ']);
}

test('#15513 a lost create that arrives as match 51 keeps the write open although the 50 shown were ruled out', async () => {
  const peer = await createBesideNamesake(50);
  assert.equal((await pendingWrite())?.check?.candidates.length, 50);
  peer.topics.set('late', { guid: 'late', title: 'Door', creation_author: config.userId, topic_type: 'Query', topic_status: 'Active' });
  press('None of these is ours');
  await assertKeptOpen(peer.writes);
  assert.equal((await pendingWrite())?.check?.candidates.some(candidate => candidate.guid === 'late'), false);
});

test('#15513 a topic list with repeated pages keeps the write open until the list can be read completely', async () => {
  const peer = await createBesideNamesake();
  peer.repeatPages = true;
  press('None of these is ours');
  await assertKeptOpen(peer.writes);
  peer.repeatPages = false;
  await waitFor(() => find('Check server')?.disabled === false, 'check available');
  press('Check server');
  await waitFor(() => find('None of these is ours')?.disabled === false, 'complete list can be ruled out');
  press('None of these is ours');
  await waitFor(() => find(create)?.disabled === false, 'closed after a complete check');
  assert.equal((await pendingWrite())?.failure?.cause, 'matches-rejected');
  assert.deepEqual(peer.writes, ['POST ']);
});

function field(id: string): HTMLInputElement | HTMLTextAreaElement {
  const element = document.getElementById(id);
  assert.ok(element instanceof window.HTMLInputElement || element instanceof window.HTMLTextAreaElement, id);
  return element;
}

/** Edit the open topic through the real form. */
function editInForm(changes: Record<string, string>) {
  const edit = document.body.querySelector('button[aria-label="Edit topic"]');
  assert.ok(edit, 'Edit topic');
  click(edit);
  for (const [id, value] of Object.entries(changes)) type(field(id), value);
  const form = field('title').closest('form');
  assert.ok(form, 'edit form');
  act(() => { form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); });
}

test('#15513 editing only the title in the form publishes labels with commas and an untrimmed description unchanged', async () => {
  const remote = { labels: ['Level 1, West'], description: '  Review the joint \n' };
  const peer = await load(remote);
  editInForm({ title: ' Wall reviewed ' });
  const local = state().bcfProject?.topics.get('a');
  assert.equal(local?.title, 'Wall reviewed');
  assert.deepEqual(local?.labels, remote.labels);
  assert.equal(local?.description, remote.description);
  press(update);
  await waitFor(() => text().includes('Server receipt a'), 'title-only update confirmed');
  const stored = peer.topics.get('a');
  assert.equal(stored?.title, 'Wall reviewed');
  assert.deepEqual(stored?.labels, remote.labels);
  assert.equal(stored?.description, remote.description);
  assert.equal(stored?.priority, 'LegacyPriority');
  assert.equal(stored?.assigned_to, 'former@example.org');
  assert.deepEqual(peer.writes, ['PUT a']);
});

test('#15513 the form keeps an untouched title and assignee, and still trims and splits what was edited', async () => {
  await load({ title: ' Wall ', assigned_to: ' former@example.org ', labels: ['Level 1, West'] });
  editInForm({ description: '  Checked  ', labels: 'Fire , Urgent,' });
  const edited = state().bcfProject?.topics.get('a');
  assert.equal(edited?.title, ' Wall ');
  assert.equal(edited?.assignedTo, ' former@example.org ');
  assert.equal(edited?.description, 'Checked');
  assert.deepEqual(edited?.labels, ['Fire', 'Urgent']);
  editInForm({ description: ' ', labels: '' });
  const cleared = state().bcfProject?.topics.get('a');
  assert.equal(cleared?.description, undefined);
  assert.equal(cleared?.labels, undefined);
});

const shownNumber = () => document.body.querySelector('[data-topic-number]')?.textContent ?? null;

for (const index of [0, 42]) {
  test(`#15994 issue ${index} keeps its number through the pull, the autosave and an update`, async () => {
    const peer = await load({ index });
    const project = state().bcfProject;
    assert.ok(project);
    assert.equal(project.topics.get('a')?.index, index);
    const encoded = encodeBcfProject(project);
    assert.ok(encoded.ok);
    assert.equal(decodeBcfProject(encoded.data)?.topics.get('a')?.index, index);
    // The number belongs to the server: a different local one must never reach it.
    act(() => state().updateTopic('a', { title: 'Wall reviewed', index: 7 }));
    press(update);
    await waitFor(() => text().includes('Server receipt a'), 'update confirmed');
    // BIMcollab replaces the issue on PUT, so its own number goes back unchanged.
    assert.equal(peer.bodies[0]?.index, index);
    const entry = await pendingWrite();
    assert.equal(entry?.receipt?.index, index);
    assert.equal(Object.hasOwn(entry?.payload ?? {}, 'index'), false);
    assert.ok(text().includes(`#${index} `), 'the publication names the issue');
  });
}

test('#15994 a created topic takes the server number at once: header, list, search and archive', async () => {
  const peer = await load();
  addTopic();
  act(() => state().updateTopic('local', { index: 7 }));
  const modified = state().bcfProject?.topics.get('local')?.modifiedDate;
  peer.nextNumber = { index: 43 };
  press(create);
  await waitFor(() => text().includes('Server receipt server-1') && shownNumber() === '#43', 'the header shows the server number');
  assert.equal(Object.hasOwn(peer.bodies[0] ?? {}, 'index'), false);
  assert.ok(text().includes('#43 Door'), 'the publication names the issue');
  const created = state().bcfProject?.topics.get('local');
  assert.ok(created);
  assert.equal(created.modifiedDate, modified, 'adopting a number is no edit');
  const archive = await readBCF(await (await writeBCF({ version: '2.1', topics: new Map([['local', created]]) })).arrayBuffer());
  assert.equal(archive.topics.get('local')?.index, 43);

  act(() => state().setActiveTopic(null));
  const search = document.body.querySelector<HTMLInputElement>('input[type="search"]');
  assert.ok(search);
  for (const query of ['#43', '43']) {
    type(search, query);
    assert.deepEqual([...document.body.querySelectorAll('[data-topic-number]')].map(item => item.textContent), ['#43'], query);
  }
});

/** Create 'local' as #43, close the panel, and return the project from before it had a number, with its receipt. */
async function numberedCreate() {
  const peer = await load();
  addTopic();
  const { bcfProject: unnumbered, bcfServerSource: source } = state();
  assert.ok(unnumbered);
  peer.nextNumber = { index: 43 };
  press(create);
  await waitFor(() => shownNumber() === '#43', 'the header shows the server number');
  cleanup();
  const record = useBcfOutbox.getState().entries.find(item => item.entries.some(entry => entry.receipt?.index === 43));
  const topic = unnumbered.topics.get('local');
  assert.ok(record && topic);
  return { unnumbered, record, topic, source };
}
const localIndex = () => state().bcfProject?.topics.get('local')?.index;

test('#15994 a project restored after its receipts takes the number without the panel open', async () => {
  const { unnumbered } = await numberedCreate();
  act(() => state().setBcfProject(unnumbered));
  assert.equal(localIndex(), 43);
});

test('#15994 several restored topics are numbered in one update', async () => {
  const { unnumbered, record, topic } = await numberedCreate();
  const guids = ['local', 'second', 'third'];
  act(() => useBcfOutbox.setState({ entries: guids.map((topicGuid, at) => ({ ...record, id: `panel-${topicGuid}`,
    entries: record.entries.map(entry => ({ ...entry, topicGuid,
      ...(entry.receipt ? { receipt: { ...entry.receipt, index: 43 + at } } : {}) })) })) }));
  let updates = 0;
  const stop = useViewerStore.subscribe((next, prev) => { if (next.bcfProject !== prev.bcfProject) updates++; });
  act(() => state().setBcfProject({ ...unnumbered, topics: new Map(guids.map(guid => [guid, { ...topic, guid }])) }));
  stop();
  assert.deepEqual(guids.map(guid => state().bcfProject?.topics.get(guid)?.index), [43, 44, 45]);
  assert.equal(updates, 2, 'the restore and one update for all topics');
});

test('#15994 a file keeps its own number, and another account or server gives it none', async () => {
  const { unnumbered, topic } = await numberedCreate();
  act(() => state().setBcfProject({ ...unnumbered, topics: new Map([['local', { ...topic, index: 5 }]]) }));
  assert.equal(localIndex(), 5);
  for (const other of [{ userId: 'other@example.org' }, { serverUrl: 'https://other.bimcollab.com/bcf' }]) {
    saveBcfServerConfig({ ...config, ...other });
    act(() => state().setBcfProject({ ...unnumbered }));
    assert.equal(localIndex(), undefined, JSON.stringify(other));
  }
  clearBcfServerConfig();
  act(() => state().setBcfProject({ ...unnumbered }));
  assert.equal(localIndex(), undefined, 'signed out');
});

test('#15994 a topic restored while signed out takes its number on sign-in, or with a live pull', async () => {
  const { unnumbered, source } = await numberedCreate();
  clearBcfServerConfig();
  act(() => state().setBcfProject(unnumbered));
  assert.equal(localIndex(), undefined);
  act(() => saveBcfServerConfig(config));
  assert.equal(localIndex(), 43, 'signed in');
  clearBcfServerConfig();
  act(() => state().setBcfProject({ ...unnumbered }));
  assert.equal(localIndex(), undefined);
  act(() => useViewerStore.setState({ bcfServerSource: source }));
  assert.equal(localIndex(), 43, 'live pull');
});

test('#15994 a receipt from an imported backup numbers no topic', async () => {
  const { unnumbered, record } = await numberedCreate();
  act(() => useBcfOutbox.setState({ entries: [{ ...record, imported: true }] }));
  act(() => state().setBcfProject(unnumbered));
  assert.equal(localIndex(), undefined);
});

test('#15994 a created topic takes the id of a server that sends no index', async () => {
  const peer = await load();
  addTopic();
  peer.nextNumber = { server_assigned_id: 'ISSUE-00043' };
  press(create);
  await waitFor(() => shownNumber() === 'ISSUE-00043', 'the header shows the server id');
  assert.equal(state().bcfProject?.topics.get('local')?.index, undefined);
});

test('#15994 a lost create takes its number from the match the user chooses, zero included', async () => {
  const peer = await createBesideNamesake(2);
  peer.topics.set('older', { ...peer.topics.get('older'), index: 0 });
  peer.topics.set('older-1', { ...peer.topics.get('older-1'), index: 42 });
  press('Check server');
  await waitFor(() => text().includes('#0 · Door') && text().includes('#42 · Door'), 'matches with one title are numbered');
  assert.equal(shownNumber(), null, 'a possible match is not a receipt');
  await waitFor(() => find('This is ours')?.disabled === false, 'a match can be chosen');
  press('This is ours');
  await waitFor(() => shownNumber() === '#0', 'the header shows the chosen number');
  assert.equal(state().bcfProject?.topics.get('local')?.index, 0);
});

test('#15994 numbered matches that were all ruled out compare equal after storage and leave the topic unnumbered', async () => {
  const peer = await createBesideNamesake();
  peer.topics.set('older', { ...peer.topics.get('older'), index: 42 });
  press('Check server');
  await waitFor(() => text().includes('#42 · Door') && find('None of these is ours')?.disabled === false, 'numbered match');
  press('None of these is ours');
  await waitFor(() => find(create)?.disabled === false, 'pending write closed');
  assert.equal(shownNumber(), null);
  assert.deepEqual(peer.writes, ['POST ']);
});

test('#15994 an outbox entry with unusable stored numbers is kept without them', async () => {
  await load({ index: 42 });
  act(() => state().updateTopic('a', { title: 'Wall reviewed' }));
  press(update);
  await waitFor(() => text().includes('Server receipt a'), 'update confirmed');
  const [record] = await readPublications();
  const decoded = decodePublication({ ...record, entries: [{ ...record.entries[0], index: 2147483648, serverAssignedId: 42 }] });
  assert.equal(decoded?.entries.length, 1);
  assert.equal(decoded?.entries[0].index, undefined);
  assert.equal(decoded?.entries[0].serverAssignedId, undefined);
  assert.equal(decoded?.entries[0].receipt?.index, 42);
});
