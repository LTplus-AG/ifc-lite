/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * PR #15323: `editTogether` holds the history of a bulk edit until its end.
 * In a shared room it must not: each edit is sent as it is made, and what
 * sends it may read the history.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { PropertyValueType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { useViewerStore } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';

const MODEL_ID = 'room-model';
const NAMES = ['A', 'B', 'C'];
const initial = useViewerStore.getState();

afterEach(() => useViewerStore.setState(initial, true));

/** Edits three properties together; returns how much history each edit saw when it was sent, and the updates in total. */
function bulkEdit(collabSession: ReturnType<typeof useViewerStore.getState>['collabSession']) {
  const historyWhenSent: number[] = [];
  const undoNames = () => (useViewerStore.getState().undoStacks.get(MODEL_ID) ?? []).map((mutation) => mutation.propName);
  useViewerStore.setState({
    ...fixtureModels(fixtureModel(MODEL_ID)),
    mutationViews: new Map([[MODEL_ID, new MutablePropertyView(null, MODEL_ID)]]),
    undoStacks: new Map(), redoStacks: new Map(), dirtyModels: new Set(),
    editEnabled: true, collabRole: null, collabRoomId: null, collabSession,
    mirrorPropertyEdit: () => { historyWhenSent.push(undoNames().length); return undefined; },
  });
  let updates = 0;
  const off = useViewerStore.subscribe(() => { updates++; });
  try {
    useViewerStore.getState().editTogether(() => {
      NAMES.forEach((name, i) => useViewerStore.getState().setProperty(MODEL_ID, i + 1, 'Pset_Own', name, 'x', PropertyValueType.Label));
    });
  } finally {
    off();
  }
  return { historyWhenSent, updates, undo: undoNames() };
}

describe('editTogether and a shared room (PR #15323)', () => {
  it('enters each edit into history before it is sent to the room', () => {
    // Only its presence is read here; sending is recorded by the stub above.
    const session = {} as NonNullable<ReturnType<typeof useViewerStore.getState>['collabSession']>;
    assert.deepEqual(bulkEdit(session), { historyWhenSent: [1, 2, 3], updates: 3, undo: NAMES });
  });

  it('holds the history until the end without a room', () => {
    assert.deepEqual(bulkEdit(null), { historyWhenSent: [0, 0, 0], updates: 1, undo: NAMES });
  });
});
