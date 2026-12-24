// SPDX-License-Identifier: MPL-2.0
/* This Source Code Form is subject to the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { describe, expect, it, vi } from 'vitest';
import { MutablePropertyView } from './mutable-property-view.js';
import { recordCompoundMutation, undoRecordedMutationOperations } from './compound-recording.js';
import { NewEntityMap } from './new-entity-map.js';

for (const snapshotBetween of [false, true]) it(`#9411 compound undo restores creation order (snapshotBetween=${snapshotBetween})`, () => {
  const view = new MutablePropertyView(null, 'ordered');
  const ids = [1, 2, 3, 4].map(i => view.createEntity('IfcCartesianPoint', [[i, 0, 0]]).expressId);
  recordCompoundMutation(view, draft => { draft.deleteEntity(ids[1]); draft.deleteEntity(ids[0]); });
  if (snapshotBetween) view.prepareAtomic(() => {}).commit();
  undoRecordedMutationOperations(view, 1, () => { throw new Error('Expected compound inverse'); });
  expect(view.getNewEntities().map(row => row.expressId)).toEqual(ids);
  expect([...view.getNewEntitiesOfType('IfcCartesianPoint')].map(row => row.expressId)).toEqual(ids);
});

it('#9411 successive compound undos retain stable creation positions inside a sparse draft', () => {
  const view = new MutablePropertyView(null, 'ordered-nested');
  const ids = [1, 2, 3, 4].map(i => view.createEntity('IfcCartesianPoint', [[i, 0, 0]]).expressId);
  view.runAtomic(outer => {
    recordCompoundMutation(outer, draft => draft.deleteEntity(ids[1]));
    recordCompoundMutation(outer, draft => draft.deleteEntity(ids[2]));
    undoRecordedMutationOperations(outer, 2, () => { throw new Error('Expected compound inverse'); });
    expect(outer.getNewEntities().map(row => row.expressId)).toEqual(ids);
    expect([...outer.getNewEntitiesOfType('IfcCartesianPoint')].map(row => row.expressId)).toEqual(ids);
  });
  expect(view.getNewEntities().map(row => row.expressId)).toEqual(ids);
});

it('#9411 restores records first created in the outer draft before their compound deletion', () => {
  const view = new MutablePropertyView(null, 'created-in-draft');
  view.runAtomic(outer => {
    const ids = [1, 2, 3].map(i => outer.createEntity('IfcCartesianPoint', [[i, 0, 0]]).expressId);
    recordCompoundMutation(outer, draft => { draft.deleteEntity(ids[1]); draft.deleteEntity(ids[0]); });
    undoRecordedMutationOperations(outer, 1, () => { throw new Error('Expected compound inverse'); });
    expect(outer.getNewEntities().map(row => row.expressId)).toEqual(ids);
  });
  expect(view.getNewEntities().map(row => row.expressId)).toEqual([1, 2, 3]);
});

it('#9411 captures deletion order without enumerating the authored prefix', () => {
  const view = new MutablePropertyView(null, 'order-complexity');
  for (let i = 0; i < 2000; i++) view.createEntity('IfcCartesianPoint', [[i, 0, 0]]);
  let visits = 0;
  const keys = NewEntityMap.prototype.keys;
  const spy = vi.spyOn(NewEntityMap.prototype, 'keys').mockImplementation(function* (this: NewEntityMap) {
    for (const key of keys.call(this)) { visits++; yield key; }
    return undefined;
  });
  try {
    recordCompoundMutation(view, draft => draft.deleteEntity(1000));
    expect(visits).toBe(0);
  } finally { spy.mockRestore(); }
  undoRecordedMutationOperations(view, 1, () => { throw new Error('Expected compound inverse'); });
  expect(view.getNewEntities().map(row => row.expressId)).toEqual(Array.from({ length: 2000 }, (_, i) => i + 1));
});

it('#9411 reorders undo indices without rereading unrelated geometry payloads', () => {
  const view = new MutablePropertyView(null, 'order-payloads');
  const first = view.createEntity('IfcCartesianPoint', [[1, 0, 0]]).expressId;
  const coordinates = [2, 0, 0], second = view.createEntity('IfcCartesianPoint', [coordinates]).expressId;
  recordCompoundMutation(view, draft => draft.deleteEntity(first));
  let visits = 0;
  Object.defineProperty(coordinates, 0, { enumerable: true, get() { visits++; return 2; } });
  undoRecordedMutationOperations(view, 1, () => { throw new Error('Expected compound inverse'); });
  expect(visits).toBe(0);
  expect(view.getNewEntities().map(row => row.expressId)).toEqual([first, second]);
});

// Edited ids that do not ascend. The undone record returns to its own place, also when the view was copied in between.
for (const copy of ['none', 'copy', 'copy twice', 'copy inside a transaction'] as const) it(`#14449 compound undo restores the order of edited records (state copy: ${copy})`, () => {
  const view = new MutablePropertyView(null, 'overrides');
  for (const id of [500, 600, 3]) view.setAttribute(id, 'Name', '#900');
  recordCompoundMutation(view, draft => { draft.removeAttributeMutation(600, 'Name'); draft.setAttribute(700, 'Name', '#900'); });
  if (copy === 'copy inside a transaction') view.runAtomic(draft => draft.prepareAtomic(() => {}).commit());
  else for (let i = 0; i < ['none', 'copy', 'copy twice'].indexOf(copy); i++) view.prepareAtomic(() => {}).commit();
  expect(view.getAttributeOverrideReferenceCandidates(900)).toEqual([500, 3, 700]);
  undoRecordedMutationOperations(view, 1, () => { throw new Error('Expected compound inverse'); });
  expect(view.getAttributeOverrideReferenceCandidates(900)).toEqual([500, 600, 3]);
});

it('#14449 a rolled back transaction leaves the places of edited records alone', () => {
  const view = new MutablePropertyView(null, 'overrides');
  for (const id of [500, 600, 3]) view.setAttribute(id, 'Name', '#900');
  recordCompoundMutation(view, draft => { draft.removeAttributeMutation(600, 'Name'); draft.setAttribute(700, 'Name', '#900'); });
  const prepared = view.prepareAtomic(draft => { draft.setAttribute(2, 'Name', '#900'); });
  prepared.commit();
  prepared.rollback();
  undoRecordedMutationOperations(view, 1, () => { throw new Error('Expected compound inverse'); });
  expect(view.getAttributeOverrideReferenceCandidates(900)).toEqual([500, 600, 3]);
});

describe('#14741 undoing an edit that changed the class of an added record', () => {
  const noCompound = () => { throw new Error('Expected compound inverse'); };
  const row = (expressId: number, type: string, host = 900) => ({ expressId, type, attributes: ['g' + expressId, `#${host}`] });
  const session = (...ids: number[]) => {
    const view = new MutablePropertyView(null, 'classes');
    for (const id of ids) view.restoreNewEntity(row(id, 'IfcWall'));
    return view;
  };
  const orders = (view: MutablePropertyView) => ({
    all: view.getNewEntities().map(entity => entity.expressId),
    walls: [...view.getNewEntitiesOfType('IfcWall')].map(entity => entity.expressId),
    slabs: [...view.getNewEntitiesOfType('IfcSlab')].map(entity => entity.expressId),
    hosted: view.getNewEntityReferenceSlotIds('IfcWall', 1, 900),
  });
  const edits: Record<string, (draft: MutablePropertyView) => void> = {
    'delete and add again': draft => { draft.deleteEntity(1); draft.restoreNewEntity(row(1, 'IfcSlab')); },
    'replace in place': draft => { draft.restoreNewEntity(row(1, 'IfcSlab')); },
    'replace with other attributes': draft => { draft.deleteEntity(1); draft.restoreNewEntity(row(1, 'IfcSlab', 901)); },
  };
  // More than 32 records of a class are read through an index of their references.
  for (const [name, edit] of Object.entries(edits)) for (const count of [4, 40]) for (const read of [false, true]) {
    it(`${name}, ${count} records, ${read ? 'read' : 'not read'} before the undo`, () => {
      const view = session(...Array.from({ length: count }, (_, i) => i + 1)), before = orders(view);
      recordCompoundMutation(view, draft => { edit(draft); draft.setAttribute(900, 'Name', 'x'); });
      if (read) expect(orders(view)).toEqual({ all: before.all, walls: before.walls.slice(1), slabs: [1], hosted: before.hosted.slice(1) });
      undoRecordedMutationOperations(view, 1, noCompound);
      expect(orders(view)).toEqual(before);
    });
  }

  it('inside an open transaction', () => {
    const view = session(1, 2, 3, 4), before = orders(view);
    view.runAtomic(outer => {
      recordCompoundMutation(outer, draft => { edits['replace in place'](draft); draft.setAttribute(900, 'Name', 'x'); });
      expect(orders(outer).slabs).toEqual([1]);
      undoRecordedMutationOperations(outer, 1, noCompound);
      const { hosted: _slots, ...lists } = before;
      expect(orders(outer)).toMatchObject(lists);
    });
    expect(orders(view)).toEqual(before);
  });

  it('lists a record between those of its new class', () => {
    const view = session(1, 2, 3);
    for (const id of [1, 3, 2]) view.restoreNewEntity(row(id, 'IfcSlab'));
    expect(orders(view)).toEqual({ all: [1, 2, 3], walls: [], slabs: [1, 2, 3], hosted: [] });
  });
});
