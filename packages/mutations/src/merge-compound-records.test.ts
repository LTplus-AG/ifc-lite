/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** After a merge, one undo step still reverts a whole compound edit, and nothing of the other view (#14779). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { recordCompoundMutation, undoRecordedMutationOperations } from './compound-recording.js';
import { cooperativeOverlay } from './cooperative-overlay-access.js';
import { prepareMutationViewMerge } from './merge-overlay-state.js';
import { MutablePropertyView } from './mutable-property-view.js';
import { materializeOverlay } from './sparse-overlay.js';
import type { Mutation } from './types.js';

type View = MutablePropertyView;
const quantity = { name: 'A', value: 1, quantityType: QuantityType.Count };
const property = { name: 'A', value: 1, type: PropertyValueType.Real };
const row = (expressId: number, type = 'IfcWall') => ({ expressId, type, attributes: ['g' + expressId] });

/** Raw undo as a host does it, for the edits these tests make. */
function revert(draft: View, mutation: Mutation): void {
  if (mutation.setOverlay) draft.restoreSetOverlay(mutation.setOverlay.before);
  else if (mutation.type === 'UPDATE_ATTRIBUTE') {
    if (mutation.oldValue == null) draft.removeAttributeMutation(mutation.entityId, mutation.attributeName!);
    else draft.setAttribute(mutation.entityId, mutation.attributeName!, String(mutation.oldValue), undefined, true);
  } else if (mutation.type === 'CREATE_ENTITY') draft.deleteEntity(mutation.entityId);
  else throw new Error(`Unexpected ${mutation.type}`);
}
const undo = (view: View, count = 1) => undoRecordedMutationOperations(view, count, revert);
const attributes = (view: View, id: number) => Object.fromEntries(view.getAttributeMutationsForEntity(id).map(({ name, value }) => [name, value]));

/** What readers see, including the indexes they use. */
function effective(view: View) {
  const state = materializeOverlay(cooperativeOverlay(view).capture());
  const keys = (index: Map<number, Set<string>>) => [...index].map(([id, set]) => [id, [...set].sort()]).sort(([a], [b]) => Number(a) - Number(b));
  return {
    changes: view.getEffectiveChanges(),
    journal: view.getMutations().map(({ id }) => id),
    created: view.getNewEntities().map(({ expressId, type }) => [expressId, type]),
    indexes: [keys(state.attributeKeysByEntity), keys(state.propertyKeysByEntity), keys(state.quantityKeysByEntity)],
    edited: view.getAttributeOverrideEntityIds().sort((a, b) => a - b),
    referencing: view.getAttributeOverrideReferenceCandidates(900),
    sourceIds: [...state.overriddenSourceIds].sort((a, b) => a - b),
  };
}

const merge = (preferred: View, ...others: View[]) => prepareMutationViewMerge(preferred, others).commit();
const pair = (): [View, View] => [new MutablePropertyView(null, 'a'), new MutablePropertyView(null, 'b')];
/** Two views of a file with the sets `P` and `Q`. An edit of a set that no view shows adds it, which conflicts as a whole set. */
const filePair = () => pair().map(view => {
  view.setOnDemandExtractor(() => [{ name: 'P', globalId: 'p', properties: [property] }]);
  view.setQuantityExtractor(() => [{ name: 'Q', quantities: [{ name: 'A', value: 1, type: QuantityType.Count }] }]);
  return view;
});

// Each edit gets its own time, as in a session; tests that need equal times stop the clock.
let now = 1_700_000_000_000, step = 1;
beforeEach(() => { step = 1; vi.spyOn(Date, 'now').mockImplementation(() => now += step); });
afterEach(() => { vi.restoreAllMocks(); });

it('#14779 undoes a compound edit of the second view in one step', () => {
  const [a, b] = pair();
  recordCompoundMutation(b, draft => { draft.setAttribute(5, 'Name', 'x'); draft.setAttribute(6, 'Name', 'x'); });
  merge(a, b);
  expect(undo(a)).toBe(2);
  expect(effective(a)).toEqual(effective(new MutablePropertyView(null, 'a')));
  // The source view keeps its own undo.
  expect(undo(b)).toBe(2);
  expect(b.hasPendingChanges()).toBe(false);
});

/** A compound edit, and an edit of the other view that touches the same element. */
const compounds: Record<string, (draft: View) => void> = {
  'names of two elements': draft => { draft.setAttribute(5, 'Name', '#900'); draft.setAttribute(6, 'Name', 'x'); },
  'a property set': draft => { draft.createPropertySet(5, 'P', [property]); },
  'a quantity set': draft => { draft.createQuantitySet(5, 'Q', [quantity]); },
  'a deleted set': draft => { draft.createPropertySet(5, 'P', [property]); draft.deletePropertySet(5, 'P'); },
  'new records': draft => { draft.restoreNewEntity(row(50)); draft.restoreNewEntity(row(40, 'IfcSlab')); draft.setAttribute(50, 'Name', '#900'); },
};
const neighbours: Record<string, (view: View) => void> = {
  'another attribute': view => { view.setAttribute(5, 'Description', '#900'); },
  'other sets': view => { view.createPropertySet(5, 'Other', [property]); view.createQuantitySet(5, 'Other', [quantity]); },
  'other records': view => { view.restoreNewEntity(row(70)); view.restoreNewEntity(row(60)); },
};
describe.each(Object.entries(compounds))('a compound edit of %s', (_name, compound) => {
  describe.each(Object.entries(neighbours))('beside %s of the other view', (_other, neighbour) => {
    it.each(['preferred', 'second'] as const)('leaves the edits of the other view, compound in the %s view', owner => {
      const [a, b] = pair(), [plainA, plainB] = pair();
      const [compoundView, neighbourView] = owner === 'preferred' ? [a, b] : [b, a];
      const other = owner === 'preferred' ? plainB : plainA;
      neighbour(neighbourView);
      recordCompoundMutation(compoundView, draft => { compound(draft); draft.setAttribute(900, 'Name', 'x'); });
      neighbour(other);
      merge(a, b);
      const merged = effective(a);
      undo(a);
      const left = effective(a);
      expect(left).not.toEqual(merged);
      // As if only the neighbour had been merged. Its ids and times differ between the two runs.
      merge(plainA, plainB);
      const expected = effective(plainA);
      const values = (state: typeof left) => ({ ...state, journal: state.journal.length,
        changes: state.changes.map(({ kind, entityId }) => [kind, entityId]) });
      expect(values(left)).toEqual(values(expected));
      undo(a, 9);
      expect(a.getMutations()).toEqual([]);
    });
  });
});

it('undoes the edits of both views in the order they were made', () => {
  const [a, b] = pair();
  const both = (view: View, name: string) => recordCompoundMutation(view, draft => { for (const id of [5, 6]) draft.setAttribute(id, name, 'x'); });
  both(b, 'Name'); both(a, 'Description'); both(b, 'Tag'); a.setAttribute(5, 'ObjectType', 'x');
  merge(a, b);
  const seen = [attributes(a, 5)];
  for (let i = 0; i < 4; i++) { undo(a); seen.push(attributes(a, 5)); expect(Object.keys(attributes(a, 6)).length).toBe(3 - i || 0); }
  expect(seen.map(names => Object.keys(names).sort())).toEqual([
    ['Description', 'Name', 'ObjectType', 'Tag'], ['Description', 'Name', 'Tag'], ['Description', 'Name'], ['Name'], []]);
});

it('keeps a compound edit in one piece when the other view was edited at the same time', () => {
  step = 0;
  const [a, b] = pair();
  a.setAttribute(1, 'Name', 'x');
  recordCompoundMutation(b, draft => { step = 1; draft.setAttribute(5, 'Name', 'x'); draft.setAttribute(6, 'Name', 'x'); });
  now -= 1; step = 0;
  a.setAttribute(2, 'Name', 'x');
  merge(a, b);
  expect(undo(a, 3)).toBe(4);
  expect(a.hasPendingChanges()).toBe(false);
});

it('undoes a class change among the merged records at its place', () => {
  const [a, b] = pair();
  for (const id of [1, 2]) a.restoreNewEntity(row(id));
  for (const id of [30, 10, 20]) b.restoreNewEntity(row(id));
  recordCompoundMutation(b, draft => { draft.deleteEntity(10); draft.setAttribute(900, 'Name', 'x'); });
  recordCompoundMutation(b, draft => { draft.deleteEntity(30); draft.restoreNewEntity(row(30, 'IfcSlab')); draft.setAttribute(901, 'Name', 'x'); });
  merge(a, b);
  const walls = () => [...a.getNewEntitiesOfType('IfcWall')].map(({ expressId }) => expressId);
  expect(walls()).toEqual([20, 1, 2]);
  undo(a);
  expect(walls()).toEqual([30, 20, 1, 2]);
  undo(a);
  expect(walls()).toEqual([30, 10, 20, 1, 2]);
  a.prepareAtomic(() => {}).commit();
  expect(walls()).toEqual([30, 10, 20, 1, 2]);
});

it('returns edited records of the second view to their places', () => {
  const [a, b] = pair();
  a.setAttribute(3, 'Name', '#900');
  for (const id of [500, 600, 7]) b.setAttribute(id, 'Name', '#900');
  recordCompoundMutation(b, draft => { draft.removeAttributeMutation(600, 'Name'); draft.setAttribute(700, 'Name', '#900'); });
  merge(a, b);
  expect(a.getAttributeOverrideReferenceCandidates(900)).toEqual([500, 7, 700, 3]);
  undo(a);
  expect(a.getAttributeOverrideReferenceCandidates(900)).toEqual([500, 600, 7, 3]);
});

it('undoes a compound edit that cleared the second view', () => {
  const [a, b] = pair();
  a.setAttribute(1, 'Name', 'a');
  for (const id of [5, 6, 7]) b.setAttribute(id, 'Name', 'b');
  const before = b.getMutations().map(({ id }) => id);
  recordCompoundMutation(b, draft => { draft.clear(); draft.setAttribute(8, 'Name', 'new'); });
  merge(a, b);
  expect(undo(a)).toBe(1);
  expect([1, 5, 6, 7, 8].map(id => attributes(a, id).Name)).toEqual(['a', 'b', 'b', 'b', undefined]);
  expect(a.getMutations().map(({ id }) => id).filter(id => before.includes(id))).toEqual(before);
});

it('keeps the steps through a second merge and three views', () => {
  const [a, b] = pair(), c = new MutablePropertyView(null, 'c'), d = new MutablePropertyView(null, 'd');
  const compound = (view: View, ...ids: number[]) => recordCompoundMutation(view, draft => { for (const id of ids) draft.restoreNewEntity(row(id)); draft.setAttribute(ids[0], 'Name', 'x'); draft.setAttribute(ids[1], 'Name', 'x'); });
  compound(b, 10, 11); compound(c, 20, 21); compound(a, 1, 2); compound(d, 30, 31);
  merge(a, b, c);
  merge(a, d);
  const names = () => a.getNewEntities().map(({ expressId }) => expressId);
  expect(names().sort((x, y) => x - y)).toEqual([1, 2, 10, 11, 20, 21, 30, 31]);
  for (const left of [[1, 2, 10, 11, 20, 21], [10, 11, 20, 21], [10, 11], []]) {
    expect(undo(a)).toBe(2);
    expect(names().sort((x, y) => x - y)).toEqual(left);
  }
});

describe('refuses to merge a compound edit that overlaps the preferred view', () => {
  it.each<[string, (view: View) => void, (draft: View) => void]>([
    ['the same attribute', view => { view.setAttribute(5, 'Name', 'a'); }, draft => { draft.setAttribute(5, 'Name', 'b'); draft.setAttribute(6, 'Name', 'b'); }],
    ['the same property', view => { view.setProperty(5, 'P', 'A', 3); }, draft => { draft.setProperty(5, 'P', 'A', 2); draft.setProperty(6, 'P', 'A', 2); }],
  ])('%s', (_name, own, compound) => {
    const [a, b] = filePair();
    own(a);
    recordCompoundMutation(b, compound);
    const before = effective(a);
    expect(() => prepareMutationViewMerge(a, [b])).toThrow(/compound edit/);
    expect(effective(a)).toEqual(before);
  });

  it.each<[string, (view: View) => void, (view: View) => void]>([
    ['an attribute', view => { view.setAttribute(5, 'Name', 'x'); }, view => { view.removeAttributeMutation(5, 'Name'); }],
    ['a quantity', view => { view.setQuantity(5, 'Q', 'A', 2); }, view => { view.removeQuantityMutation(5, 'Q', 'A'); }],
    ['a property', view => { view.setProperty(5, 'P', 'A', 2); }, view => { view.removePropertyMutation(5, 'P', 'A'); }],
  ])('and one of the preferred view that took back its own edit of %s, which the other view also edited', (_name, edit, takeBack) => {
    const [a, b] = filePair();
    edit(a);
    edit(b);
    recordCompoundMutation(a, draft => { takeBack(draft); draft.setAttribute(6, 'Name', 'x'); });
    const before = effective(a);
    expect(() => prepareMutationViewMerge(a, [b])).toThrow(/compound edit/);
    expect(effective(a)).toEqual(before);
  });

  it('but not one that was undone or cleared', () => {
    const [a, b] = pair();
    a.setAttribute(5, 'Name', 'a');
    for (const forget of [() => undo(b), () => b.clear()]) {
      recordCompoundMutation(b, draft => { draft.setAttribute(5, 'Name', 'b'); });
      forget();
    }
    merge(a, b);
    expect(attributes(a, 5)).toEqual({ Name: 'a' });
  });
});
