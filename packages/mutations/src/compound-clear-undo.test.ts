/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14449: a compound that clears the view can be undone, so it must not hand out the ids of the records that return. */
import { describe, expect, it } from 'vitest';
import { recordCompoundMutation, undoRecordedMutationOperations } from './compound-recording.js';
import { MutablePropertyView } from './mutable-property-view.js';
import { restoreOverlay, snapshotOverlay } from './overlay-snapshot.js';
import type { Mutation } from './types.js';

const WALL = 'IfcWall', MIXED = [5, 3, 9, 1, 7];
const saved = { sourceContentHash: 'a'.repeat(64) };
const never = () => { throw new Error('Expected compound inverse'); };
const undoCreate = (draft: MutablePropertyView, mutation: Mutation) => { draft.deleteEntity(mutation.entityId); };
const ids = (view: MutablePropertyView) => view.getNewEntities().map(row => row.expressId);

/** Added records whose ids are deliberately not ascending. */
function session(): MutablePropertyView {
  const view = new MutablePropertyView(null, 'm');
  for (const id of MIXED) view.restoreNewEntity({ expressId: id, type: WALL, attributes: [`guid${id}`] });
  return view;
}

const clearAndCreate = (view: MutablePropertyView) => recordCompoundMutation(view, draft => {
  draft.clear();
  return draft.createEntity(WALL, ['new']).expressId;
});

function reopen(view: MutablePropertyView): MutablePropertyView {
  const copy = new MutablePropertyView(null, 'm');
  restoreOverlay(copy, snapshotOverlay(view, saved), saved);
  return copy;
}

/** The old records are back in order, live and reopened, and the next id is unused. */
function expectRestored(view: MutablePropertyView, order = MIXED): void {
  for (const result of [view, reopen(view)]) {
    expect(ids(result)).toEqual(order);
    expect(result.getNewEntities().map(row => row.attributes[0])).toEqual(order.map(id => `guid${id}`));
    const { expressId } = result.createEntity(WALL, ['later']);
    expect(expressId).toBeGreaterThan(Math.max(...MIXED));
    expect(ids(result)).toEqual([...order, expressId]);
  }
}

describe('undo of a compound that clears and creates (#14449)', () => {
  const cases: Array<[string, (view: MutablePropertyView) => void]> = [
    ['live', view => {
      clearAndCreate(view);
      undoRecordedMutationOperations(view, 1, never);
    }],
    ['with records created before the undo', view => {
      clearAndCreate(view);
      for (const name of ['a', 'b', 'c']) view.createEntity(WALL, [name]);
      undoRecordedMutationOperations(view, 4, undoCreate);
    }],
    ['after a state copy', view => {
      clearAndCreate(view);
      view.prepareAtomic(() => {}).commit();
      undoRecordedMutationOperations(view, 1, never);
    }],
    ['done again and undone again', view => {
      for (let round = 0; round < 3; round++) {
        clearAndCreate(view);
        undoRecordedMutationOperations(view, 1, never);
        expect(ids(view)).toEqual(MIXED);
      }
    }],
    ['inside a transaction', view => view.runAtomic(draft => {
      clearAndCreate(draft);
      undoRecordedMutationOperations(draft, 1, never);
    })],
    ['recorded in a transaction and undone after it', view => {
      view.runAtomic(draft => { clearAndCreate(draft); });
      undoRecordedMutationOperations(view, 1, never);
    }],
    ['cleared by a transaction inside the compound', view => {
      recordCompoundMutation(view, outer => {
        outer.runAtomic(draft => { draft.clear(); });
        const prepared = outer.prepareAtomic(draft => { draft.clear(); draft.createEntity(WALL, ['new']); });
        prepared.commit();
      });
      undoRecordedMutationOperations(view, 1, never);
    }],
    ['a compound inside a compound', view => {
      recordCompoundMutation(view, outer => { clearAndCreate(outer); outer.createEntity(WALL, ['outer']); });
      undoRecordedMutationOperations(view, 1, never);
    }],
  ];

  it.each(cases)('returns every record to its place in a state that opens again, %s', (_name, run) => {
    const view = session();
    run(view);
    expectRestored(view);
  });

  it('keeps records that were deleted before the compound, and their places', () => {
    const view = session(), rows = [9, 1].map(id => structuredClone(view.getNewEntity(id)!));
    for (const row of rows) view.deleteEntity(row.expressId);
    clearAndCreate(view);
    undoRecordedMutationOperations(view, 1, never);
    expect(ids(view)).toEqual([5, 3, 7]);
    for (const row of rows) view.restoreNewEntity(row);
    expectRestored(view);
  });

  it('gives the created record an unused id, above a floor that rose meanwhile', () => {
    const view = session(), next = view.peekNextExpressId();
    expect(clearAndCreate(view)).toBe(next);
    let floor = 1;
    view.configureExpressIdAllocator(() => floor);
    floor = 50;
    expect(clearAndCreate(view)).toBe(50);
  });

  it('a clear that cannot be undone still starts at the floor again', () => {
    for (const run of [
      (view: MutablePropertyView) => view.clear(),
      (view: MutablePropertyView) => view.runAtomic(draft => draft.clear()),
    ]) {
      const view = session();
      run(view);
      expect(view.peekNextExpressId()).toBe(1);
    }
  });
});
