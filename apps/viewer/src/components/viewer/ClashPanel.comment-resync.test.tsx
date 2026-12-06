/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12305: the review comment box follows the stored comment when it changes
 * from outside. The draft was re-copied in an effect, so the first commit
 * after the change still showed the typed text.
 */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { clashReviewKey, summarizeClashes, type Clash, type ClashResult } from '@ifc-lite/clash';
import { useViewerStore } from '@/store';
import { cleanup, click, renderCommits, type } from '@/test/render.js';
import { ClashPanel } from './ClashPanel.js';

Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { get: () => 800, configurable: true });
Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { get: () => 600, configurable: true });
Object.defineProperty(HTMLElement.prototype, 'clientWidth', { get: () => 800, configurable: true });
Object.defineProperty(HTMLElement.prototype, 'clientHeight', { get: () => 600, configurable: true });

const original = useViewerStore.getState();
afterEach(() => {
  cleanup();
  useViewerStore.setState({ clashResult: null, clashGroups: null, clashReviews: new Map(), clashStatusFilter: original.clashStatusFilter });
});

const wall: Clash = {
  id: 'c1', a: { key: 'c1-a', ref: 1, model: 'm', tag: 'IfcWall', name: 'Wall 1' }, b: { key: 'c1-b', ref: 2, model: 'm', tag: 'IfcColumn' },
  rule: 'hard-clash', status: 'hard', distance: -0.05, point: [0, 0, 0], bounds: { min: [0, 0, 0], max: [1, 1, 1] }, severity: 'major',
};
const comment = (root: HTMLElement) => root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Clash review comment"]')?.value;

it('#12305 ClashPanel shows a comment changed elsewhere on the first commit', () => {
  const result: ClashResult = {
    clashes: [wall], summary: summarizeClashes([wall]),
    rulesRun: [{ id: 'hard-clash', name: 'Hard clash', a: 'IfcWall', b: 'IfcColumn', mode: 'hard' }],
    settings: { tolerance: 0.002, excludeVoidsAndHosts: true },
  };
  useViewerStore.setState({ clashResult: result, clashGroups: [], clashReviews: new Map() });
  const ui = renderCommits(<ClashPanel />, comment);
  const row = [...ui.container.querySelectorAll('div')].find((d) => d.className.includes('items-stretch') && (d.textContent ?? '').includes('Wall 1'));
  assert.ok(row, 'the clash row renders');
  click([...row.querySelectorAll('button')].find((b) => b.hasAttribute('aria-expanded'))!);
  const box = ui.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Clash review comment"]');
  assert.ok(box, 'the review comment box shows once the row is expanded');
  type(box, 'half typed');
  assert.equal(comment(ui.container), 'half typed');

  const commits = ui.during(() => useViewerStore.setState({
    clashReviews: new Map([[clashReviewKey(wall), { status: 'accepted' as const, comment: 'from elsewhere' }]]),
  }));
  assert.ok(commits.length > 0);
  assert.equal(commits[0], 'from elsewhere');
});
