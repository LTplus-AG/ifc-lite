/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { renderCommits, cleanup } from '@/test/render.js';
import { fixtureModel } from '@/test/store-fixture.js';
import { AppearancePanel } from './AppearancePanel.js';
import { useViewerStore } from '@/store';

const initialState = useViewerStore.getState();

afterEach(() => {
  cleanup();
  useViewerStore.setState(initialState, true);
});

it('#12305 selecting a model without an appearance source never commits preparing state', () => {
  const model = {
    ...fixtureModel('m1'),
    ifcDataStore: { sourceKind: 'step' } as never,
    schemaVersion: 'IFC4' as const,
    loadState: 'complete' as const,
  };
  useViewerStore.setState({
    models: new Map(),
    activeModelId: null,
    appearanceSources: [],
    appearanceDraft: null,
    collabRoomId: null,
    selectedEntityId: null,
    selectedEntityIds: new Set(),
  });
  const read = (container: HTMLElement) => ({
    ariaBusy: container.querySelector('[aria-busy]')?.getAttribute('aria-busy') ?? null,
    statusText: container.querySelector('[role="status"]')?.textContent ?? '',
    discardDisabled: [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Discard')?.disabled ?? null,
  });
  const ui = renderCommits(<AppearancePanel />, read);
  const commits = ui.during(() => {
    useViewerStore.setState({ models: new Map([['m1', model]]), activeModelId: 'm1' });
  });
  assert.ok(commits.length > 0, 'selecting a model must commit');
  for (const commit of commits) {
    assert.equal(commit.ariaBusy, 'false', 'a model without sourceId must not commit preparing/busy state');
    assert.equal(commit.discardDisabled, true, 'Discard must remain disabled when no source preview can run');
    assert.doesNotMatch(commit.statusText, /Preparing/i, 'status must not report Preparing without a source');
  }
});
