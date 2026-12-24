/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Edits in a view that cannot read the file's own property sets (#14977). */

import { describe, expect, it } from 'vitest';
import { PropertyTableBuilder, PropertyValueType, StringTable, type PropertySet } from '@ifc-lite/data';
import { undoRecordedMutationOperations } from './compound-recording.js';
import { MutablePropertyView } from './mutable-property-view.js';
import { replayPropertyMutation } from './property-replay.js';

const FILE_SETS = (): PropertySet[] => [{
  name: 'Pset_X', globalId: 'g',
  properties: ['A', 'B'].map(name => ({ name, type: PropertyValueType.String, value: name.toLowerCase() })),
}];
const names = (view: MutablePropertyView) => view.getForEntity(1, FILE_SETS).flatMap(set => set.properties.map(p => `${p.name}=${p.value}`));

describe('a view without a property base', () => {
  it('a table without rows is no base, one with rows or an extractor is', () => {
    const strings = new StringTable();
    const empty = new PropertyTableBuilder(strings).build();
    const builder = new PropertyTableBuilder(strings);
    builder.add({ entityId: 1, psetName: 'P', psetGlobalId: 'g', propName: 'A', propType: PropertyValueType.String, value: 'a' });
    expect(new MutablePropertyView(null, 'm').hasPropertyBase()).toBe(false);
    expect(new MutablePropertyView(builder.build(), 'm').hasPropertyBase()).toBe(true);
    const view = new MutablePropertyView(empty, 'm');
    expect(view.hasPropertyBase()).toBe(false);
    view.setOnDemandExtractor(() => []);
    expect(view.hasPropertyBase()).toBe(true);
  });

  it('remembers that an edited property was deleted, but not that its edit was undone', () => {
    const view = new MutablePropertyView(null, 'm');
    view.setProperty(1, 'Pset_X', 'B', 'new');
    expect(names(view)).toEqual(['A=a', 'B=new']);
    view.deleteProperty(1, 'Pset_X', 'B', true);
    expect(names(view)).toEqual(['A=a', 'B=b']);
    view.setProperty(1, 'Pset_X', 'B', 'new');
    view.deleteProperty(1, 'Pset_X', 'B');
    expect(names(view)).toEqual(['A=a']);
    view.setProperty(1, 'Pset_X', 'B', 'again');
    expect(names(view)).toEqual(['A=a', 'B=again']);
  });

  it('remembers a deleted set, and its undo brings the set back', () => {
    const view = new MutablePropertyView(null, 'm');
    const { setOverlay } = view.deletePropertySet(1, 'Pset_X');
    expect(names(view)).toEqual([]);
    view.restoreSetOverlay(setOverlay!.before);
    expect(names(view)).toEqual(['A=a', 'B=b']);
  });

  it('lists the deletion of a property that only the file has', () => {
    const view = new MutablePropertyView(null, 'm');
    view.setProperty(1, 'Pset_X', 'B', 'new');
    view.deleteProperty(1, 'Pset_X', 'B');
    const deletion = { entityId: 1, kind: 'property', setName: 'Pset_X', name: 'B', deleted: true };
    expect(view.getEffectiveChanges()).toEqual([deletion]);
    expect(view.getEffectiveChanges(1)).toEqual([deletion]);
  });

  it('remembers through undoRecordedMutationOperations that a property was deleted before its last edit', () => {
    const view = new MutablePropertyView(null, 'm');
    view.setProperty(1, 'Pset_X', 'B', 'new');
    view.deleteProperty(1, 'Pset_X', 'B');
    view.setProperty(1, 'Pset_X', 'B', 'again');
    const undo = () => undoRecordedMutationOperations(view, 1, (draft, record) => replayPropertyMutation(draft, record, 'undo', true));
    undo();
    expect(names(view)).toEqual(['A=a']);
    undo();
    expect(names(view)).toEqual(['A=a', 'B=new']);
    undo();
    expect(names(view)).toEqual(['A=a', 'B=b']);
  });

  it('keeps Pset:X.A and Pset.X:A apart when deleting or checking blind edits (#14841 x #14977)', () => {
    const sets = (): PropertySet[] => [
      { name: 'Pset', globalId: 'g1', properties: [{ name: 'X:A', type: PropertyValueType.String, value: 'plain' }] },
      { name: 'Pset:X', globalId: 'g2', properties: [{ name: 'A', type: PropertyValueType.String, value: 'colon' }] },
    ];
    const view = new MutablePropertyView(null, 'm');
    view.setProperty(1, 'Pset:X', 'A', 'edited');
    view.deleteProperty(1, 'Pset:X', 'A');
    const shown = view.getForEntity(1, sets).map(s => [s.name, s.properties.map(p => [p.name, p.value])]);
    expect(shown).toEqual([['Pset', [['X:A', 'plain']]]]);
    expect(view.getEffectiveChanges(1)).toEqual([{ entityId: 1, kind: 'property', setName: 'Pset:X', name: 'A', deleted: true }]);
    expect(() => view.refuseBlindEdits(1, [{ name: 'Pset', globalId: 'g1', predefined: true, properties: [{ name: 'X:A', type: PropertyValueType.String, value: 'plain' }] }])).not.toThrow();
    expect(() => view.refuseBlindEdits(1, [{ name: 'Pset:X', globalId: 'g2', predefined: true, properties: [{ name: 'A', type: PropertyValueType.String, value: 'colon' }] }])).toThrow(/predefined property set/);
  });
});
