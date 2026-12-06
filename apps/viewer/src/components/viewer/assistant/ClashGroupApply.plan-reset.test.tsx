/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12305: the confirmation to move findings out of existing groups belongs to
 * one plan. It was cleared in an effect, so the first commit of a new plan
 * still showed the previous plan's ticked box.
 */

import '@/test/setup-dom.js';
import '@/test/content-fixture';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, click, renderCommits, waitFor } from '@/test/render';
import { clashFindings } from '@/test/clash-classifier-stub';
import { clashGroupLibrary, DEFAULT_GROUP_WORKSPACE, type ClashGroupWorkspace } from '@/lib/clash/group-workspace';
import { manualClashMember } from '@/lib/clash/manual-groups';
import type { ClashGroupDraft } from '@/lib/assistant/clash-group-draft';
import { ClashGroupApply } from './ClashGroupApply';

afterEach(cleanup);

test('#12305 ClashGroupApply never shows a new move plan with the old confirmation ticked', async () => {
  const clashes = clashFindings(3);
  const human: ClashGroupWorkspace = { version: 1, id: DEFAULT_GROUP_WORKSPACE, name: 'Coordination',
    groups: [{ id: 'human', name: 'Level 1', members: [manualClashMember(clashes[0]), manualClashMember(clashes[2])] }] };
  assert.equal(await clashGroupLibrary.put(DEFAULT_GROUP_WORKSPACE, human), true);
  // The draft claims the given findings; every one claimed from "Level 1" is a move.
  const draft = (...claimed: number[]): ClashGroupDraft => ({
    groups: [{ key: 'g1', name: 'Routing', explanation: '', members: claimed.map(index => manualClashMember(clashes[index]).occurrenceKey) }],
    findings: new Map(), totalFindings: 3, origin: { kind: 'sample', evidenceId: 'E', omittedFromEvidence: 0 }, nextKey: 2,
  });
  const node = (next: ClashGroupDraft) => <ClashGroupApply draft={next} clashes={clashes} enabled origin="test" onApplied={() => {}} />;
  const seen: Array<{ moves: string; ticked: boolean }> = [];
  const ui = renderCommits(node(draft(0, 2)), root => {
    const label = [...root.querySelectorAll('label')].find(item => /^Move \d+ finding/.test(item.textContent ?? ''));
    const state = { moves: label?.textContent ?? '', ticked: label?.querySelector('input')?.checked ?? false };
    seen.push(state);
    return state;
  });
  click([...ui.container.querySelectorAll<HTMLInputElement>('input[type="radio"]')][1]);
  await waitFor(() => /Move 2 findings/.test(ui.container.textContent ?? ''), 'the two-move plan shows');
  click([...ui.container.querySelectorAll('label')].find(item => /^Move 2 findings/.test(item.textContent ?? ''))!.querySelector('input')!);
  assert.equal(seen.at(-1)?.ticked, true);

  seen.length = 0;
  ui.rerender(node(draft(0, 1)));
  await waitFor(() => /Move 1 finding/.test(ui.container.textContent ?? ''), 'the one-move plan shows');
  const newPlan = seen.filter(state => /Move 1 finding/.test(state.moves));
  assert.ok(newPlan.length > 0);
  assert.deepEqual(newPlan.map(state => state.ticked), newPlan.map(() => false), 'every commit of the new plan starts unticked');
});
