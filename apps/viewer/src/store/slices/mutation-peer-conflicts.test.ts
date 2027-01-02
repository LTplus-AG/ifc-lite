/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Which steps a peer's edit ends, by the class of the records they write (#15350). No room is open when the steps are
 * made, so none of them was published. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { MutablePropertyView, type Mutation } from '@ifc-lite/mutations';
import type { ViewerState } from '../index.js';
import { fixtureModel } from '@/test/store-fixture.js';
import { createMutationSlice, type MutationSlice } from './mutationSlice.js';

const MODEL = 'm1';

function buildSlice(types: Record<number, string>) {
  const view = new MutablePropertyView(null, MODEL), model = fixtureModel(MODEL);
  Object.assign(model.ifcDataStore!, { getEntity: (id: number) => (types[id] ? { expressId: id, type: types[id], attributes: [] } : null) });
  let state: Record<string, unknown> = {
    models: new Map([[MODEL, model]]), editEnabled: true, activeModelId: MODEL, mutationViews: new Map([[MODEL, view]]),
    collabRoomId: null, canCollabEdit: () => true,
  };
  const setState = (partial: unknown) => {
    const patch = typeof partial === 'function'
      ? (partial as (s: Record<string, unknown>) => Record<string, unknown>)(state)
      : (partial as Record<string, unknown>);
    state = { ...state, ...patch };
  };
  const getState = () => state as unknown as ViewerState;
  const api = { getState, setState, subscribe: () => () => {} };
  state = { ...createMutationSlice(setState as never, getState as never, api as never), ...state };
  return () => state as unknown as ViewerState & MutationSlice;
}

const row = (id: string, entityId: number, type: Mutation['type'], attributeName: string): Mutation =>
  ({ id, type, timestamp: 0, modelId: MODEL, entityId, attributeName, newValue: ['#50'] });
const slot = (id: string, entityId: number, attributeName: string) => row(id, entityId, 'UPDATE_POSITIONAL_ATTRIBUTE', attributeName);

/** What is left of one step that writes this slot of #1 and #2 after a peer edits #1. */
function leftOf(type: string, attributeName: string): string[] {
  const state = buildSlice({ 1: type, 2: type });
  const edit = (id: string, entity: number) => attributeName.startsWith('@')
    ? slot(id, entity, attributeName)
    : { ...row(id, entity, 'UPDATE_ATTRIBUTE', attributeName), newValue: '#50' };
  state().recordMutationBatch(MODEL, [edit('a', 1), edit('b', 2)]);
  state().invalidateHistoryForEntity(MODEL, 1);
  return (state().undoStacks.get(MODEL) ?? []).map(({ id }) => id);
}

for (const [type, attributeName] of [
  ['IFCRELCONTAINEDINSPATIALSTRUCTURE', '@4'], ['IFCRELAGGREGATES', '@5'], ['IfcRelNests', '@5'],
  ['IfcRelContainedInSpatialStructure', 'RelatedElements'],
  ['IfcRelAggregates', 'RelatedObjects'], ['IfcRelNests', 'RelatedObjects'],
]) {
  it(`#15350 a peer edit ends a whole step that writes two lists of children (${type} ${attributeName})`, () => {
    assert.deepEqual(leftOf(type, attributeName), []);
  });
}

for (const [type, attributeName] of [
  ['IFCRELDEFINESBYTYPE', '@4'], ['IFCWALL', '@4'], ['IFCWALL', '@5'],
  // The parent of these, not the list.
  ['IFCRELCONTAINEDINSPATIALSTRUCTURE', '@5'], ['IFCRELAGGREGATES', '@4'],
  ['IfcRelContainedInSpatialStructure', 'RelatingStructure'], ['IfcRelAggregates', 'RelatingObject'],
  ['IfcRelContainedInSpatialStructure', 'Name'], ['IfcRelDefinesByType', 'RelatedObjects'],
]) {
  it(`a peer edit leaves the rest of a step that writes no list of children (${type} ${attributeName})`, () => {
    assert.deepEqual(leftOf(type, attributeName), ['b']);
  });
}

it('ending the step that deleted an element leaves the older steps of that element', () => {
  const state = buildSlice({ 1: 'IFCRELCONTAINEDINSPATIALSTRUCTURE', 9: 'IFCWALL' });
  state().recordMutationBatch(MODEL, [slot('older', 9, '@5')]);
  state().recordMutationBatch(MODEL, [row('delete', 9, 'DELETE_ENTITY', 'IFCWALL'), slot('list', 1, '@4')]);
  state().invalidateHistoryForEntity(MODEL, 1);
  assert.deepEqual(state().undoStacks.get(MODEL)?.map(({ id }) => id), ['older']);
});
