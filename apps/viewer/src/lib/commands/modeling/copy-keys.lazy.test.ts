/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { useViewerStore } from '@/store';
import { MODEL_ID, STOREY, seedModelingSession } from '@/test/modeling-session-fixture';
import { clearCopyClipboard, copySelectionToClipboard } from './copy-clipboard.js';
import { pasteShortcut } from './copy-keys.js';
import { launchModelCommand } from './keys-workspace.js';
import { loadEditCommand } from './lazy-edit-commands.js';
import { getModelingCommand } from './registry.js';

const initialState = useViewerStore.getState();
afterEach(() => {
  clearCopyClipboard();
  useViewerStore.getState().exitModelWorkspace();
  useViewerStore.setState(initialState, true);
});

it('#13037 commits both paste-in-place presses queued while the command is loading', async () => {
  const view = await seedModelingSession();
  const viewer = useViewerStore.getState();
  assert.ok(viewer.enterModelWorkspace());
  const column = viewer.addColumn(MODEL_ID, STOREY, { Position: [0, 0, 0], Width: 0.3, Depth: 0.3, Height: 3 });
  assert.ok('expressId' in column);
  viewer.setSelectedEntityId(column.expressId);
  assert.equal(copySelectionToClipboard(useViewerStore.getState(), MODEL_ID).ok, true);
  const columns = () => view.getNewEntities().filter((entity) => entity.type === 'IfcColumn').length;
  assert.equal(columns(), 1);
  assert.equal(getModelingCommand('element.paste'), undefined);

  assert.equal(pasteShortcut(launchModelCommand, true), true);
  globalThis.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  assert.equal(pasteShortcut(launchModelCommand, true), true);
  assert.equal(pasteShortcut(launchModelCommand, true), true);
  assert.equal(columns(), 1, 'no paste has committed while the command import is pending');
  await loadEditCommand('element.paste');

  assert.equal(columns(), 3, 'both presses after Escape commit, with the cancelled press discarded');
  viewer.undo(MODEL_ID);
  assert.equal(columns(), 2, 'the latest paste has its own undo step');
  viewer.undo(MODEL_ID);
  assert.equal(columns(), 1, 'the earlier paste has its own undo step');
});
