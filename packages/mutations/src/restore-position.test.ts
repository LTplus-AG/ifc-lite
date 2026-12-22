/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14449: undoing the delete of an added record puts it back at its old position. */
import { describe, expect, it, vi } from 'vitest';
import { MutablePropertyView } from './mutable-property-view.js';
import { recordCompoundMutation, undoRecordedMutationOperations } from './compound-recording.js';
import { cooperativeOverlay } from './cooperative-overlay-access.js';
import { EntityOrder } from './entity-order.js';
import { restoreOverlay, snapshotOverlay } from './overlay-snapshot.js';
import { sparseOverlay } from './sparse-overlay.js';

const WALL = 'IfcWall', STOREY = 900;
const never = () => { throw new Error('Expected compound inverse'); };

function session(count: number): MutablePropertyView {
  const view = new MutablePropertyView(null, 'm');
  // Two classes and one shared reference, so class and reference lists are checked too.
  for (let i = 1; i <= count; i++) view.createEntity(i % 3 === 0 ? 'IfcSlab' : WALL, [`guid${i}`, `#${STOREY}`]);
  return view;
}

const range = (count: number) => Array.from({ length: count }, (_, i) => i + 1);

/** Every ordered reader must report `ids`, and the creation order must agree with it. */
function expectOrder(view: MutablePropertyView, ids: number[]): void {
  const read = (rows: Iterable<{ expressId: number }>) => Array.from(rows, row => row.expressId);
  expect(read(view.getNewEntities())).toEqual(ids);
  expect(read(view.readNewEntities())).toEqual(ids);
  expect(read(view.readNewEntityKinds())).toEqual(ids);
  expect(read(view.getNewEntitiesReferencing(STOREY))).toEqual(ids);
  for (const type of [WALL, 'IfcSlab']) {
    expect(read(view.getNewEntitiesOfType(type))).toEqual(ids.filter(id => view.getNewEntityType(id) === type));
  }
  const positions = ids.map(id => view.getNewEntityCreationOrder(id)!);
  expect(positions).toEqual([...positions].sort((a, b) => a - b));
  expect(new Set(positions).size).toBe(ids.length);
}

/** Delete `order` in turn; the returned undo restores in the given order. */
function forget(view: MutablePropertyView, order: number[]) {
  const records = new Map(order.map(id => [id, view.getNewEntity(id)!]));
  for (const id of order) view.deleteEntity(id);
  return (ids: number[]) => { for (const id of ids) view.restoreNewEntity(records.get(id)!); };
}

function permutations(ids: number[]): number[][] {
  return ids.length < 2 ? [ids] : ids.flatMap(id => permutations(ids.filter(other => other !== id)).map(rest => [id, ...rest]));
}

describe('restoreNewEntity after a delete (#14449)', () => {
  it.each([1, 2, 3, 4])('returns one deleted record to its position (#%i of 4)', id => {
    const view = session(4);
    forget(view, [id])([id]);
    expectOrder(view, range(4));
  });

  it('returns several records in every order of deletion and restore, also across a state copy', () => {
    for (const deleted of permutations([1, 2, 3])) for (const restored of permutations([1, 2, 3])) {
      for (const copy of [false, true]) {
        const view = session(5);
        const restore = forget(view, deleted);
        if (copy) view.prepareAtomic(() => {}).commit();
        restore(restored);
        expect(view.getNewEntities().map(row => row.expressId), `deleted ${deleted}, restored ${restored}, copy ${copy}`).toEqual(range(5));
      }
    }
  });

  it('survives undo, redo and undo again', () => {
    const view = session(5);
    for (let round = 0; round < 3; round++) {
      const undo = forget(view, [2, 3, 5]);
      expectOrder(view, [1, 4]);
      undo([5, 3, 2]);
      expectOrder(view, range(5));
    }
  });

  it('keeps the position when former neighbours stay deleted', () => {
    for (const gone of [[2], [4], [2, 4], [1, 2, 4], [2, 4, 5], [1, 2, 4, 5]]) {
      for (const order of [[...gone, 3], [3, ...gone]]) {
        const view = session(5);
        forget(view, order)([3]);
        expectOrder(view, range(5).filter(id => !gone.includes(id)));
      }
    }
  });

  it('stays before records that were added after the delete', () => {
    const view = session(3);
    const undo = forget(view, [2, 3]);
    const added = view.createEntity(WALL, ['later', `#${STOREY}`]).expressId;
    undo([3, 2]);
    expectOrder(view, [1, 2, 3, added]);
  });

  it('uses the recorded neighbours, not the ids, when a session is not in id order', () => {
    const order = [5, 3, 9, 1, 7];
    for (const deleted of permutations(order).filter((_, i) => i % 7 === 0)) {
      const view = new MutablePropertyView(null, 'm');
      for (const id of order) view.restoreNewEntity({ expressId: id, type: WALL, attributes: [`guid${id}`, `#${STOREY}`] });
      expectOrder(view, order); // Records new to the view are still appended.
      const part = deleted.slice(0, 3);
      forget(view, part)([...part].reverse());
      expectOrder(view, order);
    }
  });

  it('redo of a creation returns the record to where the creation put it', () => {
    const view = session(2);
    const added = [view.createEntity(WALL, ['a', `#${STOREY}`]), view.createEntity(WALL, ['b', `#${STOREY}`])];
    for (const row of [...added].reverse()) view.deleteEntity(row.expressId);
    for (const row of added) view.restoreNewEntity(row);
    expectOrder(view, range(4));
  });

  it('leaves a record that is still present where it is', () => {
    const view = session(3);
    view.restoreNewEntity({ ...view.getNewEntity(1)!, attributes: ['changed', `#${STOREY}`] });
    expect(view.getNewEntities().map(row => row.expressId)).toEqual(range(3));
    expect(view.getNewEntity(1)!.attributes[0]).toBe('changed');
  });
});

it('leaves no delete record behind for a restored record without edits of its own (#14449)', () => {
  const view = new MutablePropertyView(null, 'm');
  view.restoreNewEntity({ expressId: 1, type: WALL, attributes: [] });
  forget(view, [1])([1]);
  // Replaying a leftover DELETE_ENTITY elsewhere would delete the live record.
  expect(view.getMutations()).toEqual([]);
});

describe('restoring inside a transaction (#14449)', () => {
  it('orders the draft and the published view for every mix of draft and live edits', () => {
    for (const deleted of permutations([1, 2, 4])) for (const restored of permutations([1, 2, 4])) {
      const inDraft = session(5);
      inDraft.runAtomic(draft => {
        forget(draft, deleted)(restored);
        expectOrder(draft, range(5));
      });
      expectOrder(inDraft, range(5));

      const undoInDraft = session(5);
      const records = new Map(deleted.map(id => [id, undoInDraft.getNewEntity(id)!]));
      undoInDraft.runAtomic(outer => outer.runAtomic(draft => { for (const id of deleted) draft.deleteEntity(id); }));
      expectOrder(undoInDraft, [3, 5]);
      undoInDraft.runAtomic(draft => {
        const added = draft.createEntity(WALL, ['draft', `#${STOREY}`]).expressId;
        for (const id of restored) draft.restoreNewEntity(records.get(id)!);
        expectOrder(draft, [...range(5), added]);
        draft.deleteEntity(added);
        expectOrder(draft, range(5));
      });
      expectOrder(undoInDraft, range(5));
    }
  });

  it('restores records the same draft created', () => {
    const view = session(2);
    view.runAtomic(draft => {
      for (let i = 3; i <= 6; i++) draft.createEntity(WALL, [`guid${i}`, `#${STOREY}`]);
      forget(draft, [4, 5, 2])([2, 5, 4]);
      draft.createEntity(WALL, ['last', `#${STOREY}`]);
      expectOrder(draft, range(7));
    });
    expectOrder(view, range(7));
  });

  it('returns a record the draft created and deleted before its own later records', () => {
    // The record before it is the last one the base still has, also in a draft of a draft.
    for (const nested of [false, true]) for (const gone of [[], [4], [4, 3], [3, 4], [1, 2, 3, 4]]) {
      const view = session(4);
      const edit = (draft: MutablePropertyView) => {
        for (const id of gone) draft.deleteEntity(id);
        const first = draft.createEntity(WALL, ['first', `#${STOREY}`]);
        const second = draft.createEntity(WALL, ['second', `#${STOREY}`]);
        const row = structuredClone(first);
        draft.deleteEntity(first.expressId);
        draft.restoreNewEntity(row);
        expectOrder(draft, [...range(4).filter(id => !gone.includes(id)), first.expressId, second.expressId]);
      };
      view.runAtomic(draft => { if (nested) draft.runAtomic(edit); else edit(draft); });
      expectOrder(view, [...range(4).filter(id => !gone.includes(id)), 5, 6]);
    }
  });

  it('a draft in a draft finds the records the outer draft added and deleted', () => {
    const view = session(3);
    view.runAtomic(outer => {
      const kept = outer.createEntity(WALL, ['kept', `#${STOREY}`]).expressId;
      const dropped = outer.createEntity(WALL, ['dropped', `#${STOREY}`]).expressId;
      outer.deleteEntity(dropped);
      outer.runAtomic(draft => {
        const rows = [draft.createEntity(WALL, ['a', `#${STOREY}`]), draft.createEntity(WALL, ['b', `#${STOREY}`])];
        const [a, b] = rows.map(row => structuredClone(row));
        draft.deleteEntity(a.expressId);
        draft.deleteEntity(kept);
        draft.restoreNewEntity(a);
        expectOrder(draft, [1, 2, 3, a.expressId, b.expressId]);
      });
    });
    expectOrder(view, [1, 2, 3, 6, 7]);
  });

  it('publishes the draft order when a record is deleted and restored next to one restored earlier', () => {
    const view = session(2);
    const [first, second] = view.getNewEntities().map(row => structuredClone(row));
    view.deleteEntity(1);
    view.runAtomic(draft => {
      draft.deleteEntity(2);
      draft.restoreNewEntity(first);
      draft.restoreNewEntity(second);
      expectOrder(draft, [1, 2]);
    });
    expectOrder(view, [1, 2]);
  });

  it('compound undo restores records and journal after a delete, restore and delete in one step', () => {
    const view = session(3);
    const journal = view.getMutations();
    const first = structuredClone(view.getNewEntity(1)!);
    recordCompoundMutation(view, draft => {
      draft.deleteEntity(1);
      draft.restoreNewEntity(first);
      draft.deleteEntity(2);
      draft.deleteEntity(1);
    });
    expectOrder(view, [3]);
    undoRecordedMutationOperations(view, 1, never);
    expectOrder(view, range(3));
    expect(view.getMutations()).toEqual(journal);
  });

  it('compound undo returns to the order before a recorded restore', () => {
    const view = session(5);
    const records = [view.getNewEntity(2)!, view.getNewEntity(4)!];
    recordCompoundMutation(view, draft => { draft.deleteEntity(2); draft.deleteEntity(4); });
    recordCompoundMutation(view, draft => {
      for (const row of records) draft.restoreNewEntity(row);
      draft.deleteEntity(1);
    });
    expectOrder(view, [2, 3, 4, 5]);
    undoRecordedMutationOperations(view, 1, never);
    expectOrder(view, [1, 3, 5]);
    undoRecordedMutationOperations(view, 1, never);
    expectOrder(view, range(5));
  });
});

it('restores the position in a view reopened from a saved snapshot (#14449)', () => {
  const view = session(4);
  const record = structuredClone(view.getNewEntity(2)!);
  view.deleteEntity(2);
  const sourceContentHash = 'a'.repeat(64);
  const reopened = new MutablePropertyView(null, 'm');
  restoreOverlay(reopened, snapshotOverlay(view, { sourceContentHash }), { sourceContentHash });
  reopened.restoreNewEntity(record);
  expectOrder(reopened, range(4));
});

it('undoing many deletes does not visit all added records per restored record (#14449)', () => {
  const total = 4000, count = 400, view = session(total);
  const ids = Array.from({ length: count }, (_, i) => 100 + i * 3);
  const undo = forget(view, ids);
  const writes = vi.spyOn(Map.prototype, 'set'), reads = vi.spyOn(Map.prototype, 'get');
  let calls: number;
  try {
    undo([...ids].reverse());
    view.getNewEntities();
    calls = writes.mock.calls.length + reads.mock.calls.length;
  } finally { writes.mockRestore(); reads.mockRestore(); }
  // One pass over the session, plus bounded work per restored record. A pass
  // per record would be at least total * count = 1,600,000 calls.
  expect(calls).toBeLessThan(total * 40);
  expectOrder(view, range(total));
});

it('deleting a record that the same transaction created does not visit the other added records (#14449)', () => {
  const view = session(4000), transactions = 50, links = vi.spyOn(EntityOrder.prototype, 'append');
  let calls: number;
  try {
    for (let i = 0; i < transactions; i++) view.runAtomic(draft => {
      const { expressId } = draft.createEntity(WALL, ['temporary', `#${STOREY}`]);
      draft.createEntity(WALL, ['kept', `#${STOREY}`]);
      draft.deleteEntity(expressId);
    });
    calls = links.mock.calls.length;
  } finally { links.mockRestore(); }
  // Building the full order in each transaction links at least 200,000 records.
  expect(calls).toBeLessThan(transactions * 20);
  expect(view.getNewEntities()).toHaveLength(4000 + transactions);
});

it('restores a detached set and the position of a record together (#14449, #13829)', () => {
  const view = session(3), globalId = 'imported-set-guid';
  view.setOnDemandExtractor(id => id === 2
    ? [{ name: 'Pset_Test', globalId, properties: [{ name: 'A', type: 0, value: 'x' }] }] : []);
  view.deletePropertySet(2, 'Pset_Test', { globalId });
  expect(view.getForEntity(2)).toEqual([]);
  const restore = forget(view, [2]);
  restore([2]);
  expect(view.getForEntity(2)).toEqual([]);
  expectOrder(view, range(3));
});

it('finds the neighbours of a record after a deleted one was added again at the end (#14449)', () => {
  const view = session(5), again = structuredClone(view.getNewEntity(2)!);
  const { newEntities: draft } = sparseOverlay(cooperativeOverlay(view).capture()).state;
  for (const id of [2, 4, 5]) draft.delete(id);
  draft.set(2, again);
  draft.delete(3);
  expect([...draft.keys()]).toEqual([1, 2]);
  expect(draft.neighboursOf(1)).toEqual({ previous: null, next: 2 });
  expect(draft.neighboursOf(2)).toEqual({ previous: 1, next: null });
});
