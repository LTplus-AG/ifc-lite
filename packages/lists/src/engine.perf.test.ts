/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest';
import { IfcTypeEnum, PropertyValueType, QuantityType, type PropertySet, type QuantitySet } from '@ifc-lite/data';
import { executeList, summariseListRows, toScheduleRows, type ListDataProvider, type ListDefinition } from './index.js';

function makeBatchProvider(count: number, withNamedLookups: boolean) {
  const ids = Array.from({ length: count }, (_, i) => i + 1);
  const psetReads = { all: 0, named: 0, type: 0 };
  const qsetReads = { all: 0, named: 0, type: 0 };

  const psetsById = new Map<number, PropertySet[]>();
  const qsetsById = new Map<number, QuantitySet[]>();
  for (const id of ids) {
    psetsById.set(id, [
      {
        name: 'Pset_WallCommon',
        globalId: `p-${id}`,
        properties: [
          { name: 'IsExternal', type: PropertyValueType.Boolean, value: id % 2 === 0 },
          { name: 'LoadBearing', type: PropertyValueType.Boolean, value: id % 3 === 0 },
          { name: 'FireRating', type: PropertyValueType.Label, value: id % 6 === 0 ? 'REI 90' : 'EI 30' },
          { name: 'AcousticRating', type: PropertyValueType.Label, value: '45 dB' },
        ],
      },
      {
        name: 'Pset_Custom',
        globalId: `c-${id}`,
        properties: [
          { name: 'ZoneCode', type: PropertyValueType.String, value: `Z${id % 4}` },
        ],
      },
    ]);
    qsetsById.set(id, [
      {
        name: 'Qto_WallBaseQuantities',
        quantities: [
          { name: 'Length', value: 2 + (id % 5), type: QuantityType.Length },
          { name: 'NetArea', value: 10 + (id % 7), type: QuantityType.Area },
        ],
      },
    ]);
  }

  const getAggregateParents = (_id: number): number[] => [];

  const provider: ListDataProvider = {
    getEntitiesByType: (type) => (type === IfcTypeEnum.IfcWall ? ids : []),
    getAllEntityIds: () => ids,
    getEntityName: (id) => `Wall-${id}`,
    getEntityGlobalId: (id) => `guid-${id}`,
    getEntityDescription: () => '',
    getEntityObjectType: (id) => `Type-${id % 3}`,
    getEntityTag: () => '',
    getEntityTypeName: () => 'IfcWall',
    getPropertySets: (id) => {
      psetReads.all++;
      return psetsById.get(id) ?? [];
    },
    getQuantitySets: (id) => {
      qsetReads.all++;
      return qsetsById.get(id) ?? [];
    },
    ...(withNamedLookups
      ? {
          getPropertySetsByName: (id: number, name: string) => {
            psetReads.named++;
            return (psetsById.get(id) ?? []).filter((s) => s.name === name);
          },
          getQuantitySetsByName: (id: number, name: string) => {
            qsetReads.named++;
            return (qsetsById.get(id) ?? []).filter((s) => s.name === name);
          },
        }
      : {}),
    getTypePropertySets: () => {
      psetReads.type++;
      return [];
    },
    getTypeQuantitySets: () => {
      qsetReads.type++;
      return [];
    },
    getMaterialNames: () => ['Concrete'],
    getAggregateParents,
  };

  return { provider, psetReads, qsetReads, getAggregateParents };
}

describe('lists large-model execution performance', () => {
  it('caches per-entity property and quantity reads across multiple legacyConditions', () => {
    const count = 120;
    for (const withNamed of [true, false]) {
      const { provider, psetReads, qsetReads, getAggregateParents } = makeBatchProvider(count, withNamed);
      // The inferred call signature has no keys for spyOn. Keep the original receiver.
      const bindTarget: { bind: typeof getAggregateParents.bind } = getAggregateParents;
      const bindSpy = vi.spyOn(bindTarget, 'bind');

      const definition: ListDefinition = {
        id: 'multi-cond',
        name: 'Multi condition',
        createdAt: 0,
        updatedAt: 0,
        entityTypes: [IfcTypeEnum.IfcWall],
        groups: [],
        legacyConditions: [
          { source: 'property', psetName: 'Pset_WallCommon', propertyName: 'IsExternal', operator: 'equals', value: true },
          { source: 'property', psetName: 'Pset_WallCommon', propertyName: 'LoadBearing', operator: 'equals', value: true },
          { source: 'property', psetName: 'Pset_WallCommon', propertyName: 'FireRating', operator: 'contains', value: 'rei' },
          { source: 'property', psetName: 'Pset_WallCommon', propertyName: 'AcousticRating', operator: 'exists', value: '' },
          { source: 'quantity', psetName: 'Qto_WallBaseQuantities', propertyName: 'Length', operator: 'gte', value: 2 },
          { source: 'quantity', psetName: 'Qto_WallBaseQuantities', propertyName: 'NetArea', operator: 'gt', value: 10 },
        ],
        columns: [
          { id: 'name', source: 'attribute', propertyName: 'Name' },
        ],
      };

      const result = executeList(definition, provider);

      // Entities matching id % 6 === 0 AND (10 + id % 7) > 10 (i.e. id % 7 !== 0).
      const expected = Array.from({ length: count }, (_, i) => i + 1)
        .filter((id) => id % 6 === 0 && id % 7 !== 0);
      expect(result.rows.map((r) => r.entityId)).toEqual(expected);

      // Previously each of the 4 property conditions re-read Pset_WallCommon per entity (~260+ reads).
      // With per-entity caching, each entity reads Pset_WallCommon at most once (<= count).
      if (withNamed) {
        expect(psetReads.named).toBe(count);
        expect(psetReads.all).toBe(0);
        // Only entities passing the 4 property conditions (count / 6 = 20) reach the 2 quantity conditions,
        // and each reads Qto_WallBaseQuantities once instead of twice.
        expect(qsetReads.named).toBe(count / 6);
        expect(qsetReads.all).toBe(0);
      } else {
        expect(psetReads.all).toBe(count);
        expect(qsetReads.all).toBe(count / 6);
      }
      // `withAggregateInheritance` must not call `.bind(provider)` when inherit !== 'aggregation'.
      expect(bindSpy).not.toHaveBeenCalled();
      bindSpy.mockRestore();
    }
  });

  it('extractColumnValues avoids per-entity Set/Array allocations for single-material cells and keeps grouping parity', () => {
    const count = 150;
    const { provider } = makeBatchProvider(count, true);

    const definition: ListDefinition = {
      id: 'cols-and-group',
      name: 'Cols and group',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWall],
      groups: [],
      columns: [
        { id: 'type', source: 'attribute', propertyName: 'ObjectType' },
        { id: 'fire', source: 'property', psetName: 'Pset_WallCommon', propertyName: 'FireRating' },
        { id: 'zone', source: 'property', psetName: 'Pset_Custom', propertyName: 'ZoneCode' },
        { id: 'area', source: 'quantity', psetName: 'Qto_WallBaseQuantities', propertyName: 'NetArea' },
        { id: 'mat', source: 'material', propertyName: 'Name' },
      ],
      grouping: { columnId: 'type', columnIds: ['type'], sumColumnIds: ['area'] },
    };

    const arrayFromSpy = vi.spyOn(Array, 'from');
    let result: ReturnType<typeof executeList>;
    let arrayFromCalls: number;
    try {
      result = executeList(definition, provider);
      arrayFromCalls = arrayFromSpy.mock.calls.length;
    } finally {
      arrayFromSpy.mockRestore();
    }

    expect(result.totalCount).toBe(count);
    expect(result.rows[0].values[4]).toBe('Concrete');
    expect(result.groups).toHaveLength(3);
    expect(result.summary?.count).toBe(count);
    const totalArea = result.rows.reduce((sum, r) => sum + Number(r.values[3]), 0);
    expect(result.summary?.sums.area).toBe(totalArea);

    const schedule = toScheduleRows(result.groups, 1);
    expect(schedule).toHaveLength(3);
    expect(summariseListRows(definition, result.rows).summary?.sums.area).toBe(totalArea);

    // Previously `uniqueJoin` called `Array.from(new Set(values))` on all 150 rows.
    expect(arrayFromCalls).toBeLessThan(15);
  });
});
