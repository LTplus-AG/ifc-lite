/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Large-model selection & visibility store performance & parity regressions (#13918):
 * verifies zero-allocation last-entry bookkeeping in SelectionSlice and
 * identity-preserving no-op / lazy-clone fast paths in VisibilitySlice.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createStore } from 'zustand/vanilla';
import { createSelectionSlice, type SelectionSlice } from './selectionSlice.js';
import { createVisibilitySlice, type VisibilitySlice } from './visibilitySlice.js';
import { useViewerStore, type ViewerState } from '../index.js';

function createTestSelectionStore() {
  return createStore<SelectionSlice>()((set, get, api) => createSelectionSlice(set, get, api));
}

function createTestVisibilityStore() {
  return createStore<ViewerState>()((set, get, api) => ({
    ...useViewerStore.getState(),
    models: new Map(),
    selectedStoreys: new Set(),
    levelDisplayMode: 'stacked',
    activeLensId: null,
    lensHiddenIds: new Set(),
    lensAppliedHiddenIds: [],
    ...createVisibilitySlice(set, get, api),
  }));
}

describe('selection & visibility store large-model performance (#13918)', () => {
  it('SelectionSlice updates primary selection without copying large Sets via Array.from', () => {
    const store = createTestSelectionStore();
    const ids = Array.from({ length: 1000 }, (_, i) => i + 1);
    store.getState().setSelectedEntityIds(ids);
    store.getState().addEntitiesToSelection(ids.map((expressId) => ({ modelId: 'm1', expressId })));

    const counter = { arrayFromCalls: 0 };
    const own = Object.getOwnPropertyDescriptor(Array, 'from')!;
    Object.defineProperty(Array, 'from', {
      configurable: true,
      get() {
        counter.arrayFromCalls += 1;
        return own.value;
      },
    });

    try {
      store.getState().toggleSelection(2000);
      assert.strictEqual(store.getState().selectedEntityId, 2000);

      store.getState().toggleSelection(2000);
      assert.strictEqual(store.getState().selectedEntityId, 1000);

      store.getState().removeFromSelection(1000);
      assert.strictEqual(store.getState().selectedEntityId, 999);

      store.getState().removeEntityFromSelection({ modelId: 'm1', expressId: 1000 });
      assert.deepEqual(store.getState().selectedEntity, { modelId: 'm1', expressId: 999 });

      store.getState().toggleEntitySelection({ modelId: 'm1', expressId: 999 });
      assert.deepEqual(store.getState().selectedEntity, { modelId: 'm1', expressId: 998 });

      assert.strictEqual(counter.arrayFromCalls, 0, 'no Array.from Set copies during selection mutations');
    } finally {
      Object.defineProperty(Array, 'from', own);
    }
  });

  it('SelectionSlice.getSelectedEntitiesForModel filters accurately by model prefix', () => {
    const store = createTestSelectionStore();
    store.getState().addEntitiesToSelection([
      { modelId: 'arch', expressId: 10 },
      { modelId: 'arch-2', expressId: 20 },
      { modelId: 'arch', expressId: 30 },
      { modelId: '', expressId: 40 },
    ]);

    assert.deepEqual(store.getState().getSelectedEntitiesForModel('arch'), [10, 30]);
    assert.deepEqual(store.getState().getSelectedEntitiesForModel('arch-2'), [20]);
    assert.deepEqual(store.getState().getSelectedEntitiesForModel('arch:bad'), []);
    assert.deepEqual(store.getState().getSelectedEntitiesForModel(''), [40]);
  });

  it('VisibilitySlice skips Set/Map clones and subscriber notifications on no-op writes', () => {
    const store = createTestVisibilityStore();
    const notifications = { count: 0 };
    const holder: { latest: VisibilitySlice } = { latest: store.getState() };
    store.subscribe((next) => {
      notifications.count += 1;
      holder.latest = next;
    });

    store.getState().hideEntities([1, 2, 3]);
    const hiddenRef = holder.latest.hiddenEntities;
    const afterInitial = notifications.count;
    assert.strictEqual(afterInitial, 1);

    // Repeating hide/show/opacity with no state change must neither clone nor notify.
    store.getState().hideEntity(2);
    store.getState().hideEntities([1, 3]);
    store.getState().hideEntities([]);
    store.getState().showEntity(999);
    store.getState().showEntities([888, 999]);
    store.getState().showEntities([]);
    store.getState().setElementOpacity([], 0.5);
    store.getState().setElementOpacity([1, 2], null);

    assert.strictEqual(holder.latest.hiddenEntities, hiddenRef);
    assert.strictEqual(notifications.count, afterInitial, 'zero subscriber notifications on no-op writes');

    // Setting opacity once notifies; repeating identical opacity is a no-op.
    store.getState().setElementOpacity([1, 2], 0.5);
    const opacityRef = holder.latest.elementOpacity;
    const afterOpacity = notifications.count;
    assert.strictEqual(afterOpacity, afterInitial + 1);
    store.getState().setElementOpacity([1, 2], 0.5);
    assert.strictEqual(holder.latest.elementOpacity, opacityRef);
    assert.strictEqual(notifications.count, afterOpacity);
  });

  it('VisibilitySlice isolate operations reuse hiddenEntities when no isolated ID is hidden', () => {
    const store = createTestVisibilityStore();
    store.getState().hideEntities([10, 20, 30]);
    const hiddenBefore = store.getState().hiddenEntities;

    store.getState().isolateEntity(99);
    assert.strictEqual(store.getState().hiddenEntities, hiddenBefore, 'isolateEntity reuses hiddenEntities on no overlap');

    store.getState().isolateEntities([100, 101, 100]);
    assert.strictEqual(store.getState().hiddenEntities, hiddenBefore, 'isolateEntities reuses hiddenEntities on no overlap');

    // Re-isolating the exact same set (with duplicates in input) toggles off.
    store.getState().isolateEntities([101, 100]);
    assert.strictEqual(store.getState().isolatedEntities, null);

    // Isolating an already-hidden entity must still unhide it.
    store.getState().isolateEntities([20, 100]);
    assert.notStrictEqual(store.getState().hiddenEntities, hiddenBefore);
    assert.strictEqual(store.getState().hiddenEntities.has(20), false);
    assert.strictEqual(store.getState().hiddenEntities.has(10), true);

    // setClassFilter toggles cleanly on equivalent sets with duplicate inputs.
    store.getState().setClassFilter([1, 2, 2], 'IfcWall');
    assert.strictEqual(store.getState().classFilter?.label, 'IfcWall');
    store.getState().setClassFilter([2, 1], 'IfcWall');
    assert.strictEqual(store.getState().classFilter, null);
  });
});
