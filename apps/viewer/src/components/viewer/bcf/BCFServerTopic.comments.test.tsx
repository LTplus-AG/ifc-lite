/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// #15993. Comments written in the topic details are part of the publication.
// The panel, the REST client and the durable outbox are real; only `fetch` is simulated.
import '@/test/setup-dom.js';
import '@/test/content-backup-fixture.js';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import type { BCFViewpoint } from '@ifc-lite/bcf';
import { cleanup, click, render, type, waitFor as waitUntil } from '@/test/render.js';
import { FolderOpfs } from '@/test/folder-opfs';
import { initializeBcfOutbox, readPublications } from '@/lib/bcf-publication/outbox-store';
import { clearBcfServerConfig, saveBcfServerConfig } from '@/services/bcf-server';
import { useViewerStore } from '@/store';
import { BCFPanel } from '../BCFPanel.js';
import { BCFServerDialog } from './BCFServerDialog.js';

// Without the feature almost every test here fails in a wait. At the default 15 s each,
// the file would hit its 120 s limit and report a timeout instead of those failures.
const waitFor = (done: () => boolean, message: string) => waitUntil(done, message, 8_000);

const realFetch = globalThis.fetch;
const realLocks = Object.getOwnPropertyDescriptor(navigator, 'locks');
const config = {
  serverUrl: 'https://test.bimcollab.com/bcf', bcfVersion: '2.1', userId: 'reviewer@example.org',
  clientId: '', clientSecret: '', tokenRelay: '', accessToken: 'fixture', refreshToken: '',
  tokenExpiresAt: 0, projectId: 'p', projectName: 'Coordination',
};
const create = 'Create on BIMcollab';
const update = 'Publish changes to BIMcollab';
const text = () => document.body.textContent ?? '';
const state = useViewerStore.getState;
const find = (label: string) => [...document.body.querySelectorAll('button')].find(b => b.textContent?.trim() === label);
const enabled = (label: string) => find(label)?.disabled === false;
function press(label: string) {
  const button = find(label);
  assert.ok(button && !button.disabled, label);
  click(button);
}

afterEach(async () => {
  cleanup();
  globalThis.fetch = realFetch;
  if (realLocks) Object.defineProperty(navigator, 'locks', realLocks);
  else Reflect.deleteProperty(navigator, 'locks');
  clearBcfServerConfig();
  await state().clearBcfProject();
});

interface Write { route: string; body: Record<string, unknown> }
/** What the server does with the next write whose route ends like this. */
type Fault = { route: string; how: 'refuse' | 'lose-response' | 'drop' };

async function pull() {
  cleanup();
  render(<BCFServerDialog open onOpenChange={() => undefined} />);
  await waitFor(() => enabled('Load topics'), 'project available');
  const before = state().bcfServerSource;
  press('Load topics');
  if (find('Replace and load')) press('Replace and load');
  await waitFor(() => !!state().bcfServerSource && state().bcfServerSource !== before, 'topics pulled');
  cleanup();
}

async function load() {
  Object.defineProperty(navigator, 'locks', { configurable: true, value: new FolderOpfs().env({}).locks });
  const topics = new Map<string, Record<string, unknown>>([
    ['a', { guid: 'a', title: 'Wall', topic_status: 'Active', topic_type: 'Query' }],
  ]);
  const children = new Map<string, Record<string, unknown>[]>([
    ['a/comments', [{ guid: 'old', comment: 'Earlier', author: 'colleague@example.org', date: '2026-12-01T08:00:00Z',
      modified_author: 'colleague@example.org', authorization: { comment_actions: ['update'] } }]],
    ['a/viewpoints', [{ guid: 'server-view', index: 0 }]],
  ]);
  const peer = { topics, children, writes: [] as Write[], faults: [] as Fault[],
    list: (path: string) => children.get(path) ?? [],
    sent: (path: string) => peer.writes.filter(write => write.route === path).map(write => write.body) };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
    status, headers: { 'Content-Type': 'application/json' },
  });
  let serial = 0;
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const root = '/bcf/2.1/projects';
    assert.ok(url.href.startsWith('https://test.bimcollab.com' + root), url.href);
    const route = url.pathname.slice(root.length);
    const project = { project_id: 'p', name: 'Coordination', authorization: { project_actions: ['createTopic'] } };
    if (route === '') return json([project]);
    if (route === '/p') return json(project);
    if (route === '/p/extensions') return json({ topic_type: ['Query'], topic_status: ['Active', 'Closed'], user_id_type: [config.userId] });
    const path = route.replace(/^\/p\/topics\/?/, '');
    const [guid, child, item, detail] = path.split('/');
    if (init?.method === 'POST' || init?.method === 'PUT') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      peer.writes.push({ route: init.method + ' ' + path, body });
      const at = peer.faults.findIndex(fault => path.endsWith(fault.route));
      const [fault] = at < 0 ? [] : peer.faults.splice(at, 1);
      if (fault?.how === 'refuse') return json({ message: 'denied' }, 403);
      if (fault?.how === 'drop') throw new TypeError('connection dropped before commit');
      // Like BIMcollab, name every new item itself, whatever GUID the client sent.
      const id = init.method === 'PUT' ? guid : 'server-' + ++serial;
      const stored = { ...body, guid: id };
      if (child) children.set(`${guid}/${child}`, [...peer.list(`${guid}/${child}`),
        { ...stored, author: config.userId, date: new Date().toISOString() }]);
      else topics.set(id, stored);
      if (fault) throw new TypeError('response lost after commit');
      return json(stored, init.method === 'PUT' ? 200 : 201);
    }
    if (!guid) return json(Number(url.searchParams.get('$skip')) ? [] : [...topics.values()]);
    if (!child) return json(topics.get(guid) ?? {}, topics.has(guid) ? 200 : 404);
    if (detail) return json({});
    if (!item) return json(peer.list(`${guid}/${child}`));
    const found = peer.list(`${guid}/${child}`).find(entry => entry.guid === item);
    return json(found ?? {}, found ? 200 : 404);
  };
  saveBcfServerConfig(config);
  await initializeBcfOutbox();
  await pull();
  state().setActiveTopic('a');
  render(<BCFPanel onClose={() => undefined} />);
  return peer;
}

/** Write a comment the way a reviewer does. */
function comment(value: string, viewpoint?: number) {
  if (viewpoint !== undefined) {
    const buttons = [...document.body.querySelectorAll('button[aria-pressed]')].filter(b => /comment/i.test(b.textContent ?? ''));
    assert.ok(buttons[viewpoint], 'viewpoint comment button');
    click(buttons[viewpoint]);
  }
  const input = document.body.querySelector('input[aria-label="Comment"]');
  assert.ok(input instanceof window.HTMLInputElement, 'comment input');
  type(input, value);
  const send = document.body.querySelector('button[aria-label="Send comment"]');
  assert.ok(send, 'send button');
  click(send);
}

function capture(topic: string, guid: string) {
  const viewpoint: BCFViewpoint = { guid, snapshot: 'data:image/png;base64,iVBORw0KGgo=', perspectiveCamera: {
    cameraViewPoint: { x: 1, y: 2, z: 3 }, cameraDirection: { x: 0, y: 1, z: 0 }, cameraUpVector: { x: 0, y: 0, z: 1 }, fieldOfView: 60 } };
  act(() => state().addViewpoint(topic, viewpoint));
}

function addTopic() {
  act(() => state().addTopic({ guid: 'local', title: 'Door', topicType: 'Query', topicStatus: 'Active',
    creationAuthor: config.userId, creationDate: new Date().toISOString(), comments: [], viewpoints: [] }));
}

const entries = async () => (await readPublications()).find(record => record.origin === 'panel')?.entries ?? [];
/** The comment entries, oldest first, as `text: state`. */
const comments = async () => (await entries()).filter(entry => entry.operation === 'createComment')
  .map(entry => `${String(entry.payload.comment)}: ${entry.state}`);
/** Wait until the click is over: the button is back, or a decision holds it. */
const settled = (peer: { writes: Write[] }, writes: number, label = update) =>
  waitFor(() => peer.writes.length >= writes && (enabled(label) || !!find('Check server')), `${writes} writes settled`);

test('#15993 a comment on a loaded topic is posted once, with writable fields only and without touching the topic', async () => {
  const peer = await load();
  comment('Please move the opening');
  assert.equal(peer.writes.length, 0);
  press(update);
  await settled(peer, 1);
  assert.deepEqual(peer.writes, [{ route: 'POST a/comments', body: { comment: 'Please move the opening' } }]);
  await waitFor(() => text().includes('Server receipt server-1'), 'receipt shown');
  press(update);
  await waitFor(() => text().includes('No topic field changes or new comments'), 'nothing left to publish');
  assert.equal(peer.writes.length, 1);
  // Later comments and edits do not repeat the confirmed one.
  comment('Done by Friday?');
  act(() => state().updateTopic('a', { topicStatus: 'Closed' }));
  press(update);
  await settled(peer, 3);
  assert.deepEqual(peer.writes.map(write => write.route), ['POST a/comments', 'PUT a', 'POST a/comments']);
  assert.equal(peer.topics.get('a')?.topic_status, 'Closed');
  assert.deepEqual(peer.list('a/comments').map(item => item.comment), ['Earlier', 'Please move the opening', 'Done by Friday?']);
});

test('#15993 a new topic is created before its comments, which use the topic GUID the server gave', async () => {
  const peer = await load();
  addTopic();
  comment('First');
  comment('Second');
  press(create);
  await settled(peer, 3);
  assert.deepEqual(peer.writes.map(write => write.route), ['POST ', 'POST server-1/comments', 'POST server-1/comments']);
  assert.deepEqual(peer.list('server-1/comments').map(item => item.comment), ['First', 'Second']);
  comment('Third');
  press(update);
  await settled(peer, 4);
  assert.deepEqual(peer.writes[3], { route: 'POST server-1/comments', body: { comment: 'Third' } });
});

test('#15993 a refused create sends no comment, and the retry sends topic and comment once', async () => {
  const peer = await load();
  addTopic();
  comment('Check the frame');
  peer.faults.push({ route: '', how: 'refuse' });
  press(create);
  await settled(peer, 1, create);
  assert.deepEqual(peer.writes.map(write => write.route), ['POST ']);
  assert.deepEqual(await comments(), ['Check the frame: queued']);
  assert.equal(text().includes('Could not check this project'), false);
  press(create);
  await settled(peer, 3);
  assert.deepEqual(peer.writes.map(write => write.route), ['POST ', 'POST ', 'POST server-1/comments']);
  assert.deepEqual(await comments(), ['Check the frame: done']);
});

test('#15993 a comment links to its viewpoint: a new one is uploaded once first, a loaded one is not uploaded', async () => {
  const peer = await load();
  comment('Seen from the pulled view', 0);
  capture('a', 'local-view');
  capture('a', 'unused-view');
  comment('Seen from here', 1);
  press(update);
  await settled(peer, 3);
  assert.deepEqual(peer.writes.map(write => write.route), ['POST a/comments', 'POST a/viewpoints', 'POST a/comments']);
  const [viewpoint] = peer.sent('POST a/viewpoints');
  assert.equal(viewpoint.guid, 'local-view');
  assert.deepEqual(viewpoint.snapshot, { snapshot_type: 'png', snapshot_data: 'iVBORw0KGgo=' });
  // The server renamed the viewpoint, so the link has to use its GUID.
  assert.deepEqual(peer.sent('POST a/comments'), [
    { comment: 'Seen from the pulled view', viewpoint_guid: 'server-view' },
    { comment: 'Seen from here', viewpoint_guid: 'server-2' },
  ]);
  comment('Same view again', 1);
  press(update);
  await settled(peer, 4);
  assert.deepEqual(peer.writes[3], { route: 'POST a/comments', body: { comment: 'Same view again', viewpoint_guid: 'server-2' } });
});

test('#15993 a comment waits for a refused viewpoint and is sent without a link once the viewpoint is deleted', async () => {
  const peer = await load();
  capture('a', 'local-view');
  comment('Look here', 1);
  peer.faults.push({ route: '/viewpoints', how: 'refuse' });
  press(update);
  await settled(peer, 1);
  assert.deepEqual(peer.sent('POST a/comments'), []);
  assert.deepEqual(await comments(), ['Look here: queued']);
  act(() => state().deleteViewpoint('a', 'local-view'));
  press(update);
  await settled(peer, 2);
  assert.deepEqual(peer.sent('POST a/comments'), [{ comment: 'Look here' }]);
});

test('#15993 after a refused comment, publishing again sends only that comment', async () => {
  const peer = await load();
  comment('One');
  comment('Two');
  act(() => state().updateTopic('a', { title: 'Wall reviewed' }));
  peer.faults.push({ route: '/comments', how: 'refuse' });
  press(update);
  await settled(peer, 3);
  assert.deepEqual((await comments()).sort(), ['One: failed', 'Two: done']);
  await waitFor(() => text().includes('Refused'), 'refusal shown');
  press(update);
  await settled(peer, 4);
  assert.deepEqual(peer.writes.map(write => write.route), ['PUT a', 'POST a/comments', 'POST a/comments', 'POST a/comments']);
  assert.deepEqual(peer.list('a/comments').map(item => item.comment), ['Earlier', 'Two', 'One']);
});

test('#15993 a comment without an answer is never posted again before a server check, and later comments wait', async () => {
  const peer = await load();
  comment('Is this right?');
  comment('Follow-up');
  peer.faults.push({ route: '/comments', how: 'lose-response' });
  press(update);
  await waitFor(() => enabled('Check server'), 'decision needed');
  assert.equal(find(update)?.disabled, true);
  assert.deepEqual(await comments(), ['Is this right?: uncertain', 'Follow-up: queued']);
  assert.equal(peer.writes.length, 1);
  press('Check server');
  await waitFor(() => enabled('This is ours'), 'candidate found');
  press('This is ours');
  await waitFor(() => enabled(update), 'decision saved');
  press(update);
  await settled(peer, 2);
  assert.deepEqual(peer.list('a/comments').map(item => item.comment), ['Earlier', 'Is this right?', 'Follow-up']);
  press(update);
  await waitFor(() => text().includes('No topic field changes or new comments'), 'both confirmed');
  assert.equal(peer.writes.length, 2);
});

test('#15993 a comment that never arrived is cleared by the check and sent by the next click', async () => {
  const peer = await load();
  comment('Lost on the way');
  peer.faults.push({ route: '/comments', how: 'drop' });
  press(update);
  await waitFor(() => enabled('Check server'), 'decision needed');
  press('Check server');
  await waitFor(() => enabled('Clear pending write (no trace found)'), 'no trace');
  press('Clear pending write (no trace found)');
  await waitFor(() => enabled(update), 'cleared');
  assert.equal(peer.writes.length, 1);
  press(update);
  await settled(peer, 2);
  assert.deepEqual(peer.list('a/comments').map(item => item.comment), ['Earlier', 'Lost on the way']);
});

test('#15993 a refused topic edit that was taken back is not sent with a later comment', async () => {
  const peer = await load();
  act(() => state().updateTopic('a', { topicStatus: 'Unknown' }));
  press(update);
  await waitFor(() => text().includes('topic_status'), 'status refused before sending');
  act(() => state().updateTopic('a', { topicStatus: 'Active' }));
  comment('Keep it open');
  press(update);
  await settled(peer, 1);
  assert.deepEqual(peer.writes, [{ route: 'POST a/comments', body: { comment: 'Keep it open' } }]);
});

test('#15993 loading the project again shows the published comment once and does not send it back', async () => {
  const peer = await load();
  comment('Published');
  press(update);
  await settled(peer, 1);
  await pull();
  state().setActiveTopic('a');
  render(<BCFPanel onClose={() => undefined} />);
  assert.deepEqual(state().bcfProject?.topics.get('a')?.comments.map(item => item.comment), ['Earlier', 'Published']);
  press(update);
  await waitFor(() => text().includes('No topic field changes or new comments'), 'nothing to send');
  assert.equal(peer.writes.length, 1);
  assert.deepEqual((await entries()).map(entry => entry.receipt?.remoteGuid), ['server-1']);
});
