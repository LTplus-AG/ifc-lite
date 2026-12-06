/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, click, renderCommits } from '@/test/render.js';
import { draftFromGroups, type DraftFinding } from '@/lib/assistant/clash-group-draft';
import { ClashGroupDraftEditor } from './ClashGroupDraftEditor.js';

afterEach(cleanup);

const finding = (occurrence: string) => ({ citation: occurrence, occurrence, nativeType: 'hard', nativeSeverity: 'major',
  disciplineCandidates: { a: ['ARC'], b: ['MEP'] } }) as DraftFinding;
const proposal = () => draftFromGroups([
  { name: 'Walls vs pipes', explanation: '', findings: [finding('o1')] },
  { name: 'Riser', explanation: '', findings: [finding('o2')] },
], 2, { kind: 'sample', evidenceId: 'e', omittedFromEvidence: 0 });
const editor = (draft: ReturnType<typeof proposal>) =>
  <ClashGroupDraftEditor draft={draft} onChange={() => {}} resolve={() => undefined} focusClash={() => {}} focusClashes={() => {}} />;
/** A pending rename form, and the move row a selection opens. */
const pending = (container: HTMLElement) => ({ renaming: container.querySelector('form') !== null, moving: container.querySelector('.sticky') !== null });

// #12305: a pending rename, merge target, selection and destination belong to
// one draft revision. A new revision now clears them in its first commit.
it('#12305 a new draft revision never commits with the previous revision\'s rename or selection', () => {
  const ui = renderCommits(editor(proposal()), pending);
  click(ui.container.querySelector<HTMLButtonElement>('h4 button')!);
  click(ui.container.querySelector<HTMLInputElement>('li input[type="checkbox"]')!);
  assert.deepEqual(pending(ui.container), { renaming: true, moving: true });
  const commits = ui.rerender(editor(proposal()));
  assert.ok(commits.length > 0);
  assert.deepEqual(commits.filter((shown) => shown.renaming || shown.moving), []);
});
