/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Undoing an unrecorded delete of an added entity brings back the entity and
 * its history, or refuses (#14532). */
import { describe, expect, it } from 'vitest';
import { recordCompoundMutation, undoRecordedMutationOperations } from './compound-recording.js';
import { MutablePropertyView } from './mutable-property-view.js';
import { restoreOverlay, snapshotOverlay } from './overlay-snapshot.js';
import type { Mutation, NewEntity } from './types.js';

const journal = (view: MutablePropertyView) => view.getMutations().map(row => row.id);
const types = (view: MutablePropertyView) => view.getNewEntities().map(row => row.type);

/** The inverse a host passes when it kept a copy of each added entity. */
const reviving = (...kept: NewEntity[]) => (draft: MutablePropertyView, row: Mutation) => {
  const entity = kept.find(candidate => candidate.expressId === row.entityId);
  if (row.type === 'DELETE_ENTITY' && entity) draft.restoreNewEntity(entity);
  else if (row.type === 'DELETE_ENTITY') draft.restoreFromTombstone(row.entityId);
  else if (row.type === 'CREATE_ENTITY') draft.deleteEntity(row.entityId);
  else if (row.type === 'UPDATE_ATTRIBUTE') draft.removeAttributeMutation(row.entityId, row.attributeName!);
  else throw new Error('Unexpected raw undo of ' + row.type);
};

describe('undo of an unrecorded delete (#14532)', () => {
  it.each([1, 2])('restores the entity with its rows, then reverts its last edit (undo in calls of %i)', step => {
    const view = new MutablePropertyView(null, 'test');
    view.createEntity('IfcSlab', ['slab']);
    const wall = view.createEntity('IfcWall', ['wall']);
    const created = journal(view);
    view.setAttribute(wall.expressId, 'Name', 'renamed');
    const before = journal(view);
    view.deleteEntity(wall.expressId);
    const undo = () => undoRecordedMutationOperations(view, step, reviving(wall));
    if (step === 1) {
      expect(undo()).toBe(1);
      expect(journal(view)).toEqual(before);
      expect(view.getAttributeMutationsForEntity(wall.expressId)).toEqual([{ name: 'Name', value: 'renamed' }]);
    }
    expect(undo()).toBe(step);
    expect(journal(view)).toEqual(created);
    expect(view.getAttributeMutationsForEntity(wall.expressId)).toEqual([]);
    expect(types(view)).toEqual(['IfcSlab', 'IfcWall']);
  });

  it('puts the rows back between later work, so earlier steps still undo in order', () => {
    const view = new MutablePropertyView(null, 'test');
    const wall = view.createEntity('IfcWall', ['wall']);
    const beforeCompound = journal(view);
    recordCompoundMutation(view, draft => {
      draft.createEntity('IfcSlab', ['slab']);
      draft.setAttribute(wall.expressId, 'Name', 'renamed');
      draft.createEntity('IfcDoor', ['door']);
    });
    view.createEntity('IfcBeam', ['beam']);
    const before = journal(view);
    view.deleteEntity(wall.expressId);
    const undo = () => undoRecordedMutationOperations(view, 1, reviving(wall));
    undo();
    expect(journal(view)).toEqual(before);
    undo();
    expect(types(view)).toEqual(['IfcWall', 'IfcSlab', 'IfcDoor']);
    undo();
    expect(types(view)).toEqual(['IfcWall']);
    expect(journal(view)).toEqual(beforeCompound);
  });

  it('undoes twice across a recorded step that deletes and restores a record', () => {
    const view = new MutablePropertyView(null, 'test');
    const five = [1, 2, 3, 4, 5].map(i => view.createEntity('IfcCartesianPoint', [[i, 0, 0]]));
    const ids = () => view.getNewEntities().map(row => row.expressId);
    const before = journal(view);
    recordCompoundMutation(view, draft => {
      draft.createEntity('IfcCartesianPoint', [[6, 0, 0]]);
      draft.deleteEntity(2);
      draft.restoreNewEntity(five[1]);
    });
    expect(view.getMutations().map(row => row.entityId)).toEqual([1, 2, 3, 4, 5, 6]);
    undoRecordedMutationOperations(view, 1, reviving());
    expect(ids()).toEqual([1, 2, 3, 4, 5]);
    expect(journal(view)).toEqual(before);
    undoRecordedMutationOperations(view, 1, reviving());
    expect(ids()).toEqual([1, 2, 3, 4]);
    expect(journal(view)).toEqual(before.slice(0, -1));
  });

  it('keeps the journal order when a recorded step restores only some of the records it deleted', () => {
    // Every pair of delete order and restored records, against the plain journal.
    for (const order of [[1, 2, 3], [1, 3, 2], [2, 1, 3], [2, 3, 1], [3, 1, 2], [3, 2, 1]]) {
      for (const back of [[1], [2], [3], [1, 2], [2, 1], [1, 3], [3, 1], [2, 3], [3, 2], [1, 2, 3], [3, 1, 2]]) {
        const view = new MutablePropertyView(null, 'test');
        const all = [1, 2, 3, 4].map(i => view.createEntity('IfcCartesianPoint', [[i, 0, 0]]));
        const before = journal(view);
        recordCompoundMutation(view, draft => {
          for (const id of order) draft.deleteEntity(id);
          for (const id of back) draft.restoreNewEntity(all[id - 1]);
          draft.createEntity('IfcCartesianPoint', [[5, 0, 0]]);
        });
        const kept = view.getMutations().filter(row => row.type === 'CREATE_ENTITY').map(row => row.entityId);
        expect(kept, `${order} / ${back}`).toEqual([1, 2, 3, 4, 5].filter(id => id > 3 || back.includes(id)));
        undoRecordedMutationOperations(view, 1, reviving());
        expect(journal(view), `${order} / ${back}`).toEqual(before);
      }
    }
  });

  it('puts the rows of several deleted entities back in place, each after its neighbours', () => {
    const view = new MutablePropertyView(null, 'test');
    const all = ['A', 'B', 'C', 'D'].map(name => view.createEntity('IfcWall', [name]));
    for (const { expressId } of all) view.setAttribute(expressId, 'Name', 'renamed');
    const before = journal(view);
    for (const { expressId } of all.slice(0, 3)) view.deleteEntity(expressId);
    expect(undoRecordedMutationOperations(view, 3, reviving(...all))).toBe(3);
    expect(journal(view)).toEqual(before);
    expect(view.getMutationsForEntity(2).map(row => row.type)).toEqual(['CREATE_ENTITY', 'UPDATE_ATTRIBUTE']);
  });

  it('refuses an inverse that leaves the added entity missing, and changes nothing', () => {
    const view = new MutablePropertyView(null, 'test');
    view.createEntity('IfcSlab', ['slab']);
    const wall = view.createEntity('IfcWall', ['wall']);
    view.deleteEntity(wall.expressId);
    const before = journal(view);
    expect(() => undoRecordedMutationOperations(view, 1, reviving())).toThrow(/added entity #2: its record was not restored/);
    expect(journal(view)).toEqual(before);
    expect(view.isDeleted(wall.expressId)).toBe(true);
    expect(types(view)).toEqual(['IfcSlab']);
  });

  it('still undoes the delete of a source entity by removing its tombstone', () => {
    const view = new MutablePropertyView(null, 'test');
    view.deleteEntity(500);
    expect(undoRecordedMutationOperations(view, 1, reviving())).toBe(1);
    expect(view.isDeleted(500)).toBe(false);
    expect(journal(view)).toEqual([]);
  });

  it('keeps the rows after the overlay was saved and opened again', () => {
    const options = { sourceContentHash: 'sha256:' + 'a'.repeat(64) };
    const saved = new MutablePropertyView(null, 'test');
    const wall = saved.createEntity('IfcWall', ['wall']);
    saved.setAttribute(wall.expressId, 'Name', 'renamed');
    const before = journal(saved);
    saved.deleteEntity(wall.expressId);
    const view = new MutablePropertyView(null, 'test');
    restoreOverlay(view, snapshotOverlay(saved, options), options);
    undoRecordedMutationOperations(view, 1, reviving(wall));
    expect(journal(view)).toEqual(before);
    expect(types(view)).toEqual(['IfcWall']);
  });
});
