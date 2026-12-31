/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import type { PropertySet, PropertyValue } from '@ifc-lite/parser';
import { EntityNode } from '../src/entity-node.js';
import { EntityQuery } from '../src/entity-query.js';
import { PropertyTable } from '../src/property-table.js';
import { createMockStore, PropertyValueType, QuantityType, RelationshipType } from './mock-store.js';

describe('large query parity (#13918)', () => {
  it('keeps candidate order and multiplicity across property and quantity filters and repeated pages', async () => {
    const store = createMockStore({
      properties: [2, 3, 4].map(entityId => ({
        entityId, psetName: 'P', propName: 'State', propType: PropertyValueType.String, value: 'ok',
      })),
      quantities: [1, 3, 4].map(entityId => ({
        entityId, qsetName: 'Q', quantityName: 'Length', quantityType: QuantityType.Length, value: 5,
      })),
    });
    const input = Array.from({ length: 20_000 }, (_, i) => [2, 4, 1, 3, 4][i % 5]);
    const original = input.slice();
    const matches = input.filter(id => id === 3 || id === 4);
    const query = new EntityQuery(store, null, input)
      .whereProperty('P', 'State', '=', 'ok').whereProperty('Q', 'Length', '>', 1)
      .offset(11_991).limit(4);
    expect(await query.count()).toBe(matches.length);
    expect((await query.first())?.expressId).toBe(matches[11_991]);
    expect(query.execute().map(e => e.expressId)).toEqual(matches.slice(11_991, 11_995));
    expect(input).toEqual(original);
    input.unshift(3);
    expect(await query.ids()).toEqual(matches.slice(11_990, 11_994));
  });

  it('matches sequential slices for unusual bounds, with independent result buffers', async () => {
    const ids = [NaN, -0, 3, 3, 0, 5];
    const query = new EntityQuery(createMockStore(), null, ids);
    for (const offset of [0, -2, 1.9, Infinity, NaN]) {
      for (const limit of [0, 2.7, -1.5, -0.2, NaN, Infinity, -Infinity]) {
        const expected = ids.slice(offset > 0 ? offset : 0).slice(0, limit);
        const result = await query.offset(offset).limit(limit).ids();
        expect(result).toEqual(expected);
        result.length = 0;
        expect(query.execute().map(e => e.expressId)).toEqual(expected);
      }
    }
  });

  it('merges newest keys first, with earliest values, keeping unmerged references live', () => {
    const table = new PropertyTable();
    const first: PropertySet = { name: 'P', properties: new Map<string, PropertyValue>([
      ['shared', { type: 'null', value: null }], ['first', { type: 'number', value: NaN }],
    ]) };
    const other: PropertySet = { name: 'Other', properties: new Map() };
    table.addPropertySet(1, first);
    table.addPropertySet(2, other);
    for (const id of [1, 2, 1, 2]) table.associatePropertySet(42, id);
    expect(table.getProperties(42).get('P')).toBe(first);
    for (let i = 3; i <= 1500; i++) {
      table.addPropertySet(i, { name: 'P', properties: new Map([
        [String(i), { type: 'number', value: i }], ['shared', { type: 'number', value: i }],
      ]) });
      table.associatePropertySet(42, i);
    }
    const sets = table.getProperties(42);
    expect([...sets.keys()]).toEqual(['P', 'Other']);
    expect(sets.get('Other')).toBe(other);
    const merged = sets.get('P')!.properties;
    expect([...merged.keys()]).toEqual(['1500', 'shared', ...Array.from({ length: 1497 }, (_, i) => String(1499 - i)), 'first']);
    expect(merged.get('shared')).toBe(first.properties.get('shared'));
    expect(merged.get('first')?.value).toBeNaN();
    merged.clear();
    table.associatePropertySet(42, 1);
    first.properties.delete('shared');
    const again = table.getProperties(42).get('P')!.properties;
    expect([...again.keys()].slice(0, 3)).toEqual(['first', '1500', 'shared']);
    expect(again.get('shared')?.value).toBe(3);
  });

  it('chooses the first reachable container and first declared parent and type', () => {
    const relationships = [RelationshipType.ContainsElements, RelationshipType.Aggregates, RelationshipType.DefinesByType]
      .flatMap((type, i) => [8, 9, 10].map(source => ({ type, source, target: 42, relId: i * 10 + source })));
    const store = createMockStore({ relationships, spatialHierarchy: {
      projectId: 1, byStorey: [], storeyElevations: [], reachableSpatialNodes: [10, 9],
    } });
    const node = new EntityNode(store, 42);
    expect(node.containedInAmbiguous()).toBe(true);
    expect(node.containedIn()?.expressId).toBe(9);
    expect(node.decomposedBy()?.expressId).toBe(8);
    expect(node.definingType()?.expressId).toBe(8);
    expect(new EntityNode(store, 8).containedIn()).toBeNull();
  });
});
