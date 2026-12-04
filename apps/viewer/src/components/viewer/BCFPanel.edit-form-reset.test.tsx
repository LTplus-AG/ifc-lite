/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { createBCFProject, createBCFTopic } from '@ifc-lite/bcf';
import { useViewerStore } from '@/store/index.js';
import { renderCommits, click, cleanup } from '@/test/render.js';
import { BCFPanel } from './BCFPanel.js';

afterEach(cleanup);

// #1461 closes the edit form when the active topic changes; #12305 makes that
// close land in the same commit, so the other topic's edit form never shows.
it('#12305 switching topics closes the edit form on the first commit', () => {
  const project = createBCFProject({ name: 'Test' });
  const first = createBCFTopic({ title: 'First topic', author: 'a@b.com' });
  const second = createBCFTopic({ title: 'Second topic', author: 'a@b.com' });
  project.topics.set(first.guid, first);
  project.topics.set(second.guid, second);
  useViewerStore.setState({ models: new Map(), bcfProject: project, activeTopicId: first.guid, bcfError: null, bcfLoading: false });

  const editing = (container: HTMLElement) => container.textContent?.includes('Edit Topic') ?? false;
  const ui = renderCommits(<BCFPanel onClose={() => {}} />, editing);
  const edit = ui.container.querySelector('button[aria-label="Edit topic"]');
  assert.ok(edit, 'the topic detail offers Edit');
  click(edit);
  assert.equal(editing(ui.container), true);

  const commits = ui.during(() => useViewerStore.setState({ activeTopicId: second.guid }));
  assert.ok(commits.length > 0);
  assert.deepEqual(commits.filter(Boolean), [], 'no commit shows the second topic in the edit form');
});
