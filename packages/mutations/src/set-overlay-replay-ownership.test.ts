/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What a replayed whole-set record may touch, and what it needs from its target (#14584). */
import { describe, expect, it } from 'vitest';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { applyMutationsBatch, type MutationApplyTarget } from './apply-mutations.js';
import { MutablePropertyView } from './mutable-property-view.js';
import { propertyKey, quantityKey, type Mutation, type SetOverlaySnapshot } from './types.js';

const type = PropertyValueType.Real, quantityType = QuantityType.Count;
/** A view of a file with these sets, as property and as quantity sets. */
function open(file: Record<string, Record<string, number>>): MutablePropertyView {
  const view = new MutablePropertyView(null, 'm');
  const sets = Object.entries(file).map(([name, members]) => ({ name, globalId: `g-${name}`, members: Object.entries(members) }));
  view.setOnDemandExtractor(() => sets.map(({ members, ...set }) => ({ ...set, properties: members.map(([name, value]) => ({ name, value, type })) })));
  view.setQuantityExtractor(() => sets.map(({ members, ...set }) => ({ ...set, quantities: members.map(([name, value]) => ({ name, value, type: quantityType })) })));
  return view;
}
const properties = (view: MutablePropertyView, id = 1) => Object.fromEntries(view.getForEntity(id).map(set => [set.name, Object.fromEntries(set.properties.map(p => [p.name, p.value]))]));
const quantities = (view: MutablePropertyView, id = 1) => Object.fromEntries(view.getQuantitiesForEntity(id).map(set => [set.name, Object.fromEntries(set.quantities.map(q => [q.name, q.value]))]));

describe('a row of another set that has the same key', () => {
  it('stays when the deletion of a property set names it, also through undo and redo', () => {
    const session = open({ P: { 'Extra:A': 5 } }), target = open({ 'P:Extra': { A: 1 } });
    session.deletePropertySet(1, 'P');
    target.setProperty(1, 'P:Extra', 'A', 9, type);
    target.importMutations(session.exportMutations());
    const { before, after } = target.getMutations().at(-1)!.setOverlay!;
    for (const side of [null, before, after]) {
      if (side) target.restoreSetOverlay(side);
      expect(properties(target)).toEqual({ 'P:Extra': { A: 9 } });
      expect(target.getPropertyValue(1, 'P:Extra', 'A')).toBe(9);
    }
  });

  it.each([['property', 9], ['property', 1], ['quantity', 9], ['quantity', 1]] as const)('stays when a copied %s set records its deletion (value %i)', (kind, value) => {
    const session = new MutablePropertyView(null, 'm'), target = open({ 'P:Extra': { A: 1 } });
    const record = kind === 'property' ? session.createPropertySet(1, 'P', [{ name: 'B', value: 2, type }])
      : session.createQuantitySet(1, 'P', [{ name: 'B', value: 2, quantityType }]);
    const after = record.setOverlay!.after;
    after.entries = [...after.entries, ['1:P:Extra:A', { operation: 'DELETE' }]] as typeof after.entries;
    session.restoreSetOverlay(after);
    // The value of the file means that the target has no edit of its own.
    if (value === 1) expect(target.hasPendingChanges()).toBe(false);
    else if (kind === 'property') target.setProperty(1, 'P:Extra', 'A', 9, type);
    else target.setQuantity(1, 'P:Extra', 'A', 9, quantityType);
    target.importMutations(session.exportMutations());
    expect((kind === 'property' ? properties : quantities)(target)).toEqual({ 'P:Extra': { A: value }, P: { B: 2 } });
    const edit = kind === 'property' ? target.getPropertyMutation(1, 'P:Extra', 'A') : target.getQuantityMutation(1, 'P:Extra', 'A');
    expect(edit?.value).toBe(value === 1 ? undefined : value);
  });
});

it('writes only the recorded quantities where a changed row may be one of another set', () => {
  const session = new MutablePropertyView(null, 'm');
  const { after } = session.createQuantitySet(1, 'P', [{ name: 'Extra:A', value: 4, quantityType }, { name: 'B', value: 2, quantityType }]).setOverlay!;
  if (after.kind !== 'quantity') throw new Error('Expected a quantity set');
  after.entries = after.entries.map(([key, row]) => [key, { ...row, value: 7 }]);
  after.created!.quantities.forEach(member => { member.value = 7; });
  session.restoreSetOverlay(after);
  const journal = session.exportMutations(), alone = open({}), beside = open({ 'P:Extra': { A: 1 } });
  alone.importMutations(journal);
  expect(quantities(alone)).toEqual({ P: { 'Extra:A': 7, B: 7 } });
  beside.importMutations(journal);
  expect(quantities(beside).P).toEqual({ 'Extra:A': 4, B: 2 });
  // Passed on, the record still says what the first session did.
  const next = open({});
  next.importMutations(beside.exportMutations());
  expect(quantities(next)).toEqual({ P: { 'Extra:A': 7, B: 7 } });
});

it.each([['property', 'late'], ['property', 'before'], ['quantity', 'late'], ['quantity', 'before']] as const)(
  'does not touch the %s of another set that a reader installed %s finds', (kind, when) => {
    const session = new MutablePropertyView(null, 'm'), target = new MutablePropertyView(null, 'm');
    const record = kind === 'property' ? session.createPropertySet(1, 'Q', [{ name: 'B', value: 2, type }])
      : session.createQuantitySet(1, 'Q', [{ name: 'B', value: 2, quantityType }]);
    const { after } = record.setOverlay!;
    after.entries = [...after.entries, ['1:Q:X:A', { operation: 'DELETE' }]] as typeof after.entries;
    session.restoreSetOverlay(after);
    const install = () => {
      target.setOnDemandExtractor(() => [{ name: 'Q:X', globalId: 'g', properties: [{ name: 'A', value: 9, type }] }]);
      target.setQuantityExtractor(() => [{ name: 'Q:X', globalId: 'g', quantities: [{ name: 'A', value: 9, type: quantityType }] }]);
    };
    const shown = { 'Q:X': { A: 9 }, Q: { B: 2 } };
    if (when === 'before') install();
    target.importMutations(session.exportMutations());
    if (when === 'late') {
      // An export brings its own reader.
      const listed = target.getQuantitiesForEntity(1, () => [{ name: 'Q:X', globalId: 'g', quantities: [{ name: 'A', value: 9, type: quantityType }] }]);
      if (kind === 'quantity') expect(listed.map(set => set.quantities.map(q => q.value))).toEqual([[9], [2]]);
      install();
    }
    expect((kind === 'property' ? properties : quantities)(target)).toEqual(shown);
    expect(target.getEffectiveChanges(1)).toEqual([{ entityId: 1, kind: kind === 'property' ? 'pset-added' : 'qset-added', setName: 'Q' }]);
    const { before, after: redo } = target.getMutations().at(-1)!.setOverlay!;
    target.restoreSetOverlay(before);
    expect((kind === 'property' ? properties : quantities)(target)).toEqual({ 'Q:X': { A: 9 } });
    target.restoreSetOverlay(redo);
    expect((kind === 'property' ? properties : quantities)(target)).toEqual(shown);
  });

describe('a record that cannot be used as it is', () => {
  it('replays from its own rows when its two sides name different elements', () => {
    const side = (entityId: number, name: string, created: boolean): SetOverlaySnapshot => ({
      kind: 'property', entityId, setName: 'P', masked: false, entries: [[propertyKey(entityId, 'P', name), { operation: 'SET', value: 3, valueType: type }]],
      created: created ? { name: 'P', globalId: 'x', properties: [{ name, value: 3, type }] } : null,
    });
    const target = open({ P: { B: 0 } });
    target.setProperty(10, 'P', 'B', 9, type);
    target.applyMutations([{ id: 'm1', type: 'CREATE_PROPERTY_SET', timestamp: 1, modelId: 'm', entityId: 10, psetName: 'P',
      newValue: [{ name: 'C', value: 3, type }] as never, setOverlay: { before: side(1, 'AB', false), after: side(10, 'C', true) } }]);
    expect(properties(target, 10)).toEqual({ P: { B: 9, C: 3 } });
    expect(target.getPropertyValue(10, 'P', 'B')).toBe(9);
  });

  it('lists the set of a quantity record that left none', () => {
    const side = { kind: 'quantity' as const, entityId: 1, setName: 'Q', masked: false, created: null };
    const target = new MutablePropertyView(null, 'm');
    target.applyMutations([{ id: 'm1', type: 'CREATE_QUANTITY', timestamp: 1, modelId: 'm', entityId: 1, psetName: 'Q',
      newValue: [{ name: 'Count', value: 3, quantityType }] as never,
      setOverlay: { before: { ...side, entries: [] }, after: { ...side, entries: [[quantityKey(1, 'Q', 'Count'), { operation: 'SET', value: 3, quantityType }]] } } }]);
    expect(quantities(target)).toEqual({ Q: { Count: 3 } });
    expect(target.getQuantityMutation(1, 'Q', 'Count')?.value).toBe(3);
  });
});

it.each(['property', 'quantity'] as const)('lists a copied %s edit on a target that cannot say which sets it shows', kind => {
  const session = open({ P: { A: 0 } }), view = new MutablePropertyView(null, 'm');
  const after = (kind === 'property' ? session.createPropertySet(1, 'P', [{ name: 'A', value: 5, type }], true)
    : session.createQuantitySet(1, 'P', [{ name: 'A', value: 5, quantityType }])).setOverlay!.after;
  after.created = null;
  session.restoreSetOverlay(after);
  // An adapter of a host: only what `MutationApplyTarget` requires, and `restoreSetOverlay`.
  const optional = ['getForEntity', 'getQuantitiesForEntity', 'getPropertyMutation', 'getQuantityMutation'];
  const adapter = new Proxy(view, { get: (inner, name) => {
    if (optional.includes(String(name))) return undefined;
    const member: unknown = Reflect.get(inner, name, inner);
    return typeof member === 'function' ? member.bind(inner) : member;
  } }) as MutationApplyTarget;
  const rows: Mutation[] = JSON.parse(session.exportMutations()).mutations;
  applyMutationsBatch(adapter, rows, () => false, () => {}, () => {});
  expect((kind === 'property' ? properties : quantities)(view)).toEqual({ P: { A: 5 } });
  if (kind === 'property') expect(view.getPropertyValue(1, 'P', 'A')).toBe(5);
});
