/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { create } from 'zustand';
import type { ViewerState } from '../index.js';
import {
  createMutationSlice,
  ensureMutationAuthoringRuntime,
  isMutationAuthoringRuntimeLoaded,
} from './mutationSlice.lazy.js';

function makeMinimalLazyStore() {
  return create<ViewerState>()((set, get, api) => ({
    models: new Map(),
    ifcDataStore: null,
    scheduleSourceModelId: null,
    scheduleIsEdited: false,
    scheduleData: null,
    clearGeneratedSchedule: () => 0,
    ...createMutationSlice(set, get, api),
  }) as ViewerState);
}

describe('mutationSlice.lazy cold-boot shell and hydration', () => {
  it('supports cold reads/resets, refuses writes before load, and hydrates live store in place', async () => {
    const store = makeMinimalLazyStore();
    assert.equal(isMutationAuthoringRuntimeLoaded(), false);
    assert.equal(store.getState().getMutationView('m1'), null);
    assert.equal(store.getState().canUndo('m1'), false);
    assert.equal(store.getState().canRedo('m1'), false);
    assert.equal(store.getState().hasChanges('m1'), false);
    assert.equal(store.getState().getModifiedEntityCount(), 0);
    assert.equal(store.getState().readEntityPosition('m1', 1), null);

    // Mutate lightweight state before hydration and verify hydration preserves it.
    store.getState().markModelsDirty(['m1']);
    assert.equal(store.getState().hasChanges('m1'), true);
    const versionBefore = store.getState().mutationVersion;

    // Authoring write before hydration fails loudly instead of silently corrupting.
    assert.throws(
      () => store.getState().addWall('m1', 1, { Start: [0, 0, 0], End: [1, 0, 0], Height: 3, Thickness: 0.2 }),
      /Mutation authoring runtime is not loaded yet/,
    );

    // Hydrate the full authoring slice onto the live store.
    await ensureMutationAuthoringRuntime();
    assert.equal(isMutationAuthoringRuntimeLoaded(), true);

    // Existing live state is preserved across action swap.
    assert.equal(store.getState().hasChanges('m1'), true);
    assert.equal(store.getState().mutationVersion, versionBefore);

    // Post-hydration authoring action now runs the real implementation (returns typed error for missing model).
    const res = store.getState().addWall('m1', 1, { Start: [0, 0, 0], End: [1, 0, 0], Height: 3, Thickness: 0.2 });
    assert.ok('error' in res, 'real addWall runs after hydration and returns model-missing error');

    // Subsequent store created after hydration gets full authoring slice synchronously.
    const second = makeMinimalLazyStore();
    const res2 = second.getState().addWall('m1', 1, { Start: [0, 0, 0], End: [1, 0, 0], Height: 3, Thickness: 0.2 });
    assert.ok('error' in res2);
  });
});
