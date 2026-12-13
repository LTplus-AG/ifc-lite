/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import '@/test/content-backup-fixture.js';
import { clearContentDatabase } from '@/test/content-fixture';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createContentBackup, importContentBackup, parseContentBackup } from '../storage/content-backup';
import {
  DEFAULT_REVIEW_WORKSPACE, REVIEW_LIMITS, currentReviewWorkspace, decisionFor, decodeReviewWorkspace, reviewWorkspaceLibrary,
  saveCardDecision, useReviewWorkspaces, type ReviewWorkspace,
} from './workspace';

const base: ReviewWorkspace = { version: 1, id: DEFAULT_REVIEW_WORKSPACE, name: 'Coordination review', decisions: [
  { cardKey: 'arch.ifc\u001fW1', status: 'in-progress', comment: 'Waiting for MEP', updatedAt: '2026-01-01T00:00:00.000Z' }] };

test('decoding accepts a valid workspace and refuses every malformed or duplicated decision as a whole', () => {
  assert.deepEqual(decodeReviewWorkspace(base), base);
  const decision = base.decisions[0];
  for (const bad of [
    { ...base, version: 2 }, { ...base, decisions: [{ ...decision, status: 'fixed' }] }, { ...base, decisions: [{ ...decision, updatedAt: 'yesterday' }] },
    { ...base, decisions: [decision, decision] }, { ...base, decisions: [{ ...decision, comment: 'x'.repeat(REVIEW_LIMITS.comment + 1) }] },
    { ...base, decisions: [decision, null] }, null, [], { ...base, name: '' },
  ]) assert.equal(decodeReviewWorkspace(bad), null);
});

test('a decision is stored per card key; changing and clearing it never touches other cards', async () => {
  const when = new Date('2026-02-03T04:05:06.000Z');
  assert.equal(await saveCardDecision('k1', { status: 'accepted', comment: 'ok' }, when), true);
  assert.equal(await saveCardDecision('k2', { status: 'dismissed', comment: '' }, when), true);
  assert.equal(await saveCardDecision('k1', { status: 'resolved', comment: 'fixed in rev C' }, when), true);
  const workspace = currentReviewWorkspace(useReviewWorkspaces.getState().entries);
  assert.deepEqual(workspace.decisions.map(d => [d.cardKey, d.status]).sort(), [['k1', 'resolved'], ['k2', 'dismissed']]);
  assert.equal(decisionFor(workspace, 'k1')?.updatedAt, '2026-02-03T04:05:06.000Z');
  assert.equal(await saveCardDecision('k1', null), true);
  assert.equal(decisionFor(currentReviewWorkspace(useReviewWorkspaces.getState().entries), 'k1'), null);
  assert.equal(decisionFor(currentReviewWorkspace(useReviewWorkspaces.getState().entries), 'k2')?.status, 'dismissed');
});

test('an oversized comment is refused by the codec instead of silently stored; a reload restores decisions', async () => {
  assert.equal(await saveCardDecision('k1', { status: 'open', comment: 'y'.repeat(REVIEW_LIMITS.comment + 50) }), true, 'saved truncated to the limit');
  assert.equal(decisionFor(currentReviewWorkspace(useReviewWorkspaces.getState().entries), 'k1')?.comment.length, REVIEW_LIMITS.comment);
  assert.equal(await reviewWorkspaceLibrary.restore(), true);
  assert.equal(await reviewWorkspaceLibrary.initialize(), true);
  assert.equal(decisionFor(currentReviewWorkspace(useReviewWorkspaces.getState().entries), 'k1')?.status, 'open');
});

test('review decisions travel through the library backup and import like every other content kind', async () => {
  assert.equal(await saveCardDecision('k1', { status: 'accepted', comment: 'ok' }), true);
  const entries = useReviewWorkspaces.getState().entries;
  const backup = parseContentBackup(JSON.stringify(createContentBackup({ validation: [], comparison: [], document: [], reviewWorkspaces: entries })));
  assert.equal(backup.libraries.reviewWorkspaces?.[0].decisions[0].cardKey, 'k1');
  await clearContentDatabase();
  assert.equal(await reviewWorkspaceLibrary.restore(), true);
  assert.equal(useReviewWorkspaces.getState().entries.length, 0);
  let receipts: Parameters<typeof reviewWorkspaceLibrary.refresh>[0];
  assert.equal(await importContentBackup(backup, undefined, true, rows => { receipts = rows; }), 1);
  assert.equal(await reviewWorkspaceLibrary.refresh(receipts), true);
  assert.equal(decisionFor(currentReviewWorkspace(useReviewWorkspaces.getState().entries), 'k1')?.status, 'accepted');
});

test('an imported review that differs from the local one is folded in, never orphaned, and retired on the next save', async () => {
  await clearContentDatabase();
  assert.equal(await reviewWorkspaceLibrary.restore(), true);
  assert.equal(await saveCardDecision('local', { status: 'open', comment: '' }, new Date('2026-03-01T00:00:00.000Z')), true);
  assert.equal(await saveCardDecision('shared', { status: 'open', comment: 'local' }, new Date('2026-03-01T00:00:00.000Z')), true);
  const theirs: ReviewWorkspace = { ...base, decisions: [
    { cardKey: 'shared', status: 'resolved', comment: 'theirs', updatedAt: '2026-04-01T00:00:00.000Z' },
    { cardKey: 'stale', status: 'dismissed', comment: '', updatedAt: '2026-01-01T00:00:00.000Z' }] };
  const backup = parseContentBackup(JSON.stringify(createContentBackup({ validation: [], comparison: [], document: [], reviewWorkspaces: [theirs] })));
  let receipts: Parameters<typeof reviewWorkspaceLibrary.refresh>[0];
  assert.equal(await importContentBackup(backup, undefined, true, rows => { receipts = rows; }), 1);
  assert.equal(await reviewWorkspaceLibrary.refresh(receipts), true);
  assert.equal(useReviewWorkspaces.getState().entries.length, 2, 'the import kept the local review and stored a copy');
  const folded = currentReviewWorkspace(useReviewWorkspaces.getState().entries);
  assert.equal(folded.id, DEFAULT_REVIEW_WORKSPACE);
  assert.equal(decisionFor(folded, 'shared')?.comment, 'theirs', 'the newer imported decision wins');
  assert.equal(decisionFor(folded, 'local')?.status, 'open');
  assert.equal(decisionFor(folded, 'stale')?.status, 'dismissed');
  assert.equal(await saveCardDecision('stale', null), true);
  assert.deepEqual(useReviewWorkspaces.getState().entries.map(entry => entry.id), [DEFAULT_REVIEW_WORKSPACE]);
  const after = currentReviewWorkspace(useReviewWorkspaces.getState().entries);
  assert.equal(decisionFor(after, 'stale'), null, 'a cleared card does not reappear from the absorbed copy');
  assert.equal(decisionFor(after, 'shared')?.comment, 'theirs');
});

test('a fold over the decision limit still saves: the local review takes the edit and the card leaves the imported copy', async () => {
  await clearContentDatabase();
  assert.equal(await reviewWorkspaceLibrary.restore(), true);
  const many = (prefix: string) => Array.from({ length: 2_600 }, (_, i) =>
    ({ cardKey: `${prefix}${i}`, status: 'open' as const, comment: '', updatedAt: '2026-01-01T00:00:00.000Z' }));
  const shared = { cardKey: 'shared', status: 'resolved' as const, comment: 'theirs', updatedAt: '2026-01-02T00:00:00.000Z' };
  assert.equal(await reviewWorkspaceLibrary.put(DEFAULT_REVIEW_WORKSPACE, { ...base, decisions: many('l') }), true);
  assert.equal(await reviewWorkspaceLibrary.put('imported', { ...base, id: 'imported', decisions: [...many('i'), shared] }), true);
  assert.equal(currentReviewWorkspace(useReviewWorkspaces.getState().entries).decisions.length, 5_201);
  assert.equal(await saveCardDecision('shared', null), true, 'clearing is never blocked by the combined size');
  assert.equal(decisionFor(currentReviewWorkspace(useReviewWorkspaces.getState().entries), 'shared'), null);
  assert.equal(await saveCardDecision('i7', { status: 'accepted', comment: 'mine' }), true);
  const view = currentReviewWorkspace(useReviewWorkspaces.getState().entries);
  assert.equal(decisionFor(view, 'i7')?.status, 'accepted');
  assert.equal(view.decisions.length, 5_200, 'both reviews remain visible');
});

// #7015: a pin stays attached to the current human decision after its panel closes.
test('a native decision change and clear replace pinned evidence and invalidate the old identity', async () => {
  const { pinReviewCard } = await import('./assistant');
  const { useReviewAssistantCard } = await import('./assistant-state');
  const { buildCards } = await import('./cards');
  const { finding } = await import('./test-support');
  const { reviewAdapter } = await import('../assistant/adapters/review');
  const { useViewerStore } = await import('@/store');
  const card = buildCards([finding('decision-card', 'validation', [])], []).cards[0];
  await saveCardDecision(card.key, { status: 'accepted', comment: 'old decision' });
  pinReviewCard(card, decisionFor(currentReviewWorkspace(useReviewWorkspaces.getState().entries), card.key));
  const identity = reviewAdapter.identity(useViewerStore.getState());
  const summary = () => reviewAdapter.capture(useViewerStore.getState(), 10).summary as { humanDecision: { status: string } | null };
  assert.equal(summary().humanDecision?.status, 'accepted');
  await saveCardDecision(card.key, { status: 'in-progress', comment: 'changed' });
  assert.equal(summary().humanDecision?.status, 'in-progress');
  assert.notEqual(reviewAdapter.identity(useViewerStore.getState()), identity);
  await saveCardDecision(card.key, null);
  assert.equal(summary().humanDecision, null);
  useReviewAssistantCard.setState({ card: null, project: null });
});

test('#12980 a Review card stays pinned when the cache write completes', async t => {
  const { pinReviewCard } = await import('./assistant');
  const { useReviewAssistantCard } = await import('./assistant-state');
  const { buildCards } = await import('./cards');
  const { finding } = await import('./test-support');
  const { useViewerStore } = await import('@/store');
  const { fixtureModel, fixtureModels } = await import('@/test/store-fixture');
  const initial = useViewerStore.getState();
  t.after(() => {
    useReviewAssistantCard.setState({ card: null, project: null });
    useViewerStore.setState(initial, true);
  });
  useViewerStore.setState(fixtureModels(fixtureModel('arch')));
  useViewerStore.getState().updateModel('arch', { cacheState: 'writing' });
  const card = buildCards([finding('cached-card', 'validation', [])], []).cards[0];
  pinReviewCard(card, null);
  const { updateModel } = useViewerStore.getState();

  updateModel('arch', { cacheState: 'none' });
  assert.equal(useReviewAssistantCard.getState().card, card);

  updateModel('arch', { name: 'Renamed' });
  assert.equal(useReviewAssistantCard.getState().card, null);
});
