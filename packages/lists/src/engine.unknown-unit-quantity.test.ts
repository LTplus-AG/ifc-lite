/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { IfcTypeEnum, QuantityType } from '@ifc-lite/data';
import { executeList } from './engine.js';
import type { ListDataProvider, ListDefinition, PropertyCondition } from './types.js';

/** W1 has 3000 in a unit that cannot be read, W2 has 4 in the project's. */
const provider: ListDataProvider = {
  getEntitiesByType: (type) => (type === IfcTypeEnum.IfcWall ? [1, 2] : []),
  getEntityName: (id) => `W${id}`,
  getEntityGlobalId: (id) => `g${id}`,
  getEntityDescription: () => '',
  getEntityObjectType: () => '',
  getEntityTag: () => '',
  getEntityTypeName: () => 'IfcWall',
  getPropertySets: () => [],
  getQuantitySets: (id) => [{ name: 'Qto', quantities: [id === 1
    ? { name: 'A', value: 3000, type: QuantityType.Area, explicitUnitUnresolved: true as const }
    : { name: 'A', value: 4, type: QuantityType.Area }] }],
};
const list = (...conditions: PropertyCondition[]): ListDefinition => ({
  id: 'l', name: 'n', createdAt: 0, updatedAt: 0, entityTypes: [IfcTypeEnum.IfcWall], conditions,
  columns: [{ id: 'a', source: 'quantity', psetName: 'Qto', propertyName: 'A' }],
  grouping: { groupByColumnId: 'a', sumColumnIds: ['a'] },
} as unknown as ListDefinition);
const where = (operator: PropertyCondition['operator'], value: number | string): PropertyCondition =>
  ({ source: 'quantity', psetName: 'Qto', propertyName: 'A', operator, value });

describe('a quantity whose unit cannot be read (#14926)', () => {
  it('is shown as text and is in no sum', () => {
    const result = executeList(list(), provider, 'm');
    expect(result.rows.map((row) => row.values[0])).toEqual(['3000 ?', 4]);
    expect(result.summary?.sums.a).toBe(4);
  });

  it('refuses a condition on it by name, rather than leave the element out of a list that looks complete', () => {
    expect(() => executeList(list(where('gt', 100)), provider, 'm')).toThrow(/Qto\.A cannot be checked for W1: the unit of 3000 \?/);
    expect(executeList(list(where('exists', '')), provider, 'm').rows).toHaveLength(2);
  });
});
