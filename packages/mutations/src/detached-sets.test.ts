/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { describe, expect, it } from 'vitest';
import { recordCompoundMutation, undoRecordedMutationOperations } from './compound-recording.js';
import { applyMutationsBatch } from './apply-mutations.js';
import { prepareMutationViewMerge } from './merge-overlay-state.js';
import { changeSetToOps } from './change-set-to-ops.js';
import { MutablePropertyView } from './mutable-property-view.js';
import { snapshotOverlay, restoreOverlay } from './overlay-snapshot.js';
import type { SetOverlaySnapshot } from './types.js';

const name = 'Custom:Common';
const base = ['bad', 'good'].map((globalId, i) => ({
  name, globalId, properties: [{ name: 'Rating', type: 0, value: i ? 'EI60' : '' }],
}));
function fixture(modelId = 'test') {
  const view = new MutablePropertyView(null, modelId);
  view.setOnDemandExtractor(() => base);
  view.setQuantityExtractor(() => base.map(({ globalId }) => ({
    name, globalId, quantities: [{ name: 'Count', type: 0, value: 1 }],
  })));
  return view;
}
const ids = (view: MutablePropertyView) => [
  view.getForEntity(1).map(s => s.globalId), view.getQuantitiesForEntity(1).map(s => s.globalId),
];

describe('deleting one occurrence by GlobalId (#13829)', () => {
  it('rejects a generated overlay identifier without publishing a detach (#13912)', () => {
    const view = fixture();
    view.createPropertySet(1, 'Local', [{ name: 'Note', value: 'keep' }]);
    const local = view.getForEntity(1).find(set => set.name === 'Local')!;
    const before = view.getMutations().map(row => row.id);
    expect(() => view.deletePropertySet(1, 'Local', { globalId: local.globalId })).toThrow(/source sets/);
    expect(view.getMutations().map(row => row.id)).toEqual(before);
    expect(view.getPropertyValue(1, 'Local', 'Note')).toBe('keep');
  });

  it('isolates kind, owner and name through undo, redo and whole-set deletion', () => {
    const view = fixture();
    const mutation = view.deletePropertySet(1, name, { globalId: 'bad' });
    expect(view.getPropertyValue(1, name, 'Rating')).toBe('EI60');
    expect(view.getForEntity(1, () => base).map(s => s.globalId)).toEqual(['good']);
    expect(view.getForEntity(2)).toHaveLength(2);
    expect(ids(view)).toEqual([['good'], ['bad', 'good']]);
    expect(view.getEffectiveChanges(1)).toMatchObject([{ kind: 'pset-deleted', setName: name, setGlobalId: 'bad' }]);
    view.restoreSetOverlay(mutation.setOverlay!.before);
    expect(view.hasChanges()).toBe(false);
    expect(view.getForEntity(1)).toHaveLength(2);
    view.restoreSetOverlay(mutation.setOverlay!.after);
    const all = view.deletePropertySet(1, name);
    expect(view.getForEntity(1)).toEqual([]);
    view.restoreSetOverlay(all.setOverlay!.before);
    expect(view.getForEntity(1).map(s => s.globalId)).toEqual(['good']);
  });

  it('preserves both targets when replayed or restored without a journal', () => {
    const view = fixture();
    view.deletePropertySet(1, name, { globalId: 'bad' });
    view.deleteQuantitySet(1, name, { globalId: 'good' });
    const replay = fixture();
    replay.importMutations(view.exportMutations());
    expect(ids(replay)).toEqual([['good'], ['bad']]);
    const options = { sourceContentHash: 'sha256:' + 'a'.repeat(64) };
    const restored = fixture();
    const dto = JSON.parse(snapshotOverlay(view, options));
    dto.journal = [];
    restoreOverlay(restored, JSON.stringify(dto), options);
    expect(ids(restored)).toEqual(ids(replay));
    restored.clear();
    expect(ids(restored)).toEqual([['bad', 'good'], ['bad', 'good']]);
  });

  it('refuses to publish a selective removal as a whole component deletion', () => {
    const view = fixture();
    view.deletePropertySet(1, name, { globalId: 'bad' });
    const changes = { id: '1', name: 'test', applied: true, createdAt: 0, mutations: view.getMutations() };
    expect(() => changeSetToOps(changes, { globalIdOf: () => 'wall' })).toThrow(/GlobalId/);
  });

  it('never widens a missing or invalid identifier to a name-only deletion', () => {
    const view = fixture();
    expect(() => view.deletePropertySet(1, name, { globalId: '' })).toThrow(/GlobalId/);
    expect(() => view.deletePropertySet(1, name, { globalId: undefined })).toThrow(/GlobalId/);
    expect(() => view.deleteQuantitySet(1, name, { globalId: undefined })).toThrow(/GlobalId/);
    // A selector without a source set would detach a later namesake (#13912).
    expect(() => view.deletePropertySet(1, name, { globalId: 'absent' })).toThrow(/No source set/);
    expect(view.getMutations()).toEqual([]);
    expect(ids(view)).toEqual([['bad', 'good'], ['bad', 'good']]);
  });

  it('says that a property set without properties cannot be selected (#13829)', () => {
    // The extractor omits an empty property set, so the view cannot tell it from an absent one.
    const view = fixture();
    expect(() => view.deletePropertySet(1, 'Empty', { globalId: 'empty' })).toThrow(/No source set with properties has this name and GlobalId/);
    expect(view.getMutations()).toEqual([]);
  });

  it('detaches a complex-only quantity set beside a listed scalar set (#13912)', () => {
    // The extractor omits a set without flat quantities, so it cannot refuse it.
    const view = fixture();
    view.deleteQuantitySet(1, 'Complex', { globalId: 'complex' });
    expect(view.getMutations()).toMatchObject([{ type: 'DETACH_QUANTITY_SET', psetName: 'Complex', setGlobalId: 'complex' }]);
    expect(ids(view)).toEqual([['bad', 'good'], ['bad', 'good']]);
  });

  it('uses distinct wire operations and refuses a legacy target before changing any set', () => {
    const view = fixture();
    view.deletePropertySet(1, name, { globalId: 'bad' });
    view.deleteQuantitySet(1, name, { globalId: 'good' });
    const journal = JSON.parse(view.exportMutations()).mutations;
    expect(journal.map((row: { type: string }) => row.type)).toEqual(['DETACH_PROPERTY_SET', 'DETACH_QUANTITY_SET']);
    const target = fixture();
    for (const row of journal) {
      expect(() => applyMutationsBatch(target, [row], () => false, () => {}, () => {})).toThrow(/detach handler/);
    }
    expect(target.hasChanges()).toBe(false);
  });

  it('publishes unrelated work after undo but rejects the live selection after redo', () => {
    const view = fixture();
    const selection = view.deletePropertySet(1, name, { globalId: 'bad' });
    view.restoreSetOverlay(selection.setOverlay!.before);
    view.setProperty(2, name, 'Rating', 'EI90');
    const publish = () => changeSetToOps({
      id: '1', name: 'test', applied: true, createdAt: 0, mutations: view.getMutations(),
    }, { globalIdOf: id => 'wall' + id });
    expect(publish().ops).toHaveLength(1);
    const replay = fixture();
    replay.importMutations(view.exportMutations());
    expect(replay.getForEntity(1)).toHaveLength(2);
    view.restoreSetOverlay(selection.setOverlay!.after);
    expect(publish).toThrow(/GlobalId/);
  });

  it('rejects conflicts with a member edit or another detach in either order', () => {
    for (const edit of [false, true]) {
      const left = fixture();
      const right = new MutablePropertyView(null, 'other');
      right.setOnDemandExtractor(() => base);
      left.deletePropertySet(1, name, { globalId: 'bad' });
      if (edit) right.setProperty(1, name, 'Rating', 'new');
      else right.deletePropertySet(1, name, { globalId: 'good' });
      expect(() => prepareMutationViewMerge(left, [right])).toThrow(/Conflicting overlay edits on property set/);
      expect(() => prepareMutationViewMerge(right, [left])).toThrow(/Conflicting overlay edits on property set/);
    }
  });

  it.each(['property', 'quantity'] as const)('rejects a retained %s redo that could erase another mask (#13912)', kind => {
    const left = fixture();
    const right = fixture('other');
    const detach = (view: MutablePropertyView, globalId: string) => kind === 'property'
      ? view.deletePropertySet(1, name, { globalId })
      : view.deleteQuantitySet(1, name, { globalId });
    const undone = detach(left, 'bad');
    left.restoreSetOverlay(undone.setOverlay!.before);
    detach(right, 'good');
    expect(() => prepareMutationViewMerge(left, [right])).toThrow(/Conflicting overlay edits/);
    expect(() => prepareMutationViewMerge(right, [left])).toThrow(/Conflicting overlay edits/);
    left.restoreSetOverlay(undone.setOverlay!.after);
    const index = kind === 'property' ? 0 : 1;
    expect(ids(left)[index]).toEqual(['good']);
    expect(ids(right)[index]).toEqual(['bad']);
  });

  it.each(['property', 'quantity'] as const)('protects detach masks from whole-%s-set redo (#13912)', kind => {
    const left = fixture();
    const right = fixture('other');
    const undone = kind === 'property' ? left.deletePropertySet(1, name) : left.deleteQuantitySet(1, name);
    left.restoreSetOverlay(undone.setOverlay!.before);
    if (kind === 'property') right.deletePropertySet(1, name, { globalId: 'good' });
    else right.deleteQuantitySet(1, name, { globalId: 'good' });
    expect(() => prepareMutationViewMerge(left, [right])).toThrow(/Conflicting overlay edits/);
    expect(() => prepareMutationViewMerge(right, [left])).toThrow(/Conflicting overlay edits/);
  });

  it('rejects a retained detach redo against removal of its owner (#13912)', () => {
    const left = fixture();
    const right = fixture('other');
    const undone = left.deletePropertySet(1, name, { globalId: 'bad' });
    left.restoreSetOverlay(undone.setOverlay!.before);
    right.deleteEntity(1);
    expect(() => prepareMutationViewMerge(left, [right])).toThrow(/Conflicting overlay edits on entity #1/);
    expect(() => prepareMutationViewMerge(right, [left])).toThrow(/Conflicting overlay edits on entity #1/);
  });

  it('keeps redo available when the other view detaches a different kind (#13912)', () => {
    const left = fixture();
    const right = fixture('other');
    const undone = left.deletePropertySet(1, name, { globalId: 'bad' });
    left.restoreSetOverlay(undone.setOverlay!.before);
    right.deleteQuantitySet(1, name, { globalId: 'good' });
    prepareMutationViewMerge(left, [right]).commit();
    left.restoreSetOverlay(undone.setOverlay!.after);
    expect(ids(left)).toEqual([['good'], ['bad']]);
  });

  it('refuses only the selected predefined set, leaving an ordinary namesake editable', () => {
    const view = fixture();
    view.setOnDemandExtractor(() => [{ ...base[0], predefined: true }, base[1]]);
    expect(() => view.deletePropertySet(1, name, { globalId: 'bad' })).toThrow(/predefined/);
    expect(view.hasChanges()).toBe(false);
    view.deletePropertySet(1, name, { globalId: 'good' });
    expect(view.getForEntity(1).map(s => s.globalId)).toEqual(['bad']);
    expect(() => view.setProperty(1, name, 'NewProp', 1)).toThrow(/predefined/);
  });

  it('replays repeated detaches of an ordinary namesake after undo', () => {
    const view = fixture();
    const replay = fixture();
    for (const target of [view, replay]) {
      target.setOnDemandExtractor(() => [{ ...base[0], predefined: true }, base[1]]);
    }
    const detach = () => view.deletePropertySet(1, name, { globalId: 'good' });
    const undone = detach();
    view.restoreSetOverlay(undone.setOverlay!.before);
    view.setProperty(1, name, 'NewProp', 1);
    detach();
    detach();
    expect(view.getMutationsForEntity(1).map(row => row.id)).not.toContain(undone.id);
    replay.importMutations(view.exportMutations());
    expect(replay.getForEntity(1).map(s => s.globalId)).toEqual(['bad']);
    expect(() => replay.deletePropertySet(1, name, { globalId: 'bad' })).toThrow(/predefined/);
    expect(() => replay.setProperty(1, name, 'NewProp', 1)).toThrow(/predefined/);
  });

  it('does not create a phantom set by replaying an undone detach before a member edit', () => {
    const view = fixture();
    const replay = fixture();
    for (const target of [view, replay]) target.setOnDemandExtractor(() => [base[1]]);
    const first = view.deletePropertySet(1, name, { globalId: 'good' });
    view.restoreSetOverlay(first.setOverlay!.before);
    view.setProperty(1, name, 'NewProp', 1);
    view.deletePropertySet(1, name, { globalId: 'good' });
    replay.importMutations(view.exportMutations());
    expect(view.getForEntity(1)).toEqual([]);
    expect(replay.getForEntity(1)).toEqual([]);
  });

  it.each(['property', 'quantity'] as const)('includes a hidden final %s detach in compound undo (#13912)', kind => {
    const view = fixture();
    const last = recordCompoundMutation(view, draft => {
      draft.setProperty(2, name, 'Width', 10);
      return kind === 'property'
        ? draft.deletePropertySet(1, name, { globalId: 'bad' })
        : draft.deleteQuantitySet(1, name, { globalId: 'bad' });
    });
    view.restoreSetOverlay(last.setOverlay!.before);
    expect(view.getMutations()).toHaveLength(1);
    const later = view.deletePropertySet(3, name, { globalId: 'good' });
    view.restoreSetOverlay(later.setOverlay!.before);
    expect(undoRecordedMutationOperations(view, 1, () => { throw new Error('Expected compound undo'); })).toBe(2);
    expect(view.getForEntity(2)).toEqual(fixture().getForEntity(2));
    expect(view.getMutations()).toEqual([]);
    view.restoreSetOverlay(later.setOverlay!.after);
    expect(view.getMutations().map(row => row.id)).toEqual([later.id]);
  });

  it('undoes compound edits across hidden detach rows without losing prior checkpoints', () => {
    const view = fixture();
    const edit = (id: number) => recordCompoundMutation(view, draft => {
      draft.setProperty(id, name, 'Width', 10);
      draft.setProperty(id, name, 'Height', 20);
    });
    const detachAndUndo = () => {
      const selection = view.deletePropertySet(1, name, { globalId: 'bad' });
      view.restoreSetOverlay(selection.setOverlay!.before);
      return selection;
    };
    edit(2);
    detachAndUndo();
    edit(3);
    const redo = detachAndUndo();
    expect(undoRecordedMutationOperations(view, 2, () => { throw new Error('Expected compound undo'); })).toBe(4);
    expect(view.getMutations()).toEqual([]);
    for (const id of [2, 3]) expect(view.getForEntity(id)).toEqual(fixture().getForEntity(id));
    view.restoreSetOverlay(redo.setOverlay!.after);
    expect(view.getMutations().map(row => row.id)).toEqual([redo.id]);
  });

  it('never hides a predefined set when the extractor is installed after replay', () => {
    const original = fixture();
    original.deletePropertySet(1, name, { globalId: 'bad' });
    const replay = new MutablePropertyView(null, 'test');
    replay.importMutations(original.exportMutations());
    replay.setOnDemandExtractor(() => [{ ...base[0], predefined: true }]);
    expect(replay.getForEntity(1).map(s => s.globalId)).toEqual(['bad']);
    const empty = new MutablePropertyView(null, 'test');
    empty.setPredefinedSetNames(() => [name]);
    expect(() => empty.deletePropertySet(1, name, { globalId: 'bad' })).toThrow(/predefined/);
  });

  it('rejects malformed detach records before undo changes the live selectors (#13912)', () => {
    const view = fixture();
    const mutation = view.deletePropertySet(1, name, { globalId: 'bad' });
    const malformed = { ...mutation.setOverlay!.before, detachedRecords: 'bad' } as unknown as SetOverlaySnapshot;
    expect(() => view.restoreSetOverlay(malformed)).toThrow(/detached set records/);
    expect(ids(view)).toEqual([['good'], ['bad', 'good']]);
    const options = { sourceContentHash: 'sha256:' + 'a'.repeat(64) };
    const dto = JSON.parse(snapshotOverlay(view, options));
    dto.journal[0].setOverlay.after.detachedRecords = [['bad', 0]];
    expect(() => restoreOverlay(fixture(), JSON.stringify(dto), options)).toThrow(/detached set records/);
  });
});
