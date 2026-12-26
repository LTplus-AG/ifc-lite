/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What the journal and its replay hold after an undo or redo that names its record, and after removals (#14640). */
import { describe, expect, it, vi } from 'vitest';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from './mutable-property-view.js';
import { restoreOverlay, snapshotOverlay } from './overlay-snapshot.js';
import { replayPropertyMutation } from './property-replay.js';
import { replayQuantityMutation } from './quantity-replay.js';
import { recordsInEffect } from './settled-journal.js';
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

  it('redoing an older edit of a renamed property after a deletion keeps the file unit in exported journals (#14989)', () => {
    // Exact 6-step example from #14989: Gap = 20 MILLIMETRE (IFCLENGTHMEASURE).
    const view = open();
    view.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Moved' });
    const deletion = view.deleteProperty(WALL, PSET, 'Moved')!;
    property(view, deletion, 'undo');
    const edit = view.setProperty(WALL, PSET, 'Moved', 5, Real);
    expect(edit).toMatchObject({ unit: 'MILLIMETRE', unitFromFile: true, dataType: 'IFCLENGTHMEASURE' });
    expect(view.getPropertyMutation(WALL, PSET, 'Moved')).toMatchObject({ unit: undefined });
    expect(view.getPropertyMutation(WALL, PSET, 'Moved')?.renamedFrom?.unitChanged).toBe(false);
    // Normal replay (before redoing deletion) preserves renamedFrom.unitChanged === false (keeps source unit reuse).
    const normal = open();
    normal.importMutations(view.exportMutations());
    expect(normal.getPropertyMutation(WALL, PSET, 'Moved')).toMatchObject({ unit: undefined });
    expect(normal.getPropertyMutation(WALL, PSET, 'Moved')?.renamedFrom?.unitChanged).toBe(false);
    expectReplay(view, 'before redoing deletion');

    // Steps 4-6: redo deletion, redo edit, export & import into a fresh view.
    property(view, deletion, 'redo');
    property(view, edit, 'redo');
    expect(view.getForEntity(WALL)[0].properties.find(p => p.name === 'Moved')).toMatchObject({ value: 5, unit: 'MILLIMETRE', dataType: 'IFCLENGTHMEASURE' });
    expectReplay(view, 'after redoing deletion then edit');

    // Undo in the replayed view after a later unit edit restores 5 MILLIMETRE cleanly.
    const imported = open();
    imported.importMutations(view.exportMutations());
    const later = imported.setProperty(WALL, PSET, 'Moved', 8, Real, 'METRE');
    property(imported, later, 'undo');
    expect(imported.getForEntity(WALL)[0].properties.find(p => p.name === 'Moved')).toMatchObject({ value: 5, unit: 'MILLIMETRE', dataType: 'IFCLENGTHMEASURE' });

    // Whole-set rename (Pset_A -> Pset_B) follows the same rule.
    const setView = open();
    setView.renameProperty([WALL], { psetName: PSET }, { psetName: 'Pset_B' });
    const setDel = setView.deleteProperty(WALL, 'Pset_B', 'Gap')!;
    property(setView, setDel, 'undo');
    const setEdit = setView.setProperty(WALL, 'Pset_B', 'Gap', 5, Real);
    expect(setEdit).toMatchObject({ unit: 'MILLIMETRE', unitFromFile: true });
    property(setView, setDel, 'redo');
    property(setView, setEdit, 'redo');
    expectReplay(setView, 'whole-set rename after redoing deletion then edit');

    // Replaying `edit` via replayPropertyMutation without `rows` after deletion also uses the recorded file unit.
    const stripped = open();
    stripped.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Moved' });
    stripped.deleteProperty(WALL, PSET, 'Moved');
    const { rows: _rows, ...exportedEdit } = edit;
    replayPropertyMutation(stripped, exportedEdit, 'redo', true);
    expect(stripped.getForEntity(WALL)[0].properties.find(p => p.name === 'Moved')).toMatchObject({ value: 5, unit: 'MILLIMETRE', dataType: 'IFCLENGTHMEASURE' });
  });

  it('restores inherited source scale, provenance, and later edits after redoing a deletion and edit of a renamed property (#14989)', () => {
    const openScaled = () => {
      const view = new MutablePropertyView(null, 'm');
      view.setExpressIdWatermark(10);
      view.setOnDemandExtractor(id => id !== WALL ? [] : [{
        name: PSET,
        globalId: 'p',
        properties: [
          { expressId: 12, name: 'Gap', type: Real, value: 20, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' },
        ],
      }]);
      return view;
    };
    const readWidth = (view: MutablePropertyView) =>
      view.getForEntity(WALL).find(s => s.name === PSET)?.properties.find(p => p.name === 'Width');

    const view = openScaled();
    view.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Width' });
    const deletion = view.deleteProperty(WALL, PSET, 'Width')!;
    property(view, deletion, 'undo');
    const edit = view.setProperty(WALL, PSET, 'Width', 5, Real);
    property(view, deletion, 'redo');
    property(view, edit, 'redo');
    expect(readWidth(view)).toMatchObject({ value: 5, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' });

    const imported = openScaled();
    imported.importMutations(view.exportMutations());
    expect(readWidth(imported)).toMatchObject({ value: 5, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' });
    expect(imported.getPropertyMutation(WALL, PSET, 'Width')).toMatchObject({ unit: undefined, dataType: 'IFCLENGTHMEASURE' });
    expect(imported.getPropertyMutation(WALL, PSET, 'Width')?.renamedFrom).toMatchObject({ psetName: PSET, sourceId: 12, unitChanged: false });

    // Re-exporting the imported view stays idempotent.
    const roundTrip = openScaled();
    roundTrip.importMutations(imported.exportMutations());
    expect(readWidth(roundTrip)).toMatchObject({ value: 5, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' });
    expect(roundTrip.getPropertyMutation(WALL, PSET, 'Width')?.renamedFrom).toMatchObject({ psetName: PSET, sourceId: 12, unitChanged: false });

    // A later edit to 6 without naming unit or dataType keeps mm, unitSiScale 0.001, and IFCLENGTHMEASURE.
    imported.setProperty(WALL, PSET, 'Width', 6, Real);
    expect(readWidth(imported)).toMatchObject({ value: 6, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' });
    expect(imported.getPropertyMutation(WALL, PSET, 'Width')?.renamedFrom?.unitChanged).toBe(false);

    // Stripped single-record replay after deletion also restores inherited source data and supports later edits.
    const stripped = openScaled();
    stripped.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Width' });
    stripped.deleteProperty(WALL, PSET, 'Width');
    const { rows: _rows, ...exportedEdit } = edit;
    replayPropertyMutation(stripped, exportedEdit, 'redo', true);
    expect(readWidth(stripped)).toMatchObject({ value: 5, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' });
    stripped.setProperty(WALL, PSET, 'Width', 6, Real);
    expect(readWidth(stripped)).toMatchObject({ value: 6, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' });

    // Out-of-order undo of a later unit edit after stripped redo still re-marks the file-unit edit live in markShownAgain.
    const crView = openScaled();
    crView.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Width' });
    const crDel = crView.deleteProperty(WALL, PSET, 'Width')!;
    property(crView, crDel, 'undo');
    const crEdit = crView.setProperty(WALL, PSET, 'Width', 5, Real);
    const { rows: _crRows, ...crStrippedEdit } = crEdit;
    property(crView, crEdit, 'undo');
    property(crView, crDel, 'redo');
    replayPropertyMutation(crView, crStrippedEdit, 'redo', true);
    const crLater = crView.setProperty(WALL, PSET, 'Width', 8, Real, 'CENTIMETRE');
    replayPropertyMutation(crView, crStrippedEdit, 'undo', true);
    property(crView, crLater, 'redo');
    property(crView, crLater, 'undo');
    expect(readWidth(crView)).toMatchObject({ value: 5, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' });
    const crImported = openScaled();
    crImported.importMutations(crView.exportMutations());
    expect(readWidth(crImported)).toMatchObject({ value: 5, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' });

    // Whole-set deletion followed by redoing the file-unit edit restores inherited source data too.
    const setDeleted = openScaled();
    setDeleted.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Width' });
    const delSet = setDeleted.deletePropertySet(WALL, PSET);
    whole(setDeleted, delSet, 'undo');
    const setEdit = setDeleted.setProperty(WALL, PSET, 'Width', 5, Real);
    whole(setDeleted, delSet, 'redo');
    property(setDeleted, setEdit, 'redo');
    const setImported = openScaled();
    setImported.importMutations(setDeleted.exportMutations());
    expect(readWidth(setImported)).toMatchObject({ value: 5, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' });
    setImported.setProperty(WALL, PSET, 'Width', 6, Real);
    expect(readWidth(setImported)).toMatchObject({ value: 6, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' });

    // Even if a named unit edit preceded the deletion (and source set was detached), file-unit replay restores file scale.
    const metreBeforeDelete = openScaled();
    metreBeforeDelete.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: 'Pset_B', propName: 'Width' });
    const metreEdit = metreBeforeDelete.setProperty(WALL, 'Pset_B', 'Width', 1, Real, 'METRE');
    const delMoved = metreBeforeDelete.deleteProperty(WALL, 'Pset_B', 'Width')!;
    property(metreBeforeDelete, delMoved, 'undo');
    property(metreBeforeDelete, metreEdit, 'undo');
    const backEdit = metreBeforeDelete.setProperty(WALL, 'Pset_B', 'Width', 5, Real);
    property(metreBeforeDelete, metreEdit, 'redo');
    property(metreBeforeDelete, delMoved, 'redo');
    property(metreBeforeDelete, backEdit, 'redo');
    metreBeforeDelete.deletePropertySet(WALL, PSET, { globalId: 'p' });
    const detachedImported = openScaled();
    detachedImported.importMutations(metreBeforeDelete.exportMutations());
    expect(detachedImported.getForEntity(WALL).find(s => s.name === 'Pset_B')?.properties.find(p => p.name === 'Width'))
      .toMatchObject({ value: 5, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' });

    // Intervening named-unit UPDATE between deletion and file-unit edit ([rename, D, M, F]) preserves origin and scale.
    const dmf = openScaled();
    dmf.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Width' });
    const dmfDel = dmf.deleteProperty(WALL, PSET, 'Width')!;
    property(dmf, dmfDel, 'undo');
    const dmfMetre = dmf.setProperty(WALL, PSET, 'Width', 1, Real, 'METRE');
    property(dmf, dmfMetre, 'undo');
    const dmfFile = dmf.setProperty(WALL, PSET, 'Width', 5, Real);
    property(dmf, dmfDel, 'redo');
    property(dmf, dmfMetre, 'redo');
    property(dmf, dmfFile, 'redo');
    expect(readWidth(dmf)).toMatchObject({ value: 5, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' });
    const dmfImported = openScaled();
    dmfImported.importMutations(dmf.exportMutations());
    expect(readWidth(dmfImported)).toMatchObject({ value: 5, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' });
    expect(dmfImported.getPropertyMutation(WALL, PSET, 'Width')?.renamedFrom).toMatchObject({ psetName: PSET, sourceId: 12, unitChanged: false });
    dmfImported.setProperty(WALL, PSET, 'Width', 6, Real);
    expect(readWidth(dmfImported)).toMatchObject({ value: 6, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' });
    expect(dmfImported.getPropertyMutation(WALL, PSET, 'Width')?.renamedFrom?.unitChanged).toBe(false);

    // Case (a): explicit 'mm' authored after undoing METRE keeps unitSiScale 0.001 even when replayed after METRE.
    const explicitScaled = openScaled();
    explicitScaled.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Width' });
    const esDel = explicitScaled.deleteProperty(WALL, PSET, 'Width')!;
    property(explicitScaled, esDel, 'undo');
    const esMetre = explicitScaled.setProperty(WALL, PSET, 'Width', 1, Real, 'METRE');
    property(explicitScaled, esMetre, 'undo');
    const esMm = explicitScaled.setProperty(WALL, PSET, 'Width', 5, Real, 'mm');
    expect(esMm).toMatchObject({ unit: 'mm', unitSiScale: 0.001 });
    property(explicitScaled, esDel, 'redo');
    property(explicitScaled, esMetre, 'redo');
    property(explicitScaled, esMm, 'redo');
    expect(readWidth(explicitScaled)).toMatchObject({ value: 5, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' });
    const esImported = openScaled();
    esImported.importMutations(explicitScaled.exportMutations());
    expect(readWidth(esImported)).toMatchObject({ value: 5, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' });
    esImported.setProperty(WALL, PSET, 'Width', 6, Real);
    expect(readWidth(esImported)).toMatchObject({ value: 6, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' });
    // Unmarked legacy record with scaled rows.after (unitSiScale stripped): redo, direct applyMutations, and export/import all preserve 0.001 over METRE.
    const legacySnap = JSON.parse(snapshotOverlay(explicitScaled, { sourceContentHash: 'sha256:' + 'b'.repeat(64) }));
    const legacyEsMmEntry = legacySnap.journal.find((m: Mutation) => m.id === esMm.id);
    delete legacyEsMmEntry.unitSiScale;
    const legacyRestored = openScaled();
    restoreOverlay(legacyRestored, JSON.stringify(legacySnap), { sourceContentHash: 'sha256:' + 'b'.repeat(64) });
    const legacyFromExport = openScaled();
    legacyFromExport.importMutations(legacyRestored.exportMutations());
    expect(readWidth(legacyFromExport)).toMatchObject({ value: 5, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' });
    const legacyApply = openScaled();
    legacyApply.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Width' });
    legacyApply.setProperty(WALL, PSET, 'Width', 1, Real, 'METRE');
    legacyApply.applyMutations([structuredClone(legacyEsMmEntry)]);
    expect(readWidth(legacyApply)).toMatchObject({ value: 5, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' });
    // Mismatched top-level unit ('METRE') vs rows.after ('mm') is refused before scale promotion / row stripping.
    const badPromoted = structuredClone(legacyEsMmEntry);
    badPromoted.unit = 'METRE';
    expect(() => recordsInEffect([badPromoted])).toThrow(TypeError);

    // Case (b): reverse — explicit 'mm' authored on top of METRE has NO scale; redoing D then only 'mm' must NOT copy D's 0.001.
    const explicitUnscaled = openScaled();
    explicitUnscaled.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Width' });
    const euDel = explicitUnscaled.deleteProperty(WALL, PSET, 'Width')!;
    property(explicitUnscaled, euDel, 'undo');
    explicitUnscaled.setProperty(WALL, PSET, 'Width', 1, Real, 'METRE');
    const euMm = explicitUnscaled.setProperty(WALL, PSET, 'Width', 5, Real, 'mm');
    expect(euMm.unitSiScale).toBeUndefined();
    expect(euMm.unitUnscaled).toBe(true);
    property(explicitUnscaled, euDel, 'redo');
    property(explicitUnscaled, euMm, 'redo');
    expect(readWidth(explicitUnscaled)).toMatchObject({ value: 5, unit: 'mm', dataType: 'IFCLENGTHMEASURE' });
    expect(readWidth(explicitUnscaled)?.unitSiScale).toBeUndefined();
    const euImported = openScaled();
    euImported.importMutations(explicitUnscaled.exportMutations());
    expect(readWidth(euImported)).toMatchObject({ value: 5, unit: 'mm', dataType: 'IFCLENGTHMEASURE' });
    expect(readWidth(euImported)?.unitSiScale).toBeUndefined();
    euImported.setProperty(WALL, PSET, 'Width', 6, Real);
    expect(readWidth(euImported)).toMatchObject({ value: 6, unit: 'mm', dataType: 'IFCLENGTHMEASURE' });
    expect(readWidth(euImported)?.unitSiScale).toBeUndefined();

    // Case (c): same unscaled 'mm' without deletion (replayed directly on top of rename's 0.001 row) still drops 0.001.
    const noDelUnscaled = openScaled();
    noDelUnscaled.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Width' });
    const ndMetre = noDelUnscaled.setProperty(WALL, PSET, 'Width', 1, Real, 'METRE');
    const ndMm = noDelUnscaled.setProperty(WALL, PSET, 'Width', 5, Real, 'mm');
    property(noDelUnscaled, ndMm, 'undo');
    property(noDelUnscaled, ndMetre, 'undo');
    property(noDelUnscaled, ndMm, 'redo');
    expect(readWidth(noDelUnscaled)?.unitSiScale).toBeUndefined();
    const ndImported = openScaled();
    ndImported.importMutations(noDelUnscaled.exportMutations());
    expect(readWidth(ndImported)).toMatchObject({ value: 5, unit: 'mm', dataType: 'IFCLENGTHMEASURE' });
    expect(readWidth(ndImported)?.unitSiScale).toBeUndefined();

    // Must-fix 1: scalar edit with explicit unit on a renamed table property drops structure/values on both live and import.
    const openTable = () => {
      const view = new MutablePropertyView(null, 'm');
      view.setExpressIdWatermark(10);
      view.setOnDemandExtractor(id => id !== WALL ? [] : [{
        name: PSET,
        globalId: 'p',
        properties: [
          { expressId: 15, name: 'Gap', type: PropertyValueType.String, value: '2 rows', values: ['1', '2'], structure: 'table' as const },
        ],
      }]);
      return view;
    };
    const tableView = openTable();
    tableView.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Width' });
    tableView.setProperty(WALL, PSET, 'Width', 5, Real, 'mm', false, 'IFCLENGTHMEASURE');
    expect(readWidth(tableView)).toMatchObject({ value: 5, unit: 'mm', dataType: 'IFCLENGTHMEASURE' });
    expect(readWidth(tableView)?.structure).toBeUndefined();
    expect(readWidth(tableView)?.values).toBeUndefined();
    const tableImported = openTable();
    tableImported.importMutations(tableView.exportMutations());
    expect(readWidth(tableImported)).toMatchObject({ value: 5, unit: 'mm', dataType: 'IFCLENGTHMEASURE' });
    expect(readWidth(tableImported)?.structure).toBeUndefined();
    expect(readWidth(tableImported)?.values).toBeUndefined();

    // Must-fix 2: conflicting or invalid property unit-scale marks are refused on import, applyMutations, and replayPropertyMutation.
    const badBase = { id: 'bad', timestamp: 1, modelId: 'm', entityId: WALL, type: 'UPDATE_PROPERTY' as const, psetName: PSET, propName: 'Width', propertyRename: true, oldValue: 20, newValue: 5, valueType: Real, dataType: 'IFCLENGTHMEASURE' };
    const invalidRecords: Mutation[] = [
      { ...badBase, unit: 'mm', unitUnscaled: true, unitSiScale: 0.001 },
      { ...badBase, unit: 'mm', unitSiScale: 0 },
      { ...badBase, unit: 'mm', unitSiScale: -1 },
      { ...badBase, unit: 'mm', unitSiOffset: 255.372 },
      { ...badBase, unitUnscaled: true },
      { ...badBase, unit: 'mm', unitFromFile: true, unitSiScale: 0.001 },
    ];
    for (const bad of invalidRecords) {
      const json = JSON.stringify({ modelId: 'm', exportedAt: 1, mutations: [bad] });
      expect(() => openScaled().importMutations(json)).toThrow(TypeError);
      expect(() => openScaled().applyMutations([bad])).toThrow(TypeError);
      expect(() => replayPropertyMutation(openScaled(), bad, 'redo', true)).toThrow(TypeError);
    }
  });

  it('random rename, delete, edit, undo and redo sequences replay identically in value, unit, scale, sourceId and dataType (#14989)', () => {
    // Deterministic PRNG (Mulberry32) so any failing sequence reproduces verbatim.
    const rng = (seed: number) => {
      let s = seed >>> 0;
      return () => {
        s = (s + 0x6d2b79f5) >>> 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    };
    const fixtures = [
      { label: 'scaled-mm', prop: { expressId: 12, name: 'Gap', type: Real, value: 20, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' } },
      { label: 'project-unit', prop: { expressId: 13, name: 'Gap', type: Real, value: 20, dataType: 'IFCLENGTHMEASURE' } },
      { label: 'offset-temp', prop: { expressId: 14, name: 'Gap', type: Real, value: 68, unit: '°F', unitSiScale: 5 / 9, unitSiOffset: 459.67 * 5 / 9, dataType: 'IFCTHERMODYNAMICTEMPERATUREMEASURE' } },
    ] as const;
    const summarize = (view: MutablePropertyView) => {
      const prop = view.getForEntity(WALL).find(s => s.name === PSET)?.properties.find(p => p.name === 'Width');
      const mut = view.getPropertyMutation(WALL, PSET, 'Width');
      return prop ? {
        value: prop.value,
        unit: prop.unit,
        unitSiScale: prop.unitSiScale,
        unitSiOffset: prop.unitSiOffset,
        dataType: prop.dataType,
        sourceId: mut?.renamedFrom?.sourceId,
        unitChanged: mut?.renamedFrom?.unitChanged,
      } : null;
    };

    for (const { label, prop } of fixtures) {
      const openOne = () => {
        const view = new MutablePropertyView(null, 'm');
        view.setExpressIdWatermark(10);
        view.setOnDemandExtractor(id => id !== WALL ? [] : [{ name: PSET, globalId: 'p', properties: [{ ...prop }] }]);
        return view;
      };
      for (let seed = 1; seed <= 40; seed++) {
        const next = rng(seed * 7919 + label.length);
        const view = openOne();
        view.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Width' });
        const recorded: Array<{ row: Mutation; liveBefore: string }> = [];
        const trace: string[] = [];
        const liveIdsBefore = (id?: string) => recorded
          .filter(r => r.row.id !== id && !view.getMutations().find(m => m.id === r.row.id)?.undone)
          .map(r => r.row.id).join(',');
        let val = 10;
        for (let step = 0; step < 20; step++) {
          const roll = next();
          const live = recorded.filter(r => !view.getMutations().find(m => m.id === r.row.id)?.undone);
          const undone = recorded.filter(r => view.getMutations().find(m => m.id === r.row.id)?.undone);
          const present = summarize(view) !== null;
          const top = live[live.length - 1];
          // Undo the newest live record when its recorded predecessors still match (replayRecorded's undo-stack contract);
          // redo ANY undone record in any order to exercise out-of-order redos ([rename, D, M, F], etc.).
          if (roll < 0.22 && top && liveIdsBefore(top.row.id) === top.liveBefore) {
            property(view, top.row, 'undo');
            trace.push(`undo(${top.row.id}:${top.row.type})`);
          } else if (roll < 0.56 && undone.length > 0) {
            const target = undone[Math.floor(next() * undone.length)].row;
            property(view, target, 'redo');
            trace.push(`redo(${target.id}:${target.type})`);
          } else if (roll < 0.72 && present) {
            const liveBefore = liveIdsBefore();
            const del = view.deleteProperty(WALL, PSET, 'Width');
            if (del) {
              recorded.push({ row: del, liveBefore });
              trace.push(`delete(${del.id})`);
            }
          } else {
            if (!present) continue;
            val++;
            const mode = next();
            const ownUnit = 'unit' in prop ? prop.unit : 'mm';
            const givenUnit = mode < 0.28 ? undefined : mode < 0.50 ? ownUnit : mode < 0.70 ? 'METRE' : mode < 0.85 ? 'cm' : mode < 0.94 ? null : '';
            const dt = next() < 0.2 ? 'IFCREAL' : undefined;
            const liveBefore = liveIdsBefore();
            const edit = view.setProperty(WALL, PSET, 'Width', val, Real, givenUnit, false, dt);
            recorded.push({ row: edit, liveBefore });
            trace.push(`set(${edit.id},v=${val},u=${String(givenUnit)},dt=${String(dt)})`);
          }
          const exportedJson = view.exportMutations();
          const imported = openOne();
          imported.importMutations(exportedJson);
          expect(summarize(imported), `${label} seed=${seed} step=${step} trace=${trace.join(' -> ')}`).toEqual(summarize(view));
          // Periodically verify re-export idempotency and that a follow-up edit without unit/dataType matches.
          if (summarize(view) !== null && (step % 4 === 3 || step === 19)) {
            const roundTrip = openOne();
            roundTrip.importMutations(imported.exportMutations());
            imported.setProperty(WALL, PSET, 'Width', 999, Real);
            roundTrip.setProperty(WALL, PSET, 'Width', 999, Real);
            expect(summarize(roundTrip), `${label} follow-up seed=${seed} step=${step} trace=${trace.join(' -> ')}`).toEqual(summarize(imported));
          }
        }
      }
    }
  });

  it('redoing an older file-unit edit on a renamed project-unit property drops an earlier named unit on replay (#14989)', () => {
    const openProjectUnit = () => {
      const view = new MutablePropertyView(null, 'm');
      view.setExpressIdWatermark(10);
      view.setOnDemandExtractor(id => id !== WALL ? [] : [{
        name: PSET,
        globalId: 'p',
        properties: [
          { expressId: 12, name: 'Gap', type: Real, value: 20, dataType: 'IFCLENGTHMEASURE' },
        ],
      }]);
      return view;
    };
    const readMoved = (view: MutablePropertyView) =>
      view.getForEntity(WALL).find(s => s.name === PSET)?.properties.find(p => p.name === 'Moved');

    const view = openProjectUnit();
    view.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Moved' });
    const metre = view.setProperty(WALL, PSET, 'Moved', 1, Real, 'METRE');
    property(view, metre, 'undo');
    const fileEdit = view.setProperty(WALL, PSET, 'Moved', 5, Real);
    expect(fileEdit.unitFromFile).toBe(true);
    expect(fileEdit.unit).toBeUndefined();
    property(view, metre, 'redo');
    property(view, fileEdit, 'redo');
    expect(readMoved(view)).toMatchObject({ value: 5, dataType: 'IFCLENGTHMEASURE' });
    expect(readMoved(view)?.unit).toBeUndefined();

    const imported = openProjectUnit();
    imported.importMutations(view.exportMutations());
    expect(readMoved(imported)).toMatchObject({ value: 5, dataType: 'IFCLENGTHMEASURE' });
    expect(readMoved(imported)?.unit).toBeUndefined();
    expect(imported.getPropertyMutation(WALL, PSET, 'Moved')?.renamedFrom?.unitChanged).toBe(false);

    // A later edit to 6 keeps the project-unit state and measure type.
    imported.setProperty(WALL, PSET, 'Moved', 6, Real);
    expect(readMoved(imported)).toMatchObject({ value: 6, dataType: 'IFCLENGTHMEASURE' });
    expect(readMoved(imported)?.unit).toBeUndefined();

    // After a deletion redo too, replaying the project-unit edit restores renamedFrom so a later edit keeps IFCLENGTHMEASURE.
    const deletedView = openProjectUnit();
    deletedView.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Moved' });
    const del = deletedView.deleteProperty(WALL, PSET, 'Moved')!;
    property(deletedView, del, 'undo');
    const editAfterDel = deletedView.setProperty(WALL, PSET, 'Moved', 5, Real);
    property(deletedView, del, 'redo');
    property(deletedView, editAfterDel, 'redo');
    const deletedImported = openProjectUnit();
    deletedImported.importMutations(deletedView.exportMutations());
    expect(readMoved(deletedImported)).toMatchObject({ value: 5, dataType: 'IFCLENGTHMEASURE' });
    expect(readMoved(deletedImported)?.unit).toBeUndefined();
    deletedImported.setProperty(WALL, PSET, 'Moved', 6, Real);
    expect(readMoved(deletedImported)).toMatchObject({ value: 6, dataType: 'IFCLENGTHMEASURE' });
    expect(readMoved(deletedImported)?.unit).toBeUndefined();
  });

  it('keeps the file unit for a renamed property in a colon-named set Q:X without colliding with Q.X:Moved (#14989 x #14841)', () => {
    const openColon = () => {
      const view = new MutablePropertyView(null, 'm');
      view.setExpressIdWatermark(10);
      view.setOnDemandExtractor(id => id !== WALL ? [] : [
        { name: 'Q:X', globalId: 'qx', properties: [{ name: 'Gap', type: Real, value: 20, unit: 'MILLIMETRE', dataType: 'IFCLENGTHMEASURE', expressId: 201 }] },
        { name: 'Q', globalId: 'q', properties: [{ name: 'Src', type: Real, value: 99, unit: 'METRE', dataType: 'IFCLENGTHMEASURE', expressId: 202 }] },
      ]);
      return view;
    };
    const read = (view: MutablePropertyView, set: string, prop: string) =>
      view.getForEntity(WALL).find(s => s.name === set)?.properties.find(p => p.name === prop);
    const view = openColon();
    // Give Q.X:Moved a renamed row with unitChanged === true to ensure Q:X.Moved looks up its own row (#14841).
    view.renameProperty([WALL], { psetName: 'Q', propName: 'Src' }, { psetName: 'Q', propName: 'X:Moved' });
    view.setProperty(WALL, 'Q', 'X:Moved', 88, Real, 'CENTIMETRE');
    view.renameProperty([WALL], { psetName: 'Q:X', propName: 'Gap' }, { psetName: 'Q:X', propName: 'Moved' });
    const deletion = view.deleteProperty(WALL, 'Q:X', 'Moved')!;
    property(view, deletion, 'undo');
    const edit = view.setProperty(WALL, 'Q:X', 'Moved', 5, Real);
    expect(edit).toMatchObject({ unit: 'MILLIMETRE', unitFromFile: true, dataType: 'IFCLENGTHMEASURE' });

    const beforeRedo = openColon();
    beforeRedo.importMutations(view.exportMutations());
    expect(read(beforeRedo, 'Q:X', 'Moved')).toMatchObject({ value: 5, unit: 'MILLIMETRE', dataType: 'IFCLENGTHMEASURE' });
    expect(beforeRedo.getPropertyMutation(WALL, 'Q:X', 'Moved')?.renamedFrom?.unitChanged).toBe(false);
    expect(read(beforeRedo, 'Q', 'X:Moved')).toMatchObject({ value: 88, unit: 'CENTIMETRE', dataType: 'IFCLENGTHMEASURE' });
    expect(beforeRedo.getPropertyMutation(WALL, 'Q', 'X:Moved')?.renamedFrom?.unitChanged).toBe(true);

    property(view, deletion, 'redo');
    property(view, edit, 'redo');
    const afterRedo = openColon();
    afterRedo.importMutations(view.exportMutations());
    expect(read(afterRedo, 'Q:X', 'Moved')).toMatchObject({ value: 5, unit: 'MILLIMETRE', dataType: 'IFCLENGTHMEASURE' });
    expect(read(afterRedo, 'Q', 'X:Moved')).toMatchObject({ value: 88, unit: 'CENTIMETRE', dataType: 'IFCLENGTHMEASURE' });
  });

  it('redoing an older file-unit edit after a unit-changing edit keeps the file unit without marking unitChanged (#14989)', () => {
    const view = open();
    view.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Moved' });
    const metre = view.setProperty(WALL, PSET, 'Moved', 1, Real, 'METRE');
    property(view, metre, 'undo');
    const fileEdit = view.setProperty(WALL, PSET, 'Moved', 5, Real);
    expect(fileEdit).toMatchObject({ unit: 'MILLIMETRE', unitFromFile: true });
    // Undo and redo in stack order keep the file unit and replay identically.
    property(view, fileEdit, 'undo');
    expect([view.getPropertyValue(WALL, PSET, 'Moved'), unit(view)]).toEqual([20, 'MILLIMETRE']);
    expectReplay(view, 'after undoing file-unit edit');
    property(view, fileEdit, 'redo');
    expect([view.getPropertyValue(WALL, PSET, 'Moved'), unit(view)]).toEqual([5, 'MILLIMETRE']);
    expectReplay(view, 'after redoing file-unit edit');
    // Redoing metre then redoing fileEdit restores MILLIMETRE without marking unitChanged.
    property(view, metre, 'redo');
    property(view, fileEdit, 'redo');
    expect(unit(view)).toBe('MILLIMETRE');
    expectReplay(view, 'after redoing metre then file-unit edit');
    const imported = open();
    imported.importMutations(view.exportMutations());
    expect(imported.getPropertyMutation(WALL, PSET, 'Moved')).toMatchObject({ unit: undefined });
    expect(imported.getPropertyMutation(WALL, PSET, 'Moved')?.renamedFrom?.unitChanged).toBe(false);
    const later = imported.setProperty(WALL, PSET, 'Moved', 9, Real, 'CENTIMETRE');
    property(imported, later, 'undo');
    expect([imported.getPropertyValue(WALL, PSET, 'Moved'), unit(imported)]).toEqual([5, 'MILLIMETRE']);
    expect(imported.getPropertyMutation(WALL, PSET, 'Moved')?.renamedFrom?.unitChanged).toBe(false);
  });

  it('keeps explicitly unitless edits unitless and restores file units when unitRemoved drops an edited unit (#14989)', () => {
    // 1. Renamed property whose file source has NO unit (Note): edit to METRE then explicitly null -> unitless, inherits absent file unit.
    const unitless = open();
    unitless.renameProperty([WALL], { psetName: PSET, propName: 'Note' }, { psetName: PSET, propName: 'Moved' });
    const delNote = unitless.deleteProperty(WALL, PSET, 'Moved')!;
    property(unitless, delNote, 'undo');
    unitless.setProperty(WALL, PSET, 'Moved', 'with-unit', Label, 'METRE');
    const clearUnit = unitless.setProperty(WALL, PSET, 'Moved', 'plain', Label, null);
    expect(clearUnit.unitRemoved).toBe(true);
    expect(clearUnit.unit).toBeUndefined();
    expect(clearUnit.unitFromFile).toBe(true);
    expectReplay(unitless, 'explicitly unitless before delete redo');
    property(unitless, delNote, 'redo');
    property(unitless, clearUnit, 'redo');
    expect(unit(unitless)).toBeUndefined();
    expectReplay(unitless, 'explicitly unitless after delete redo');

    // 2. Renamed property whose file source HAS MILLIMETRE (Gap): null drops METRE back to file unit, survives delete redo too.
    const restoreFile = open();
    restoreFile.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Moved' });
    const delGap = restoreFile.deleteProperty(WALL, PSET, 'Moved')!;
    property(restoreFile, delGap, 'undo');
    restoreFile.setProperty(WALL, PSET, 'Moved', 1, Real, 'METRE');
    const backToFile = restoreFile.setProperty(WALL, PSET, 'Moved', 5, Real, null);
    expect(backToFile).toMatchObject({ unit: 'MILLIMETRE', unitFromFile: true, unitRemoved: true });
    expectReplay(restoreFile, 'null back to file unit before delete redo');
    property(restoreFile, delGap, 'redo');
    property(restoreFile, backToFile, 'redo');
    expect(unit(restoreFile)).toBe('MILLIMETRE');
    expectReplay(restoreFile, 'null back to file unit after delete redo');

    // 3. Unrenamed property with explicit null unit stays unitless and sets no unitFromFile.
    const plain = open();
    plain.setProperty(WALL, PSET, 'Note', 'a', Label, 'METRE');
    const plainClear = plain.setProperty(WALL, PSET, 'Note', 'b', Label, null);
    expect(plainClear.unitRemoved).toBe(true);
    expect(plainClear.unit).toBeUndefined();
    expect(plainClear.unitFromFile).toBeUndefined();
    expectReplay(plain, 'unrenamed explicit null unit');
  });

  it('replays older-version journals without unitFromFile identically to before (#14989)', () => {
    const base = { timestamp: 1, modelId: 'm', entityId: WALL };
    const renamedPath = { from: { psetName: PSET, propName: 'Gap' }, to: { psetName: PSET, propName: 'Moved' }, operation: 'op' };
    const renamePair: Mutation[] = [
      { ...base, id: 'r1', type: 'CREATE_PROPERTY', psetName: PSET, propName: 'Moved', propertyRename: true, oldValue: null, newValue: 20, valueType: Real, unit: 'MILLIMETRE', dataType: 'IFCLENGTHMEASURE', renamedPath },
      { ...base, id: 'r2', type: 'DELETE_PROPERTY', psetName: PSET, propName: 'Gap', renameRemoval: 'member', oldValue: 20, newValue: null, valueType: Real, unit: 'MILLIMETRE', dataType: 'IFCLENGTHMEASURE', renamedPath },
    ];
    // 1. Old journal: rename + edit without unit or unitFromFile -> inherits MILLIMETRE with unitChanged === false.
    const v1 = open();
    v1.importMutations(JSON.stringify({ modelId: 'm', exportedAt: 1, mutations: [
      ...renamePair,
      { ...base, id: 'e1', type: 'UPDATE_PROPERTY', psetName: PSET, propName: 'Moved', propertyRename: true, oldValue: 20, newValue: 5, valueType: Real, dataType: 'IFCLENGTHMEASURE' },
    ] }));
    expect(v1.getForEntity(WALL)[0].properties.find(p => p.name === 'Moved')).toMatchObject({ value: 5, unit: 'MILLIMETRE', dataType: 'IFCLENGTHMEASURE' });
    expect(v1.getPropertyMutation(WALL, PSET, 'Moved')?.renamedFrom?.unitChanged).toBe(false);

    // 2. Old journal: rename + delete + edit without unit or unitFromFile -> 5 with no unit (exact prior behaviour).
    const v2 = open();
    v2.importMutations(JSON.stringify({ modelId: 'm', exportedAt: 1, mutations: [
      ...renamePair,
      { ...base, id: 'd1', type: 'DELETE_PROPERTY', psetName: PSET, propName: 'Moved', oldValue: 20, newValue: null, valueType: Real, unit: 'MILLIMETRE', dataType: 'IFCLENGTHMEASURE' },
      { ...base, id: 'e2', type: 'UPDATE_PROPERTY', psetName: PSET, propName: 'Moved', propertyRename: true, oldValue: 20, newValue: 5, valueType: Real, dataType: 'IFCLENGTHMEASURE' },
    ] }));
    const moved2 = v2.getForEntity(WALL)[0].properties.find(p => p.name === 'Moved');
    expect(moved2).toMatchObject({ value: 5, dataType: 'IFCLENGTHMEASURE' });
    expect(moved2?.unit).toBeUndefined();

    // 3. Old journal: rename + METRE + unitRemoved without unitFromFile -> drops METRE back to file's MILLIMETRE.
    const v3 = open();
    v3.importMutations(JSON.stringify({ modelId: 'm', exportedAt: 1, mutations: [
      ...renamePair,
      { ...base, id: 'e3', type: 'UPDATE_PROPERTY', psetName: PSET, propName: 'Moved', propertyRename: true, oldValue: 20, newValue: 1, valueType: Real, unit: 'METRE', dataType: 'IFCLENGTHMEASURE' },
      { ...base, id: 'e4', type: 'UPDATE_PROPERTY', psetName: PSET, propName: 'Moved', propertyRename: true, oldValue: 1, newValue: 5, valueType: Real, unitRemoved: true, dataType: 'IFCLENGTHMEASURE' },
    ] }));
    expect(v3.getForEntity(WALL)[0].properties.find(p => p.name === 'Moved')).toMatchObject({ value: 5, unit: 'MILLIMETRE', dataType: 'IFCLENGTHMEASURE' });
    expect(v3.getPropertyMutation(WALL, PSET, 'Moved')?.renamedFrom?.unitChanged).toBe(false);

    // 4. Old journal: unrenamed property with unitRemoved -> unitless.
    const v4 = open();
    v4.importMutations(JSON.stringify({ modelId: 'm', exportedAt: 1, mutations: [
      { ...base, id: 'n1', type: 'UPDATE_PROPERTY', psetName: PSET, propName: 'Note', oldValue: 'good', newValue: 'x', valueType: Label, unit: 'METRE' },
      { ...base, id: 'n2', type: 'UPDATE_PROPERTY', psetName: PSET, propName: 'Note', oldValue: 'x', newValue: 'y', valueType: Label, unitRemoved: true },
    ] }));
    expect(v4.getForEntity(WALL)[0].properties.find(p => p.name === 'Note')).toMatchObject({ value: 'y', unit: undefined });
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
    expect(() => restoreOverlay(open(), text.replace('"oldQuantityType":0', '"oldQuantityType":0,"unitSiOffset":"bad"'), options)).toThrow(TypeError);
    expect(() => restoreOverlay(open(), text.replace('"oldQuantityType":0', '"oldQuantityType":0,"unitUnscaled":false'), options)).toThrow(TypeError);

    // Must-fix 2 & 3: restoreOverlay rejects conflicting property journal marks and invalid nested renamedFrom.property SI metadata.
    const openTemp = () => {
      const v = new MutablePropertyView(null, 'm');
      v.setExpressIdWatermark(10);
      v.setOnDemandExtractor(id => id !== WALL ? [] : [{
        name: PSET,
        globalId: 'p',
        properties: [{ expressId: 14, name: 'Gap', type: Real, value: 68, unit: '°F', unitSiScale: 5 / 9, unitSiOffset: 459.67 * 5 / 9, dataType: 'IFCTHERMODYNAMICTEMPERATUREMEASURE' }],
      }]);
      return v;
    };
    const tempView = openTemp();
    tempView.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Temp' });
    tempView.setProperty(WALL, PSET, 'Temp', 72, Real, '°F');
    const tempSnap = JSON.parse(snapshotOverlay(tempView, options));
    // Valid snapshot restores cleanly.
    restoreOverlay(openTemp(), JSON.stringify(tempSnap), options);
    // Tampered journal: conflicting unitUnscaled + unitSiScale.
    const badConflict = structuredClone(tempSnap);
    badConflict.journal[2].unitUnscaled = true;
    expect(() => restoreOverlay(openTemp(), JSON.stringify(badConflict), options)).toThrow(TypeError);
    // Tampered journal: unitSiScale <= 0.
    const badScale = structuredClone(tempSnap);
    badScale.journal[2].unitSiScale = 0;
    expect(() => restoreOverlay(openTemp(), JSON.stringify(badScale), options)).toThrow(TypeError);
    // Tampered journal: unitSiOffset without unitSiScale.
    const badOffsetOnly = structuredClone(tempSnap);
    delete badOffsetOnly.journal[2].unitSiScale;
    expect(() => restoreOverlay(openTemp(), JSON.stringify(badOffsetOnly), options)).toThrow(TypeError);
    // Tampered undo/redo rows.after.renamedFrom.property.unitSiOffset.
    const badRowOffset = structuredClone(tempSnap);
    badRowOffset.journal[2].rows.after.renamedFrom.property.unitSiOffset = 'bad';
    expect(() => restoreOverlay(openTemp(), JSON.stringify(badRowOffset), options)).toThrow(TypeError);
    // Tampered live state.properties renamedFrom.property.unitSiOffset and unitSiScale.
    const badLiveOffset = structuredClone(tempSnap);
    const liveRow = badLiveOffset.state.properties.find((r: unknown[]) => r[2] === 'Temp');
    expect(liveRow).toBeDefined();
    liveRow[3].renamedFrom.property.unitSiOffset = 'bad';
    expect(() => restoreOverlay(openTemp(), JSON.stringify(badLiveOffset), options)).toThrow(TypeError);
    const badLiveScale = structuredClone(tempSnap);
    badLiveScale.state.properties.find((r: unknown[]) => r[2] === 'Temp')[3].renamedFrom.property.unitSiScale = 0;
    expect(() => restoreOverlay(openTemp(), JSON.stringify(badLiveScale), options)).toThrow(TypeError);

    // ASTRA 1 R2 Must-fix 1: contradictory top-level marks vs rows.after, and direct replayPropertyMutation/restoreRenamedRow/replayFileUnitProperty with bad nested rows.
    const badMarkVsRow = structuredClone(tempSnap);
    delete badMarkVsRow.journal[2].unitSiScale;
    delete badMarkVsRow.journal[2].unitSiOffset;
    badMarkVsRow.journal[2].unitUnscaled = true;
    expect(() => restoreOverlay(openTemp(), JSON.stringify(badMarkVsRow), options)).toThrow(TypeError);
    expect(() => replayPropertyMutation(openTemp(), badMarkVsRow.journal[2], 'redo', true)).toThrow(TypeError);
    expect(() => openTemp().restoreRenamedRow(badMarkVsRow.journal[2], 'after')).toThrow(TypeError);
    expect(() => openTemp().replayFileUnitProperty(badMarkVsRow.journal[2], true)).toThrow(TypeError);
    const badScaleVsRow = structuredClone(tempSnap);
    badScaleVsRow.journal[2].unitSiScale = 1;
    expect(() => restoreOverlay(openTemp(), JSON.stringify(badScaleVsRow), options)).toThrow(TypeError);
    const badFromFileVsRow = structuredClone(tempSnap);
    delete badFromFileVsRow.journal[2].unitSiScale;
    delete badFromFileVsRow.journal[2].unitSiOffset;
    badFromFileVsRow.journal[2].unitFromFile = true;
    expect(() => restoreOverlay(openTemp(), JSON.stringify(badFromFileVsRow), options)).toThrow(TypeError);
    const badDirectNested = structuredClone(tempSnap.journal[2]);
    badDirectNested.rows.after.renamedFrom.property.unitSiOffset = 'bad';
    expect(() => replayPropertyMutation(openTemp(), badDirectNested, 'redo', true)).toThrow(TypeError);
    expect(() => openTemp().restoreRenamedRow(badDirectNested, 'after')).toThrow(TypeError);
    const badDeleteBefore = { ...structuredClone(tempSnap.journal[2]), type: 'DELETE_PROPERTY' as const, unit: undefined, unitSiScale: undefined, unitSiOffset: undefined };
    badDeleteBefore.rows.before.renamedFrom.property.unitSiOffset = 'bad';
    expect(() => replayPropertyMutation(openTemp(), badDeleteBefore, 'undo', true)).toThrow(TypeError);

    // Contradictory unitRemoved / omitted / mismatched top-level unit vs rows.after on renamed property edit.
    const kelvinView = openTemp();
    kelvinView.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Temp' });
    kelvinView.setProperty(WALL, PSET, 'Temp', 300, Real, 'K');
    const kelvinSnap = JSON.parse(snapshotOverlay(kelvinView, options));
    // Legitimate file-unit fallback via unitRemoved restores cleanly.
    kelvinView.setProperty(WALL, PSET, 'Temp', 300, Real, null);
    restoreOverlay(openTemp(), snapshotOverlay(kelvinView, options), options);
    // Tampered journal[2]: unitRemoved=true while rows.after keeps explicit unit 'K'.
    const badRemovedVsRow = structuredClone(kelvinSnap);
    delete badRemovedVsRow.journal[2].unit;
    delete badRemovedVsRow.journal[2].unitUnscaled;
    badRemovedVsRow.journal[2].unitRemoved = true;
    expect(() => restoreOverlay(openTemp(), JSON.stringify(badRemovedVsRow), options)).toThrow(TypeError);
    expect(() => replayPropertyMutation(openTemp(), badRemovedVsRow.journal[2], 'redo', true)).toThrow(TypeError);
    expect(() => openTemp().restoreRenamedRow(badRemovedVsRow.journal[2], 'after')).toThrow(TypeError);
    // Tampered journal[2]: unitRemoved=true with rows.after.unit cleared but origin.unitChanged still true.
    const badRemovedOriginChanged = structuredClone(badRemovedVsRow);
    delete badRemovedOriginChanged.journal[2].rows.after.unit;
    expect(() => restoreOverlay(openTemp(), JSON.stringify(badRemovedOriginChanged), options)).toThrow(TypeError);
    // Explicit unitUnscaled / unitSiScale UPDATE whose rows.after.renamedFrom.unitChanged was flipped to false.
    const badKelvinUnitChanged = structuredClone(kelvinSnap);
    badKelvinUnitChanged.journal[2].rows.after.renamedFrom.unitChanged = false;
    expect(() => restoreOverlay(openTemp(), JSON.stringify(badKelvinUnitChanged), options)).toThrow(TypeError);
    expect(() => replayPropertyMutation(openTemp(), badKelvinUnitChanged.journal[2], 'redo', true)).toThrow(TypeError);
    const badScaledUnitChanged = structuredClone(tempSnap);
    badScaledUnitChanged.journal[2].rows.after.renamedFrom.unitChanged = false;
    expect(() => restoreOverlay(openTemp(), JSON.stringify(badScaledUnitChanged), options)).toThrow(TypeError);

    // Whole-set rename: created.properties diverging from validated SET overlay row (or missing/DELETE row, or row.unit mismatch) is refused on restoreSetOverlay and restoreOverlay.
    const setRenameView = openTemp();
    setRenameView.renameProperty([WALL], { psetName: PSET }, { psetName: 'Pset_Moved' });
    const setRenameSnap = JSON.parse(snapshotOverlay(setRenameView, options));
    const createMovedRecord = setRenameSnap.journal.find((m: Mutation) => m.type === 'CREATE_PROPERTY_SET');
    expect(createMovedRecord).toBeDefined();
    const badCreatedSetOverlay = structuredClone(setRenameSnap);
    badCreatedSetOverlay.journal.find((m: Mutation) => m.type === 'CREATE_PROPERTY_SET').setOverlay.after.created.properties[0].unit = 'K';
    expect(() => restoreOverlay(openTemp(), JSON.stringify(badCreatedSetOverlay), options)).toThrow(TypeError);
    expect(() => openTemp().restoreSetOverlay(badCreatedSetOverlay.journal.find((m: Mutation) => m.type === 'CREATE_PROPERTY_SET').setOverlay.after)).toThrow(TypeError);
    // SET row's own explicit unit disagrees with created.properties / renamedFrom.property ('°F').
    const badEntryUnitOverlay = structuredClone(setRenameSnap);
    badEntryUnitOverlay.journal.find((m: Mutation) => m.type === 'CREATE_PROPERTY_SET').setOverlay.after.entries[0][1].unit = 'K';
    expect(() => restoreOverlay(openTemp(), JSON.stringify(badEntryUnitOverlay), options)).toThrow(TypeError);
    expect(() => openTemp().restoreSetOverlay(badEntryUnitOverlay.journal.find((m: Mutation) => m.type === 'CREATE_PROPERTY_SET').setOverlay.after)).toThrow(TypeError);
    // Same with the matching SET row removed from entries or replaced with DELETE (and same on live state.createdSets.property).
    const badCreatedMissingEntry = structuredClone(badCreatedSetOverlay);
    badCreatedMissingEntry.journal.find((m: Mutation) => m.type === 'CREATE_PROPERTY_SET').setOverlay.after.entries = [];
    expect(() => restoreOverlay(openTemp(), JSON.stringify(badCreatedMissingEntry), options)).toThrow(TypeError);
    expect(() => openTemp().restoreSetOverlay(badCreatedMissingEntry.journal.find((m: Mutation) => m.type === 'CREATE_PROPERTY_SET').setOverlay.after)).toThrow(TypeError);
    const badCreatedDeleteEntry = structuredClone(badCreatedSetOverlay);
    badCreatedDeleteEntry.journal.find((m: Mutation) => m.type === 'CREATE_PROPERTY_SET').setOverlay.after.entries[0][1] = { operation: 'DELETE' };
    expect(() => openTemp().restoreSetOverlay(badCreatedDeleteEntry.journal.find((m: Mutation) => m.type === 'CREATE_PROPERTY_SET').setOverlay.after)).toThrow(TypeError);
    const badLiveCreatedSet = structuredClone(setRenameSnap);
    badLiveCreatedSet.state.createdSets.property[0][1].properties[0].unit = 'K';
    expect(() => restoreOverlay(openTemp(), JSON.stringify(badLiveCreatedSet), options)).toThrow(TypeError);
    const badLiveMissingRow = structuredClone(badLiveCreatedSet);
    badLiveMissingRow.state.properties = badLiveMissingRow.state.properties.filter((r: unknown[]) => r[1] !== 'Pset_Moved');
    expect(() => restoreOverlay(openTemp(), JSON.stringify(badLiveMissingRow), options)).toThrow(TypeError);

    // Trust boundary: validation refuses only intra-session self-contradictions, never differences from the file alone.
    // Undamaged sessions that edit unit records (positional or named), delete/restore unit entities, or swap set-listed
    // properties before/after a rename must always restore and undo cleanly.
    const openDynamicRecords = () => {
      const v = new MutablePropertyView(null, 'm');
      v.setExpressIdWatermark(40);
      v.setOnDemandExtractor((id, view) => {
        if (id !== WALL || view?.isDeleted(13)) return [];
        const hasProps = view?.getPositionalMutationsForEntity(13)?.get(4);
        if (Array.isArray(hasProps) && hasProps[0] === '#18') {
          return [{ name: PSET, globalId: 'p', properties: [{ expressId: 18, name: 'Gap', type: Real, value: 4, unit: 'm', unitSiScale: 1, dataType: 'IFCLENGTHMEASURE' }] }];
        }
        const posPrefix = view?.getPositionalMutationsForEntity(30)?.get(2);
        const attrPrefix = view?.getAttributeMutationsForEntity(30).find(x => x.name === 'Prefix')?.value;
        const [unit, unitSiScale] = view?.isDeleted(30) ? ['#30', undefined]
          : posPrefix === '.CENTI.' || attrPrefix === 'CENTI' ? ['cm', 0.01]
          : posPrefix === '.DECI.' || attrPrefix === 'DECI' ? ['dm', 0.1]
          : ['mm', 0.001];
        return [{ name: PSET, globalId: 'p', properties: [{ expressId: 12, name: 'Gap', type: Real, value: 20, unit, ...(unitSiScale !== undefined && { unitSiScale }), dataType: 'IFCLENGTHMEASURE' }] }];
      });
      return v;
    };
    const dynView = openDynamicRecords();
    dynView.setPositionalAttribute(30, 2, '.CENTI.');
    dynView.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Width' });
    const dynEdit = dynView.setProperty(WALL, PSET, 'Width', 25, Real);
    dynView.setPositionalAttribute(30, 2, '.DECI.');
    const dynRestored = openDynamicRecords();
    restoreOverlay(dynRestored, snapshotOverlay(dynView, options), options);
    expect(dynRestored.getForEntity(WALL)[0].properties[0]).toMatchObject({ name: 'Width', value: 25, unit: 'cm', unitSiScale: 0.01 });
    replayPropertyMutation(dynRestored, dynEdit, 'undo', true);
    expect(dynRestored.getForEntity(WALL)[0].properties[0]).toMatchObject({ name: 'Width', value: 20, unit: 'cm', unitSiScale: 0.01 });

    const dynSetView = openDynamicRecords();
    dynSetView.setPositionalAttribute(30, 2, '.CENTI.');
    dynSetView.renameProperty([WALL], { psetName: PSET }, { psetName: 'Pset_Moved' });
    const dynCreate = dynSetView.getMutations().find(m => m.type === 'CREATE_PROPERTY_SET')!;
    dynSetView.setPositionalAttribute(30, 2, '.DECI.');
    const dynSetRestored = openDynamicRecords();
    restoreOverlay(dynSetRestored, snapshotOverlay(dynSetView, options), options);
    dynSetRestored.restoreSetOverlay(dynCreate.setOverlay!.after);
    expect(dynSetRestored.getForEntity(WALL).find(s => s.name === 'Pset_Moved')?.properties[0]).toMatchObject({ name: 'Gap', unit: 'cm', unitSiScale: 0.01 });

    const attrEditView = openDynamicRecords();
    attrEditView.setAttribute(30, 'Prefix', 'CENTI');
    attrEditView.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Width' });
    attrEditView.setAttribute(30, 'Prefix', 'MILLI');
    restoreOverlay(openDynamicRecords(), snapshotOverlay(attrEditView, options), options);

    const attrRemoveView = openDynamicRecords();
    attrRemoveView.setAttribute(30, 'Prefix', 'CENTI');
    attrRemoveView.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Width' });
    attrRemoveView.removeAttributeMutation(30, 'Prefix');
    restoreOverlay(openDynamicRecords(), snapshotOverlay(attrRemoveView, options), options);

    const delUnitView = openDynamicRecords();
    delUnitView.deleteEntity(30);
    delUnitView.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Width' });
    delUnitView.restoreFromTombstone(30);
    restoreOverlay(openDynamicRecords(), snapshotOverlay(delUnitView, options), options);

    const setSwapView = openDynamicRecords();
    setSwapView.setPositionalAttribute(13, 4, ['#18']);
    setSwapView.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Width' });
    setSwapView.setPositionalAttribute(13, 4, ['#12']);
    restoreOverlay(openDynamicRecords(), snapshotOverlay(setSwapView, options), options);

    const setDelView = openDynamicRecords();
    setDelView.setPositionalAttribute(13, 4, ['#18']);
    setDelView.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Width' });
    setDelView.deleteEntity(13);
    restoreOverlay(openDynamicRecords(), snapshotOverlay(setDelView, options), options);
    // Tampered journal[2]: top-level unit and unitUnscaled deleted while rows.after still carries 'K'.
    const badOmittedVsRow = structuredClone(kelvinSnap);
    delete badOmittedVsRow.journal[2].unit;
    delete badOmittedVsRow.journal[2].unitUnscaled;
    expect(() => restoreOverlay(openTemp(), JSON.stringify(badOmittedVsRow), options)).toThrow(TypeError);
    // Tampered journal[2]: unmarked top-level unit disagrees with rows.after.unit.
    const badUnmarkedMismatch = structuredClone(kelvinSnap);
    delete badUnmarkedMismatch.journal[2].unitUnscaled;
    badUnmarkedMismatch.journal[2].unit = 'METRE';
    expect(() => restoreOverlay(openTemp(), JSON.stringify(badUnmarkedMismatch), options)).toThrow(TypeError);
    // Tampered journal[2]: unitRemoved=true paired with a non-file top-level unit.
    const badRemovedWithUnit = structuredClone(kelvinSnap);
    delete badRemovedWithUnit.journal[2].unitUnscaled;
    badRemovedWithUnit.journal[2].unitRemoved = true;
    expect(() => restoreOverlay(openTemp(), JSON.stringify(badRemovedWithUnit), options)).toThrow(TypeError);

    // ASTRA 1 R2 Must-fix 2 & unified write-back checks: setOverlay.before/after/recorded sides, direct restoreSetOverlay, and applyMutations readSetOverlay.
    const setView = open();
    setView.createPropertySet(WALL, 'Pset_Session', [{ name: 'Len', value: 5, type: Real, unit: 'mm' }]);
    setView.deletePropertySet(WALL, 'Pset_Session');
    const setSnap = JSON.parse(snapshotOverlay(setView, options));
    const badCreated = structuredClone(setSnap);
    badCreated.journal[1].setOverlay.before.created.properties[0].unitSiScale = -1;
    expect(() => restoreOverlay(open(), JSON.stringify(badCreated), options)).toThrow(TypeError);
    expect(() => open().restoreSetOverlay(badCreated.journal[1].setOverlay.before)).toThrow(TypeError);
    const badRecorded = structuredClone(setSnap);
    badRecorded.journal[1].setOverlay.recorded = {
      before: structuredClone(setSnap.journal[1].setOverlay.before),
      after: structuredClone(setSnap.journal[1].setOverlay.after),
    };
    badRecorded.journal[1].setOverlay.recorded.before.created.properties[0].unitSiScale = -1;
    expect(() => restoreOverlay(open(), JSON.stringify(badRecorded), options)).toThrow(TypeError);
    const badRecordedEntry = structuredClone(setSnap);
    badRecordedEntry.journal[1].setOverlay.recorded = {
      before: {
        ...structuredClone(setSnap.journal[1].setOverlay.before),
        entries: [[`${WALL}:Pset_Session:Len`, structuredClone(tempSnap.journal[2].rows.after)]],
      },
      after: structuredClone(setSnap.journal[1].setOverlay.after),
    };
    badRecordedEntry.journal[1].setOverlay.recorded.before.entries[0][1].renamedFrom.property.unitSiOffset = 'bad';
    expect(() => restoreOverlay(open(), JSON.stringify(badRecordedEntry), options)).toThrow(TypeError);
    expect(() => open().restoreSetOverlay(badRecordedEntry.journal[1].setOverlay.recorded.before)).toThrow(TypeError);

    // applyMutations readSetOverlay drops malformed SI metadata in setOverlay.recorded (both entries and created.properties).
    const badImportSet = structuredClone(setView.getMutations()[0]);
    const recordedOverlay = badImportSet.setOverlay!;
    if (recordedOverlay.before.kind === 'property' && recordedOverlay.after.kind === 'property') {
      const badAfterEntries = structuredClone(recordedOverlay.after);
      const badRow = structuredClone(tempSnap.journal[2].rows.after);
      badRow.renamedFrom.property.unitSiScale = -1;
      badAfterEntries.entries = [[`${WALL}:Pset_Session:Len`, badRow]];
      recordedOverlay.recorded = { before: structuredClone(recordedOverlay.before), after: badAfterEntries };
    }
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const importTarget = open();
    importTarget.applyMutations([badImportSet]);
    expect(importTarget.getPropertyMutation(WALL, 'Pset_Session', 'Len')?.renamedFrom).toBeUndefined();
    expect(warnSpy).toHaveBeenCalled();

    const badImportCreated = structuredClone(setView.getMutations()[0]);
    if (badImportCreated.setOverlay?.after.kind === 'property' && badImportCreated.setOverlay.after.created) {
      badImportCreated.setOverlay.after.created.properties[0].unitSiScale = -1;
    }
    warnSpy.mockClear();
    const importCreatedTarget = open();
    importCreatedTarget.applyMutations([badImportCreated]);
    expect(importCreatedTarget.getForEntity(WALL).find(s => s.name === 'Pset_Session')?.properties[0].unitSiScale).toBeUndefined();
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();

    // Forgotten entity snapshot rows (createdSets.property and journal) are rejected too.
    const entView = open();
    const createdId = entView.createEntity('IfcWall', [null, null, 'W']).expressId;
    entView.createPropertySet(createdId, 'Pset_Forgotten', [{ name: 'Len', value: 5, type: Real, unit: 'mm' }]);
    entView.deleteEntity(createdId);
    const entSnap = JSON.parse(snapshotOverlay(entView, options));
    const badForgottenSet = structuredClone(entSnap);
    badForgottenSet.state.forgotten[0].rows.createdSets.property[0].properties[0].unitSiScale = -1;
    expect(() => restoreOverlay(open(), JSON.stringify(badForgottenSet), options)).toThrow(TypeError);
  });

  it('undoes and redoes batched renamed-property edits without scanning the journal per row (#14989)', () => {
    const N = 200;
    const ids = Array.from({ length: N }, (_, i) => i + 1);
    const view = new MutablePropertyView(null, 'm');
    view.setOnDemandExtractor(id => [{
      name: PSET, globalId: `p_${id}`,
      properties: [{ expressId: 1000 + id, name: 'Gap', type: Real, value: 20, unit: 'mm', unitSiScale: 0.001, dataType: 'IFCLENGTHMEASURE' }],
    }]);
    view.renameProperty(ids, { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Width' });
    const edits = ids.map(id => view.setProperty(id, PSET, 'Width', 30 + id, Real));
    let journalScans = 0;
    const origSome = Array.prototype.some;
    const spy = vi.spyOn(Array.prototype, 'some').mockImplementation(function(this: unknown[], ...args: Parameters<typeof origSome>) {
      if (this.length >= N * 2) journalScans++;
      return origSome.apply(this, args);
    });
    try {
      for (let i = edits.length - 1; i >= 0; i--) replayPropertyMutation(view, edits[i], 'undo', true);
      for (let i = 0; i < edits.length; i++) replayPropertyMutation(view, edits[i], 'redo', true);
    } finally {
      spy.mockRestore();
    }
    expect(journalScans).toBe(0);
    expect(view.getForEntity(ids[N - 1])[0].properties[0]).toMatchObject({ name: 'Width', value: 30 + N, unit: 'mm', unitSiScale: 0.001 });
  });
});
