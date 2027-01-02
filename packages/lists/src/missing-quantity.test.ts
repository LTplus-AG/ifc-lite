/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { IfcTypeEnum, QuantityType, type Quantity } from '@ifc-lite/data';
import { executeList } from './engine.js';
import type { ListDataProvider, ListDefinition } from './types.js';

const MISSING_MEASUREMENT_SYMBOL = Symbol.for('ifc-lite.quantity.missingMeasurement');

function makeMissingQuantity(name: string, type: QuantityType): Quantity {
  const q: Quantity = { name, value: 0, type };
  Object.defineProperty(q, MISSING_MEASUREMENT_SYMBOL, { value: true, enumerable: false, configurable: true });
  return q;
}

describe('lists engine renders missing ($) quantities as null while keeping explicit 0 (#16209)', () => {
  it('returns null for missing ($) and 0 for explicit 0, scanning past a missing set', () => {
    const provider: ListDataProvider = {
      getEntitiesByType: (t) => (t === IfcTypeEnum.IfcWall ? [1, 2, 3] : []),
      getEntityName: (id) => `W${id}`,
      getEntityGlobalId: (id) => `g${id}`,
      getEntityDescription: () => '',
      getEntityObjectType: () => '',
      getEntityTag: () => '',
      getEntityTypeName: () => 'IfcWall',
      getPropertySets: () => [],
      getQuantitySets: (id) => {
        if (id === 1) return [{ name: 'Qto', quantities: [makeMissingQuantity('Area', QuantityType.Area)] }];
        if (id === 2) return [{ name: 'Qto', quantities: [{ name: 'Area', value: 0, type: QuantityType.Area }] }];
        return [
          { name: 'Qto', quantities: [makeMissingQuantity('Area', QuantityType.Area)] },
          { name: 'Qto', quantities: [{ name: 'Area', value: 8, type: QuantityType.Area }] },
        ];
      },
    };
    const definition: ListDefinition = {
      id: 'missing-qty',
      name: 'Missing Qty',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWall],
      groups: [],
      columns: [{ id: 'area', source: 'quantity', psetName: 'Qto', propertyName: 'Area' }],
    };
    const result = executeList(definition, provider, 'm');
    expect(result.rows.map((r) => r.values[0])).toEqual([null, 0, 8]);
  });
});
