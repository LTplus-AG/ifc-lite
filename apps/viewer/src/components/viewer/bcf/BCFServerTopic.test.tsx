/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// #15513. Exercise the panel, the actual REST client and the durable outbox.
// The fetch boundary simulates replacement PUT, vendor fields and lost receipts.
import '@/test/setup-dom.js';
import '@/test/content-backup-fixture.js';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { cleanup, click, render, waitFor } from '@/test/render.js';
import { initializeBcfOutbox, readPublications, useBcfOutbox } from '@/lib/bcf-publication/outbox-store';
import { clearBcfServerConfig, saveBcfServerConfig } from '@/services/bcf-server';
import { useViewerStore } from '@/store';
import { BCFPanel } from '../BCFPanel.js';
import { BCFDraftsDialog } from './BCFDraftsDialog.js';
import { BCFServerDialog } from './BCFServerDialog.js';

const realFetch = globalThis.fetch;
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
  clearBcfServerConfig();
  await state().clearBcfProject();
});

async function load() {
  const topics = new Map<string, Record<string, unknown>>();
  topics.set('a', { guid: 'a', title: 'Wall', description: 'Review', topic_status: 'Active', topic_type: 'Query',
    priority: 'LegacyPriority', assigned_to: 'former@example.org', labels: ['legacy-tag'],
    custom_fields: [{ id: 8, value: 'Fire' }], reference_links: ['https://example.org/spec'] });
  const peer = { topics, createAllowed: true, editAllowed: true, closeAllowed: true, loseResponse: false, dropBeforeCommit: false, refuse: false, writes: [] as string[] };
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
      if (peer.refuse) return json({ message: 'denied' }, 403);
      if (peer.dropBeforeCommit) {
        peer.dropBeforeCommit = false;
        throw new TypeError('connection dropped before commit');
      }
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      const id = guid ?? 'server-' + topics.size;
      const bodyLabels = Array.isArray(body.labels) ? body.labels.map(String) : [];
      const stored = {
        ...body,
        guid: id,
        creation_author: config.userId,
        ...(!guid ? {
          assigned_to: body.assigned_to ?? 'triage@example.org',
          labels: bodyLabels.includes('server-default') ? bodyLabels : [...bodyLabels, 'server-default'],
        } : {}),
      };
      topics.set(id, stored);
      if (peer.loseResponse) {
        peer.loseResponse = false;
        throw new TypeError('response lost after commit');
      }
      return json(stored, guid ? 200 : 201);
    }
    if (!guid) return json(Number(url.searchParams.get('$skip')) ? [] : [...topics.values()]);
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

test('#15513 post-reload outbox attention clears an absent panel write without a dead send-again action', async () => {
  const peer = await load();
  addTopic();
  peer.dropBeforeCommit = true;
  press(create);
  await waitFor(() => !!find('Check server') && !find('Check server')?.disabled, 'uncertain panel write');
  cleanup();
  await state().clearBcfProject();
  await initializeBcfOutbox();
  render(<BCFDraftsDialog open onOpenChange={() => undefined} />);
  await waitFor(() => !!find('Check server') && !find('Check server')?.disabled, 'outbox attention ready');
  assert.ok(text().includes('BCF topic Door'));
  assert.ok(text().includes('load the project live in BCF Server'));
  press('Check server');
  await waitFor(() => !!find('Clear pending write (no trace found)'), 'absent write can be cleared');
  assert.equal(find('Send again (no trace found)'), undefined);
  press('Clear pending write (no trace found)');
  await waitFor(() => !text().includes('Other writes waiting for a decision'), 'attention cleared');
  const cleared = (await readPublications())[0]?.entries[0];
  assert.equal(cleared?.state, 'failed');
  assert.equal(cleared?.failure?.code, 'confirmed-absent');
  assert.deepEqual(peer.writes, ['POST ']);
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
