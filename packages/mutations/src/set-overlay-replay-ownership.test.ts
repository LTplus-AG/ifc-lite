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

describe('a row of another set that has the same joined name', () => {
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

describe('a recorded change whose joined name another set can have', () => {
  type Kind = 'property' | 'quantity';
  const read = (view: MutablePropertyView, kind: Kind) => (kind === 'property' ? properties : quantities)(view);
  /** A copy: write the set, then change its rows; null deletes. */
  function copied(kind: Kind, set: string, members: Record<string, number>, edits: Record<string, number | null>): string {
    const session = new MutablePropertyView(null, 'm'), rows = Object.entries(members);
    const { after } = (kind === 'property' ? session.createPropertySet(1, set, rows.map(([name, value]) => ({ name, value, type })))
      : session.createQuantitySet(1, set, rows.map(([name, value]) => ({ name, value, quantityType })))).setOverlay!;
    const next = new Map<string, unknown>(after.entries);
    for (const [name, value] of Object.entries(edits)) next.set(`1:${set}:${name}`, value === null ? { operation: 'DELETE' } : { operation: 'SET', value, valueType: type, quantityType });
    after.entries = [...next] as typeof after.entries;
    session.restoreSetOverlay(after);
    return session.exportMutations();
  }
  const other = { name: 'Q:X', globalId: 'g' };
  const install = (view: MutablePropertyView) => {
    view.setOnDemandExtractor(() => [{ ...other, properties: [{ name: 'A', value: 9, type }] }]);
    view.setQuantityExtractor(() => [{ ...other, quantities: [{ name: 'A', value: 9, type: quantityType }] }]);
  };

  it.each([['property', 'late'], ['property', 'before'], ['quantity', 'late'], ['quantity', 'before']] as const)(
    'does not touch the %s of a set that a reader installed %s finds', (kind, when) => {
      const target = new MutablePropertyView(null, 'm'), shown = { 'Q:X': { A: 9 }, Q: { B: 2 } };
      if (when === 'before') install(target);
      target.importMutations(copied(kind, 'Q', { B: 2 }, { 'X:A': null }));
      install(target);
      expect(read(target, kind)).toEqual(shown);
      expect(target.getEffectiveChanges(1)).toEqual([{ entityId: 1, kind: kind === 'property' ? 'pset-added' : 'qset-added', setName: 'Q' }]);
      const { before, after } = target.getMutations().at(-1)!.setOverlay!;
      target.restoreSetOverlay(before);
      expect(read(target, kind)).toEqual({ 'Q:X': { A: 9 } });
      target.restoreSetOverlay(after);
      expect(read(target, kind)).toEqual(shown);
    });

  it.each([['no', false], ['an empty', true]] as const)('does not hide a quantity that only the provider of an export finds, with %s reader', (_what, empty) => {
    const target = new MutablePropertyView(null, 'm');
    if (empty) target.setQuantityExtractor(() => []);
    target.importMutations(copied('quantity', 'Q', { B: 2 }, { 'X:A': null }));
    const listed = target.getQuantitiesForEntity(1, () => [{ ...other, quantities: [{ name: 'A', value: 9, type: quantityType }] }]);
    expect(listed.map(set => [set.name, set.quantities.map(q => [q.name, q.value])])).toEqual([['Q:X', [['A', 9]]], ['Q', [['B', 2]]]]);
  });

  it('names no deletion in a property set that has no member left', () => {
    const target = new MutablePropertyView(null, 'm');
    target.setOnDemandExtractor(() => [{ ...other, properties: [{ name: 'C', value: 3, type }] }]);
    target.deleteProperty(1, 'Q:X', 'C');
    const changes = target.getEffectiveChanges(1);
    target.importMutations(copied('property', 'Q', { B: 2 }, { 'X:A': null }));
    expect(target.getEffectiveChanges(1)).toHaveLength(changes.length + 1);
    expect(target.getEffectiveChanges(1)).toEqual(expect.arrayContaining([...changes, { entityId: 1, kind: 'pset-added', setName: 'Q' }]));
  });

  it.each([['property', 'Q', 'X:A'], ['quantity', 'Q', 'X:A'], ['property', 'Q:Extra', 'A'], ['quantity', 'Q:Extra', 'A']] as const)(
    'gives the copied %s values of %s with the member %s, and passes the record on (#14841)', (kind, set, member) => {
      const members = { [member]: 4, B: 2 }, journal = copied(kind, set, members, { [member]: 7, B: null });
      const target = open({ Other: { A: 1 } }), next = open({});
      const row = (view: MutablePropertyView) => (kind === 'property' ? view.getPropertyMutation(1, set, member) : view.getQuantityMutation(1, set, member))?.value;
      target.importMutations(journal);
      expect(read(target, kind)).toEqual({ Other: { A: 1 }, [set]: members });
      const { before, after } = target.getMutations().at(-1)!.setOverlay!;
      target.restoreSetOverlay(before);
      expect(read(target, kind)).toEqual({ Other: { A: 1 } });
      target.restoreSetOverlay(after);
      expect(read(target, kind)).toEqual({ Other: { A: 1 }, [set]: members });
      expect(row(target)).toBe(7);
      next.importMutations(target.exportMutations());
      expect(read(next, kind)).toEqual({ [set]: members });
      expect(row(next)).toBe(7);
    });
});

describe.each(['property', 'quantity'] as const)('a copied %s set beside the same joined name gives the values of the copy (#14841)', kind => {
  const create = (view: MutablePropertyView, set: string, members: Record<string, number>) => {
    const rows = Object.entries(members);
    return (kind === 'property' ? view.createPropertySet(1, set, rows.map(([name, value]) => ({ name, value, type })))
      : view.createQuantitySet(1, set, rows.map(([name, value]) => ({ name, value, quantityType })))).setOverlay!.after;
  };
  const key = '1:Q:X:A', read = kind === 'property' ? properties : quantities;

  it('when the copy adjusts a member that the set was not created with', () => {
    const session = new MutablePropertyView(null, 'm'), target = new MutablePropertyView(null, 'm');
    create(session, 'Q', { 'X:A': 3 });
    const after = create(session, 'Q:X', {});
    after.entries = [...new Map<string, unknown>([[key, { operation: 'SET', value: 50, valueType: type, quantityType }]])] as typeof after.entries;
    if (after.created && 'properties' in after.created) after.created.properties = [{ name: 'A', value: 50, type }];
    else if (after.created) after.created.quantities = [{ name: 'A', value: 50, type: quantityType }];
    session.restoreSetOverlay(after);
    target.importMutations(session.exportMutations());
    expect(read(target)).toEqual({ Q: { 'X:A': 3 }, 'Q:X': { A: 50 } });
    expect(read(target)).toEqual(read(session));
  });

  it('when the member was already deleted before', () => {
    const session = new MutablePropertyView(null, 'm'), target = new MutablePropertyView(null, 'm');
    for (const value of [9, 5]) {
      const after = create(session, 'Q', { 'X:A': value });
      after.entries = [[key, { operation: 'DELETE' }]] as typeof after.entries;
      if (after.created && 'properties' in after.created) after.created.properties = [];
      else if (after.created) after.created.quantities = [];
      session.restoreSetOverlay(after);
    }
    target.importMutations(session.exportMutations());
    expect(read(target)).toEqual({ Q: {} });
    expect(read(target)).toEqual(read(session));
  });
});

describe.each(['property', 'quantity'] as const)('a %s record that carries a row with a colon along', kind => {
  const read = kind === 'property' ? properties : quantities;
  /** A copy whose rows edit a set of the file: the session itself has none of this name. */
  const copy = (view: MutablePropertyView, members: Record<string, number>) => {
    const rows = Object.entries(members);
    const after = (kind === 'property' ? view.createPropertySet(1, 'Q', rows.map(([name, value]) => ({ name, value, type })))
      : view.createQuantitySet(1, 'Q', rows.map(([name, value]) => ({ name, value, quantityType })))).setOverlay!.after;
    after.created = null;
    view.restoreSetOverlay(after);
  };

  it('keeps the row, as it does without a colon', () => {
    const session = new MutablePropertyView(null, 'm'), target = new MutablePropertyView(null, 'm');
    copy(session, { 'X:A': 5 });
    copy(session, { A: 3 });
    target.importMutations(session.exportMutations());
    expect(read(target)).toEqual({ Q: { 'X:A': 5, A: 3 } });
  });
});

it('still replays a copied quantity set beside an edit of a set that starts like it', () => {
  const session = new MutablePropertyView(null, 'm'), target = new MutablePropertyView(null, 'm');
  session.setQuantity(1, 'Q:X', 'A', 9, quantityType);
  const { after } = session.createQuantitySet(1, 'Q', [{ name: 'B', value: 2, quantityType }]).setOverlay!;
  after.entries = after.entries.map(([key, row]) => [key, key === '1:Q:B' ? { ...row, value: 7 } : row]) as typeof after.entries;
  if (after.created && 'quantities' in after.created) after.created.quantities[0].value = 7;
  session.restoreSetOverlay(after);
  target.importMutations(session.exportMutations());
  expect(target.getQuantityMutation(1, 'Q', 'B')?.value).toBe(7);
  expect(quantities(target)).toMatchObject({ 'Q:X': { A: 9 } });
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
