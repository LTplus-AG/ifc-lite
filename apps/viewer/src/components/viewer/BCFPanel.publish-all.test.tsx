/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// #16003. One button publishes every changed topic, and each topic shows whether its changes are on the server.
// The panel, the REST client and the durable outbox are real; only the server behind `fetch` is simulated.
import '@/test/setup-dom.js';
import '@/test/content-backup-fixture.js';
import { installLayout } from '@/test/dom-layout.js';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import type { BCFTopic } from '@ifc-lite/bcf';
import { cleanup, click, render, waitFor as waitUntil } from '@/test/render.js';
import { FolderOpfs } from '@/test/folder-opfs';
import { initializeBcfOutbox } from '@/lib/bcf-publication/outbox-store';
import { clearBcfServerConfig, saveBcfServerConfig } from '@/services/bcf-server';
import { useViewerStore } from '@/store';
import { BCFPanel } from './BCFPanel.js';

installLayout();

// Without the feature almost every test here fails in a wait. At the default 15 s each,
// the file would hit its 120 s limit and report a timeout instead of those failures.
const waitFor = (done: () => boolean, message: string) => waitUntil(done, message, 8_000);

const realFetch = globalThis.fetch;
const realLocks = Object.getOwnPropertyDescriptor(navigator, 'locks');
const state = useViewerStore.getState;
const text = () => document.body.textContent ?? '';

afterEach(async () => {
  cleanup();
  globalThis.fetch = realFetch;
  if (realLocks) Object.defineProperty(navigator, 'locks', realLocks);
  else Reflect.deleteProperty(navigator, 'locks');
  clearBcfServerConfig();
  await state().clearBcfProject();
});

const topic = (guid: string, fields: Partial<BCFTopic> = {}): BCFTopic => ({
  guid, title: `Topic ${guid}`, topicType: 'Query', topicStatus: 'Active', comments: [], viewpoints: [], ...fields,
});

type Answer = 'ok' | 'refuse' | 'lost';
interface Peer {
  topics: Map<string, Record<string, unknown>>;
  writes: string[];
  /** What a write of this title gets. */
  answers: Map<string, Answer>;
  /** The numbering the server gives a topic it creates. */
  numbering: Record<string, unknown>;
  onWrite?: (title: string) => void | Promise<void>;
}

const config = {
  serverUrl: 'https://test.bimcollab.com/bcf', bcfVersion: '2.1', userId: 'reviewer@example.org',
  clientId: '', clientSecret: '', tokenRelay: '', accessToken: 'fixture', refreshToken: '',
  tokenExpiresAt: 0, projectId: '', projectName: 'Coordination',
};
let projects = 0;

/** The list of a project just loaded from the server with topics a, b and c. Every test has its own project. */
async function load(): Promise<Peer> {
  const projectId = `p${++projects}`;
  Object.defineProperty(navigator, 'locks', { configurable: true, value: new FolderOpfs().env({}).locks });
  const peer: Peer = { topics: new Map(), writes: [], answers: new Map(), numbering: {} };
  for (const guid of ['a', 'b', 'c']) {
    peer.topics.set(guid, { guid, title: `Topic ${guid}`, topic_type: 'Query', topic_status: 'Active' });
  }
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const root = `/bcf/2.1/projects/${projectId}`;
  globalThis.fetch = async (input, init) => {
    const { pathname } = new URL(String(input));
    if (pathname === root) return json({ project_id: projectId, name: 'Coordination', authorization: { project_actions: ['createTopic'] } });
    if (pathname === `${root}/extensions`) return json({ topic_type: ['Query'], topic_status: ['Active', 'Closed'], priority: ['High'] });
    const commented = new RegExp(`^${root}/topics/([^/]+)/comments$`).exec(pathname)?.[1];
    if (commented && init?.method === 'POST') {
      peer.writes.push(`POST comment on ${commented}`);
      await peer.onWrite?.('comment');
      return json({ ...JSON.parse(String(init.body)), guid: `comment-${peer.writes.length}` }, 201);
    }
    const guid = new RegExp(`^${root}/topics(?:/([^/]+))?$`).exec(pathname)?.[1];
    if (init?.method !== 'POST' && init?.method !== 'PUT') return json(guid ? peer.topics.get(guid) : [...peer.topics.values()]);
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    const title = String(body.title);
    peer.writes.push(`${init.method} ${title}`);
    await peer.onWrite?.(title);
    const answer = peer.answers.get(title) ?? 'ok';
    if (answer === 'refuse') return json({ message: 'denied' }, 403);
    const stored = { ...body, ...(guid ? {} : peer.numbering), guid: guid ?? `server-${peer.topics.size}` };
    peer.topics.set(stored.guid, stored);
    if (answer === 'lost') throw new TypeError('response lost after commit');
    return json(stored, guid ? 200 : 201);
  };
  saveBcfServerConfig({ ...config, projectId });
  await initializeBcfOutbox();
  const topics = new Map(['a', 'b', 'c'].map(guid => [guid, topic(guid)]));
  act(() => state().setBcfProject({ version: '2.1', projectId, topics }, {
    id: crypto.randomUUID(), clientId: '', topics,
    target: { serverUrl: config.serverUrl, userId: config.userId, projectId, projectName: 'Coordination' },
  }));
  render(<BCFPanel onClose={() => undefined} />);
  return peer;
}

/** The mark beside each title: the state and the words a screen reader gets. */
function marks(): Record<string, string | undefined> {
  return Object.fromEntries([...document.body.querySelectorAll('h4')].map(title => {
    const mark = title.parentElement?.querySelector<HTMLElement>('[data-sync-status]');
    assert.equal(mark?.textContent, mark?.title, 'the tooltip and the spoken words agree');
    return [title.textContent ?? '', mark?.dataset.syncStatus];
  }));
}
const publishAll = () => [...document.body.querySelectorAll('button')].find(button => button.textContent?.includes('Publish all changes'));
const ready = (count: number) => waitFor(
  () => !!publishAll()?.textContent?.includes(`(${count})`) && publishAll()?.disabled === (count === 0), `${count} topics to publish`);
function edit(guid: string, updates: Partial<BCFTopic>) { act(() => state().updateTopic(guid, updates)); }
function add(guid: string) { act(() => { state().addTopic(topic(guid)); state().setActiveTopic(null); }); }
function press() {
  const button = publishAll();
  assert.ok(button && !button.disabled, 'publish all is available');
  click(button);
}
const outcome = (line: string) => waitFor(() => text().includes(line), line);

test('#16003 one press publishes new and edited topics, skips the others, and the marks follow', async () => {
  const peer = await load();
  await ready(0);
  assert.deepEqual(marks(), { 'Topic a': 'unchanged', 'Topic b': 'unchanged', 'Topic c': 'unchanged' });
  edit('a', { title: 'Wall' });
  add('new');
  await ready(2);
  assert.deepEqual(marks(), { Wall: 'unpublished', 'Topic new': 'unpublished', 'Topic b': 'unchanged', 'Topic c': 'unchanged' });
  assert.deepEqual(peer.writes, [], 'nothing is sent before the click');
  press();
  await outcome('Published: 2. Refused: 0. Need a decision: 0. Not sent: 0.');
  await ready(0);
  assert.deepEqual(peer.writes, ['PUT Wall', 'POST Topic new']);
  assert.deepEqual(marks(), { Wall: 'published', 'Topic new': 'published', 'Topic b': 'unchanged', 'Topic c': 'unchanged' });

  edit('new', { title: 'Renamed' });
  await ready(1);
  assert.equal(marks().Renamed, 'unpublished', 'a newer edit takes the green mark away');
  edit('new', { title: 'Topic new' });
  await ready(0);
  assert.equal(marks()['Topic new'], 'published', 'back to what the server confirmed');
  act(() => state().setActiveTopic('a'));
  assert.equal(document.body.querySelector<HTMLElement>('[data-sync-status]')?.dataset.syncStatus, 'published', 'the details show the mark too');
});

test('#16003 a refusal and a remote conflict stay red and do not hold up the other topics', async () => {
  const peer = await load();
  edit('a', { title: 'Denied' });
  edit('b', { title: 'Conflict' });
  edit('c', { title: 'Fine' });
  peer.answers.set('Denied', 'refuse');
  peer.topics.set('b', { ...peer.topics.get('b'), title: 'Colleague' });
  await ready(3);
  press();
  await outcome('Published: 1. Refused: 1. Need a decision: 1. Not sent: 0.');
  await ready(2);
  assert.deepEqual(peer.writes, ['PUT Denied', 'PUT Fine']);
  assert.equal(peer.topics.get('b')?.title, 'Colleague', 'the conflict check was not bypassed');
  assert.deepEqual(marks(), { Denied: 'unpublished', Conflict: 'unpublished', Fine: 'published' });
  assert.ok(text().includes('Denied: refused.'));

  peer.answers.clear();
  press();
  await outcome('Published: 1. Refused: 0. Need a decision: 1. Not sent: 0.');
  await ready(1);
  assert.deepEqual(marks(), { Denied: 'published', Conflict: 'unpublished', Fine: 'published' });
});

test('#16003 a value the project does not allow is explained and never sent', async () => {
  const peer = await load();
  edit('a', { topicStatus: 'Unknown' });
  await ready(1);
  press();
  await outcome('Published: 0. Refused: 1.');
  assert.ok(text().includes('“Unknown” is not in this project’s list'));
  assert.deepEqual(peer.writes, []);
  await ready(1);
  assert.equal(marks()['Topic a'], 'unpublished');
});

test('#16003 a lost answer stops the batch, stays red and is not sent again by the next press', async () => {
  const peer = await load();
  edit('a', { title: 'Lost' });
  edit('b', { title: 'Later' });
  peer.answers.set('Lost', 'lost');
  await ready(2);
  press();
  await outcome('Published: 0. Refused: 0. Need a decision: 1. Not sent: 1.');
  assert.ok(text().includes('the server gave no clear answer'));
  assert.deepEqual(peer.writes, ['PUT Lost']);
  assert.deepEqual(marks(), { Lost: 'unpublished', Later: 'unpublished', 'Topic c': 'unchanged' });
  await ready(2);
  press();
  await outcome('Published: 1. Refused: 0. Need a decision: 1. Not sent: 0.');
  await ready(1);
  assert.deepEqual(peer.writes, ['PUT Lost', 'PUT Later']);
  assert.equal(marks().Lost, 'unpublished');
});

test('#16003 progress is shown, a second press cannot start, and a topic edited meanwhile is left for the next time', async () => {
  const peer = await load();
  edit('a', { title: 'First' });
  edit('b', { title: 'Second' });
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  peer.onWrite = title => title === 'First' ? held : undefined;
  await ready(2);
  press();
  try {
    await waitFor(() => peer.writes.length === 1, 'first write under way');
    await outcome('Publishing topic 1 of 2');
    assert.equal(publishAll()?.disabled, true);
    edit('b', { title: 'Second, revised' });
  } finally { release(); }
  await outcome('Published: 1. Refused: 0. Need a decision: 0. Not sent: 1.');
  assert.deepEqual(peer.writes, ['PUT First']);
  await ready(1);
  press();
  await waitFor(() => peer.topics.get('b')?.title === 'Second, revised', 'the edit goes with the next press');
  assert.deepEqual(peer.writes, ['PUT First', 'PUT Second, revised']);
});

test('#16003 switching the account stops a running batch and disables the button', async () => {
  const peer = await load();
  edit('a', { title: 'First' });
  edit('b', { title: 'Second' });
  peer.onWrite = () => act(() => saveBcfServerConfig({ ...config, userId: 'other@example.org' }));
  await ready(2);
  press();
  await outcome('Reconnect to the original BIMcollab account');
  await waitFor(() => text().includes('Not sent: 1.'), 'second topic held back');
  assert.deepEqual(peer.writes, ['PUT First']);
  assert.equal(publishAll()?.disabled, true);
});

test('#16003 a new comment marks the topic as not published', async () => {
  await load();
  act(() => state().addComment('a', { guid: 'comment', author: config.userId, date: new Date().toISOString(), comment: 'Checked on site' }));
  await ready(1);
  assert.equal(marks()['Topic a'], 'unpublished');
});

/** A new topic with two comments, on a server that numbers it as soon as it is created. */
async function newNumberedTopic(): Promise<{ peer: Peer; numbered: Promise<void> }> {
  const peer = await load();
  peer.numbering = { index: 43 };
  add('new');
  for (const guid of ['first', 'second']) {
    act(() => state().addComment('new', { guid, author: config.userId, date: new Date().toISOString(), comment: `Checked ${guid}` }));
  }
  const numbered = new Promise<void>(resolve => {
    const stop = useViewerStore.subscribe(next => {
      if (next.bcfProject?.topics.get('new')?.index !== 43) return;
      stop();
      resolve();
    });
  });
  await ready(1);
  return { peer, numbered };
}

test('#15994 a number the server assigns during the run is no edit: the comments follow their new topic', async () => {
  const { peer, numbered } = await newNumberedTopic();
  // The panel takes the number while the first comment is under way, so the second is checked against the numbered topic.
  peer.onWrite = name => name === 'comment' ? numbered : undefined;
  press();
  await outcome('Published: 1. Refused: 0. Need a decision: 0. Not sent: 0.');
  await ready(0);
  assert.deepEqual(peer.writes, ['POST Topic new', 'POST comment on server-3', 'POST comment on server-3']);
  assert.equal(state().bcfProject?.topics.get('new')?.index, 43);
  assert.equal(marks()['Topic new'], 'published');
});

test('#15994 a real edit during the run still holds the comments back when the number arrives with it', async () => {
  const { peer, numbered } = await newNumberedTopic();
  peer.onWrite = () => edit('new', { title: 'Renamed' });
  press();
  await outcome('Published: 0. Refused: 0. Need a decision: 0. Not sent: 1.');
  await numbered;
  assert.deepEqual(peer.writes, ['POST Topic new']);
  await ready(1);
  assert.equal(marks().Renamed, 'unpublished');
});

test('#16003 a project without a live server source has neither marks nor the button', async () => {
  await load();
  await ready(0);
  act(() => state().setBcfProject(state().bcfProject));
  assert.deepEqual(marks(), { 'Topic a': undefined, 'Topic b': undefined, 'Topic c': undefined });
  assert.equal(publishAll(), undefined);
});
