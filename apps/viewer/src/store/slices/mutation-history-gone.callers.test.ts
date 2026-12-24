/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14874: an undo can do nothing once and only say that a later edit is gone. Whoever undoes one certain step still
 * gets that step undone, and whoever asks whether something was undone is told the truth.
 */

import { afterEach, beforeEach, describe, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { PropertyValueType } from '@ifc-lite/data';
import { toast } from '@/components/ui/toast';
import { undoCopiedStoreys } from '@/components/viewer/model/storeys/storey-toast-actions.js';
import { changeOperations } from '@/lib/changes/change-operations.js';
import { revertChangeOperation } from '@/lib/changes/revert-change-operation.js';
import { modelStoreys } from '@/lib/commands/modeling/workspace-storeys.js';
import { previewStoreyLevel, revertStoreyPreview } from '@/lib/storeys/storey-preview.js';
import { createMutateAdapter } from '@/sdk/adapters/mutate-adapter.js';
import { useViewerStore } from '@/store';
import { MODEL_ID, STOREY, UPPER_STOREY, seedModelingSession } from '@/test/modeling-session-fixture';
import { inverseMutationTargets } from './mutation-inverse-registry.js';
import { commitStoreyOp } from './mutation-storey.js';

const state = () => useViewerStore.getState();
const elevations = () => modelStoreys(state(), MODEL_ID).map(({ elevation }) => elevation);
const value = (name: string) => state().getMutationView(MODEL_ID)!.getPropertyValue(STOREY, 'Pset_Own', name) ?? null;
const edit = (name: string) => state().setProperty(MODEL_ID, STOREY, 'Pset_Own', name, 'Mine', PropertyValueType.Label);
/** Someone else changes the value the last edit wrote, which takes that step away. */
const theirs = (name: string) => state().invalidateHistoryForEntity(MODEL_ID, STOREY, { kind: 'property', set: 'Pset_Own', name });
const raise = { kind: 'elevation', storeyId: UPPER_STOREY, Elevation: 3.4 } as const;

function listen(t: TestContext): string[] {
  const said: string[] = [];
  t.mock.method(toast, 'info', (message: string) => { said.push(message); });
  return said;
}

beforeEach(async () => {
  await seedModelingSession();
  state().enterModelWorkspace({ modelId: MODEL_ID, storeyId: STOREY });
});
afterEach(() => { revertStoreyPreview(useViewerStore); state().exitModelWorkspace(); });

describe('undoing one certain step below an edit that is gone (#14874)', () => {
  it('cancelling a storey preview takes it back, and the next undo says why before it takes an older edit', (t) => {
    const said = listen(t);
    edit('Older');
    assert.ok(previewStoreyLevel(useViewerStore, MODEL_ID, raise).applied);
    edit('Later');
    theirs('Later');
    assert.equal(revertStoreyPreview(useViewerStore), null);
    assert.deepEqual(elevations(), [0, 3]);
    assert.equal(state().canRedo(MODEL_ID), false);
    assert.deepEqual(said, []);
    state().undo(MODEL_ID);
    assert.equal(value('Older'), 'Mine');
    assert.match(said.join(), /^Your last change cannot be undone: someone else has changed the same value/);
    state().undo(MODEL_ID);
    assert.equal(value('Older'), null);
  });

  it('with no older edit the reason is not lost', () => {
    assert.ok(previewStoreyLevel(useViewerStore, MODEL_ID, raise).applied);
    edit('Later');
    theirs('Later');
    revertStoreyPreview(useViewerStore);
    assert.deepEqual(elevations(), [0, 3]);
    assert.equal(state().canUndo(MODEL_ID), false);
    assert.match(String(state().collabGeometryNotice), /can no longer be undone/);
  });

  it('the Undo on the notice of a storey edit takes that edit back', () => {
    const outcome = commitStoreyOp(useViewerStore, MODEL_ID, { kind: 'level', edit: raise });
    assert.ok(outcome.ok && outcome.batchId);
    edit('Later');
    theirs('Later');
    undoCopiedStoreys(MODEL_ID, outcome.batchId);
    assert.deepEqual(elevations(), [0, 3]);
  });

  it('Revert in the list of changes takes its row back', () => {
    edit('Older');
    edit('Later');
    theirs('Later');
    const [row] = changeOperations(state().undoStacks, state().mutationBatchTags, inverseMutationTargets(useViewerStore));
    assert.deepEqual(revertChangeOperation(useViewerStore, row), { ok: true, mode: 'undo' });
    assert.equal(value('Older'), null);
  });
});

it('bim.mutate.undo and redo return true only when a step was taken (#14874)', () => {
  const mutate = createMutateAdapter(useViewerStore);
  for (const name of ['First', 'Second', 'Third']) edit(name);
  theirs('Third');
  assert.equal(mutate.undo(MODEL_ID), false);
  assert.equal(value('Second'), 'Mine');
  assert.equal(mutate.undo(MODEL_ID), true);
  assert.equal(value('Second'), null);
  assert.equal(mutate.undo(MODEL_ID), true);
  assert.equal(mutate.undo(MODEL_ID), false);
  theirs('First');
  assert.equal(mutate.redo(MODEL_ID), false);
  assert.equal(value('Second'), null);
  assert.equal(mutate.redo(MODEL_ID), true);
  assert.equal(value('Second'), 'Mine');
  assert.equal(mutate.redo(MODEL_ID), false);
});
