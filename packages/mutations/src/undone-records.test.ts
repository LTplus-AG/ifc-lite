/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What the journal and its replay hold after an undo or redo that names its record, and after removals (#14640). */
import { describe, expect, it } from 'vitest';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from './mutable-property-view.js';
import { restoreOverlay, snapshotOverlay } from './overlay-snapshot.js';
import { replayPropertyMutation } from './property-replay.js';
import { replayQuantityMutation } from './quantity-replay.js';
import type { Mutation } from './types.js';

const PSET = 'Pset_A', WALL = 1, { Label, Real, Integer } = PropertyValueType, { Length } = QuantityType;
const FILE = [
  { name: 'Note', type: Label, value: 'good' },
  { name: 'Gap', type: Real, value: 20, unit: 'MILLIMETRE', dataType: 'IFCLENGTHMEASURE' },
  { name: 'Range', type: PropertyValueType.String, value: '1 .. 9', values: ['1', '9'], structure: 'bounded' as const },
];

/** `ids`: the properties know their record, as those of a file do. `onRead` counts the reads of the file's quantities. */
function open({ ids = true, quantities = 2, onRead = () => {} } = {}): MutablePropertyView {
  const view = new MutablePropertyView(null, 'm');
  view.setExpressIdWatermark(10);
  view.setOnDemandExtractor(id => id !== WALL ? [] : [{ name: PSET, globalId: 'p', properties: FILE.map((property, i) => ({ ...property, ...(ids && { expressId: 100 + i }) })) }]);
  view.setQuantityExtractor(id => {
    onRead();
    return id !== WALL ? [] : ['Q', 'Q:Extra'].map(name => ({ name, globalId: name, quantities: Array.from({ length: quantities }, (_, i) => ({ name: `N${i}`, type: Length, value: 1 })) }));
  });
  return view;
}
const journal = (view: MutablePropertyView): Mutation[] => JSON.parse(view.exportMutations()).mutations;
const shown = (view: MutablePropertyView) => structuredClone([view.getForEntity(WALL).map(set => set.properties),
  view.getQuantitiesForEntity(WALL).map(set => [set.name, set.quantities.map(({ name, value }) => [name, value])])]);
/** The session, and both ways to replay it, show the same. */
function expectReplay(view: MutablePropertyView, when = ''): void {
  const exported = open(), records = open();
  exported.importMutations(view.exportMutations());
  records.applyMutations(view.getMutations());
  expect(shown(exported), `exported journal ${when}`).toEqual(shown(view));
  expect(shown(records), `records of the view ${when}`).toEqual(shown(view));
}
const property = (view: MutablePropertyView, row: Mutation, direction: 'undo' | 'redo') => replayPropertyMutation(view, row, direction, true);
const names = (view: MutablePropertyView) => view.getForEntity(WALL).flatMap(set => set.properties.map(p => p.name));

describe('undo and redo of an edit of a renamed property', () => {
  const rename = (view: MutablePropertyView, propName: string) => view.renameProperty([WALL], { psetName: PSET, propName }, { psetName: PSET, propName: 'Moved' });

  it.each([true, false])('redoes its deletion, with record numbers: %s', ids => {
    const view = open({ ids });
    rename(view, 'Note');
    const deletion = view.deleteProperty(WALL, PSET, 'Moved')!;
    property(view, deletion, 'undo');
    expect(names(view)).toContain('Moved');
    expectReplay(view, 'after the undo');
    property(view, deletion, 'redo');
    expect(names(view)).toEqual(['Gap', 'Range']);
    expectReplay(view, 'after the redo');
  });

  it('keeps the removal of its unit', () => {
    const view = open();
    rename(view, 'Gap');
    view.setProperty(WALL, PSET, 'Moved', 1, Real, 'METRE');
    const edit = view.setProperty(WALL, PSET, 'Moved', 5, Real, null), after = shown(view);
    const unit = () => view.getForEntity(WALL)[0].properties.find(p => p.name === 'Moved')?.unit;
    expect(unit()).toBe('MILLIMETRE');
    expectReplay(view);
    property(view, edit, 'undo');
    expect(unit()).toBe('METRE');
    expectReplay(view, 'after the undo');
    property(view, edit, 'redo');
    expect(shown(view)).toEqual(after);
    expectReplay(view, 'after the redo');
  });

  it.each(['Range', 'Gap'])('brings back the whole row, not only the value: %s', name => {
    const view = open();
    rename(view, name);
    const row = structuredClone(view.getPropertyMutation(WALL, PSET, 'Moved')), before = shown(view);
    const edit = view.setProperty(WALL, PSET, 'Moved', 'text', Label);
    const edited = structuredClone(view.getPropertyMutation(WALL, PSET, 'Moved'));
    property(view, edit, 'undo');
    expect(view.getPropertyMutation(WALL, PSET, 'Moved')).toEqual(row);
    expect(shown(view)).toEqual(before);
    property(view, edit, 'redo');
    expect(view.getPropertyMutation(WALL, PSET, 'Moved')).toEqual(edited);
  });
});

describe('edits undone or redone in another order', () => {
  const EDITS = {
    property: { write: (view: MutablePropertyView, value: number) => view.setProperty(WALL, PSET, 'Count', value, Integer), replay: replayPropertyMutation,
      read: (view: MutablePropertyView) => view.getPropertyValue(WALL, PSET, 'Count') },
    quantity: { write: (view: MutablePropertyView, value: number) => view.setQuantity(WALL, 'Q', 'N0', value, Length), replay: replayQuantityMutation,
      read: (view: MutablePropertyView) => view.getQuantitiesForEntity(WALL)[0].quantities[0].value },
  };
  it.each(['property', 'quantity'] as const)('replays what the session shows: %s', kind => {
    const { write, replay, read } = EDITS[kind], view = open();
    write(view, 0);
    const first = write(view, 1), second = write(view, 2);
    const check = (value: number, when: string) => { expect(read(view), when).toBe(value); expectReplay(view, when); };
    replay(view, first, 'undo', true); check(0, 'the first one undone');
    replay(view, second, 'redo', true); check(2, 'the second one redone');
    replay(view, second, 'undo', true); check(1, 'the second one undone');
    replay(view, second, 'redo', true); check(2, 'the second one redone again');
    replay(view, first, 'redo', true); check(1, 'the first one redone');
    replay(view, second, 'redo', true); check(2, 'and the second one after it');
    // The undo of the first one takes the second one with it. Both come back in order.
    replay(view, first, 'undo', true); check(0, 'the first one undone again');
    replay(view, first, 'redo', true); check(1, 'the way back, first');
    replay(view, second, 'redo', true); check(2, 'the way back, second');
    expect(view.getMutations().filter(row => row.undone)).toEqual([]);
  });
});

describe('replayRecord', () => {
  const undone = (view: MutablePropertyView) => view.getMutations().filter(row => row.undone).map(row => row.newValue);
  const write = (view: MutablePropertyView, value: string, name = 'Note', unrecorded = false) => view.setProperty(WALL, PSET, name, value, Label, undefined, unrecorded);

  it('changes no mark when the write fails, and is over then', () => {
    const view = open(), edit = write(view, 'new'), rows = structuredClone(view.getMutations());
    expect(() => view.replayRecord(edit, 'undo', () => { throw new Error('refused'); })).toThrow('refused');
    expect(view.getMutations()).toEqual(rows);
    write(view, 'good', 'Note', true); // compared again, as it does not name its record
    expect(undone(view)).toEqual(['new']);
    expect(() => view.replayRecord(edit, 'redo', () => { throw new Error('refused'); })).toThrow('refused');
    expect(undone(view)).toEqual(['new']);
  });

  it('marks only the record it names when the write makes others', () => {
    const view = open(), other = write(view, 'other', 'Range'), edit = write(view, 'new');
    view.replayRecord(edit, 'undo', () => {
      write(view, 'good', 'Note', true);
      write(view, '1 .. 9', 'Range', true); // would pass for the undo of the other one
    });
    expect(undone(view)).toEqual(['new']);
    // One step of several records names each of them.
    for (const row of [edit, other]) replayPropertyMutation(view, row, 'redo', true);
    expect(undone(view)).toEqual([]);
    view.replayRecord(edit, 'undo', () => {
      replayPropertyMutation(view, edit, 'undo', true); // names it once more
      write(view, 'recorded inside', 'Range');
    });
    expect(undone(view)).toEqual(['new']);
    expect(view.getMutationCount()).toBe(3);
  });

  it('does not take an edit of someone else for the redo', () => {
    const view = open(), edit = write(view, 'mine');
    replayPropertyMutation(view, edit, 'undo', true);
    write(view, 'theirs', 'Note', true); // arrives from a shared room, not recorded
    expect(undone(view)).toEqual(['mine']);
    replayPropertyMutation(view, edit, 'redo', true);
    expect(undone(view)).toEqual([]);
    expect(view.getPropertyValue(WALL, PSET, 'Note')).toBe('mine');
    expectReplay(view);
  });

  it('leaves the comparison to a record that the view does not have', () => {
    const view = open(), edit = write(view, 'new');
    view.replayRecord({ ...edit, id: 'from-elsewhere' }, 'undo', () => write(view, 'good', 'Note', true));
    expect(undone(view)).toEqual(['new']);
  });
});

describe('removals', () => {
  it('takes back a quantity set without the one whose name goes on after a colon', () => {
    const view = open();
    view.setQuantity(WALL, 'Q', 'N0', 5, Length);
    view.setQuantity(WALL, 'Q', 'New', 6, Length);
    view.setQuantity(WALL, 'Q:Extra', 'N0', 7, Length);
    view.removeQuantityMutation(WALL, 'Q');
    const other = open();
    other.setQuantity(WALL, 'Q:Extra', 'N0', 7, Length);
    expect(shown(view)).toEqual(shown(other));
    expect(view.getQuantityMutation(WALL, 'Q:Extra', 'N0')).toEqual(other.getQuantityMutation(WALL, 'Q:Extra', 'N0'));
    expect(journal(view).map(row => row.psetName)).toEqual(['Q:Extra']);
    expectReplay(view);
  });

  it('keeps the deletion of a quantity set of the file, and only that', () => {
    const view = open();
    view.setQuantity(WALL, 'Q', 'N0', 5, Length);
    view.deleteQuantitySet(WALL, 'Q');
    view.createQuantitySet(WALL, 'Q', [{ name: 'New', value: 3, quantityType: Length }]);
    view.removeQuantityMutation(WALL, 'Q');
    expect(shown(view)[1]).toEqual([['Q:Extra', [['N0', 1], ['N1', 1]]]]);
    expectReplay(view);
  });

  it('leaves the number of an added and deleted element free', () => {
    const view = open(), { expressId } = view.createEntity('IfcSlab', ['x']);
    view.deleteEntity(expressId);
    const fresh = open();
    fresh.applyMutations(view.getMutations());
    expect([...fresh.getTombstones()]).toEqual([]);
    expect(fresh.createEntity('IfcSlab', ['y']).expressId).toBe(expressId);
    expect(fresh.isDeleted(expressId)).toBe(false);
  });
});

it('leaves later edits of another set, or of a quantity of that name, in effect when it undoes an edit', () => {
  const view = open(), first = view.setProperty(WALL, PSET, 'N0', 1, Real);
  view.setProperty(WALL, 'Pset_B', 'N0', 2, Real);
  view.setQuantity(WALL, PSET, 'N0', 3, Length);
  property(view, first, 'undo');
  expect(view.getMutations().map(row => Boolean(row.undone))).toEqual([true, false, false]);
  expectReplay(view);
});

it('reads the file once before and once after a write, however many edits there were', () => {
  let reads = 0;
  const count = (edits: number) => {
    const view = open({ quantities: edits, onRead: () => { reads++; } });
    for (let i = 0; i < edits; i++) {
      view.setQuantity(WALL, 'Q', 'New', i, Length);
      view.removeQuantityMutation(WALL, 'Q', 'New');
    }
    reads = 0;
    view.setQuantity(WALL, 'Q', 'New', 1, Length, undefined, true); // Any of the undone edits can be meant.
    return reads;
  };
  expect(count(60)).toBe(count(6));
});

it('refuses a saved session whose undo fields are of the wrong kind', () => {
  const options = { sourceContentHash: 'a'.repeat(64) }, view = open();
  view.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Moved' });
  view.setProperty(WALL, PSET, 'Moved', 5, Real, null);
  view.setProperty(WALL, PSET, 'Note', 'new', Label);
  const saved = snapshotOverlay(view, options), restored = open();
  restoreOverlay(restored, saved, options);
  expect(restored.getMutations()).toEqual(view.getMutations());
  const accepted = Object.entries({
    oldFromFile: 'false', oldUnitFromFile: 'yes', unitFromFile: false, oldValueType: 'Label', oldUnit: 5, oldDataType: 7, unitRemoved: 'no',
  }).filter(([field, value]) => {
    const dto = JSON.parse(saved);
    dto.journal.at(-1)[field] = value;
    try { restoreOverlay(open(), JSON.stringify(dto), options); return true; } catch { return false; }
  }).map(([field]) => field);
  for (const [field, value] of Object.entries({ psetName: 5, sourceId: 'x', property: 'Gap', edited: 'no', unitChanged: 1 })) {
    let found = false;
    const spoiled = JSON.stringify(JSON.parse(saved).journal, (key, item) => {
      if (key === 'renamedFrom') { found = true; return { ...item, [field]: value }; }
      return item;
    });
    expect(found, 'the history holds a source').toBe(true);
    try { restoreOverlay(open(), JSON.stringify({ ...JSON.parse(saved), journal: JSON.parse(spoiled) }), options); accepted.push(`source: ${field}`); } catch { /* refused */ }
  }
  expect(accepted).toEqual([]);
});

it('replays and restores the records of an earlier version as before', () => {
  const row = { timestamp: 1, modelId: 'm', entityId: WALL }, note = { ...row, psetName: PSET, propName: 'Note', valueType: Label };
  const renamedPath = { from: { psetName: PSET, propName: 'Gap' }, to: { psetName: PSET, propName: 'Space' }, operation: 'op' };
  // As written before records named what an undo needs: no `undone`, `rows`, `oldFromFile` or `oldValueType`.
  const records = [
    { ...note, id: 'a', type: 'UPDATE_PROPERTY', oldValue: 'good', newValue: 'one' },
    { ...note, id: 'b', type: 'UPDATE_PROPERTY', oldValue: 'one', newValue: 'two' },
    { ...row, id: 'c', type: 'CREATE_PROPERTY', psetName: PSET, propName: 'Space', propertyRename: true, oldValue: null, newValue: 20, valueType: Real, unit: 'MILLIMETRE', dataType: 'IFCLENGTHMEASURE', renamedPath },
    { ...row, id: 'd', type: 'DELETE_PROPERTY', psetName: PSET, propName: 'Gap', renameRemoval: 'member', oldValue: 20, newValue: null, valueType: Real, unit: 'MILLIMETRE', dataType: 'IFCLENGTHMEASURE', renamedPath },
    { ...row, id: 'e', type: 'UPDATE_QUANTITY', psetName: 'Q', propName: 'N0', oldValue: 1, oldQuantityType: Length, oldUnit: null, newValue: 4, quantityType: Length, unitRemoved: false },
    { ...row, id: 'f', type: 'UPDATE_ATTRIBUTE', attributeName: 'Name', newValue: 'W1' },
    { ...row, id: 'g', type: 'UPDATE_ENTITY_TYPE', newValue: 'IfcSlab', entityType: 'IfcSlab', predefinedType: null },
    { ...row, id: 'h', type: 'DELETE_ENTITY', entityId: 2 },
  ] as Mutation[];
  for (const replay of [(view: MutablePropertyView) => view.applyMutations(records), (view: MutablePropertyView) => view.importMutations(JSON.stringify({ modelId: 'm', exportedAt: 1, mutations: records }))]) {
    const view = open();
    replay(view);
    expect(view.getForEntity(WALL)[0].properties.map(p => [p.name, p.value, p.type, p.unit, p.structure])).toEqual(expect.arrayContaining([
      ['Note', 'two', Label, undefined, undefined], ['Space', 20, Real, 'MILLIMETRE', undefined], ['Range', '1 .. 9', PropertyValueType.String, undefined, 'bounded']]));
    expect(names(view)).toHaveLength(3);
    expect(shown(view)[1]).toEqual([['Q', [['N0', 4], ['N1', 1]]], ['Q:Extra', [['N0', 1], ['N1', 1]]]]);
    expect(view.getAttributeMutationsForEntity(WALL)).toEqual([{ name: 'Name', value: 'W1' }]);
    expect(view.getEntityTypeMutation(WALL)?.newType).toBe('IfcSlab');
    expect([...view.getTombstones()]).toEqual([2]);
    expect(view.getMutationCount()).toBe(records.length);
  }
  // A session saved with such a history opens with it.
  const options = { sourceContentHash: 'b'.repeat(64) }, view = open();
  view.applyMutations(records);
  const dto = JSON.parse(snapshotOverlay(view, options));
  dto.journal = records;
  const restored = open();
  restoreOverlay(restored, JSON.stringify(dto), options);
  expect(shown(restored)).toEqual(shown(view));
  expect(restored.getMutations()).toEqual(records);
});

describe('a record that is undone or redone out of order', () => {
  const unit = (view: MutablePropertyView) => view.getForEntity(WALL)[0].properties.find(p => p.name === 'Moved')?.unit;
  /** A renamed length with `1 METRE`, then 5 without a unit, which keeps the metre. */
  const metres = (view: MutablePropertyView) => {
    view.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Moved' });
    return [view.setProperty(WALL, PSET, 'Moved', 1, Real, 'METRE'), view.setProperty(WALL, PSET, 'Moved', 5, Real)];
  };
  const whole = (view: MutablePropertyView, row: Mutation, direction: 'undo' | 'redo') =>
    view.replayRecord(row, direction, () => view.restoreSetOverlay(row.setOverlay![direction === 'undo' ? 'before' : 'after']));

  it('does not bring back the undone removal of a unit', () => {
    const view = open();
    metres(view);
    const removal = view.setProperty(WALL, PSET, 'Moved', 5, Real, null);
    property(view, removal, 'undo');
    property(view, view.setProperty(WALL, PSET, 'Moved', 6, Real), 'undo');
    expect([view.getPropertyValue(WALL, PSET, 'Moved'), unit(view)]).toEqual([5, 'METRE']);
    expect(view.getMutations().find(row => row.id === removal.id)?.undone).toBe(true);
    expectReplay(view);
  });

  it('keeps the unit that an edit took over from an undone one', () => {
    const view = open(), [first, second] = metres(view);
    property(view, first, 'undo');
    expectReplay(view, 'after the undo of the first');
    property(view, second, 'redo');
    expect([view.getPropertyValue(WALL, PSET, 'Moved'), unit(view)]).toEqual([5, 'METRE']);
    expectReplay(view, 'after the redo of the second');
  });

  it('keeps the measure type that an edit took over from an undone one', () => {
    const view = open();
    view.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Moved' });
    const first = view.setProperty(WALL, PSET, 'Moved', 1, Real, undefined, false, 'IFCREAL'), second = view.setProperty(WALL, PSET, 'Moved', 5, Real);
    property(view, first, 'undo');
    property(view, second, 'redo');
    expect(view.getForEntity(WALL)[0].properties.find(p => p.name === 'Moved')).toMatchObject({ value: 5, dataType: 'IFCREAL', unit: 'MILLIMETRE' });
    expectReplay(view);
  });

  it('brings back every edit that the undo of a set deletion shows again', () => {
    const view = open();
    view.setProperty(WALL, PSET, 'Note', 'first', Label);
    const a = view.setProperty(WALL, PSET, 'Note', 'a', Label);
    view.setProperty(WALL, PSET, 'Range', 'b', Label);
    const before = shown(view), deletion = view.deletePropertySet(WALL, PSET);
    property(view, a, 'undo');
    whole(view, deletion, 'undo');
    expect(shown(view)).toEqual(before);
    expectReplay(view);
  });

  it('brings back every edit that the undo of a quantity set deletion shows again', () => {
    const view = open();
    view.setQuantity(WALL, 'Q', 'N0', 2, Length);
    const a = view.setQuantity(WALL, 'Q', 'N0', 3, Length);
    view.setQuantity(WALL, 'Q', 'N1', 4, Length);
    const before = shown(view), deletion = view.deleteQuantitySet(WALL, 'Q');
    replayQuantityMutation(view, a, 'undo', true);
    whole(view, deletion, 'undo');
    expect(shown(view)).toEqual(before);
    expectReplay(view);
  });
});

describe('an undo that writes nothing, fails, or is nested', () => {
  const undone = (view: MutablePropertyView) => view.getMutations().map(row => row.undone);

  it.each(['named', 'by value'])('deletes a quantity of the file again that was deleted and then set: %s', how => {
    const view = open();
    view.deleteQuantity(WALL, 'Q', 'N0');
    const deleted = shown(view), edit = view.setQuantity(WALL, 'Q', 'N0', 3, Length), set = shown(view);
    if (how === 'named') replayQuantityMutation(view, edit, 'undo', true); else view.deleteQuantity(WALL, 'Q', 'N0', true);
    expect(shown(view)).toEqual(deleted);
    expect(undone(view)).toEqual([undefined, true]);
    expectReplay(view, 'after the undo');
    replayQuantityMutation(view, edit, 'redo', true);
    expect(shown(view)).toEqual(set);
    expect(undone(view)).toEqual([undefined, undefined]);
    expectReplay(view, 'after the redo');
  });

  it('marks nothing when nothing was written', () => {
    const view = open(), edit = view.setProperty(WALL, PSET, 'Note', 'a', Label);
    view.replayRecord(edit, 'undo', () => {});
    expect(undone(view)).toEqual([undefined]);
    // An early history does not say what an edit without an old value replaced: that undo is refused.
    const quantity = view.setQuantity(WALL, 'Q', 'N0', 3, Length), { oldUnit: _, oldQuantityType: _type, ...early } = quantity;
    view.replayRecord(quantity, 'undo', () => replayQuantityMutation(view, { ...early, oldValue: null }, 'undo', true));
    expect(undone(view)).toEqual([undefined, undefined]);
    expectReplay(view);
  });

  it('refuses a second record inside another one, and goes on after a failed write', () => {
    const view = open(), a = view.setProperty(WALL, PSET, 'Note', 'a', Label), b = view.setProperty(WALL, PSET, 'Range', 'b', Label), before = shown(view);
    expect(() => view.replayRecord(a, 'undo', () => property(view, b, 'undo'))).toThrow(/one record at a time/);
    expect(shown(view)).toEqual(before);
    expect(undone(view)).toEqual([undefined, undefined]);
    expect(() => view.replayRecord(a, 'undo', () => { throw new Error('host'); })).toThrow('host');
    expect(undone(view)).toEqual([undefined, undefined]);
    view.replayRecord(a, 'undo', () => property(view, a, 'undo'));
    expect(undone(view)).toEqual([true, undefined]);
    expectReplay(view);
  });

  it('refuses a snapshot whose journal names a wrong kind of quantity type', () => {
    const view = open(), options = { sourceContentHash: 'sha256:' + 'a'.repeat(64) };
    view.setQuantity(WALL, 'Q', 'N0', 3, Length);
    const text = snapshotOverlay(view, options);
    expect(text).toContain('"oldQuantityType":0');
    restoreOverlay(open(), text, options);
    expect(() => restoreOverlay(open(), text.replace('"oldQuantityType":0', '"oldQuantityType":"length"'), options)).toThrow(TypeError);
  });
});
