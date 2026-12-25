/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** MCP undo of a property delete restores the row with its types (#10810). */

import { describe, expect, it } from 'vitest';
import { PropertyValueType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { undoPendingMutations } from './mutation-undo.js';

describe('undoPendingMutations of a property delete (#10810)', () => {
  it('restores the value type and measure dataType the delete recorded', () => {
    const view = new MutablePropertyView(null, 'm');
    view.setProperty(1, 'Pset_Test', 'Width', 0.2, PropertyValueType.Real, undefined, true, 'IFCLENGTHMEASURE');
    view.deleteProperty(1, 'Pset_Test', 'Width');
    expect(undoPendingMutations(view, 1)).toBe(1);
    const row = view.getForEntity(1).find(set => set.name === 'Pset_Test')?.properties.find(p => p.name === 'Width');
    expect([row?.value, row?.type, row?.dataType]).toEqual([0.2, PropertyValueType.Real, 'IFCLENGTHMEASURE']);
  });

  it('restores the types of a property that only the second of two same-named sets holds', () => {
    const view = new MutablePropertyView(null, 'm');
    view.setOnDemandExtractor(() => [
      { name: 'Pset_Test', globalId: 'a', properties: [{ name: 'Depth', type: PropertyValueType.String, value: 'x' }] },
      { name: 'Pset_Test', globalId: 'b', properties: [{ name: 'Width', type: PropertyValueType.Real, value: 0.2, dataType: 'IFCLENGTHMEASURE' }] },
    ]);
    view.deleteProperty(1, 'Pset_Test', 'Width');
    expect(undoPendingMutations(view, 1)).toBe(1);
    const row = view.getForEntity(1).flatMap(set => set.name === 'Pset_Test' ? set.properties : []).find(p => p.name === 'Width');
    expect([row?.value, row?.type, row?.dataType]).toEqual([0.2, PropertyValueType.Real, 'IFCLENGTHMEASURE']);
  });

  it('restores the dataType an undone update replaced, not the dataType of the update (#12585)', () => {
    const view = new MutablePropertyView(null, 'm');
    const dataType = () => view.getPropertyMutation(1, 'Pset_Test', 'Status')?.dataType;
    view.setProperty(1, 'Pset_Test', 'Status', 'EXISTING', PropertyValueType.String, undefined, true, 'IfcText');
    view.setProperty(1, 'Pset_Test', 'Status', 'NEW', PropertyValueType.String, undefined, false, 'IfcLabel');
    expect(undoPendingMutations(view, 1)).toBe(1);
    expect([view.getPropertyValue(1, 'Pset_Test', 'Status'), dataType()]).toEqual(['EXISTING', 'IfcText']);
    view.setProperty(1, 'Pset_Test', 'Status', 'PLAIN', PropertyValueType.String, undefined, true);
    view.setProperty(1, 'Pset_Test', 'Status', 'NEW', PropertyValueType.String, undefined, false, 'IfcLabel');
    expect(undoPendingMutations(view, 1)).toBe(1);
    expect([view.getPropertyValue(1, 'Pset_Test', 'Status'), dataType()]).toEqual(['PLAIN', undefined]);
  });

  it('restores the unit the delete recorded', () => {
    const view = new MutablePropertyView(null, 'm');
    view.setProperty(1, 'Pset_Test', 'Width', 200, PropertyValueType.Real, 'mm', true, 'IFCLENGTHMEASURE');
    view.deleteProperty(1, 'Pset_Test', 'Width');
    expect(undoPendingMutations(view, 1)).toBe(1);
    const row = view.getForEntity(1).find(set => set.name === 'Pset_Test')?.properties.find(p => p.name === 'Width');
    expect([row?.value, row?.unit]).toEqual([200, 'mm']);
  });
});

describe('undoPendingMutations of an unrecorded entity delete (#14532)', () => {
  it('refuses for an added entity, whose record it cannot restore, and keeps earlier work', () => {
    const view = new MutablePropertyView(null, 'm');
    const slab = view.createEntity('IfcSlab', ['slab']).expressId;
    const wall = view.createEntity('IfcWall', ['wall']).expressId;
    view.deleteEntity(wall);
    const before = view.getMutations();
    expect(() => undoPendingMutations(view, 1)).toThrow(/record was not restored/);
    expect(view.getMutations()).toEqual(before);
    expect(view.getNewEntity(slab)).not.toBeNull();
  });

  it('still restores a deleted source entity', () => {
    const view = new MutablePropertyView(null, 'm');
    view.deleteEntity(500);
    expect(undoPendingMutations(view, 1)).toBe(1);
    expect(view.isDeleted(500)).toBe(false);
  });
});
