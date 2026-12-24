/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { IfcTypeEnum, QuantityType } from '@ifc-lite/data';
import type { ListConditionOperator } from '@ifc-lite/rules';
import { executeList } from './engine.js';
import { listConditionMatcher } from './list-condition-matcher.js';
import type { ListDataProvider, ListDefinition } from './types.js';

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
const list = {
  id: 'l', name: 'n', createdAt: 0, updatedAt: 0, entityTypes: [IfcTypeEnum.IfcWall], groups: [],
  columns: [{ id: 'a', source: 'quantity', psetName: 'Qto', propertyName: 'A' }],
  grouping: { groupByColumnId: 'a', sumColumnIds: ['a'] },
} as unknown as ListDefinition;
const matches = (id: number, operator: ListConditionOperator, value: number | string) =>
  listConditionMatcher(provider)(id, { kind: 'listCondition', source: 'quantity', psetName: 'Qto', propertyName: 'A', operator, value });

describe('a quantity whose unit cannot be read (#14926)', () => {
  it('is shown as text and is in no sum', () => {
    const result = executeList(list, provider, 'm');
    expect(result.rows.map((row) => row.values[0])).toEqual(['3000 ?', 4]);
    expect(result.summary?.sums.a).toBe(4);
  });

  it('refuses a condition on it by name, rather than leave the element out of a list that looks complete', () => {
    expect(() => matches(1, 'gt', 100)).toThrow(/Qto\.A cannot be checked for W1: the unit of 3000 \?/);
    expect(() => matches(1, 'lt', 100)).toThrow(/cannot be checked/);
    expect(matches(1, 'exists', '')).toBe(true);
    expect(matches(2, 'gt', 3)).toBe(true);
  });
});
