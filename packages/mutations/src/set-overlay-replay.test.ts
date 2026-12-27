/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Replay of whole-set records from their journaled overlay state (#14584). */
import { describe, expect, it, vi } from 'vitest';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from './mutable-property-view.js';
import { replayPropertyMutation } from './property-replay.js';
import { snapshotOverlay } from './overlay-snapshot.js';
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

  it('keeps the target session set rows when a copied-edit record has after.created === null', () => {
    // Source file has [Note, Keep]; target file has [Note, Keep, Extra], deletes SET, and adds its own SET = [Extra, Custom].
    const session = open(false);
    carry(session, 1, { Note: 'carried' });
    const target = new MutablePropertyView(null, 'm');
    target.setOnDemandExtractor(() => [
      { name: SET, globalId: 'g2', properties: ['Note', 'Keep', 'Extra'].map(name => ({ name, type: PropertyValueType.Label, value: 'base' })) },
    ]);
    target.deletePropertySet(1, SET);
    target.createPropertySet(1, SET, [
      { name: 'Extra', value: 'mine', type: PropertyValueType.Label },
      { name: 'Custom', value: 'typed', type: PropertyValueType.Label, dataType: 'IFCLABEL' },
    ]);
    target.importMutations(session.exportMutations());

    expect(ordinary(target)).toEqual([{ Extra: 'mine', Custom: 'typed', Note: 'carried' }]);
    expect(target.getPropertyValue(1, SET, 'Extra')).toBe('mine');
    expect(target.getPropertyMutation(1, SET, 'Extra')).toMatchObject({ operation: 'SET', value: 'mine' });
    expect(target.getPropertyMutation(1, SET, 'Custom')).toMatchObject({ operation: 'SET', value: 'typed', dataType: 'IFCLABEL' });

    // Editing Extra and undoing it must restore 'mine', not remove Extra.
    const edit = target.setProperty(1, SET, 'Extra', 'later', PropertyValueType.Label);
    expect(edit).toMatchObject({ type: 'UPDATE_PROPERTY', oldValue: 'mine' });
    replayPropertyMutation(target, edit, 'undo', true);
    expect(target.getPropertyValue(1, SET, 'Extra')).toBe('mine');
    expect(ordinary(target)).toEqual([{ Extra: 'mine', Custom: 'typed', Note: 'carried' }]);
  });

  describe.each(['property', 'quantity'] as const)('of a %s set, applied to a target with other values', kind => {
    const write = (view: MutablePropertyView, name: string, value: number) => kind === 'property'
      ? view.setProperty(1, 'P', name, value, PropertyValueType.Real) : view.setQuantity(1, 'P', name, value, QuantityType.Count);
    const create = (view: MutablePropertyView, members: Record<string, number>) => kind === 'property'
      ? view.createPropertySet(1, 'P', Object.entries(members).map(([name, value]) => ({ name, value, type: PropertyValueType.Real })))
      : view.createQuantitySet(1, 'P', Object.entries(members).map(([name, value]) => ({ name, value, quantityType: QuantityType.Count })));
    const edits = (view: MutablePropertyView) => Object.fromEntries(['A', 'B'].map(name => [name,
      (kind === 'property' ? view.getPropertyMutation(1, 'P', name) : view.getQuantityMutation(1, 'P', name))?.value]));
    /** What a reader sees. The file has the set with `A` = 0. */
    const open = () => {
      const view = new MutablePropertyView(null, 'm');
      view.setOnDemandExtractor(() => [{ name: 'P', globalId: 'p', properties: [{ name: 'A', value: 0, type: PropertyValueType.Real }] }]);
      view.setQuantityExtractor(() => [{ name: 'P', globalId: 'p', quantities: [{ name: 'A', value: 0, type: QuantityType.Count }] }]);
      return view;
    };
    const listed = (view: MutablePropertyView) => (kind === 'property'
      ? view.getForEntity(1).map(set => set.properties.map(p => [p.name, p.value]))
      : view.getQuantitiesForEntity(1).map(set => set.quantities.map(q => [q.name, q.value])));
    /** What a copy does after it wrote the set: `A` is deleted, or gets back a value. */
    function adjust(view: MutablePropertyView, members: Record<string, number>, value: number | null): void {
      const after = create(view, members).setOverlay!.after;
      const key = kind === 'property' ? propertyKey(1, 'P', 'A') : quantityKey(1, 'P', 'A');
      after.entries = after.entries.map(([name, row]) => [name, name !== key ? row : value === null ? { operation: 'DELETE' }
        : { operation: 'SET', value, ...(kind === 'property' ? { valueType: PropertyValueType.Real } : { quantityType: QuantityType.Count }) }]) as typeof after.entries;
      view.restoreSetOverlay(after);
    }
    /** The session's edits after its first one, applied where that one has another value. */
    function later(members: Record<string, number>, start = () => new MutablePropertyView(null, 'm')) {
      const session = start(), target = start();
      write(session, 'A', 1);
      const cursor = session.getMutationCount();
      create(session, members);
      write(target, 'A', 9);
      target.applyMutations(session.getMutations(cursor));
      return target;
    }

    it('keeps a member the recorded edit left alone, also through undo and redo', () => {
      // In a set of the file: one that was added in the session is replaced (#14667).
      const target = later({ B: 2 }, open);
      expect(edits(target)).toEqual({ A: 9, B: 2 });
      const { before, after } = target.getMutations().at(-1)!.setOverlay!;
      target.restoreSetOverlay(before);
      expect(edits(target)).toEqual({ A: 9, B: undefined });
      target.restoreSetOverlay(after);
      expect(edits(target)).toEqual({ A: 9, B: 2 });
    });

    it.each([
      ['deletes twice', (view: MutablePropertyView) => { adjust(view, { A: 5, B: 2 }, null); adjust(view, { A: 5, B: 3 }, null); }, { A: undefined, B: 3 }],
      ['puts back', (view: MutablePropertyView) => { write(view, 'A', 1); adjust(view, { A: 5, B: 2 }, 1); }, { A: 1, B: 2 }],
    ])('gives the session a member that a copy %s, from memory and from a file', (_what, edit, expected) => {
      const session = open(), memory = open(), file = open();
      edit(session);
      memory.applyMutations(session.getMutations());
      file.importMutations(session.exportMutations());
      for (const view of [session, memory, file]) {
        expect(edits(view)).toEqual(expected);
        expect(listed(view)).toEqual(listed(session));
      }
    });

    it('shows a reader the kept member', () => {
      const session = open(), target = open();
      write(session, 'A', 1);
      const cursor = session.getMutationCount();
      create(session, { B: 2 });
      write(target, 'A', 9);
      target.applyMutations(session.getMutations(cursor));
      expect(listed(target)).toEqual([[['A', 9], ['B', 2]]]);
      expect(edits(target)).toEqual({ A: 9, B: 2 });
    });

    it('still writes a member that the recorded edit set to the value it had', () => {
      expect(edits(later({ A: 1, B: 2 }))).toEqual({ A: 1, B: 2 });
    });
  });

  it('keeps edits the target already had when its own journal is replayed as well', () => {
    const session = open();
    carry(session, 1, { Note: null });
    const target = open();
    target.setProperty(1, SET, 'Keep', 'mine', PropertyValueType.Label);
    const cursor = target.getMutationCount();
    target.importMutations(session.exportMutations());
    const again = open();
    again.importMutations(target.exportMutations());
    // The copy only names `Keep` to write the whole set, so a third view keeps its own value.
    const other = open();
    other.setProperty(1, SET, 'Keep', 'other', PropertyValueType.Label);
    other.applyMutations(target.getMutations(cursor));
    for (const [view, value] of [[target, 'mine'], [again, 'mine'], [other, 'other']] as const) {
      expect(ordinary(view)).toEqual([{ Keep: value }]);
      expect(view.getPropertyValue(1, SET, 'Keep')).toBe(value);
    }
  });

  describe.each([['memory', false], ['a file', true]] as const)('passed on by a second view, from %s', (_how, file) => {
    const send = (from: MutablePropertyView, cursor: number, to: MutablePropertyView) => file
      ? to.importMutations(JSON.stringify({ mutations: journalOf(from).slice(cursor) })) : to.applyMutations(from.getMutations(cursor));

    it.each(['edited', null])('writes a copied edit (%s) that the second view already had', value => {
      const session = open(false), second = open(false), third = open(false);
      carry(session, 1, { Note: value });
      if (value === null) second.deleteProperty(1, SET, 'Note');
      else second.setProperty(1, SET, 'Note', value, PropertyValueType.Label);
      second.setProperty(1, SET, 'Keep', 'mine', PropertyValueType.Label);
      const cursor = second.getMutationCount();
      send(session, 0, second);
      for (const name of ['Note', 'Keep']) third.setProperty(1, SET, name, 'other', PropertyValueType.Label);
      send(second, cursor, third);
      // The copy wrote `Note` and left `Keep` alone, whatever the second view had.
      expect(ordinary(third)).toEqual([{ ...(value !== null && { Note: value }), Keep: 'other' }]);
      expect(third.getPropertyMutation(1, SET, 'Note')).toMatchObject(value === null ? { operation: 'DELETE' } : { operation: 'SET', value });
      expect(third.getPropertyValue(1, SET, 'Keep')).toBe('other');
    });

    it('does not give the third view a set that the second one created itself', () => {
      const session = open(false), second = open(false), third = open(false);
      carry(session, 1, { Note: 'edited' });
      second.createPropertySet(1, SET, [{ name: 'Keep', value: 'mine' }, { name: 'Own', value: 'mine' }]);
      const cursor = second.getMutationCount();
      send(session, 0, second);
      expect(ordinary(second)).toEqual([{ Note: 'edited', Keep: 'mine', Own: 'mine' }]);
      send(second, cursor, third);
      expect(ordinary(third)).toEqual([{ Note: 'edited', Keep: 'base' }]);
      expect(third.getPropertyValue(1, SET, 'Own')).toBeNull();
    });
  });

  it.each(['property', 'quantity'] as const)('stores a %s set once when only the element number differs', kind => {
    const session = new MutablePropertyView(null, 'm'), target = new MutablePropertyView(null, 'm');
    if (kind === 'property') {
      session.createPropertySet(1, 'P', [{ name: 'A', value: 1 }]);
      session.createPropertySet(1, 'P', [{ name: 'B', value: 2 }]);
      session.deletePropertySet(1, 'P');
    } else {
      session.createQuantitySet(1, 'P', [{ name: 'A', value: 1, quantityType: QuantityType.Count }]);
      session.createQuantitySet(1, 'P', [{ name: 'B', value: 2, quantityType: QuantityType.Count }]);
    }
    target.applyMutations(journalOf(session).map(row => ({ ...row, entityId: 70 })));
    const rows = target.getMutations();
    expect(rows).toHaveLength(session.getMutationCount());
    for (const row of rows) expect(Object.keys(row.setOverlay!).sort()).toEqual(['after', 'before']);
    // A saved snapshot has a limit on the number of its values, so a large replay may not add any.
    const values = (value: unknown): number => value && typeof value === 'object' ? Object.values(value).reduce<number>((sum, item) => sum + values(item), 1) : 1;
    const saved = (view: MutablePropertyView) => values(JSON.parse(snapshotOverlay(view, { sourceContentHash: 'sha256:' + 'a'.repeat(64) })));
    expect(saved(target)).toBe(saved(session));
  });

  it.each([{ before: {}, after: 'x' }, 'x', '', 0, false, null, []])(
    'replays a passed-on record from its own sides when the first ones cannot be read (%j)', recorded => {
    const session = open(false), second = open(false), third = open(false);
    carry(session, 1, { Note: 'edited' });
    second.setProperty(1, SET, 'Keep', 'mine', PropertyValueType.Label);
    const cursor = second.getMutationCount();
    second.importMutations(session.exportMutations());
    const rows = journalOf(second).slice(cursor);
    expect(rows[0].setOverlay!.recorded).toBeDefined();
    third.applyMutations(rows.map(row => ({ ...row, setOverlay: { ...row.setOverlay!, recorded: recorded as never } })));
    expect(ordinary(third)).toEqual([{ Note: 'edited', Keep: 'base' }]);
  });

  it.each([['with', true], ['without', false]])('keeps a member deleted before its set, %s a reader', (_what, reader) => {
    const session = open(false), fresh = reader ? open(false) : new MutablePropertyView(null, 'm');
    session.deleteProperty(1, SET, 'Note');
    session.deletePropertySet(1, SET);
    fresh.importMutations(session.exportMutations());
    const rows = (view: MutablePropertyView) => view.getPropertyMutationsForSet(1, SET).map(([name, row]) => [name, row.operation]);
    expect(rows(fresh)).toEqual(rows(session));
    expect(fresh.isPropertySetDeleted(1, SET)).toBe(true);
  });

  it('does not hide the set of a target when the recorded edit found it deleted', () => {
    const session = open(false);
    session.deletePropertySet(1, SET);
    const cursor = session.getMutationCount();
    session.createPropertySet(1, SET, [{ name: 'New', value: 'n' }]);
    const target = open(false);
    target.applyMutations(session.getMutations(cursor));
    expect(session.isPropertySetDeleted(1, SET)).toBe(true);
    expect(target.isPropertySetDeleted(1, SET)).toBe(false);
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

  it('leaves a file that has only the predefined set as it was', () => {
    const session = open();
    carry(session, 1, { Note: 'edited' });
    const lining = { name: SET, globalId: 'g1', predefined: true as const, properties: [{ name: 'LiningDepth', type: PropertyValueType.Real, value: 0.1 }] };
    const fresh = new MutablePropertyView(null, 'm');
    fresh.setOnDemandExtractor(() => [lining]);
    const before = fresh.getForEntity(1);
    fresh.importMutations(session.exportMutations());
    expect(fresh.getForEntity(1)).toEqual(before);
    expect(before.map(set => [set.globalId, set.predefined])).toEqual([['g1', true]]);
    // The edit has no ordinary set to land on: it is kept, but neither listed nor given a set.
    expect(fresh.getPropertyMutationsForSet(1, SET).map(([name]) => name)).toEqual(['Note']);
    expect(fresh.getPropertyValue(1, SET, 'LiningDepth')).toBe(0.1);
    expect(() => fresh.setProperty(1, SET, 'LiningDepth', 0.2, PropertyValueType.Real)).toThrow(/predefined property set/);
  });

  it('refuses a whole new set that would replace a predefined one', () => {
    const session = new MutablePropertyView(null, 'm');
    session.createPropertySet(1, SET, [{ name: 'A', value: 1 }]);
    expect(() => open().importMutations(session.exportMutations())).toThrow(/predefined property set/);
  });
});

describe('what the readers show after a replay (#14584)', () => {
  const NOTE = { name: 'Note', value: 'old', type: PropertyValueType.Label };
  /** Listing and lookup of the ordinary set, which must agree. */
  function shown(view: MutablePropertyView, names: string[]) {
    const [listed = {}] = ordinary(view);
    for (const name of names) expect([name, view.getPropertyValue(1, SET, name)]).toEqual([name, listed[name] ?? null]);
    return listed;
  }

  it.each([
    ['its own set of that name', [NOTE, { ...NOTE, name: 'Own' }], 'carried', { Note: 'carried', Own: 'old' }],
    ['its own set without that member', [{ ...NOTE, name: 'Own' }], 'carried', { Own: 'old', Note: 'carried' }],
    ['its own set, and the copy deleted the member', [NOTE, { ...NOTE, name: 'Own' }], null, { Own: 'old' }],
    ['only that member, and the copy deleted it', [NOTE], null, {}],
    ['no such set', null, 'carried', { Note: 'carried' }],
    ['no such set, and the copy deleted the member', null, null, {}],
  ])('lists and looks up a copied edit alike on a target with %s', (_what, own, value, expected) => {
    const session = open(false), target = new MutablePropertyView(null, 'm');
    carry(session, 1, { Note: value });
    if (own) target.createPropertySet(1, SET, own);
    const names = ['Note', 'Own'], start = shown(target, names);
    target.importMutations(session.exportMutations());
    expect(shown(target, names)).toEqual(expected);
    const { before, after } = target.getMutations().at(-1)!.setOverlay!;
    target.restoreSetOverlay(before);
    expect(shown(target, names)).toEqual(start);
    target.restoreSetOverlay(after);
    expect(shown(target, names)).toEqual(expected);
  });

  it('lists a copied edit over a set that a later reader finds', () => {
    const session = open(false), target = new MutablePropertyView(null, 'm');
    carry(session, 1, { Note: 'carried' });
    target.importMutations(session.exportMutations());
    target.setOnDemandExtractor(() => [{ name: SET, globalId: 'g2', properties: ['Note', 'Keep'].map(name => ({ ...NOTE, name, value: 'base' })) }]);
    expect(ordinary(target)).toEqual(ordinary(session));
  });

  it('lists a copied edit on a target that deleted the set', () => {
    const session = open(false), target = open(false);
    carry(session, 1, { Note: 'carried' });
    target.deletePropertySet(1, SET);
    target.importMutations(session.exportMutations());
    expect(shown(target, ['Note', 'Keep'])).toEqual({ Note: 'carried' });
  });

  it('refuses a creation that only hides a predefined set', () => {
    const side = { kind: 'property' as const, entityId: 1, setName: SET, created: null, entries: [] };
    const row: Mutation = { id: 'm1', type: 'CREATE_PROPERTY_SET', timestamp: 1, modelId: 'm', entityId: 1, psetName: SET, newValue: [] as never,
      setOverlay: { before: { ...side, masked: false }, after: { ...side, masked: true } } };
    const view = open(), start = view.getForEntity(1);
    expect(() => view.applyMutations([row])).toThrow(/predefined property set/);
    expect(view.getForEntity(1)).toEqual(start);
  });
});

describe('a set whose name starts another set name (#14584)', () => {
  const options = { sourceContentHash: 'sha256:' + 'a'.repeat(64) };
  const saved = (view: MutablePropertyView) => {
    const { properties, quantities } = JSON.parse(snapshotOverlay(view, options)).state;
    return [...properties, ...quantities].map(([, set, member, row]) => [set, member, row.value]);
  };
  type Kind = 'property' | 'quantity';
  const edit = (view: MutablePropertyView, kind: Kind, set: string, name: string, value: number) => kind === 'property'
    ? view.setProperty(1, set, name, value, PropertyValueType.Real) : view.setQuantity(1, set, name, value, QuantityType.Count);
  const create = (view: MutablePropertyView, kind: Kind) => kind === 'property'
    ? view.createPropertySet(1, 'Q', [{ name: 'Length', value: 5, type: PropertyValueType.Real }])
    : view.createQuantitySet(1, 'Q', [{ name: 'Length', value: 5, quantityType: QuantityType.Length }]);
  const BOTH = [['Q:Extra', 'Count', 3], ['Q', 'Length', 5]];

  it.each(['property', 'quantity'] as const)('keeps the owner of a %s edit through replay and a saved snapshot', kind => {
    const session = new MutablePropertyView(null, 'm');
    edit(session, kind, 'Q:Extra', 'Count', 3);
    create(session, kind);
    expect(saved(session)).toEqual(BOTH);
    const fresh = new MutablePropertyView(null, 'm');
    fresh.importMutations(session.exportMutations());
    expect(saved(fresh)).toEqual(BOTH);
  });

  it.each(['property', 'quantity'] as const)('keeps the owner of a %s edit when the shorter set is undone and redone', kind => {
    const view = new MutablePropertyView(null, 'm');
    edit(view, kind, 'Q:Extra', 'Count', 3);
    const { before, after } = create(view, kind).setOverlay!;
    view.restoreSetOverlay(before);
    expect(saved(view)).toEqual(BOTH.slice(0, 1));
    view.restoreSetOverlay(after);
    expect(saved(view)).toEqual(BOTH);
    const deletion = (kind === 'property' ? view.deletePropertySet(1, 'Q') : view.deleteQuantitySet(1, 'Q')).setOverlay!;
    expect(saved(view)).toEqual(BOTH.slice(0, 1));
    view.restoreSetOverlay(deletion.before);
    expect(saved(view)).toEqual(BOTH);
  });

  it('ignores a row of the longer set that an earlier version recorded for the shorter one', () => {
    const session = new MutablePropertyView(null, 'm');
    edit(session, 'quantity', 'Q:Extra', 'Count', 3);
    create(session, 'quantity');
    const rows = journalOf(session);
    const { before, after } = rows[1].setOverlay!;
    for (const side of [before, after]) {
      (side.entries as unknown[]).unshift([quantityKey(1, 'Q', 'Extra:Count'), { operation: 'SET', value: 3, quantityType: QuantityType.Count }]);
      Object.assign(side, { ownRows: undefined }); // Not recorded then.
    }
    const fresh = new MutablePropertyView(null, 'm');
    fresh.applyMutations(rows);
    expect(saved(fresh)).toEqual(BOTH);
  });
});

describe('malformed rows in the recorded state of a set (#14584)', () => {
  /** Replay one record whose own `newValue` is fine, with the given state after it. */
  function load(type: 'CREATE_PROPERTY_SET' | 'CREATE_QUANTITY', newValue: unknown, created: object | null, entries: unknown[], earlier: unknown[] = []) {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const side = { kind: type === 'CREATE_QUANTITY' ? 'quantity' : 'property', entityId: 7, setName: 'Set', masked: false };
    const view = new MutablePropertyView(null, 'm');
    try {
      view.importMutations(JSON.stringify({ mutations: [{
        id: 'm1', type, timestamp: 1, modelId: 'm', entityId: 7, psetName: 'Set', newValue,
        setOverlay: { before: { ...side, created: null, entries: earlier }, after: { ...side, created, entries } },
      }] }));
      return { view, warnings: warn.mock.calls.map(([text]) => String(text)) };
    } finally { warn.mockRestore(); }
  }
  const good = { operation: 'SET', value: 'g', valueType: PropertyValueType.Label };

  const LABEL = PropertyValueType.Label, REFUSED = '[applyMutations] Ignored the recorded state of set "Set": a row or member is malformed';

  it.each([
    ['a value that is none', null, { operation: 'SET', value: { not: 'a value' } }],
    ['an unknown type', null, { operation: 'SET', value: 'x', valueType: 99 }],
    ['an edit that is none', null, null],
    ['a rename origin that is none', null, { ...good, renamedFrom: { psetName: 'Set', property: { name: 'Old', value: {} } } }],
    ['record ids that are none', null, { operation: 'DELETE', renameRemoval: 'member', removedIds: ['1'] }],
    ['a created member that is none', 'text', null],
    ['a created member without a readable value', { name: 'Bad', value: {} }, null],
  ])('replays a property set from its own rows beside %s', (_what, member, edit) => {
    const { view, warnings } = load('CREATE_PROPERTY_SET', [{ name: 'Good', value: 'g', type: LABEL }],
      { name: 'Set', globalId: 'g', properties: [...(member ? [member] : []), { name: 'Good', value: 'other', type: LABEL }] },
      [...(member ? [] : [[propertyKey(7, 'Set', 'Bad'), edit]]), [propertyKey(7, 'Set', 'Good'), { ...good, value: 'other' }]]);
    expect(view.getForEntity(7).map(set => set.properties.map(p => [p.name, p.value]))).toEqual([[['Good', 'g']]]);
    expect(view.getPropertyMutationsForSet(7, 'Set')).toEqual([['Good', good]]);
    expect(warnings).toContain(REFUSED);
  });

  it.each([
    ['a value that is no number', null, { operation: 'SET', value: 'wide' }],
    ['an unknown type', null, { operation: 'SET', value: 1, quantityType: 99 }],
    ['an unknown operation', null, { operation: 'ADD', value: 1 }],
    ['a created member that is none', { name: 'Bad', value: 'wide', type: 0 }, null],
  ])('replays a quantity set from its own rows beside %s', (_what, member, edit) => {
    const { view, warnings } = load('CREATE_QUANTITY', [{ name: 'Good', value: 2, quantityType: QuantityType.Area }],
      { name: 'Set', quantities: [...(member ? [member] : []), { name: 'Good', value: 3, type: QuantityType.Area }] },
      [...(member ? [] : [[quantityKey(7, 'Set', 'Bad'), edit]]), [quantityKey(7, 'Set', 'Good'), { operation: 'SET', value: 3, quantityType: QuantityType.Area }]]);
    expect(view.getQuantitiesForEntity(7)).toEqual([{ name: 'Set', quantities: [{ name: 'Good', value: 2, type: QuantityType.Area }] }]);
    expect(view.getQuantityMutation(7, 'Set', 'Bad')).toBeUndefined();
    expect(view.getQuantityMutation(7, 'Set', 'Good')).toMatchObject({ operation: 'SET', value: 2 });
    expect(warnings).toContain(REFUSED);
  });

  it.each([[null], ['text'], [[propertyKey(7, 'Set', 'Other')]], [[{ toString: null }, good]], [[propertyKey(7, 'Set', 'Other'), { operation: 'SET', value: {} }]]])(
    'replays a record from its own rows when its earlier state has the entry %j', entry => {
    const { view, warnings } = load('CREATE_PROPERTY_SET', [{ name: 'Good', value: 'g', type: LABEL }],
      { name: 'Set', globalId: 'g', properties: [{ name: 'Good', value: 'other', type: LABEL }] },
      [[propertyKey(7, 'Set', 'Good'), { ...good, value: 'other' }]], [entry]);
    expect(view.getPropertyMutationsForSet(7, 'Set')).toEqual([['Good', good]]);
    expect(warnings).toContain(REFUSED);
  });

  it('keeps an edit of the target that a malformed row names', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const session = new MutablePropertyView(null, 'm'), target = new MutablePropertyView(null, 'm');
    // Both show the set of the file, so the new set keeps `A` and its row is in the record.
    for (const view of [session, target]) view.setOnDemandExtractor(() => [{ name: 'P', globalId: 'p', properties: [{ name: 'A', value: 0, type: PropertyValueType.Real }] }]);
    target.setProperty(1, 'P', 'A', 9, PropertyValueType.Real);
    session.setProperty(1, 'P', 'A', 9, PropertyValueType.Real);
    const cursor = session.getMutationCount();
    session.createPropertySet(1, 'P', [{ name: 'B', value: 2, type: PropertyValueType.Real }]);
    const rows = journalOf(session).slice(cursor);
    (rows[0].setOverlay!.after.entries.find(([key]) => key === propertyKey(1, 'P', 'A'))![1] as { value: unknown }).value = {};
    target.applyMutations(rows);
    warn.mockRestore();
    expect(['A', 'B'].map(name => target.getPropertyValue(1, 'P', name))).toEqual([9, 2]);
    expect(target.getForEntity(1).map(set => set.properties.map(p => [p.name, p.value]))).toEqual([[['A', 9], ['B', 2]]]);
  });

  it('keeps everything a renamed member carries', () => {
    const session = open(false);
    session.renameProperty([1], { psetName: SET, propName: 'Note' }, { psetName: SET, propName: 'Remark' });
    const rows = session.getPropertyMutationsForSet(1, SET);
    const after = session.createPropertySet(2, SET, [{ name: 'Remark', value: 'base' }], true).setOverlay!.after;
    if (after.kind !== 'property') throw new Error('Expected a property set');
    after.created = null;
    after.entries = rows.map(([name, row]) => [propertyKey(2, SET, name), { ...row }]);
    session.restoreSetOverlay(after);
    const fresh = open(false);
    fresh.importMutations(session.exportMutations());
    expect(fresh.getPropertyMutationsForSet(2, SET)).toEqual(session.getPropertyMutationsForSet(2, SET));
    expect(ordinary(fresh, 2)).toEqual(ordinary(session, 2));
    expect(ordinary(session, 2)).toEqual([{ Remark: 'base', Keep: 'base' }]);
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

  it.each([
    ['not the predefined set, which stays', 'g1', []],
    ['the ordinary set', 'g2', [['pset-deleted', 'g2']]],
    ['a set this reader does not list', 'elsewhere', [['pset-deleted', 'elsewhere']]],
  ])('lists as deleted: %s', (_what, globalId, deleted) => {
    const deletions = (view: MutablePropertyView) => view.getEffectiveChanges(1)
      .filter(change => change.kind === 'pset-deleted').map(change => [change.kind, change.setGlobalId]);
    const fresh = open();
    fresh.importMutations(early(globalId));
    expect(deletions(fresh)).toEqual(deleted);
    // The reader may also arrive after the journal.
    const late = new MutablePropertyView(null, 'm');
    late.importMutations(early(globalId));
    expect(deletions(late)).toEqual([['pset-deleted', globalId]]);
    late.setOnDemandExtractor(() => open().getBasePropertiesForEntity(1));
    expect(deletions(late)).toEqual(deleted);
    // The journal itself still carries the selector.
    expect(journalOf(fresh).map(row => row.setGlobalId)).toContain(globalId);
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
