/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Raw undo must leave exactly the earlier journal behind, whatever rows the
 * caller's inverse writes or purges itself (#13829). */
import { describe, expect, it } from 'vitest';
import { recordCompoundMutation, undoRecordedMutationOperations } from './compound-recording.js';
import { cooperativeOverlay } from './cooperative-overlay-access.js';
import { MutablePropertyView } from './mutable-property-view.js';
import type { Mutation } from './types.js';

const name = 'Custom:Common';
// Source entities, clear of the ids the overlay allocates from 1.
const [A, B, C] = [101, 102, 103];
const base = ['bad', 'good'].map(globalId => ({
  name, globalId, properties: [{ name: 'Rating', type: 0, value: globalId }],
}));
function fixture() {
  const view = new MutablePropertyView(null, 'test');
  view.setOnDemandExtractor(() => base);
  return view;
}
/** Every journal row, including detach rows whose selector has been undone. */
const journal = (view: MutablePropertyView) => [...cooperativeOverlay(view).capture().mutationHistory].map(row => row.id);
const live = (view: MutablePropertyView) => view.getMutations().map(row => row.id);
function hiddenDetach(view: MutablePropertyView, entityId: number): Mutation {
  const row = view.deletePropertySet(entityId, name, { globalId: 'bad' });
  view.restoreSetOverlay(row.setOverlay!.before);
  return row;
}
function revert(draft: MutablePropertyView, row: Mutation): void {
  if (row.type === 'CREATE_ENTITY') draft.deleteEntity(row.entityId);
  else if (row.type === 'DETACH_PROPERTY_SET') draft.restoreSetOverlay(row.setOverlay!.before);
  else throw new Error('Unexpected raw undo of ' + row.type);
}

describe('raw undo keeps the earlier journal (#13829)', () => {
  it.each([1, 2])('reaches the compound before a created entity (undo in calls of %i)', step => {
    const view = fixture();
    view.setProperty(C, name, 'Width', 1);
    const before = journal(view);
    recordCompoundMutation(view, draft => {
      draft.setProperty(B, name, 'Width', 10);
      draft.setProperty(B, name, 'Height', 20);
    });
    const created = view.createEntity('IfcCartesianPoint', [[0, 0, 0]]).expressId;
    let reverted = 0;
    for (let done = 0; done < 2; done += step) reverted += undoRecordedMutationOperations(view, step, revert);
    expect(reverted).toBe(3);
    expect(view.getNewEntity(created)).toBeNull();
    expect(view.getForEntity(B)).toEqual(fixture().getForEntity(B));
    expect(journal(view)).toEqual(before);
  });

  it('keeps hidden detach rows in place across two undos, on both sides of a compound', () => {
    const view = fixture();
    const first = hiddenDetach(view, A);
    recordCompoundMutation(view, draft => draft.setProperty(B, name, 'Width', 10));
    const second = hiddenDetach(view, A);
    view.createEntity('IfcCartesianPoint', [[0, 0, 0]]);
    const third = hiddenDetach(view, A);
    expect(undoRecordedMutationOperations(view, 1, revert)).toBe(1);
    expect(view.getMutations()).toHaveLength(1);
    expect(undoRecordedMutationOperations(view, 1, revert)).toBe(1);
    expect(live(view)).toEqual([]);
    expect(journal(view)).toEqual([first.id, second.id, third.id]);
    view.restoreSetOverlay(second.setOverlay!.after);
    expect(view.getForEntity(A).map(set => set.globalId)).toEqual(['good']);
    expect(live(view)).toEqual([third.id]);
  });

  it('undoes a live raw detach without dropping hidden rows around it', () => {
    const view = fixture();
    const first = hiddenDetach(view, A);
    view.deletePropertySet(B, name, { globalId: 'good' });
    const last = hiddenDetach(view, C);
    expect(undoRecordedMutationOperations(view, 1, revert)).toBe(1);
    expect(view.getForEntity(B)).toHaveLength(2);
    expect(journal(view)).toEqual([first.id, last.id]);
  });

  it('leaves the hidden detach of an undone entity with its stash, so the entity can be restored', () => {
    const view = fixture();
    const other = hiddenDetach(view, A);
    const entity = view.createEntity('IfcWall', ['copy']);
    view.setEntityAlias(entity.expressId, A);
    const own = hiddenDetach(view, entity.expressId);
    const before = journal(view);
    expect(undoRecordedMutationOperations(view, 1, revert)).toBe(1);
    expect(journal(view)).toEqual([other.id]);
    view.restoreNewEntity(entity);
    expect(journal(view)).toEqual(before);
    view.restoreSetOverlay(own.setOverlay!.after);
    expect(view.getForEntity(entity.expressId).map(set => set.globalId)).toEqual(['good']);
  });
});
