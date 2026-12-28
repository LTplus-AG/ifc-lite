/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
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
