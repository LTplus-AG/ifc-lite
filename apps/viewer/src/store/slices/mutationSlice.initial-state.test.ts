/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What a freshly created mutation slice promises before any edit: nothing to
 * save, undo or redo, no active change set, and a `mutationVersion` that
 * counts edits from 0 (the export badge and memoised panels key on it).
 * The initial state moved to `createMutationSliceState()` with #13379.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from 'zustand/vanilla';
import { createMutationSlice } from './mutationSlice.js';
import type { ViewerState } from '../index.js';

function freshStore() {
  return createStore<ViewerState>((...args) => ({ ...createMutationSlice(...args) } as ViewerState));
}

describe('a fresh mutation slice (#13379)', () => {
  it('has nothing to save, undo or redo, and no active change set', () => {
    const state = freshStore().getState();
    assert.equal(state.hasChanges('m1'), false);
    assert.equal(state.canUndo('m1'), false);
    assert.equal(state.canRedo('m1'), false);
    assert.equal(state.getActiveChangeSet(), null);
    assert.equal(state.getModifiedEntityCount(), 0);
  });

  it('counts edits from version 0: the first bulk write is version 1', () => {
    const store = freshStore();
    store.getState().markModelsDirty(['m1']);
    assert.equal(store.getState().hasChanges('m1'), true);
    assert.equal(store.getState().mutationVersion, 1);
  });
});
