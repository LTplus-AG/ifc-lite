/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `setProperty`'s optional `dataType` parameter (#3929/#3943) is the only
 * channel a caller — currently the viewer's IDS correction dialog — has to
 * tell a later reader what IFC measure dataType a value was scaled against
 * at write time. `@ifc-lite/ids/bridge`'s overlay resolver depends on it
 * reaching `getPropertyMutation()` unchanged, to scale a PROPERTY_MISSING
 * correction the same way it scales a correction to an existing property.
 * This pins that round-trip at the source; the bridge's own consumption of
 * it is covered separately in `packages/ids/src/bridge/override-unit-correction.test.ts`.
 */

import { describe, expect, it } from 'vitest';
import { MutablePropertyView } from './mutable-property-view.js';
import { PropertyValueType } from '@ifc-lite/data';

describe('MutablePropertyView.setProperty — dataType round-trip', () => {
  it('preserves on-demand unit and multi-value metadata through an unchanged overlay (#4833)', () => {
    const view = new MutablePropertyView(null, 'model-1');
    view.setOnDemandExtractor(() => [{
      name: 'Probe',
      globalId: 'pset',
      properties: [
        { name: 'Length', type: PropertyValueType.Real, value: 1, unit: 'm', dataType: 'IFCLENGTHMEASURE' },
        { name: 'Choices', type: PropertyValueType.String, value: 'A, B', values: ['A', 'B'] },
      ],
    }]);

    const properties = view.getForEntity(7)[0].properties;
    expect(properties[0]).toMatchObject({ unit: 'm', dataType: 'IFCLENGTHMEASURE' });
    expect(properties[1].values).toEqual(['A', 'B']);
  });

  it('keeps dataType on a property created in a brand-new pset and on its later update (#4833 review)', () => {
    const view = new MutablePropertyView(null, 'model-1');
    view.setProperty(7, 'Pset_New', 'Width', 900, PropertyValueType.Real, undefined, false, 'IFCLENGTHMEASURE');
    expect(view.getForEntity(7).find((set) => set.name === 'Pset_New')?.properties[0]).toMatchObject({ name: 'Width', value: 900, dataType: 'IFCLENGTHMEASURE' });
    view.setProperty(7, 'Pset_New', 'Width', 950, PropertyValueType.Real, undefined, false, 'IFCLENGTHMEASURE');
    view.setProperty(7, 'Pset_New', 'Depth', 2, PropertyValueType.Real, 'm', false, 'IFCLENGTHMEASURE');
    const props = view.getForEntity(7).find((set) => set.name === 'Pset_New')!.properties;
    expect(props.find((p) => p.name === 'Width')).toMatchObject({ value: 950, dataType: 'IFCLENGTHMEASURE' });
    expect(props.find((p) => p.name === 'Depth')).toMatchObject({ value: 2, unit: 'm', dataType: 'IFCLENGTHMEASURE' });
  });

  it('stores dataType on the PropertyMutation and returns it from getPropertyMutation', () => {
    const view = new MutablePropertyView(null, 'model-1');
    view.setProperty(7, 'Pset_WallCommon', 'MaxHeight', 900, PropertyValueType.Real, undefined, false, 'IFCLENGTHMEASURE');

    const live = view.getPropertyMutation(7, 'Pset_WallCommon', 'MaxHeight');
    expect(live?.dataType).toBe('IFCLENGTHMEASURE');
    expect(live?.value).toBe(900);
  });

  it('leaves dataType undefined for a caller that never supplies one (every existing writer)', () => {
    const view = new MutablePropertyView(null, 'model-1');
    view.setProperty(7, 'Pset_WallCommon', 'FireRating', 'F90', PropertyValueType.String);

    const live = view.getPropertyMutation(7, 'Pset_WallCommon', 'FireRating');
    expect(live?.dataType).toBeUndefined();
  });

  it('preserves member dataType in createPropertySet on both the stored property and its PropertyMutation', () => {
    const view = new MutablePropertyView(null, 'model-1');
    view.createPropertySet(8, 'Pset_WallCommon', [
      { name: 'Status', value: 'EXISTING', type: PropertyValueType.String, dataType: 'IfcText' },
      { name: 'Plain', value: 'A', type: PropertyValueType.String },
    ]);

    const props = view.getForEntity(8).find((s) => s.name === 'Pset_WallCommon')?.properties ?? [];
    expect(props.find((p) => p.name === 'Status')?.dataType).toBe('IfcText');
    expect(props.find((p) => p.name === 'Plain')?.dataType).toBeUndefined();
    expect(view.getPropertyMutation(8, 'Pset_WallCommon', 'Status')?.dataType).toBe('IfcText');
    expect(view.getPropertyMutation(8, 'Pset_WallCommon', 'Plain')?.dataType).toBeUndefined();
  });

  it('forwards dataType through importMutations for UPDATE_PROPERTY, CREATE_PROPERTY, and CREATE_PROPERTY_SET', () => {
    const source = new MutablePropertyView(null, 'model-1');
    source.setProperty(8, 'Pset_WallCommon', 'Status', 'EXISTING', PropertyValueType.String, undefined, false, 'IfcText');
    const exported = source.exportMutations();

    const replayed = new MutablePropertyView(null, 'model-1');
    replayed.importMutations(exported);
    expect(replayed.getPropertyMutation(8, 'Pset_WallCommon', 'Status')?.dataType).toBe('IfcText');
    expect(replayed.getForEntity(8)[0]?.properties[0]?.dataType).toBe('IfcText');

    const fromWire = new MutablePropertyView(null, 'model-1');
    fromWire.importMutations(JSON.stringify({
      mutations: [
        { type: 'UPDATE_PROPERTY', entityId: 8, psetName: 'Pset_WallCommon', propName: 'Status', oldValue: 'NEW', newValue: 'EXISTING', valueType: 0, dataType: 'IfcText' },
        { type: 'CREATE_PROPERTY_SET', entityId: 9, psetName: 'Pset_WallCommon', newValue: [{ name: 'Status', value: 'EXISTING', type: 0, dataType: 'IfcText' }] },
      ],
    }));
    expect(fromWire.getPropertyMutation(8, 'Pset_WallCommon', 'Status')?.dataType).toBe('IfcText');
    expect(fromWire.getPropertyMutation(9, 'Pset_WallCommon', 'Status')?.dataType).toBe('IfcText');
    expect(fromWire.getForEntity(9)[0]?.properties[0]?.dataType).toBe('IfcText');
  });
});
