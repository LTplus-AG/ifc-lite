/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A predefined property set (`IfcDoorLiningProperties` and its kin, #12375) has
 * no `IfcProperty` rows: an edit would export as a second `IfcPropertySet` of
 * the same name beside the untouched record. The view refuses it.
 */

import { describe, expect, it, vi } from 'vitest';
import { PropertyValueType } from '@ifc-lite/data';
import { MutablePropertyView } from './mutable-property-view.js';
import { restoreOverlay, snapshotOverlay } from './overlay-snapshot.js';

function viewWithSets(): MutablePropertyView {
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor(() => [
    { name: 'Door Lining', globalId: 'g1', predefined: true, properties: [{ name: 'LiningDepth', type: PropertyValueType.Real, value: 0.1, dataType: 'IFCPOSITIVELENGTHMEASURE' }] },
    { name: 'Pset_DoorCommon', globalId: 'g2', properties: [{ name: 'Reference', type: PropertyValueType.Identifier, value: 'D-01' }] },
  ]);
  return view;
}

describe('predefined property sets are read-only on the mutable view (#12375)', () => {
  it('refuses setProperty on an existing property and on a new property of the set', () => {
    const view = viewWithSets();
    expect(() => view.setProperty(60, 'Door Lining', 'LiningDepth', 0.2, PropertyValueType.Real)).toThrow(/predefined property set/);
    expect(() => view.setProperty(60, 'Door Lining', 'Other', 1, PropertyValueType.Real)).toThrow(/"Door Lining".*read-only/);
    expect(view.getMutations()).toEqual([]);
  });

  it('refuses deleteProperty, deletePropertySet and createPropertySet on it', () => {
    const view = viewWithSets();
    expect(() => view.deleteProperty(60, 'Door Lining', 'LiningDepth')).toThrow(/predefined property set/);
    expect(() => view.deletePropertySet(60, 'Door Lining')).toThrow(/predefined property set/);
    expect(() => view.createPropertySet(60, 'Door Lining', [{ name: 'X', value: 1 }])).toThrow(/predefined property set/);
    expect(view.getMutations()).toEqual([]);
    expect(view.getForEntity(60).find(s => s.name === 'Door Lining')?.properties[0].value).toBe(0.1);
  });

  it('keeps the flag on what getForEntity returns', () => {
    const sets = viewWithSets().getForEntity(60);
    expect(sets.find(s => s.name === 'Door Lining')?.predefined).toBe(true);
    expect(sets.find(s => s.name === 'Pset_DoorCommon')?.predefined).toBeUndefined();
  });

  it('control: an ordinary set is still editable, deletable and creatable beside it', () => {
    const view = viewWithSets();
    view.setProperty(60, 'Pset_DoorCommon', 'Reference', 'D-02', PropertyValueType.Identifier);
    expect(view.getPropertyValue(60, 'Pset_DoorCommon', 'Reference')).toBe('D-02');
    view.deleteProperty(60, 'Pset_DoorCommon', 'Reference');
    view.setProperty(60, 'Brand New', 'A', 1, PropertyValueType.Integer);
    view.createPropertySet(60, 'Another', [{ name: 'B', value: 2 }]);
    view.deletePropertySet(60, 'Another');
    expect(view.getMutations().length).toBeGreaterThan(0);
  });

  it('adds members to an ordinary set without building the effective property list (#12518)', () => {
    const view = viewWithSets();
    view.setPredefinedSetNames(() => ['Door Lining', 'Empty Lining']);
    const effectiveRead = vi.spyOn(view, 'getForEntity');

    view.setProperty(60, 'Pset_DoorCommon', 'First', 'A');
    view.setProperty(60, 'Pset_DoorCommon', 'Second', 'B');

    expect(effectiveRead).not.toHaveBeenCalled();
    expect(view.getForEntity(60).find(set => set.name === 'Pset_DoorCommon')?.properties.map(prop => prop.name))
      .toEqual(['Reference', 'First', 'Second']);
  });

  it('an ordinary set sharing the predefined set\'s name keeps its own properties editable', () => {
    const view = new MutablePropertyView(null, 'm');
    view.setOnDemandExtractor(() => [
      { name: 'Door Lining', globalId: 'g1', predefined: true, properties: [{ name: 'LiningDepth', type: PropertyValueType.Real, value: 0.1 }] },
      { name: 'Door Lining', globalId: 'g2', properties: [{ name: 'Reference', type: PropertyValueType.Identifier, value: 'R-1' }] },
    ]);
    view.setProperty(60, 'Door Lining', 'Reference', 'R-2', PropertyValueType.Identifier);
    expect(view.getPropertyValue(60, 'Door Lining', 'Reference')).toBe('R-2');
    view.deleteProperty(60, 'Door Lining', 'Reference');
    expect(view.getPropertyValue(60, 'Door Lining', 'Reference')).toBeNull();
    // The predefined instance's own property is still refused; a brand-new property lands on the ordinary set.
    expect(() => view.setProperty(60, 'Door Lining', 'LiningDepth', 0.2, PropertyValueType.Real)).toThrow(/predefined property set/);
    expect(() => view.deleteProperty(60, 'Door Lining', 'LiningDepth')).toThrow(/predefined property set/);
    view.setProperty(60, 'Door Lining', 'Brand New', 1, PropertyValueType.Real);
    expect(view.getForEntity(60).find(s => !s.predefined)?.properties.some(p => p.name === 'Brand New')).toBe(true);
    expect(view.getForEntity(60).find(s => s.predefined)?.properties.map(p => p.name)).toEqual(['LiningDepth']);
    // Whole-set operations still refuse: they act on every set of that name.
    expect(() => view.deletePropertySet(60, 'Door Lining')).toThrow(/predefined property set/);
    expect(view.getForEntity(60).find(s => s.predefined)?.properties[0].value).toBe(0.1);
  });

  it('an ordinary set\'s edit is not claimed by a same-named predefined set that carries the same member name', () => {
    // A native rename can leave a predefined set and an ordinary one under one name.
    const view = new MutablePropertyView(null, 'm');
    view.setOnDemandExtractor(() => [
      { name: 'Twin', globalId: 'g1', predefined: true, properties: [{ name: 'LiningDepth', type: PropertyValueType.Real, value: 100 }] },
      { name: 'Twin', globalId: 'g2', properties: [{ name: 'LiningDepth', type: PropertyValueType.Real, value: 50 }] },
    ]);
    view.setProperty(60, 'Twin', 'LiningDepth', 60, PropertyValueType.Real);
    const [predefined, ordinary] = view.getForEntity(60);
    expect(predefined.predefined).toBe(true);
    expect(predefined.properties[0].value).toBe(100);
    expect(ordinary.properties[0].value).toBe(60);
  });

  it('records the ordinary value and row, not the predefined one, for undo of a same-named edit and delete (#12375)', () => {
    const view = new MutablePropertyView(null, 'm');
    view.setOnDemandExtractor(() => [
      { name: 'Twin', globalId: 'g1', predefined: true, properties: [{ name: 'LiningDepth', type: PropertyValueType.Real, value: 100, dataType: 'IFCPOSITIVELENGTHMEASURE' }] },
      { name: 'Twin', globalId: 'g2', properties: [{ name: 'LiningDepth', type: PropertyValueType.Integer, value: 50, unit: 'mm', dataType: 'IFCCOUNTMEASURE' }] },
    ]);
    expect(view.getPropertyValue(60, 'Twin', 'LiningDepth')).toBe(50);
    const set = view.setProperty(60, 'Twin', 'LiningDepth', 60, PropertyValueType.Integer);
    expect(set.oldValue).toBe(50);
    const del = view.deleteProperty(60, 'Twin', 'LiningDepth');
    expect(del?.oldValue).toBe(60);
    // The ordinary row's own metadata, not the predefined row's.
    expect(del?.valueType).toBe(PropertyValueType.Integer);
    expect(del?.unit).toBe('mm');
    expect(del?.dataType).toBe('IFCCOUNTMEASURE');
    expect(view.getForEntity(60).find(s => s.predefined)?.properties[0].value).toBe(100);
  });

  it('reports one effective change per edit, from the ordinary owner, not one per same-named set (#12375)', () => {
    const view = new MutablePropertyView(null, 'm');
    view.setOnDemandExtractor(() => [
      { name: 'Twin', globalId: 'g1', predefined: true, properties: [{ name: 'LiningDepth', type: PropertyValueType.Real, value: 100 }] },
      { name: 'Twin', globalId: 'g2', properties: [{ name: 'LiningDepth', type: PropertyValueType.Real, value: 50 }] },
    ]);
    view.setProperty(60, 'Twin', 'LiningDepth', 200, PropertyValueType.Real);
    const rows = view.getEffectiveChanges().filter(change => change.kind === 'property');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ setName: 'Twin', name: 'LiningDepth', previousValue: '50', newValue: '200' });
  });

  it('refuses a write into a named predefined set the display read omits for having no values', () => {
    const view = new MutablePropertyView(null, 'm');
    view.setOnDemandExtractor(() => []);
    view.setPredefinedSetNames(() => ['Empty Lining']);
    expect(() => view.setProperty(60, 'Empty Lining', 'LiningDepth', 0.2, PropertyValueType.Real)).toThrow(/"Empty Lining".*predefined property set/);
    expect(() => view.deletePropertySet(60, 'Empty Lining')).toThrow(/predefined property set/);
    view.setProperty(60, 'Other Set', 'LiningDepth', 0.2, PropertyValueType.Real);
    expect(view.getForEntity(60).map(s => s.name)).toEqual(['Other Set']);
  });

  it('an atomic draft refuses a write into an empty predefined set as the live view does (#12375)', () => {
    const view = new MutablePropertyView(null, 'm');
    view.setOnDemandExtractor(() => []);
    view.setPredefinedSetNames(() => ['Empty Lining']);
    expect(() => view.runAtomic(draft => draft.setProperty(60, 'Empty Lining', 'LiningDepth', 0.2, PropertyValueType.Real))).toThrow(/predefined property set/);
    expect(() => view.prepareAtomic(draft => draft.deletePropertySet(60, 'Empty Lining'))).toThrow(/predefined property set/);
    expect(() => view.snapshotForInspection().setProperty(60, 'Empty Lining', 'LiningDepth', 0.2, PropertyValueType.Real)).toThrow(/predefined property set/);
    expect(view.getForEntity(60)).toEqual([]);
  });

  it('resolves predefined set names from the view being edited, so a draft is not judged by the live view (#12375)', () => {
    const view = new MutablePropertyView(null, 'm');
    view.setOnDemandExtractor(() => []);
    // The live view knows 'Old'; a detached draft knows 'New' (as after an overlay rename).
    view.setPredefinedSetNames((_base, _id, current) => (current === view ? ['Old'] : ['New']));
    expect(() => view.setProperty(60, 'Old', 'LiningDepth', 1, PropertyValueType.Real)).toThrow(/predefined property set/);
    expect(() => view.runAtomic(draft => draft.setProperty(60, 'New', 'LiningDepth', 1, PropertyValueType.Real))).toThrow(/predefined property set/);
    expect(() => view.runAtomic(draft => draft.setProperty(60, 'Old', 'LiningDepth', 1, PropertyValueType.Real))).not.toThrow();
  });

  it('a predefined-only property still reads its own value', () => {
    const view = new MutablePropertyView(null, 'm');
    view.setOnDemandExtractor(() => [
      { name: 'Twin', globalId: 'g1', predefined: true, properties: [{ name: 'LiningDepth', type: PropertyValueType.Real, value: 100 }] },
      { name: 'Twin', globalId: 'g2', properties: [{ name: 'Other', type: PropertyValueType.Real, value: 5 }] },
    ]);
    expect(view.getPropertyValue(60, 'Twin', 'LiningDepth')).toBe(100);
  });

  it('a new property recorded before a predefined set is renamed to share the name stays on the ordinary set and remains editable, even when its name collides with a predefined attribute (#12375)', () => {
    let renamed = false;
    const view = new MutablePropertyView(null, 'm');
    view.setOnDemandExtractor(() => [
      { name: renamed ? 'Twin' : 'Lining', globalId: 'g1', predefined: true, properties: [{ name: 'LiningDepth', type: PropertyValueType.Real, value: 100 }] },
      { name: 'Twin', globalId: 'g2', properties: [{ name: 'Other', type: PropertyValueType.Real, value: 5 }] },
    ]);
    // Record an overlay-only property whose name matches the predefined set's own `LiningDepth`.
    view.setProperty(60, 'Twin', 'LiningDepth', 200, PropertyValueType.Real);
    renamed = true;
    const sets = view.getForEntity(60);
    expect(sets.find(s => s.predefined)?.properties).toEqual([{ name: 'LiningDepth', type: PropertyValueType.Real, value: 100 }]);
    expect(sets.find(s => !s.predefined)?.properties.map(p => [p.name, p.value])).toEqual([['Other', 5], ['LiningDepth', 200]]);
    // Updating and deleting the overlay-only `LiningDepth` on the ordinary set both succeed after the rename.
    view.setProperty(60, 'Twin', 'LiningDepth', 250, PropertyValueType.Real);
    expect(view.getForEntity(60).find(s => !s.predefined)?.properties.find(p => p.name === 'LiningDepth')?.value).toBe(250);
    expect(view.getForEntity(60).find(s => s.predefined)?.properties[0].value).toBe(100);
    view.deleteProperty(60, 'Twin', 'LiningDepth');
    expect(view.getForEntity(60).find(s => !s.predefined)?.properties.map(p => p.name)).toEqual(['Other']);
    expect(view.getForEntity(60).find(s => s.predefined)?.properties[0].value).toBe(100);
    // Once removed from the ordinary set, `LiningDepth` belongs only to the predefined set and is refused again.
    expect(() => view.setProperty(60, 'Twin', 'LiningDepth', 300, PropertyValueType.Real)).toThrow(/predefined property set/);
  });

  it('deleting an ordinary property that shares a name with a predefined attribute can still be undone (#12375)', () => {
    const view = new MutablePropertyView(null, 'm');
    view.setOnDemandExtractor(() => [
      { name: 'Twin', globalId: 'g1', predefined: true, properties: [{ name: 'LiningDepth', type: PropertyValueType.Real, value: 100 }] },
      { name: 'Twin', globalId: 'g2', properties: [{ name: 'LiningDepth', type: PropertyValueType.Real, value: 50 }] },
    ]);
    const deleted = view.deleteProperty(60, 'Twin', 'LiningDepth');
    expect(deleted).not.toBeNull();
    // Premise: deleting the ordinary set's only property removes it from `getForEntity`.
    expect(view.getForEntity(60).some(s => !s.predefined)).toBe(false);
    // Undo replays setProperty(..., skipHistory = true) while the ordinary member is masked by DELETE.
    view.setProperty(60, 'Twin', 'LiningDepth', 50, PropertyValueType.Real, undefined, true);
    const sets = view.getForEntity(60);
    expect(sets.find(s => s.predefined)?.properties[0].value).toBe(100);
    expect(sets.find(s => !s.predefined)?.properties.find(p => p.name === 'LiningDepth')?.value).toBe(50);
  });

  it('a predefined base set renamed onto a previously deleted ordinary set name still refuses deletePropertySet without predefinedSetNames (#12375)', () => {
    let renamed = false;
    const view = new MutablePropertyView(null, 'm');
    view.setOnDemandExtractor(() => [
      { name: renamed ? 'Twin' : 'Lining', globalId: 'g1', predefined: true, properties: [{ name: 'LiningDepth', type: PropertyValueType.Real, value: 100 }] },
      { name: 'Twin', globalId: 'g2', properties: [{ name: 'Other', type: PropertyValueType.Real, value: 5 }] },
    ]);
    view.deletePropertySet(60, 'Twin');
    renamed = true;
    expect(() => view.deletePropertySet(60, 'Twin')).toThrow(/predefined property set/);
  });

  it('undo restores a deleted overlay-only ordinary property even after a predefined namesake takes its name (#12375)', () => {
    let renamed = false;
    const view = new MutablePropertyView(null, 'm');
    view.setOnDemandExtractor(() => [
      { name: renamed ? 'Twin' : 'Lining', globalId: 'g1', predefined: true, properties: [{ name: 'LiningDepth', type: PropertyValueType.Real, value: 100 }] },
      { name: 'Twin', globalId: 'g2', properties: [{ name: 'Other', type: PropertyValueType.Real, value: 5 }] },
    ]);
    view.setProperty(60, 'Twin', 'LiningDepth', 250, PropertyValueType.Real);
    renamed = true;
    const deleted = view.deleteProperty(60, 'Twin', 'LiningDepth');
    expect(deleted?.oldValue).toBe(250);
    // Direct write to the predefined attribute name remains refused once removed from the ordinary set.
    expect(() => view.setProperty(60, 'Twin', 'LiningDepth', 300, PropertyValueType.Real)).toThrow(/predefined property set/);
    // Undo replays setProperty(..., skipHistory = true), restoring 250 onto the ordinary instance.
    view.setProperty(60, 'Twin', 'LiningDepth', deleted!.oldValue!, deleted!.valueType, deleted!.unit, true, deleted!.dataType);
    const sets = view.getForEntity(60);
    expect(sets.find(s => s.predefined)?.properties).toEqual([{ name: 'LiningDepth', type: PropertyValueType.Real, value: 100 }]);
    expect(sets.find(s => !s.predefined)?.properties.map(p => [p.name, p.value])).toEqual([['Other', 5], ['LiningDepth', 250]]);
    // Control: skipHistory = true still refuses when no ordinary namesake exists.
    const predefinedOnly = viewWithSets();
    expect(() => predefinedOnly.setProperty(60, 'Door Lining', 'LiningDepth', 0.2, PropertyValueType.Real, undefined, true)).toThrow(/predefined property set/);
  });

  it('adding a new property succeeds on the ordinary set even when a same-named predefined set comes first (#12375)', () => {
    const view = new MutablePropertyView(null, 'm');
    view.setOnDemandExtractor(() => [
      { name: 'Door Lining', globalId: 'g1', predefined: true, properties: [{ name: 'LiningDepth', type: PropertyValueType.Real, value: 100 }] },
      { name: 'Door Lining', globalId: 'g2', properties: [{ name: 'Reference', type: PropertyValueType.String, value: 'D-01' }] },
    ]);
    view.setProperty(60, 'Door Lining', 'NewMember', 'v', PropertyValueType.String);
    const sets = view.getForEntity(60);
    expect(sets.find(s => s.predefined)?.properties.map(p => p.name)).toEqual(['LiningDepth']);
    expect(sets.find(s => !s.predefined)?.properties.map(p => p.name)).toEqual(['Reference', 'NewMember']);
  });

  /** An ordinary set was deleted by name before the reader listed the predefined one (#14924). */
  function deletedBeforeReader(): MutablePropertyView {
    const view = new MutablePropertyView(null, 'm');
    const ordinary = { name: 'Twin', globalId: 'g2', properties: [{ name: 'LiningDepth', type: PropertyValueType.Real, value: 250 }, { name: 'Other', type: PropertyValueType.Real, value: 5 }] };
    view.setOnDemandExtractor(() => [ordinary]);
    view.deletePropertySet(60, 'Twin');
    view.setOnDemandExtractor(() => [
      { name: 'Twin', globalId: 'g1', predefined: true, properties: [{ name: 'LiningDepth', type: PropertyValueType.Real, value: 100 }] }, ordinary]);
    return view;
  }

  it('a deletion by name never hides the predefined set, whose own values are read (#14924)', () => {
    const view = deletedBeforeReader();
    expect(view.getForEntity(60)).toEqual([{ name: 'Twin', globalId: 'g1', predefined: true, properties: [{ name: 'LiningDepth', type: PropertyValueType.Real, value: 100 }] }]);
    expect(view.getPropertyValue(60, 'Twin', 'LiningDepth')).toBe(100);
    expect(view.getPropertyValue(60, 'Twin', 'Other')).toBeNull();
    expect(view.getEffectiveChanges(60).map(change => [change.kind, change.setName])).toEqual([['pset-deleted', 'Twin']]);
    expect(() => view.setProperty(60, 'Twin', 'LiningDepth', 1, PropertyValueType.Real)).toThrow(/predefined property set/);
  });

  it('a new ordinary set after such a deletion is listed beside the predefined one (#14924)', () => {
    const view = deletedBeforeReader();
    view.createPropertySet(60, 'Twin', [{ name: 'New', value: 1, type: PropertyValueType.Integer }], true);
    expect(view.getForEntity(60).map(set => [set.predefined ?? false, set.properties.map(p => p.name)])).toEqual([[true, ['LiningDepth']], [false, ['New']]]);
  });

  it('deletes an ordinary set beside a predefined one only when asked to, and undoes it (#14924)', () => {
    const view = new MutablePropertyView(null, 'm');
    view.setOnDemandExtractor(() => [
      { name: 'Twin', globalId: 'g1', predefined: true, properties: [{ name: 'LiningDepth', type: PropertyValueType.Real, value: 100 }] },
      { name: 'Twin', globalId: 'g2', properties: [{ name: 'Other', type: PropertyValueType.Real, value: 5 }] },
    ]);
    const before = view.getForEntity(60);
    expect(() => view.deletePropertySet(60, 'Twin')).toThrow(/predefined property set/);
    const mutation = view.deletePropertySet(60, 'Twin', { besidePredefined: true });
    expect(view.getForEntity(60).map(set => set.globalId)).toEqual(['g1']);
    expect(mutation.besidePredefined).toBe(true);
    const options = { sourceContentHash: 'sha256:' + 'a'.repeat(64) }, reopened = new MutablePropertyView(null, 'm');
    restoreOverlay(reopened, snapshotOverlay(view, options), options);
    expect(reopened.getMutations().map(row => row.besidePredefined)).toEqual([true]);
    expect(mutation.setOverlay!.after.entries.map(([key]) => key)).toEqual(['60:Twin:Other']);
    view.restoreSetOverlay(mutation.setOverlay!.before);
    expect(view.getForEntity(60)).toEqual(before);
    expect(view.hasChanges()).toBe(false);
  });

  it('refuses a GlobalId together with besidePredefined, which would delete every ordinary set of the name (#14924)', () => {
    const view = new MutablePropertyView(null, 'm');
    view.setOnDemandExtractor(() => ['g1', 'g2'].map(globalId => (
      { name: 'Twin', globalId, properties: [{ name: 'Other', type: PropertyValueType.Real, value: 5 }] })));
    // @ts-expect-error the two options exclude each other
    expect(() => view.deletePropertySet(60, 'Twin', { globalId: 'g1', besidePredefined: true })).toThrow(/either a GlobalId or besidePredefined/);
    expect(view.getMutations()).toEqual([]);
    expect(view.getForEntity(60).map(set => set.globalId)).toEqual(['g1', 'g2']);
    // An option that is present but not set does not hide the other one.
    view.deletePropertySet(60, 'Twin', { globalId: 'g1', besidePredefined: undefined });
    expect(view.getForEntity(60).map(set => set.globalId)).toEqual(['g2']);
  });
});
