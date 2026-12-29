/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { expect, it } from 'vitest';
import { ExpressIdsExhaustedError, highestExistingExpressId, reserveExpressIds } from './express-id-watermark.js';
import { MutablePropertyView } from './mutable-property-view.js';
import { StoreEditor } from './store-editor.js';

it('seeds and resets above both source IDs and a changing external ownership floor', () => {
  for (const sourceMax of [5, 30]) {
    const view = new MutablePropertyView(null, 'model');
    let minNext = 12;
    view.configureExpressIdAllocator(() => minNext);
    const store = { entityIndex: { byId: new Map([[sourceMax, { expressId: sourceMax, type: 'IFCWALL', byteOffset: 0, byteLength: 0, lineNumber: 0 }]]) } };
    const editor = new StoreEditor(store, view);
    expect(editor.addEntity('IfcMaterial', ['Unpublished']).expressId).toBe(Math.max(sourceMax + 1, minNext));
    minNext = 50;
    view.clear();
    expect(view.peekNextExpressId()).toBe(50);
    expect(editor.addEntity('IfcMaterial', ['After clear']).expressId).toBe(50);
  }
});

it('notifies next-ID consumers for direct creates, detached commit/rollback and clear', () => {
  const view = new MutablePropertyView(null, 'model');
  const nextIds: number[] = [];
  view.configureExpressIdAllocator(() => 11, () => nextIds.push(view.peekNextExpressId()));
  view.createEntity('IfcMaterial', ['Live']);
  const prepared = view.prepareAtomic(draft => draft.createEntity('IfcMaterial', ['Draft']));
  expect(nextIds).toEqual([11, 12]);
  prepared.commit();
  prepared.rollback();
  view.clear();
  expect(nextIds).toEqual([11, 12, 13, 12, 11]);
});

it('a detached clear retains the source and external floor', () => {
  const view = new MutablePropertyView(null, 'model');
  view.setExpressIdWatermark(30);
  view.configureExpressIdAllocator(() => 12);
  const transaction = view.prepareAtomic(draft => {
    draft.clear();
    return draft.createEntity('IfcMaterial', ['After detached clear']).expressId;
  });
  expect(transaction.result).toBe(31);
  transaction.commit();
  expect(view.peekNextExpressId()).toBe(32);
});

// #10139: allocator subscribers may read the complete overlay during commit/rollback.
it('notifies restored allocator observers only after history, indexes and revision are coherent', () => {
  const view = new MutablePropertyView(null, 'model');
  const before = view.getMutationRevision();
  const observed: Array<{ history: number; revision: number; ids: number[] }> = [];
  view.configureExpressIdAllocator(() => 1, () => {
    observed.push({ history: view.getMutationCount(), revision: view.getMutationRevision(),
      ids: [...view.getNewEntitiesOfType('IfcMaterial')].map(entity => entity.expressId) });
  });
  const prepared = view.prepareAtomic(draft => draft.createEntity('IfcMaterial', ['Draft']));
  prepared.commit();
  expect(observed).toEqual([{ history: 1, revision: before + 1, ids: [1] }]);
  prepared.rollback();
  expect(observed).toEqual([{ history: 1, revision: before + 1, ids: [1] },
    { history: 0, revision: before + 2, ids: [] }]);
});

it('notifies createEntity observers after records, history and revision are coherent (#10139)', () => {
  const view = new MutablePropertyView(null, 'model');
  const before = view.getMutationRevision();
  const observed: unknown[] = [];
  view.configureExpressIdAllocator(() => 1, () => observed.push({
    history: view.getMutationCount(), revision: view.getMutationRevision(),
    ids: [...view.getNewEntitiesOfType('IfcMaterial')].map(entity => entity.expressId),
  }));
  view.createEntity('IfcMaterial', ['Live']);
  expect(observed).toEqual([{ history: 1, revision: before + 1, ids: [1] }]);
});

it('tracks every claimed ID without mistaking source floors for authorship (#10139)', () => {
  const view = new MutablePropertyView(null, 'model');
  view.setExpressIdWatermark(100);
  expect(view.getCreatedExpressIdBounds().highest).toBe(0);
  const first = view.createEntity('IfcMaterial', ['First']);
  view.setAttribute(first.expressId, 'Name', 'Edited');
  view.deleteEntity(first.expressId);
  view.restoreFromTombstone(first.expressId); // Forgotten/stashed claims survive without a tombstone.
  expect(view.getCreatedExpressIdBounds().highest).toBe(101);
  view.setExpressIdWatermark(500);
  const later = view.createEntity('IfcMaterial', ['Later']);
  expect(view.getCreatedExpressIdBounds().highest).toBe(501);
  const prepared = view.prepareAtomic(draft => { draft.deleteEntity(later.expressId); return draft.getCreatedExpressIdBounds().highest; });
  expect(prepared.result).toBe(501);
  prepared.commit();
  expect(view.getCreatedExpressIdBounds().highest).toBe(501);
  prepared.rollback();
  expect(view.getCreatedExpressIdBounds().highest).toBe(501);
  view.clear();
  expect(view.getCreatedExpressIdBounds().highest).toBe(0);
});

it('restoreNewEntity observers see unstashed edits and attribute indexes (#10139)', () => {
  // Exercise the high-ID import/restore branch with a lower allocator, retaining undo state.
  class RestorableView extends MutablePropertyView {
    resetAllocation() { this.resetExpressIdAllocator(); }
  }
  const view = new RestorableView(null, 'model');
  const entity = view.createEntity('IfcMaterial', ['Original']);
  view.setAttribute(entity.expressId, 'Name', 'Edited');
  view.deleteEntity(entity.expressId);
  view.resetAllocation();
  const observed: unknown[] = [];
  view.configureExpressIdAllocator(() => 1, () => observed.push({
    edits: view.getAttributeMutationsForEntity(entity.expressId),
    ids: view.getAttributeOverrideEntityIds(),
  }));
  view.restoreNewEntity(entity);
  expect(observed).toEqual([{ edits: [{ name: 'Name', value: 'Edited' }], ids: [entity.expressId] }]);
});

// #10139: deleting a source row never claims its ID for an overlay creation.
it('excludes source tombstones from created ID claims', () => {
  const view = new MutablePropertyView(null, 'model');
  view.setExpressIdWatermark(500);
  view.deleteEntity(500);
  expect(view.getCreatedExpressIdBounds().highest).toBe(0);
  expect(view.getCreatedExpressIdBounds().lowest).toBe(0);
  const created = view.createEntity('IfcMaterial', ['Created']);
  view.deleteEntity(created.expressId);
  expect(view.getCreatedExpressIdBounds().highest).toBe(501);
  expect(view.getCreatedExpressIdBounds().lowest).toBe(501);
});

it('clear() resets history before it notifies allocator observers (#10139)', () => {
  const view = new MutablePropertyView(null, 'm');
  view.setExpressIdWatermark(10);
  view.createEntity('IfcMaterial', ['A']);
  const seen: number[] = [];
  view.configureExpressIdAllocator(() => 1, () => seen.push(view.getMutationCount()));
  view.clear();
  expect(seen).toEqual([0]);
});

it('gives no id up to a reserved one, whichever index the store has (#14699)', () => {
  const ref = { expressId: 5, type: 'IFCWALL', byteOffset: 0, byteLength: 0, lineNumber: 0 };
  for (const byId of [new Map([[5, ref]]), Object.assign(new Map([[5, ref]]), { maxExpressId: 5 })]) {
    const store = { entityIndex: { byId } };
    expect(highestExistingExpressId(store)).toBe(5);
    reserveExpressIds(store, 9);
    reserveExpressIds(store, 7);
    expect(new StoreEditor(store, new MutablePropertyView(null, 'model')).addEntity('IfcMaterial', ['New']).expressId).toBe(10);
    reserveExpressIds({ entityIndex: { byId } }, 100);
    expect(highestExistingExpressId(store)).toBe(9);
  }
});

it('gives no id the model may not have, from any editor or draft, and says so (#14699)', () => {
  const store = { entityIndex: { byId: new Map([[1, {}]]) } } as never as ConstructorParameters<typeof StoreEditor>[0];
  reserveExpressIds(store, 5);
  const view = new MutablePropertyView(null, 'm'), editor = new StoreEditor(store, view);
  let told = 0;
  view.configureExpressIdAllocator(() => 1, undefined, { mayGive: (id) => id <= 7, onDraftRefused: () => { told++; } });
  expect([editor.addEntity('IfcWall', []).expressId, editor.addEntity('IfcWall', []).expressId]).toEqual([6, 7]);
  expect(() => editor.addEntity('IfcWall', [])).toThrow(ExpressIdsExhaustedError);
  expect(() => view.createEntity('IfcWall', [])).toThrow(ExpressIdsExhaustedError);
  expect(told).toBe(0);
  expect(() => editor.runAtomic((draft) => draft.addEntity('IfcWall', []))).toThrow(ExpressIdsExhaustedError);
  expect(() => view.runAtomic((draft) => draft.createEntity('IfcWall', []))).toThrow(ExpressIdsExhaustedError);
  expect(() => view.prepareAtomic((draft) => draft.createEntity('IfcWall', []), 'edit')).toThrow(ExpressIdsExhaustedError);
  expect(told).toBe(3);
  expect(() => view.runAtomic((draft) => draft.runAtomic((inner) => inner.createEntity('IfcWall', [])))).toThrow(ExpressIdsExhaustedError);
  expect(told).toBe(4);
  // A trial is refused the same and tells nobody, whatever runs inside it.
  const inside = (draft: MutablePropertyView) => draft.runAtomic((inner) => inner.createEntity('IfcWall', []));
  expect(() => view.prepareAtomic(inside)).toThrow(ExpressIdsExhaustedError);
  expect(() => view.runAtomic(inside, 'trial')).toThrow(ExpressIdsExhaustedError);
  expect(() => inside(view.prepareAtomic((draft) => draft).result)).toThrow(ExpressIdsExhaustedError);
  expect(told).toBe(4);
  expect(view.getNewEntityCount()).toBe(2);
  expect(view.peekNextExpressId()).toBe(8);
});

it('tells nobody of a trial that is refused inside an edit, and once of the edit itself (#14699)', () => {
  const view = new MutablePropertyView(null, 'm');
  let told = 0;
  view.configureExpressIdAllocator(() => 1, undefined, { mayGive: (id) => id <= 1, onDraftRefused: () => { told++; } });
  view.runAtomic((edit) => {
    edit.createEntity('IfcWall', []);
    expect(() => edit.prepareAtomic((trial) => trial.createEntity('IfcWall', []))).toThrow(ExpressIdsExhaustedError);
    expect(() => edit.runAtomic((trial) => trial.runAtomic((inner) => inner.createEntity('IfcWall', [])), 'trial')).toThrow(ExpressIdsExhaustedError);
  });
  expect(told).toBe(0);
  expect(view.getNewEntityCount()).toBe(1);
  expect(() => view.runAtomic((edit) => edit.runAtomic((inner) => inner.createEntity('IfcWall', [])))).toThrow(ExpressIdsExhaustedError);
  expect(told).toBe(1);
});
