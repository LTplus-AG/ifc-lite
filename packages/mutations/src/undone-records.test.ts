/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What the journal and its replay hold after an undo or redo that names its record, and after removals (#14640). */
import { describe, expect, it } from 'vitest';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { applyMutationsBatch } from './apply-mutations.js';
import { MutablePropertyView } from './mutable-property-view.js';
import { restoreOverlay, snapshotOverlay } from './overlay-snapshot.js';
import type { OverlaySnapshotV1 } from './overlay-snapshot-types.js';
import { replayPropertyMutation } from './property-replay.js';
import { replayQuantityMutation } from './quantity-replay.js';
import { recordsInEffect } from './settled-journal.js';
import type { Mutation, PropertyMutation } from './types.js';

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

it.each(['original', 'edited', 'only'])('#15349 replays removal from an ordinary created set (%s member)', scenario => {
  const view = open(), options = { sourceContentHash: 'c'.repeat(64) };
  const members = [{ name: 'A', value: 1, type: Real }];
  if (scenario !== 'only') members.push({ name: 'B', value: 2, type: Real });
  view.createPropertySet(WALL, 'P', members);
  if (scenario === 'edited') {
    view.setProperty(WALL, 'P', 'A', 5, Real);
    expect(view.getPropertyValue(WALL, 'P', 'A')).toBe(5);
  }
  view.removePropertyMutation(WALL, 'P', 'A');
  const restored = open(), copy = open();
  restoreOverlay(restored, snapshotOverlay(view, options), options);
  copy.importMutations(view.exportMutations());
  for (const session of [view, restored, copy]) {
    expect(session.getPropertyValue(WALL, 'P', 'A')).toBeNull();
    const set = session.getForEntity(WALL).find(item => item.name === 'P');
    if (scenario === 'only') expect(set).toBeUndefined();
    else expect(set?.properties).toMatchObject([{ name: 'B', value: 2 }]);
    expectReplay(session);
  }
});

it.each(['unmasked', 'masked'])('#15349 resets a created override (%s file set) (#14668)', mode => {
  const view = open(), options = { sourceContentHash: 'd'.repeat(64) };
  if (mode === 'masked') view.deletePropertySet(WALL, PSET);
  view.createPropertySet(WALL, PSET, [{ name: 'Gap', value: 40, type: Real }]);
  expect(view.getPropertyValue(WALL, PSET, 'Gap')).toBe(40);
  view.removePropertyMutation(WALL, PSET, 'Gap');
  const restored = open();
  restoreOverlay(restored, snapshotOverlay(view, options), options);
  for (const session of [view, restored]) {
    expect(session.getPropertyValue(WALL, PSET, 'Gap')).toBe(mode === 'masked' ? null : 20);
    expect(session.getMutations().some(row => row.type === 'DELETE_PROPERTY')).toBe(mode === 'masked');
    expectReplay(session);
  }
});

it('#15349 still resets independent edits without appending a deletion', () => {
  const view = open();
  view.setProperty(WALL, PSET, 'Gap', 40, Real);
  view.removePropertyMutation(WALL, PSET, 'Gap');
  expect(view.getPropertyValue(WALL, PSET, 'Gap')).toBe(20);
  expect(view.getMutations().map(row => row.type)).toEqual(['UPDATE_PROPERTY']);
  expectReplay(view);
});

it.each(['good', 'x'])('#15349 recovers a missing V1 rename row with sibling Note=%s', note => {
  const source = open(), options = { sourceContentHash: 'b'.repeat(64) };
  const moved = 'Moved';
  source.renameProperty([WALL], { psetName: PSET }, { psetName: moved });
  if (note === 'x') source.setProperty(WALL, moved, 'Note', note, Label);
  // c5e1a5c580df removePropertyMutation forgot only the override. The saved created
  // set still displayed Gap, and the original rename journal retained its file row.
  const dto = JSON.parse(snapshotOverlay(source, options)) as OverlaySnapshotV1;
  Reflect.deleteProperty(dto.state, 'propertyRows');
  dto.state.properties = dto.state.properties.filter(([id, set, name]) => id !== WALL || set !== moved || name !== 'Gap');
  const original = dto.journal.find(row => row.type === 'CREATE_PROPERTY_SET')?.setOverlay?.after;
  if (original?.kind !== 'property') throw new Error('Expected the original rename');
  expect(original.created?.properties.find(p => p.name === 'Note')?.value).toBe('good');
  expect(dto.state.createdSets.property[0][1].properties.find(p => p.name === 'Note')?.value).toBe(note);
  const bytes = JSON.stringify(dto);
  const restored = open();
  restoreOverlay(restored, bytes, options);
  const reopened = open();
  restoreOverlay(reopened, snapshotOverlay(restored, options), options);
  for (const view of [restored, reopened]) {
    expect(view.getPropertyMutation(WALL, moved, 'Gap')?.renamedFrom).toMatchObject({
      psetName: PSET, sourceId: 101, property: { value: 20, unit: 'MILLIMETRE' },
    });
    expect(view.getPropertyValue(WALL, moved, 'Note')).toBe(note);
    expect(view.getPropertyValue(WALL, moved, 'Gap')).toBe(20);
    expect(shown(view)).toEqual(shown(source));
    expectReplay(view);
  }
  reopened.removePropertyMutation(WALL, moved, 'Gap');
  expect(reopened.getPropertyValue(WALL, moved, 'Gap')).toBeNull();
  expectReplay(reopened);

  const modern = JSON.parse(bytes) as OverlaySnapshotV1;
  Object.assign(modern.state, { propertyRows: 'aligned' });
  expect(() => restoreOverlay(open(), JSON.stringify(modern), options)).toThrow(/matching SET/);
  dto.state.createdSets.property[0][1].properties.find(p => p.name === 'Gap')!.value = 99;
  const untouched = open();
  expect(() => restoreOverlay(untouched, JSON.stringify(dto), options)).toThrow(/matching SET/);
  expect(shown(untouched)).toEqual(shown(open()));
});

it.each([
  { scenario: 'edited member', set: 'Moved', name: 'Gap', value: 5 },
  { scenario: 'added member', set: 'Moved', name: 'New', value: 1 },
  { scenario: 'second rename', set: 'Final', name: 'Gap', value: 20 },
])('#15349 reopens a V1 reset after a set rename ($scenario)', ({ set, name, value }) => {
  const source = open(), options = { sourceContentHash: 'e'.repeat(64) };
  source.renameProperty([WALL], { psetName: PSET }, { psetName: 'Moved' });
  if (set === 'Final') source.renameProperty([WALL], { psetName: 'Moved' }, { psetName: set });
  else source.setProperty(WALL, set, name, value, Real);

  // Reconstruct c5e1a5c580df's reset. It removed only the row, leaving the
  // member visible and the write live. It did not record inherited file units.
  const dto = JSON.parse(snapshotOverlay(source, options)) as OverlaySnapshotV1;
  Reflect.deleteProperty(dto.state, 'propertyRows');
  const write = dto.journal.find(edit => edit.type === 'UPDATE_PROPERTY' && edit.propName === name);
  if (write) {
    delete write.unitFromFile;
    delete write.unit;
  }
  dto.state.properties = dto.state.properties.filter(([id, pset, member]) => id !== WALL || pset !== set || member !== name);
  const saved = dto.state.createdSets.property.find(([, item]) => item.name === set)?.[1].properties.find(p => p.name === name);
  expect(saved?.value).toBe(value);
  const restored = open();
  restoreOverlay(restored, JSON.stringify(dto), options);
  expect(restored.getPropertyValue(WALL, set, name)).toBe(value);
  expect(restored.getPropertyMutation(WALL, set, name)).toMatchObject({ operation: 'SET', value, valueType: Real });
  if (name === 'Gap') {
    expect(restored.getPropertyMutation(WALL, set, name)?.renamedFrom).toMatchObject({
      psetName: PSET, sourceId: 101, property: { value, unit: 'MILLIMETRE' },
    });
  }
  expect(shown(restored)).toEqual(shown(source));
  expectReplay(restored);

  saved!.value = 99;
  expect(() => restoreOverlay(open(), JSON.stringify(dto), options)).toThrow(/matching SET/);
});

// #15349. Reconstruct the unmarked c5e1a5c580df save after
// removePropertyMutation. The old writer dropped only the destination row.
// For a member move the null before row made the journal mark the write
// and its later edits undone, leaving the paired source removal active.
describe.each(['file', 'before', 'after', 'renamed', 'moved'])('legacy V1 member from %s', origin => {
  it.each([false, true])('#15349 restores the value visible after reset (edited %s)', edited => {
    const source = open(), options = { sourceContentHash: 'f'.repeat(64) };
    const set = 'Moved', moved = origin === 'renamed' || origin === 'moved';
    const name = moved ? 'Gap2' : origin === 'file' ? 'Gap' : 'New';
    if (origin === 'before') source.setProperty(WALL, PSET, name, 1, Real);
    source.renameProperty([WALL], { psetName: PSET }, { psetName: set });
    if (origin === 'after') source.setProperty(WALL, set, name, 1, Real);
    if (origin === 'moved') {
      source.setProperty(WALL, 'Other', 'Keep', 10, Real);
      source.setProperty(WALL, 'Other', 'Gap', 1, Real);
    }
    if (moved) {
      source.renameProperty([WALL], { psetName: origin === 'moved' ? 'Other' : set, propName: 'Gap' },
        { psetName: set, propName: name });
    }
    if (edited) source.setProperty(WALL, set, name, 2, Real);
    const file = origin === 'file' || origin === 'renamed';
    const value = edited ? 2 : file ? 20 : 1;
    const dto = JSON.parse(snapshotOverlay(source, options)) as OverlaySnapshotV1;
    Reflect.deleteProperty(dto.state, 'propertyRows');
    dto.state.properties = dto.state.properties.filter(([id, pset, member]) => id !== WALL || pset !== set || member !== name);
    for (const edit of dto.journal) {
      if (edit.entityId !== WALL || edit.psetName !== set || edit.propName !== name) continue;
      if (moved) edit.undone = true;
      if (edit.type === 'UPDATE_PROPERTY' && edit.unitFromFile) {
        delete edit.unitFromFile;
        delete edit.unit;
      }
    }
    const saved = dto.state.createdSets.property.find(([, item]) => item.name === set)?.[1].properties.find(p => p.name === name);
    expect(saved?.value).toBe(value);
    const restored = open();
    restoreOverlay(restored, JSON.stringify(dto), options);
    expect(restored.getPropertyValue(WALL, set, name)).toBe(value);
    const row = restored.getPropertyMutation(WALL, set, name);
    expect(row).toMatchObject({ operation: 'SET', value, valueType: Real });
    if (file) {
      expect(row?.renamedFrom).toMatchObject({
        psetName: PSET, sourceId: 101, property: { name: 'Gap', value, unit: 'MILLIMETRE' },
      });
    } else expect(row?.renamedFrom).toBeUndefined();
    expect(shown(restored)).toEqual(shown(source));
    expectReplay(restored);
    const reopened = open();
    restoreOverlay(reopened, snapshotOverlay(restored, options), options);
    expect(shown(reopened)).toEqual(shown(source));
    expectReplay(reopened);

    if (moved) {
      const unpaired = structuredClone(dto);
      const removal = unpaired.journal.find(edit => edit.type === 'DELETE_PROPERTY' && edit.renamedPath?.to.propName === name);
      expect(removal).toBeDefined();
      removal!.undone = true;
      expect(() => restoreOverlay(open(), JSON.stringify(unpaired), options)).toThrow(/matching SET/);
    }
    Object.assign(dto.state, { propertyRows: 'aligned' });
    expect(() => restoreOverlay(open(), JSON.stringify(dto), options)).toThrow(/matching SET/);
    Reflect.deleteProperty(dto.state, 'propertyRows');
    saved!.value = 99;
    expect(() => restoreOverlay(open(), JSON.stringify(dto), options)).toThrow(/matching SET/);
  });
});

it('#15349 restores a renamed set after removing a member override', () => {
  const view = open(), options = { sourceContentHash: 'a'.repeat(64) };
  const moved = 'Pset_Moved';
  view.renameProperty([WALL], { psetName: PSET }, { psetName: moved });
  expect(view.getPropertyValue(WALL, moved, 'Gap')).toBe(20);
  view.removePropertyMutation(WALL, moved, 'Gap');

  expectReplay(view);
  const restored = open(), once = open(), twice = open();
  restoreOverlay(restored, snapshotOverlay(view, options), options);
  expectReplay(restored);
  once.importMutations(view.exportMutations());
  twice.importMutations(once.exportMutations());
  for (const session of [view, restored, once, twice]) {
    expect(session.getPropertyMutation(WALL, moved, 'Gap')).toBeUndefined();
    expect(session.getPropertyValue(WALL, moved, 'Gap')).toBeNull();
    expect(session.getForEntity(WALL)).toMatchObject([{
      name: moved, properties: [{ name: 'Note', value: 'good' }, { name: 'Range', values: ['1', '9'] }],
    }]);
  }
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
    const moved = view.getForEntity(WALL)[0].properties.find(p => p.name === 'Moved');
    expect(moved).toMatchObject({ value: 5, dataType: 'IFCREAL' });
    expect(moved?.unit).toBeUndefined();
    expectReplay(view);
  });

  it('#15349 restores the inherited file-unit write when the later unit change is undone', () => {
    const view = open();
    view.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Moved' });
    const deletion = view.deleteProperty(WALL, PSET, 'Moved')!;
    property(view, deletion, 'undo');
    const edit = view.setProperty(WALL, PSET, 'Moved', 5, Real);
    // A host replays the exported record by id, without local overlay snapshots.
    const earlier = journal(view).find(row => row.id === edit.id)!;
    expect(earlier).toMatchObject({ unitFromFile: true, unit: 'MILLIMETRE' });
    expect(earlier.rows).toBeUndefined();
    property(view, edit, 'undo');
    property(view, deletion, 'redo');
    expect(view.getPropertyValue(WALL, PSET, 'Moved')).toBeNull();
    property(view, earlier, 'redo');
    const later = view.setProperty(WALL, PSET, 'Moved', 8, Real, 'CENTIMETRE');
    property(view, earlier, 'undo');
    property(view, later, 'redo');
    expect(view.getPropertyValue(WALL, PSET, 'Moved')).toBe(8);
    property(view, later, 'undo');

    const records = journal(view);
    expect(records.filter(row => row.id === edit.id)).toEqual([earlier]);
    expect(records.some(row => row.id === later.id)).toBe(false);
    const imported = open();
    imported.importMutations(view.exportMutations());
    for (const session of [view, imported]) {
      const moved = session.getForEntity(WALL)[0].properties.filter(p => p.name === 'Moved');
      expect(moved).toMatchObject([{ value: 5, unit: 'MILLIMETRE', dataType: 'IFCLENGTHMEASURE' }]);
      expect(session.getPropertyMutation(WALL, PSET, 'Moved')?.renamedFrom?.unitChanged).toBe(false);
    }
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
    expect([unitless.getPropertyValue(WALL, PSET, 'Moved'), unit(unitless)]).toEqual(['plain', undefined]);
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

  it('accepts unmarked 6.1.0 unitRemoved rows with unitChanged across replay, recordsInEffect, applyMutationsBatch, and restoreOverlay (#14989)', () => {
    const hash = 'sha256:' + 'b'.repeat(64);
    const options = { sourceContentHash: hash };
    const makeLegacyRecord = (originUnit?: string): Mutation => {
      const before: PropertyMutation = {
        operation: 'SET',
        renameDestination: true,
        renamedFrom: {
          psetName: PSET,
          sourceId: 101,
          property: { name: 'Gap', type: Real, value: 1, unit: 'METRE', dataType: 'IFCLENGTHMEASURE' },
          edited: true,
          unitChanged: true,
        },
        value: 1,
        valueType: Real,
        unit: 'METRE',
        dataType: 'IFCLENGTHMEASURE',
      };
      const after: PropertyMutation = {
        operation: 'SET',
        renameDestination: true,
        renamedFrom: {
          psetName: PSET,
          sourceId: 101,
          property: {
            name: 'Gap',
            type: Real,
            value: 5,
            ...(originUnit !== undefined && { unit: originUnit }),
            dataType: 'IFCLENGTHMEASURE',
          },
          edited: true,
          unitChanged: true,
        },
        value: 5,
        valueType: Real,
        dataType: 'IFCLENGTHMEASURE',
      };
      return {
        id: `legacy-clear-${originUnit ?? 'none'}`,
        type: 'UPDATE_PROPERTY',
        propertyRename: true,
        timestamp: 4,
        modelId: 'm',
        entityId: WALL,
        psetName: PSET,
        propName: 'Moved',
        oldValue: 1,
        newValue: 5,
        valueType: Real,
        unitRemoved: true,
        dataType: 'IFCLENGTHMEASURE',
        oldValueType: Real,
        oldUnit: 'METRE',
        oldDataType: 'IFCLENGTHMEASURE',
        rows: { before, after },
      };
    };

    const prepareRenamed = (withSource: boolean): MutablePropertyView => {
      const view = open();
      view.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Moved' });
      view.setProperty(WALL, PSET, 'Moved', 1, Real, 'METRE');
      if (!withSource) view.setOnDemandExtractor(() => []);
      return view;
    };

    const makeLegacySnapshot = (originUnit?: string): { json: string; id: string } => {
      const base = prepareRenamed(true);
      const edit = base.setProperty(WALL, PSET, 'Moved', 5, Real, null);
      const dto = JSON.parse(snapshotOverlay(base, options)) as OverlaySnapshotV1;
      const legacy = makeLegacyRecord(originUnit);
      const entry = dto.journal.find(row => row.id === edit.id)!;
      delete entry.unit;
      delete entry.unitFromFile;
      entry.unitRemoved = true;
      entry.rows = structuredClone(legacy.rows);
      const stateRow = dto.state.properties.find(row => row[0] === WALL && row[1] === PSET && row[2] === 'Moved')!;
      stateRow[3] = structuredClone(legacy.rows!.after!);
      return { json: JSON.stringify(dto), id: edit.id };
    };

    for (const originUnit of ['METRE', undefined] as const) {
      const legacy = makeLegacyRecord(originUnit);

      // 1. recordsInEffect strips rows and preserves the unmarked legacy record without fabricating marks.
      const effective = recordsInEffect([structuredClone(legacy)]);
      expect(effective).toHaveLength(1);
      expect(effective[0]).toMatchObject({ id: legacy.id, newValue: 5, unitRemoved: true, oldUnit: 'METRE' });
      expect(effective[0].rows).toBeUndefined();
      expect(effective[0].unit).toBeUndefined();
      expect(effective[0].unitFromFile).toBeUndefined();
      expect(effective[0].unitSiScale).toBeUndefined();
      expect(effective[0].unitSiOffset).toBeUndefined();
      expect(effective[0].unitUnscaled).toBeUndefined();

      // 2. replayPropertyMutation (skipHistory: false) applies the unit removal cleanly with and without file source.
      const replayWithSource = prepareRenamed(true);
      replayPropertyMutation(replayWithSource, structuredClone(legacy), 'redo', false);
      expect(replayWithSource.getForEntity(WALL)[0].properties.find(p => p.name === 'Moved'))
        .toMatchObject({ value: 5, unit: 'MILLIMETRE', dataType: 'IFCLENGTHMEASURE' });
      expect(replayWithSource.getPropertyMutation(WALL, PSET, 'Moved')?.renamedFrom?.unitChanged).toBe(false);

      const replayWithoutSource = prepareRenamed(false);
      replayPropertyMutation(replayWithoutSource, structuredClone(legacy), 'redo', false);
      const clearedReplay = replayWithoutSource.getForEntity(WALL)[0].properties.find(p => p.name === 'Moved');
      expect(clearedReplay).toMatchObject({ value: 5, dataType: 'IFCLENGTHMEASURE' });
      expect(clearedReplay?.unit).toBeUndefined();
      expect(replayWithoutSource.getPropertyMutation(WALL, PSET, 'Moved')?.renamedFrom?.unitChanged).toBe(false);

      // 3. applyMutationsBatch accepts the legacy record (with rows) and updates live state cleanly.
      const batchWithSource = prepareRenamed(true);
      applyMutationsBatch(batchWithSource, [structuredClone(legacy)], () => false, () => {}, () => {});
      expect(batchWithSource.getForEntity(WALL)[0].properties.find(p => p.name === 'Moved'))
        .toMatchObject({ value: 5, unit: 'MILLIMETRE', dataType: 'IFCLENGTHMEASURE' });
      expect(batchWithSource.getPropertyMutation(WALL, PSET, 'Moved')?.renamedFrom?.unitChanged).toBe(false);

      const batchWithoutSource = prepareRenamed(false);
      applyMutationsBatch(batchWithoutSource, [structuredClone(legacy)], () => false, () => {}, () => {});
      const clearedBatch = batchWithoutSource.getForEntity(WALL)[0].properties.find(p => p.name === 'Moved');
      expect(clearedBatch).toMatchObject({ value: 5, dataType: 'IFCLENGTHMEASURE' });
      expect(clearedBatch?.unit).toBeUndefined();
      expect(batchWithoutSource.getPropertyMutation(WALL, PSET, 'Moved')?.renamedFrom?.unitChanged).toBe(false);

      // 4. restoreOverlay accepts a 6.1.0 snapshot carrying the legacy row, and supports undo/redo, follow-up edit, export, and snapshot reload.
      const { json, id } = makeLegacySnapshot(originUnit);
      const restored = open();
      restoreOverlay(restored, json, options);
      expect(restored.getPropertyValue(WALL, PSET, 'Moved')).toBe(5);
      const restoredRow = restored.getPropertyMutation(WALL, PSET, 'Moved');
      expect(restoredRow).toMatchObject({
        operation: 'SET',
        renamedFrom: { unitChanged: true },
      });
      expect(restoredRow?.unit).toBeUndefined();
      expect(restored.getForEntity(WALL)[0].properties.find(p => p.name === 'Moved')?.unit).toBe(originUnit);
      const restoredRecord = restored.getMutations().find(row => row.id === id)!;
      expect(restoredRecord.unitRemoved).toBe(true);
      expect(restoredRecord.unitFromFile).toBeUndefined();
      // Undo and redo via replayPropertyMutation (skipHistory: true) preserve rows.before and rows.after.
      property(restored, restoredRecord, 'undo');
      expect(restored.getForEntity(WALL)[0].properties.find(p => p.name === 'Moved')).toMatchObject({ value: 1, unit: 'METRE' });
      property(restored, restoredRecord, 'redo');
      expect(restored.getPropertyValue(WALL, PSET, 'Moved')).toBe(5);
      const redoneRow = restored.getPropertyMutation(WALL, PSET, 'Moved');
      expect(redoneRow?.renamedFrom?.unitChanged).toBe(true);
      expect(redoneRow?.unit).toBeUndefined();
      expect(restored.getForEntity(WALL)[0].properties.find(p => p.name === 'Moved')?.unit).toBe(originUnit);
      // Follow-up value-only edit on the restored legacy row stays consistent across undo/redo, export, and snapshot reload.
      const followUp = restored.setProperty(WALL, PSET, 'Moved', 6, Real);
      expect(restored.getPropertyValue(WALL, PSET, 'Moved')).toBe(6);
      expect(restored.getForEntity(WALL)[0].properties.find(p => p.name === 'Moved')?.unit).toBe(originUnit);
      if (originUnit === undefined) {
        expect(followUp.unit).toBeUndefined();
        expect(followUp.unitFromFile).toBe(true);
        expect(restored.getPropertyMutation(WALL, PSET, 'Moved')?.renamedFrom?.unitChanged).toBe(false);
      } else {
        expect(followUp.unit).toBe('METRE');
        expect(followUp.unitUnscaled).toBe(true);
        expect(restored.getPropertyMutation(WALL, PSET, 'Moved')?.renamedFrom?.unitChanged).toBe(true);
      }
      property(restored, followUp, 'undo');
      expect(restored.getPropertyValue(WALL, PSET, 'Moved')).toBe(5);
      expect(restored.getPropertyMutation(WALL, PSET, 'Moved')?.renamedFrom?.unitChanged).toBe(true);
      expect(restored.getForEntity(WALL)[0].properties.find(p => p.name === 'Moved')?.unit).toBe(originUnit);
      property(restored, followUp, 'redo');
      expect(restored.getPropertyValue(WALL, PSET, 'Moved')).toBe(6);
      expect(restored.getForEntity(WALL)[0].properties.find(p => p.name === 'Moved')?.unit).toBe(originUnit);
      // Exporting the restored session and importing into a fresh view succeeds cleanly.
      const reimported = open();
      reimported.importMutations(restored.exportMutations());
      expect(reimported.getForEntity(WALL)[0].properties.find(p => p.name === 'Moved'))
        .toMatchObject({ value: 6, unit: originUnit ?? 'MILLIMETRE', dataType: 'IFCLENGTHMEASURE' });
      expect(reimported.getPropertyMutation(WALL, PSET, 'Moved')?.renamedFrom?.unitChanged).toBe(originUnit !== undefined);
      // Saving and reloading a fresh snapshot after the follow-up edit succeeds cleanly.
      const reloaded = open();
      restoreOverlay(reloaded, snapshotOverlay(restored, options), options);
      expect(reloaded.getPropertyValue(WALL, PSET, 'Moved')).toBe(6);
      expect(reloaded.getForEntity(WALL)[0].properties.find(p => p.name === 'Moved')?.unit).toBe(originUnit);
      expect(reloaded.getPropertyMutation(WALL, PSET, 'Moved')?.renamedFrom?.unitChanged).toBe(originUnit !== undefined);
    }

    // Also verify a 6.1.0 snapshot of a renamed property set (createdSets.property) restores cleanly.
    const setSource = open();
    setSource.renameProperty([WALL], { psetName: PSET }, { psetName: 'Pset_Moved' });
    setSource.setProperty(WALL, 'Pset_Moved', 'Gap', 1, Real, 'METRE');
    const setClear = setSource.setProperty(WALL, 'Pset_Moved', 'Gap', 5, Real, null);
    const setDto = JSON.parse(snapshotOverlay(setSource, options)) as OverlaySnapshotV1;
    const setLegacy = makeLegacyRecord('METRE');
    const setEntry = setDto.journal.find(row => row.id === setClear.id)!;
    delete setEntry.unit;
    delete setEntry.unitFromFile;
    setEntry.unitRemoved = true;
    setEntry.rows = structuredClone(setLegacy.rows);
    const setStateRow = setDto.state.properties.find(row => row[0] === WALL && row[1] === 'Pset_Moved' && row[2] === 'Gap')!;
    setStateRow[3] = structuredClone(setLegacy.rows!.after!);
    const createdSet = setDto.state.createdSets.property.find(row => row[0] === WALL && row[1].name === 'Pset_Moved')![1];
    const createdGap = createdSet.properties.find(p => p.name === 'Gap')!;
    createdGap.unit = 'METRE';
    delete createdGap.unitSiScale;
    delete createdGap.unitSiOffset;
    const restoredSet = open();
    restoreOverlay(restoredSet, JSON.stringify(setDto), options);
    expect(restoredSet.getForEntity(WALL).find(s => s.name === 'Pset_Moved')?.properties.find(p => p.name === 'Gap'))
      .toMatchObject({ value: 5, unit: 'METRE' });
  });

  it('still rejects conflicting marked or non-unitRemoved records with unitChanged across replay, recordsInEffect, applyMutationsBatch, and restoreOverlay (#14989)', () => {
    const hash = 'sha256:' + 'c'.repeat(64);
    const options = { sourceContentHash: hash };
    const beforeRow: PropertyMutation = {
      operation: 'SET',
      renameDestination: true,
      renamedFrom: {
        psetName: PSET,
        sourceId: 101,
        property: { name: 'Gap', type: Real, value: 1, unit: 'METRE', dataType: 'IFCLENGTHMEASURE' },
        edited: true,
        unitChanged: true,
      },
      value: 1,
      valueType: Real,
      unit: 'METRE',
      dataType: 'IFCLENGTHMEASURE',
    };
    const afterRow = (rowUnit?: string, originUnit?: string): PropertyMutation => ({
      operation: 'SET',
      renameDestination: true,
      renamedFrom: {
        psetName: PSET,
        sourceId: 101,
        property: {
          name: 'Gap',
          type: Real,
          value: 5,
          ...(originUnit !== undefined && { unit: originUnit }),
          dataType: 'IFCLENGTHMEASURE',
        },
        edited: true,
        unitChanged: true,
      },
      value: 5,
      valueType: Real,
      ...(rowUnit !== undefined && { unit: rowUnit }),
      dataType: 'IFCLENGTHMEASURE',
    });
    const baseRecord: Mutation = {
      id: 'bad-record',
      type: 'UPDATE_PROPERTY',
      propertyRename: true,
      timestamp: 4,
      modelId: 'm',
      entityId: WALL,
      psetName: PSET,
      propName: 'Moved',
      oldValue: 1,
      newValue: 5,
      valueType: Real,
      unitRemoved: true,
      dataType: 'IFCLENGTHMEASURE',
      oldValueType: Real,
      oldUnit: 'METRE',
      oldDataType: 'IFCLENGTHMEASURE',
      rows: { before: beforeRow, after: afterRow(undefined, 'METRE') },
    };

    const seed = open();
    seed.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Moved' });
    seed.setProperty(WALL, PSET, 'Moved', 1, Real, 'METRE');
    const clearEdit = seed.setProperty(WALL, PSET, 'Moved', 5, Real, null);
    const templateDto = JSON.parse(snapshotOverlay(seed, options)) as OverlaySnapshotV1;

    const snapshotWith = (mutated: Mutation): string => {
      const dto = structuredClone(templateDto);
      const index = dto.journal.findIndex(row => row.id === clearEdit.id);
      dto.journal[index] = { ...structuredClone(mutated), id: clearEdit.id };
      return JSON.stringify(dto);
    };

    const invalidCases: Array<[string, Mutation]> = [
      ['unitFromFile: true with unit: undefined and unitChanged: true', { ...structuredClone(baseRecord), unitFromFile: true, rows: { before: beforeRow, after: afterRow(undefined, undefined) } }],
      ['unitFromFile: true with unit: METRE and unitChanged: true', { ...structuredClone(baseRecord), unitFromFile: true, unit: 'METRE', rows: { before: beforeRow, after: afterRow(undefined, 'METRE') } }],
      ['non-unitRemoved (omitted) with unit: undefined and unitChanged: true', (() => { const copy = structuredClone(baseRecord); delete copy.unitRemoved; return copy; })()],
      ['non-unitRemoved (false) with unit: undefined and unitChanged: true', { ...structuredClone(baseRecord), unitRemoved: false }],
      ['contradictory rows.after.unit with unitRemoved: true', { ...structuredClone(baseRecord), rows: { before: beforeRow, after: afterRow('METRE', 'METRE') } }],
      ['conflicting named unit with unitRemoved: true', { ...structuredClone(baseRecord), unit: 'METRE' }],
      ['conflicting unitUnscaled with unitRemoved: true', { ...structuredClone(baseRecord), unit: 'METRE', unitUnscaled: true }],
      ['conflicting unitSiScale with unitRemoved: true', { ...structuredClone(baseRecord), unit: 'METRE', unitSiScale: 0.001 }],
      ['non-SET rows.after with unitRemoved: true', { ...structuredClone(baseRecord), rows: { before: beforeRow, after: { operation: 'DELETE' } } }],
      ['contradictory nested unit label (METRE -> FOOT) on same source with unitRemoved: true', { ...structuredClone(baseRecord), rows: { before: beforeRow, after: afterRow(undefined, 'FOOT') } }],
      ['altered nested unitSiScale on same source with unitRemoved: true', {
        ...structuredClone(baseRecord),
        rows: {
          before: {
            ...structuredClone(beforeRow),
            unit: 'MILLIMETRE',
            renamedFrom: {
              ...structuredClone(beforeRow.renamedFrom!),
              property: { ...structuredClone(beforeRow.renamedFrom!.property), unit: 'MILLIMETRE', unitSiScale: 0.001 },
            },
          },
          after: {
            ...afterRow(undefined, 'MILLIMETRE'),
            renamedFrom: {
              ...afterRow(undefined, 'MILLIMETRE').renamedFrom!,
              property: { ...afterRow(undefined, 'MILLIMETRE').renamedFrom!.property, unitSiScale: 0.01 },
            },
          },
        },
      }],
      ['altered nested unitSiOffset on same source with unitRemoved: true', {
        ...structuredClone(baseRecord),
        rows: {
          before: {
            ...structuredClone(beforeRow),
            unit: '°C',
            renamedFrom: {
              ...structuredClone(beforeRow.renamedFrom!),
              property: { ...structuredClone(beforeRow.renamedFrom!.property), unit: '°C', unitSiScale: 1, unitSiOffset: 273.15 },
            },
          },
          after: {
            ...afterRow(undefined, '°C'),
            renamedFrom: {
              ...afterRow(undefined, '°C').renamedFrom!,
              property: { ...afterRow(undefined, '°C').renamedFrom!.property, unitSiScale: 1, unitSiOffset: 270 },
            },
          },
        },
      }],
      ['non-unitChanged before escalated to unitChanged after on same source with unitRemoved: true', {
        ...structuredClone(baseRecord),
        rows: {
          before: {
            ...structuredClone(beforeRow),
            unit: undefined,
            renamedFrom: { ...structuredClone(beforeRow.renamedFrom!), unitChanged: false },
          },
          after: afterRow(undefined, 'METRE'),
        },
      }],
      ['changed nested property name with same sourceId (METRE -> FOOT) and unitRemoved: true', {
        ...structuredClone(baseRecord),
        rows: {
          before: beforeRow,
          after: {
            ...afterRow(undefined, 'FOOT'),
            renamedFrom: {
              ...afterRow(undefined, 'FOOT').renamedFrom!,
              property: { ...afterRow(undefined, 'FOOT').renamedFrom!.property, name: 'Other' },
            },
          },
        },
      }],
    ];

    for (const [label, invalid] of invalidCases) {
      expect(() => recordsInEffect([structuredClone(invalid)]), `recordsInEffect: ${label}`).toThrow(TypeError);
      expect(() => replayPropertyMutation(open(), structuredClone(invalid), 'redo', false), `replayPropertyMutation: ${label}`).toThrow(TypeError);
      expect(() => applyMutationsBatch(open(), [structuredClone(invalid)], () => false, () => {}, () => {}), `applyMutationsBatch: ${label}`).toThrow(TypeError);
      expect(() => restoreOverlay(open(), snapshotWith(invalid), options), `restoreOverlay: ${label}`).toThrow(TypeError);
    }

    // Malformed non-undefined unit (`null`) with unitRemoved: true and unitChanged: true is also rejected.
    const nullUnitDto = structuredClone(templateDto);
    const nullIndex = nullUnitDto.journal.findIndex(row => row.id === clearEdit.id);
    nullUnitDto.journal[nullIndex] = { ...structuredClone(baseRecord), id: clearEdit.id };
    Object.assign(nullUnitDto.journal[nullIndex], { unit: null });
    expect(() => restoreOverlay(open(), JSON.stringify(nullUnitDto), options)).toThrow(TypeError);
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
