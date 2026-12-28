/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14585: a server model holds an integer beyond 2^53 as its digits. Totals and charts still count it, as a rounded number. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ElementFieldBinding } from '@ifc-lite/charts';
import { IfcTypeEnum } from '@ifc-lite/data';
import { executeList, type ColumnDefinition } from '@ifc-lite/lists';
import { ServerEntityIndex, type DataModel } from '@ifc-lite/server-client';
import { detectNumericColumns, flatTotals } from '../../components/viewer/lists/list-table-utils.js';
import { convertServerDataModel, type ServerParseResult } from '../../utils/serverDataModel.js';
import { createElementFieldReader } from '../charts/element-field-reader.js';
import { createListDataProvider } from './adapter.js';

const BIG = '1234567890123456789';
const TOTAL = Number(BIG) + 4096;

const wall = (entity_id: number) => ({ entity_id, type_name: 'IFCWALL', global_id: `w${entity_id}`, name: `W${entity_id}`, has_geometry: true });
const pset = (pset_id: number, serial: string, code: string) => [pset_id, { pset_id, pset_name: 'P', properties: [
  { property_name: 'Serial', property_value: serial, property_type: 'integer', data_type: 'IFCINTEGER' },
  { property_name: 'Code', property_value: code, property_type: 'string', data_type: 'IFCLABEL' },
] }] as const;

const store = convertServerDataModel({
  entities: ServerEntityIndex.fromRows([wall(10), wall(11)]),
  propertySets: new Map([pset(30, BIG, BIG), pset(31, '4096', '4096')]),
  quantitySets: new Map(),
  relationships: [
    { rel_type: 'IFCRELDEFINESBYPROPERTIES', relating_id: 30, related_id: 10 },
    { rel_type: 'IFCRELDEFINESBYPROPERTIES', relating_id: 31, related_id: 11 },
  ],
  classifications: [], materials: [], documents: [],
  spatialHierarchy: {
    nodes: [{ entity_id: 1, parent_id: 0, level: 0, path: 'P', type_name: 'IFCPROJECT', name: 'P', children_ids: [], element_ids: [] }],
    project_id: 1, element_to_storey: new Map(), element_to_building: new Map(), element_to_site: new Map(), element_to_space: new Map(),
  },
} as unknown as DataModel, { cache_key: 't', metadata: { schema_version: 'IFC4' }, stats: {} } as unknown as ServerParseResult, { size: 1 }, []);

describe('totals over integers beyond 2^53 (#14585)', () => {
  const columns: ColumnDefinition[] = ['Serial', 'Code'].map((propertyName) => ({ id: propertyName, source: 'property', psetName: 'P', propertyName }));
  const list = executeList({
    id: 'l', name: 'L', createdAt: 0, updatedAt: 0, entityTypes: [IfcTypeEnum.IfcWall], groups: [], legacyConditions: [], columns,
    grouping: { columnId: '', sumColumnIds: ['Serial', 'Code'] }, sortBy: { columnId: 'Serial', direction: 'desc' },
  }, createListDataProvider(store));

  it('adds the integer to the sum of a list, and no label with the same digits', () => {
    assert.deepEqual(list.summary?.sums, { Serial: TOTAL, Code: 0 });
    assert.deepEqual(flatTotals(list.rows, columns, ['Serial']).sums, { Serial: TOTAL });
  });

  it('keeps the list column numeric, so that it can be summed and sorts by value', () => {
    assert.deepEqual(detectNumericColumns(columns, list.rows), [true, false]);
    assert.deepEqual(list.rows.map(({ values }) => values), [[Number(BIG), BIG], [4096, '4096']]);
  });

  it('offers the property to a chart as a number, with a value for every element', () => {
    const reader = createElementFieldReader(store);
    const fields = reader.discover([10, 11]).properties.get('P') ?? [];
    assert.deepEqual(fields.map(({ binding }) => [binding.kind === 'property' && binding.propertyName, binding.valueKind]).sort(), [['Code', 'category'], ['Serial', 'number']]);
    const serial: ElementFieldBinding = { kind: 'property', psetName: 'P', propertyName: 'Serial', valueKind: 'number' };
    assert.deepEqual([10, 11].map((id) => reader.read(id, serial)), [Number(BIG), 4096]);
    assert.equal(reader.read(10, { ...serial, propertyName: 'Code' }), null);
    // As a category it is a name, so it keeps its digits.
    assert.equal(reader.read(10, { ...serial, valueKind: 'category' }), BIG);
  });
});
