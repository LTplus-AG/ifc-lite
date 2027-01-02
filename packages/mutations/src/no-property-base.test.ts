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

  it.each(['source', 'target'])('can import the same file deletion again after undo (#14977) (source model %s)', modelId => {
    const source = new MutablePropertyView(null, modelId);
    source.setOnDemandExtractor(FILE_SETS);
    const original = source.deleteProperty(1, 'Pset_X', 'B')!;
    const journal = source.exportMutations();
    const view = new MutablePropertyView(null, 'target');
    view.importMutations(journal);
    const first = view.getMutations().at(-1)!;
    expect(names(view)).toEqual(['A=a']);
    replayPropertyMutation(view, first, 'undo', true);
    expect(names(view)).toEqual(['A=a', 'B=b']);

    view.importMutations(journal);
    const second = view.getMutations().at(-1)!;
    expect(first.modelId).toBe('target');
    expect(first.id === original.id).toBe(modelId === 'target');
    expect([original.id, first.id]).not.toContain(second.id);
    expect(second).toMatchObject({ modelId: 'target', oldFromFile: true });
    expect(names(view)).toEqual(['A=a']);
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

  it('keeps a prior member deletion retained by createPropertySet when undoing a later write (#14977)', () => {
    const view = new MutablePropertyView(null, 'm');
    view.setProperty(1, 'Pset_X', 'B', 'new');
    view.deleteProperty(1, 'Pset_X', 'B');
    view.createPropertySet(1, 'Pset_X', [{ name: 'C', value: 'c' }]);
    const again = view.setProperty(1, 'Pset_X', 'B', 'again');
    expect(names(view)).toEqual(['A=a', 'B=again', 'C=c']);
    replayPropertyMutation(view, again, 'undo', true);
    expect(names(view)).toEqual(['A=a', 'C=c']);
    replayPropertyMutation(view, again, 'redo', true);
    expect(names(view)).toEqual(['A=a', 'B=again', 'C=c']);
    replayPropertyMutation(view, again, 'undo', true);
    expect(names(view)).toEqual(['A=a', 'C=c']);
    const imported = new MutablePropertyView(null, 'm');
    imported.importMutations(view.exportMutations());
    expect(names(imported)).toEqual(['A=a', 'C=c']);

    // A namesake quantity edit does not hide the property's prior deletion.
    view.setQuantity(1, 'Pset_X', 'B', 5);
    const propAgain = view.setProperty(1, 'Pset_X', 'B', 'again2');
    replayPropertyMutation(view, propAgain, 'undo', true);
    expect(names(view)).toEqual(['A=a', 'C=c']);
  });

  it('does not leave a member DELETE row when the whole set is already masked (properties and quantities, #14977)', () => {
    const view = new MutablePropertyView(null, 'm');
    view.deletePropertySet(1, 'Pset_X');
    view.setProperty(1, 'Pset_X', 'Tmp', 'v');
    const del = view.deleteProperty(1, 'Pset_X', 'Tmp')!;
    expect(view.getPropertyMutation(1, 'Pset_X', 'Tmp')).toBeUndefined();
    replayPropertyMutation(view, del, 'undo', true);
    expect(view.getPropertyMutation(1, 'Pset_X', 'Tmp')?.value).toBe('v');
    replayPropertyMutation(view, del, 'redo', true);
    expect(view.getPropertyMutation(1, 'Pset_X', 'Tmp')).toBeUndefined();

    const reader = new MutablePropertyView(null, 'm');
    reader.setQuantityExtractor(() => [{ name: 'Qto_X', quantities: [{ name: 'A', type: 0, value: 1 }] }]);
    reader.deleteQuantitySet(1, 'Qto_X');
    const blindQ = new MutablePropertyView(null, 'm');
    blindQ.importMutations(reader.exportMutations());
    blindQ.setQuantity(1, 'Qto_X', 'Tmp', 1);
    blindQ.deleteQuantity(1, 'Qto_X', 'Tmp');
    expect(blindQ.getQuantityMutation(1, 'Qto_X', 'Tmp')).toBeUndefined();
  });

  it('does not delete on redo when the record is unknown or the callback is a no-op (#14977)', () => {
    const withReader = new MutablePropertyView(null, 'm');
    withReader.setOnDemandExtractor(FILE_SETS);
    const foreign = withReader.deleteProperty(1, 'Pset_X', 'B')!;
    const fresh = new MutablePropertyView(null, 'm');
    fresh.replayRecord(foreign, 'redo', () => {});
    expect(names(fresh)).toEqual(['A=a', 'B=b']);
    expect(fresh.getEffectiveChanges(1)).toEqual([]);

    const blind = new MutablePropertyView(null, 'm');
    blind.setProperty(1, 'Pset_X', 'B', 'new');
    const del = blind.deleteProperty(1, 'Pset_X', 'B')!;
    replayPropertyMutation(blind, del, 'undo', true);
    const rev = blind.getMutationRevision();
    blind.replayRecord(del, 'redo', () => {});
    expect(names(blind)).toEqual(['A=a', 'B=new']);
    expect(blind.getMutationRevision()).toBe(rev);
    expect(blind.getMutations().at(-1)?.undone).toBe(true);
    replayPropertyMutation(blind, del, 'redo', true);
    expect(names(blind)).toEqual(['A=a']);
    expect(blind.getMutations().at(-1)?.undone).toBeUndefined();
  });

  it('records the reset of a member that a set creation supplied, and keeps it deleted for a later reader (#15349 x #14977)', () => {
    const view = new MutablePropertyView(null, 'm');
    view.createPropertySet(1, 'Pset_X', [{ name: 'B', value: 'mine' }, { name: 'C', value: 'c' }]);
    view.removePropertyMutation(1, 'Pset_X', 'B');
    expect(view.getMutations().map(row => row.type)).toEqual(['CREATE_PROPERTY_SET', 'DELETE_PROPERTY']);
    expect(view.getPropertyMutation(1, 'Pset_X', 'B')?.operation).toBe('DELETE');
    const imported = new MutablePropertyView(null, 'm');
    imported.importMutations(view.exportMutations());
    for (const session of [view, imported]) {
      expect(names(session)).toEqual(['A=a', 'C=c']);
      session.setOnDemandExtractor(FILE_SETS);
      expect(session.getPropertyValue(1, 'Pset_X', 'B')).toBeNull();
    }
  });

  it('records no deletion when it undoes a creation that its journal does not have (#15349 x #14977)', () => {
    const view = new MutablePropertyView(null, 'm'), other = new MutablePropertyView(null, 'm');
    view.createPropertySet(1, 'Pset_New', [{ name: 'A', value: 'a' }, { name: 'B', value: 'b' }]);
    replayPropertyMutation(view, other.setProperty(1, 'Pset_New', 'A', 'a'), 'undo', true);
    expect(view.getMutations().map(row => row.type)).toEqual(['CREATE_PROPERTY_SET']);
    expect(view.getForEntity(1)[0].properties.map(p => p.name)).toEqual(['B']);
  });

  it('does not emit duplicate deletion rows when a subclass overrides getBasePropertiesForEntity without a reader (#14977)', () => {
    class HostOverrideView extends MutablePropertyView {
      override getBasePropertiesForEntity(): ReturnType<typeof FILE_SETS> { return FILE_SETS(); }
    }
    const view = new HostOverrideView(null, 'm');
    expect(view.hasPropertyBase()).toBe(false);
    view.deleteProperty(1, 'Pset_X', 'B');
    expect(view.getEffectiveChanges(1).filter(c => c.kind === 'property' && c.setName === 'Pset_X' && c.name === 'B')).toHaveLength(1);
  });
});
