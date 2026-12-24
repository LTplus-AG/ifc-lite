/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What the journal and its replay hold after an undo or redo (#14640). */
import { describe, expect, it } from 'vitest';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { MutablePropertyView } from './mutable-property-view.js';
import { restoreOverlay, snapshotOverlay } from './overlay-snapshot.js';
import { replayPropertyMutation } from './property-replay.js';
import type { Mutation } from './types.js';

const PSET = 'Pset_A', WALL = 1, { Label, Real } = PropertyValueType, { Length } = QuantityType;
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

it('refuses a saved session whose undo fields are of the wrong kind', () => {
  const options = { sourceContentHash: 'a'.repeat(64) }, view = open();
  view.renameProperty([WALL], { psetName: PSET, propName: 'Gap' }, { psetName: PSET, propName: 'Moved' });
  view.setProperty(WALL, PSET, 'Moved', 5, Real, null);
  view.setProperty(WALL, PSET, 'Note', 'new', Label);
  const saved = snapshotOverlay(view, options), restored = open();
  restoreOverlay(restored, saved, options);
  expect(restored.getMutations()).toEqual(view.getMutations());
  const accepted = Object.entries({
    oldFromFile: 'false', oldValueType: 'Label', oldUnit: 5, oldDataType: 7, unitRemoved: 'no',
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
