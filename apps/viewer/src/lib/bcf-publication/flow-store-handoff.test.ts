/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { FolderOpfs } from '@/test/folder-opfs.js';
import { waitFor } from '@/test/render.js';
import { activateContentLibraries, refreshLoadedContentLibraries } from '../storage/content-library.js';
import { createViewerBcfWriteGateway, flowPublicationId } from './flow-gateway.js';
import { inFlightEntries, mutatePublication, readPublication, recoverInterruptedPublications } from './outbox-store.js';

test('#15792 opening Activity in a booted second tab preserves a delayed Flow receipt', async t => {
  const browser = new FolderOpfs();
  const original = Object.getOwnPropertyDescriptor(navigator, 'locks');
  const useLocks = (locks: LockManager | undefined) =>
    Object.defineProperty(navigator, 'locks', { configurable: true, value: locks });
  t.after(() => {
    if (original) Object.defineProperty(navigator, 'locks', original);
    else Reflect.deleteProperty(navigator, 'locks');
  });
  useLocks(browser.env({}).locks);
  await activateContentLibraries();

  const baseUrl = 'https://example.invalid/bcf';
  const projectId = 'activity-handoff';
  const id = flowPublicationId({ serverUrl: baseUrl, projectId });
  let sent!: () => void;
  const started = new Promise<void>(resolve => { sent = resolve; });
  let reply!: () => void;
  const response = new Promise<void>(resolve => { reply = resolve; });
  const writing = createViewerBcfWriteGateway().write({
    nodeType: 'bcf.createTopic', operation: 'createTopic', baseUrl, version: '2.1', projectId,
    payload: { title: 'Delayed response' },
  }, async () => {
    sent();
    await response;
    return { guid: 'remote-topic' };
  });

  await Promise.race([started, writing]);
  const claim = await readPublication(id);
  let tabB: typeof import('./outbox-store.js');
  try {
    assert.ok(claim);
    assert.equal(claim.record.entries[0].state, 'sending');
    // A fresh module has its own in-flight set and Zustand store. Registration
    // after boot triggers the same queued activation as Activity's lazy import.
    useLocks(browser.env({}).locks);
    tabB = await import(new URL('./outbox-store.ts?activity-tab-b', import.meta.url).href);
    assert.notEqual(tabB.inFlightEntries, inFlightEntries);
    await waitFor(() => tabB.useBcfOutbox.getState().status.phase === 'ready', 'Activity must hydrate during the send');
    assert.equal(tabB.useBcfOutbox.getState().entries.find(row => row.id === id)?.entries[0].state, 'sending');
    assert.equal((await readPublication(id))?.revision, claim.revision, 'hydration must not rewrite a live claim');
  } finally {
    reply();
    await writing;
  }

  await refreshLoadedContentLibraries('bcfOutbox');
  const settled = tabB.useBcfOutbox.getState().entries.find(row => row.id === id)?.entries[0];
  assert.equal(settled?.state, 'done');
  assert.equal(settled?.receipt?.remoteGuid, 'remote-topic');
  assert.equal((await readPublication(id))?.record.entries[0].receipt?.evidence, 'response');

  // Replay the pre-response snapshot as if the sender had crashed. Recovery
  // requires positive proof that no tab still owns the journal.
  assert.ok(await mutatePublication(id, () => claim.record));
  useLocks(undefined);
  assert.equal(await recoverInterruptedPublications(), 0);
  assert.equal((await readPublication(id))?.record.entries[0].state, 'sending');
  useLocks(browser.env({}).locks);
  assert.equal(await recoverInterruptedPublications(), 1);
  assert.equal((await readPublication(id))?.record.entries[0].failure?.code, 'interrupted');
});
