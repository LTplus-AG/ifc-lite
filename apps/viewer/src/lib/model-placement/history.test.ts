/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { PropertyValueType } from '@ifc-lite/data';
import { MutablePropertyView, type Mutation } from '@ifc-lite/mutations';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { resolve as t } from '@/i18n/registry';
import { useViewerStore } from '@/store';
import { fixtureModel } from '@/test/store-fixture';
import { replayWorkspaceHistory } from './history';
import { emptyPlacementState, placementFor } from './state';

const initial = useViewerStore.getState();

function clearToasts(): void {
  for (const item of getToasts()) dismiss(item.id);
}

afterEach(() => {
  clearToasts();
  useViewerStore.setState(initial);
});

describe('#15335 replayWorkspaceHistory memory refusal handling', () => {
  it('shows modelLoad.storedTooLarge toast and preserves placement on OOM during undo and redo', () => {
    const model = { ...fixtureModel('A'), name: 'tower.ifc' };
    useViewerStore.setState({
      models: new Map([['A', model]]),
      activeModelId: 'A',
      modelPlacement: emptyPlacementState(),
    });
    const state = useViewerStore.getState;
    state().openReposition(['A']);
    state().previewModelTranslation([2, 0, 0]);
    state().applyModelTranslation();

    const beforeUndo = state().modelPlacement;
    assert.deepEqual(placementFor(beforeUndo, 'A').translation, [2, 0, 0]);
    replayWorkspaceHistory({
      ...state(),
      undoModelTranslation: () => { throw new RangeError('Array buffer allocation failed'); },
    }, 'undo');
    assert.equal(state().modelPlacement, beforeUndo);
    assert.deepEqual(placementFor(state().modelPlacement, 'A').translation, [2, 0, 0]);
    assert.deepEqual(
      getToasts().map(item => ({ type: item.type, message: item.message })),
      [{ type: 'error', message: t('modelLoad.storedTooLarge', { model: 'tower.ifc' }) }],
    );

    clearToasts();
    replayWorkspaceHistory(state(), 'undo');
    const beforeRedo = state().modelPlacement;
    assert.deepEqual(placementFor(beforeRedo, 'A').translation, [0, 0, 0]);
    assert.equal(beforeRedo.redo.length, 1);

    replayWorkspaceHistory({
      ...state(),
      redoModelTranslation: () => {
        throw new Error('Bake failed', { cause: new RangeError('Array buffer allocation failed') });
      },
    }, 'redo');
    assert.equal(state().modelPlacement, beforeRedo);
    assert.deepEqual(placementFor(state().modelPlacement, 'A').translation, [0, 0, 0]);
    assert.deepEqual(
      getToasts().map(item => ({ type: item.type, message: item.message })),
      [{ type: 'error', message: t('modelLoad.storedTooLarge', { model: 'tower.ifc' }) }],
    );
  });

  it('rethrows non-OOM errors without showing a toast on undo and redo', () => {
    const model = { ...fixtureModel('A'), name: 'tower.ifc' };
    useViewerStore.setState({
      models: new Map([['A', model]]),
      activeModelId: 'A',
      modelPlacement: emptyPlacementState(),
    });
    const state = useViewerStore.getState;
    state().openReposition(['A']);
    state().previewModelTranslation([2, 0, 0]);
    state().applyModelTranslation();

    const beforeUndo = state().modelPlacement;
    const undoFailure = new Error('unexpected undo failure');
    assert.throws(
      () => replayWorkspaceHistory({
        ...state(),
        undoModelTranslation: () => { throw undoFailure; },
      }, 'undo'),
      error => error === undoFailure,
    );
    assert.equal(state().modelPlacement, beforeUndo);
    assert.deepEqual(getToasts(), []);

    replayWorkspaceHistory(state(), 'undo');
    const beforeRedo = state().modelPlacement;
    const redoFailure = new Error('unexpected redo failure');
    assert.throws(
      () => replayWorkspaceHistory({
        ...state(),
        redoModelTranslation: () => { throw redoFailure; },
      }, 'redo'),
      error => error === redoFailure,
    );
    assert.equal(state().modelPlacement, beforeRedo);
    assert.deepEqual(getToasts(), []);
  });
});

describe('#14874 federated bulk replay preflights gaps on all matching models', () => {
  const PLACE = { group: 'property', set: 'Pset_Bulk', name: 'Code' } as const;
  const setCode = (view: MutablePropertyView, entityId: number, code: string): Mutation =>
    view.setProperty(entityId, 'Pset_Bulk', 'Code', code, PropertyValueType.Label);

  function setupFederated(): { viewA: MutablePropertyView; viewB: MutablePropertyView } {
    const viewA = new MutablePropertyView(null, 'A');
    const viewB = new MutablePropertyView(null, 'B');
    useViewerStore.setState({
      models: new Map([['A', fixtureModel('A')], ['B', fixtureModel('B')]]),
      activeModelId: 'A',
      modelPlacement: emptyPlacementState(),
      mutationViews: new Map([['A', viewA], ['B', viewB]]),
      undoStacks: new Map(),
      redoStacks: new Map(),
      mutationBatchTags: new Map(),
      dirtyModels: new Set(),
      collabGeometryNotice: null,
      editEnabled: true,
      collabRoomId: null,
    });
    return { viewA, viewB };
  }

  it('consumes a blocking undo gap on a non-active matching model before undoing the bulk run', () => {
    const { viewA, viewB } = setupFederated();
    const state = useViewerStore.getState;
    const bulkId = state().recordMutationBatch('A', [setCode(viewA, 101, 'A-bulk')])!;
    state().recordMutationBatch('B', [setCode(viewB, 201, 'B-bulk')], bulkId);
    state().recordMutationBatch('B', [setCode(viewB, 202, 'B-lost')]);
    state().invalidateHistoryForEntity('B', 202, PLACE);

    replayWorkspaceHistory(state(), 'undo');
    assert.match(String(state().collabGeometryNotice), /can no longer be undone/);
    assert.equal(viewA.getPropertyValue(101, 'Pset_Bulk', 'Code'), 'A-bulk', 'active model stays applied until blocking notice is consumed');
    assert.equal(viewB.getPropertyValue(201, 'Pset_Bulk', 'Code'), 'B-bulk', 'blocked model stays applied until blocking notice is consumed');
    assert.equal(state().undoStacks.get('A')?.length, 1);
    assert.equal(state().undoStacks.get('B')?.length, 1);
    assert.equal(state().redoStacks.get('A')?.length ?? 0, 0);
    assert.equal(state().redoStacks.get('B')?.length ?? 0, 0);

    useViewerStore.setState({ collabGeometryNotice: null });
    replayWorkspaceHistory(state(), 'undo');
    assert.equal(state().collabGeometryNotice, null);
    assert.equal(viewA.getPropertyValue(101, 'Pset_Bulk', 'Code'), null, 'active model bulk edit undone');
    assert.equal(viewB.getPropertyValue(201, 'Pset_Bulk', 'Code'), null, 'second model bulk edit undone together');
    assert.equal(state().undoStacks.get('A')?.length, 0);
    assert.equal(state().undoStacks.get('B')?.length, 0);
    assert.equal(state().redoStacks.get('A')?.length, 1);
    assert.equal(state().redoStacks.get('B')?.length, 1);
  });

  it('consumes a blocking redo gap on a non-active matching model before redoing the bulk run', () => {
    const { viewA, viewB } = setupFederated();
    const state = useViewerStore.getState;
    state().recordMutationBatch('B', [setCode(viewB, 202, 'B-lost')]);
    const bulkId = state().recordMutationBatch('A', [setCode(viewA, 101, 'A-bulk')])!;
    state().recordMutationBatch('B', [setCode(viewB, 201, 'B-bulk')], bulkId);

    replayWorkspaceHistory(state(), 'undo');
    state().undo('B');
    state().invalidateHistoryForEntity('B', 202, PLACE);

    useViewerStore.setState({ collabGeometryNotice: null });
    replayWorkspaceHistory(state(), 'redo');
    assert.match(String(state().collabGeometryNotice), /can no longer be redone/);
    assert.equal(viewA.getPropertyValue(101, 'Pset_Bulk', 'Code'), null, 'active model stays undone until blocking notice is consumed');
    assert.equal(viewB.getPropertyValue(201, 'Pset_Bulk', 'Code'), null, 'blocked model stays undone until blocking notice is consumed');
    assert.equal(state().redoStacks.get('A')?.length, 1);
    assert.equal(state().redoStacks.get('B')?.length, 1);
    assert.equal(state().undoStacks.get('A')?.length ?? 0, 0);
    assert.equal(state().undoStacks.get('B')?.length ?? 0, 0);

    useViewerStore.setState({ collabGeometryNotice: null });
    replayWorkspaceHistory(state(), 'redo');
    assert.equal(state().collabGeometryNotice, null);
    assert.equal(viewA.getPropertyValue(101, 'Pset_Bulk', 'Code'), 'A-bulk', 'active model bulk edit redone');
    assert.equal(viewB.getPropertyValue(201, 'Pset_Bulk', 'Code'), 'B-bulk', 'second model bulk edit redone together');
    assert.equal(state().redoStacks.get('A')?.length, 0);
    assert.equal(state().redoStacks.get('B')?.length, 0);
    assert.equal(state().undoStacks.get('A')?.length, 1);
    assert.equal(state().undoStacks.get('B')?.length, 1);
  });
});
