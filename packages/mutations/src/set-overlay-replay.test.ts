/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Replay of whole-set records from their journaled overlay state (#14584). */
import { describe, expect, it } from 'vitest';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from './mutable-property-view.js';
import { propertyKey, quantityKey, type Mutation } from './types.js';

const SET = 'Door Lining';
function open(predefined = true) {
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor(() => [
    ...(predefined ? [{ name: SET, globalId: 'g1', predefined: true as const, properties: [{ name: 'LiningDepth', type: PropertyValueType.Real, value: 0.1 }] }] : []),
    { name: SET, globalId: 'g2', properties: ['Note', 'Keep'].map(name => ({ name, type: PropertyValueType.Label, value: 'base' })) },
  ]);
  return view;
}
const ordinary = (view: MutablePropertyView, id = 1) => view.getForEntity(id).filter(set => !set.predefined)
  .map(set => Object.fromEntries(set.properties.map(p => [p.name, p.value])));

/** What a copy does: write the set, then keep only the source's edits over the shared one. */
function carry(view: MutablePropertyView, id: number, edits: Record<string, string | null>): void {
  const after = view.createPropertySet(id, SET, [{ name: 'Note', value: 'carried' }, { name: 'Keep', value: 'base' }], true).setOverlay!.after;
  if (after.kind !== 'property') throw new Error('Expected a property set');
  after.created = null;
  after.entries = Object.entries(edits).map(([name, value]) => [propertyKey(id, SET, name),
    value === null ? { operation: 'DELETE' } : { operation: 'SET', value, valueType: PropertyValueType.Label }]);
  view.restoreSetOverlay(after);
}
const journalOf = (view: MutablePropertyView): Mutation[] => JSON.parse(view.exportMutations()).mutations;

describe('replaying a whole-set record (#14584)', () => {
  it('restores rows beside a predefined set and keeps the replayed journal usable', () => {
    const session = open();
    carry(session, 1, { Note: null, Keep: 'edited' });
    const fresh = open();
    fresh.importMutations(session.exportMutations());
    expect(ordinary(session)).toEqual([{ Keep: 'edited' }]);
    expect(ordinary(fresh)).toEqual(ordinary(session));
    const [row] = fresh.getMutations();
    fresh.restoreSetOverlay(row.setOverlay!.before);
    expect(ordinary(fresh)).toEqual([{ Note: 'base', Keep: 'base' }]);
    fresh.restoreSetOverlay(row.setOverlay!.after);
    expect(ordinary(fresh)).toEqual([{ Keep: 'edited' }]);
  });

  it('follows a caller that renumbers the element', () => {
    const session = open();
    carry(session, 1, { Note: null });
    const fresh = open();
    fresh.applyMutations(journalOf(session).map(row => ({ ...row, entityId: 70 })));
    expect(ordinary(fresh, 70)).toEqual([{ Keep: 'base' }]);
    expect(fresh.hasChanges(1)).toBe(false);
  });

  it('keeps edits the target already had', () => {
    const session = open();
    carry(session, 1, { Note: null });
    const target = open();
    target.setProperty(1, SET, 'Own', 'mine', PropertyValueType.Label);
    target.importMutations(session.exportMutations());
    expect(ordinary(target)).toEqual([{ Keep: 'base', Own: 'mine' }]);
  });

  it('does not bring back a detach that was undone', () => {
    const session = open(false);
    const { before } = session.deletePropertySet(1, SET, { globalId: 'g2' }).setOverlay!;
    session.createPropertySet(1, SET, [{ name: 'New', value: 'n' }]);
    session.restoreSetOverlay({ ...before, kind: 'property', created: null, entries: [] });
    const fresh = open(false);
    fresh.importMutations(session.exportMutations());
    expect(fresh.getBasePropertiesForEntity(1).map(set => set.globalId)).toEqual(['g2']);
  });

  it('keeps the mask of a set deleted from a copy before its reader saw it', () => {
    const session = new MutablePropertyView(null, 'm');
    const after = session.deletePropertySet(1, SET).setOverlay!.after;
    after.masked = true;
    session.restoreSetOverlay(after);
    const fresh = open(false);
    fresh.setOnDemandExtractor(() => []);
    fresh.importMutations(session.exportMutations());
    expect(fresh.isPropertySetDeleted(1, SET)).toBe(true);
  });

  it('restores deleted members of a copied quantity set', () => {
    const session = new MutablePropertyView(null, 'm');
    const after = session.createQuantitySet(1, 'Qto', [{ name: 'Parts', value: 2, quantityType: QuantityType.Count }]).setOverlay!.after;
    if (after.kind !== 'quantity') throw new Error('Expected a quantity set');
    after.entries.push([quantityKey(1, 'Qto', 'Pieces'), { operation: 'DELETE' }]);
    session.restoreSetOverlay(after);
    const fresh = new MutablePropertyView(null, 'm');
    fresh.importMutations(session.exportMutations());
    expect(fresh.getQuantityMutation(1, 'Qto', 'Pieces')).toEqual({ operation: 'DELETE' });
    expect(fresh.getQuantitiesForEntity(1)).toEqual(session.getQuantitiesForEntity(1));
  });

  it.each([
    ['without overlay state', () => undefined],
    ['with overlay state it cannot read', () => ({ before: {}, after: { kind: 'property', entries: 'x' } })],
  ])('replays a record %s from its properties, and still refuses a predefined name', (_what, overlay) => {
    const session = open(false);
    session.createPropertySet(1, 'Pset_New', [{ name: 'A', value: 1, type: PropertyValueType.Integer }]);
    const rows = journalOf(session).map(row => ({ ...row, setOverlay: overlay() as Mutation['setOverlay'] }));
    const fresh = open();
    fresh.applyMutations(rows);
    expect(fresh.getPropertyValue(1, 'Pset_New', 'A')).toBe(1);
    expect(() => open().applyMutations(rows.map(row => ({ ...row, psetName: SET })))).toThrow(/predefined property set/);
  });

  it('refuses a whole new set that would replace a predefined one', () => {
    const session = new MutablePropertyView(null, 'm');
    session.createPropertySet(1, SET, [{ name: 'A', value: 1 }]);
    expect(() => open().importMutations(session.exportMutations())).toThrow(/predefined property set/);
  });
});

describe('replaying a detach beside a predefined set (#14584)', () => {
  /** Recorded before the reader could tell which sets are predefined. */
  const early = (globalId: string) => {
    const view = new MutablePropertyView(null, 'm');
    view.deletePropertySet(1, SET, { globalId });
    view.setProperty(1, 'Pset_Own', 'A', 'a', PropertyValueType.Label);
    return view.exportMutations();
  };
  it.each([
    ['the predefined set', 'g1', ['g1', 'g2']],
    ['the ordinary set', 'g2', ['g1']],
    ['no set of this file', 'elsewhere', ['g1', 'g2']],
  ])('keeps the journal and the read-only set when the selector names %s', (_what, globalId, remaining) => {
    const fresh = open();
    fresh.importMutations(early(globalId));
    expect(fresh.getBasePropertiesForEntity(1).map(set => set.globalId)).toEqual(remaining);
    expect(fresh.getPropertyValue(1, 'Pset_Own', 'A')).toBe('a');
    expect(() => open().deletePropertySet(1, SET, { globalId: 'g1' })).toThrow(/predefined property set/);
  });
});

it('leaves the deletion of a restored element out of the exported journal (#14584)', () => {
  const view = open(false);
  view.deleteEntity(1);
  view.deleteEntity(2);
  view.restoreFromTombstone(1);
  expect(journalOf(view).map(row => [row.type, row.entityId])).toEqual([['DELETE_ENTITY', 2]]);
  expect(view.getMutationCount()).toBe(2);
});
