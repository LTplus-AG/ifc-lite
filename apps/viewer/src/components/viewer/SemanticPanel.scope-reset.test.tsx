/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12305: changing the model scope starts the record table on its first page.
 * The reset ran in an effect, so the first commit after the change still
 * showed the page the reader had paged to.
 */

import '@/test/setup-dom.js';
import { act } from 'react';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { useViewerStore } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { click, cleanup, renderCommits } from '@/test/render.js';
import { pilotDocument } from '@/lib/semantic/demo.js';
import { useSemanticSession } from '@/lib/semantic/session.js';
import { SemanticPanel } from './SemanticPanel.js';

const originalViewer = useViewerStore.getState();
const originalSession = useSemanticSession.getState();
afterEach(() => {
  cleanup();
  useViewerStore.setState(originalViewer, true);
  useSemanticSession.setState(originalSession, true);
});

it('#12305 SemanticPanel returns to the first record page on the first commit after the scope changes', () => {
  const base = pilotDocument();
  const template = base.resources[0];
  const resources = Array.from({ length: 120 }, (_, index) => ({ ...template, id: `${template.id}-${index}`, label: `Record ${index + 1}` }));
  useViewerStore.setState(fixtureModels(fixtureModel('m0')));
  act(() => useSemanticSession.getState().setDocument({ ...base, resources }));

  const firstRecord = (root: HTMLElement) => root.querySelector('tbody tr button')?.textContent;
  const ui = renderCommits(<SemanticPanel />, firstRecord);
  assert.equal(firstRecord(ui.container), 'Record 1');
  click([...ui.container.querySelectorAll('button')].find(button => button.textContent === 'Next rows')!);
  assert.equal(firstRecord(ui.container), 'Record 51');

  const scope = [...ui.container.querySelectorAll('select')].find(select => [...select.options].some(option => option.value === 'm0'))!;
  const commits = ui.during(() => {
    Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')!.set!.call(scope, 'm0');
    scope.dispatchEvent(new window.Event('change', { bubbles: true }));
  });
  assert.deepEqual(commits, ['Record 1']);
});
