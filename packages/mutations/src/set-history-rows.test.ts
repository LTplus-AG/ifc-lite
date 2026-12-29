/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MutablePropertyView } from './mutable-property-view.js';

/** Replay a change file with one created set, the way a user imports it. */
function importSet(type: 'CREATE_PROPERTY_SET' | 'CREATE_QUANTITY', newValue: unknown): MutablePropertyView {
  const view = new MutablePropertyView(null, 'model');
  view.importMutations(JSON.stringify({
    mutations: [{ id: 'm1', type, timestamp: 1, modelId: 'model', entityId: 7, psetName: 'Set', newValue }],
  }));
  return view;
}

describe('rows of a created set in a change file (#13382)', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined); });
  afterEach(() => { warn.mockRestore(); });

  it('keeps the good property rows and reports the malformed ones', () => {
    const view = importSet('CREATE_PROPERTY_SET', [
      { name: 'Status', value: 'NEW', type: PropertyValueType.Label, dataType: 'IfcLabel' },
      null, 'text', { value: 'no name' }, { name: 'Nested', value: { not: 'a value' } },
      { name: 'Tags', value: ['a', 'b'], type: PropertyValueType.List },
    ]);

    const [set] = view.getForEntity(7);
    expect(set.properties.map(({ name, value, type }) => ({ name, value, type }))).toEqual([
      { name: 'Status', value: 'NEW', type: PropertyValueType.Label },
      { name: 'Tags', value: ['a', 'b'], type: PropertyValueType.List },
    ]);
    expect(set.properties[0].dataType).toBe('IfcLabel');
    expect(warn).toHaveBeenCalledWith('[applyMutations] Skipped 4 malformed row(s) of created set "Set"');
  });

  it('keeps the good quantity rows and reports the malformed ones', () => {
    const view = importSet('CREATE_QUANTITY', [
      { name: 'Width', value: 0.2, quantityType: QuantityType.Length, unit: 'm' },
      null, { name: 'Text', value: 'wide' }, { value: 3 },
      { name: 'Pieces', value: 4 },
    ]);

    const [set] = view.getQuantitiesForEntity(7);
    expect(set.quantities).toEqual([
      { name: 'Width', value: 0.2, type: QuantityType.Length, unit: 'm' },
      { name: 'Pieces', value: 4, type: QuantityType.Count, unit: undefined },
    ]);
    expect(warn).toHaveBeenCalledWith('[applyMutations] Skipped 3 malformed row(s) of created set "Set"');
  });

  it('leaves out a row whose type is none the model knows', () => {
    const properties = importSet('CREATE_PROPERTY_SET', [
      { name: 'Unknown', value: 'x', type: 99 }, { name: 'Text', value: 'x', type: 'Label' },
      { name: 'First', value: 'x', type: PropertyValueType.String }, { name: 'None', value: 'x', type: null },
    ]).getForEntity(7)[0].properties;
    expect(properties.map(({ name }) => name)).toEqual(['First', 'None']);

    const quantities = importSet('CREATE_QUANTITY', [
      { name: 'Unknown', value: 1, quantityType: 99 }, { name: 'Half', value: 1, quantityType: 1.5 },
      { name: 'First', value: 1, quantityType: QuantityType.Length }, { name: 'None', value: 1 },
    ]).getQuantitiesForEntity(7)[0].quantities;
    expect(quantities.map(({ name, type }) => [name, type])).toEqual([['First', QuantityType.Length], ['None', QuantityType.Count]]);
    expect(warn.mock.calls).toEqual(Array(2).fill(['[applyMutations] Skipped 2 malformed row(s) of created set "Set"']));
  });

  it('replays an exported history unchanged, empty sets and rows without a value included', () => {
    const source = new MutablePropertyView(null, 'model');
    source.createPropertySet(7, 'Full', [{ name: 'Load', value: 2.5, type: PropertyValueType.Real, unit: 'kN', dataType: 'IfcReal' }]);
    source.createPropertySet(7, 'Empty', []);
    source.createQuantitySet(7, 'Sizes', [{ name: 'Area', value: 12, quantityType: QuantityType.Area, unit: 'm2' }]);
    source.createQuantitySet(7, 'NoSizes', []);
    const copy = new MutablePropertyView(null, 'model');
    copy.importMutations(source.exportMutations());

    const rows = (view: MutablePropertyView) => view.getForEntity(7).map(({ name, properties }) => ({ name, properties }));
    expect(rows(copy)).toEqual(rows(source));
    expect(copy.getQuantitiesForEntity(7)).toEqual(source.getQuantitiesForEntity(7));
    expect(importSet('CREATE_PROPERTY_SET', [{ name: 'Open' }]).getForEntity(7)[0].properties[0].value).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });
});
