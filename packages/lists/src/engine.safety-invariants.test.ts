/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { IfcTypeEnum, PropertyValueType, QuantityType, type PropertySet, type QuantitySet } from '@ifc-lite/data';
import { executeList } from './engine.js';
import { migrateLegacyListDefinition } from './legacy-condition-migration.js';
import type { ListDataProvider, ListDefinition } from './types.js';

function makeProvider(options: {
  walls: readonly number[];
  qsets?: Record<number, QuantitySet[]>;
  psets?: Record<number, PropertySet[]>;
  layers?: Record<number, readonly { name?: string; layers: readonly { materialName?: string; thickness?: number }[] }[]>;
}): ListDataProvider {
  const known = new Set(options.walls);
  return {
    getEntitiesByType: (type) => (type === IfcTypeEnum.IfcWall ? [...options.walls] : []),
    getAllEntityIds: () => [...options.walls],
    getEntityName: (id) => (known.has(id) ? `Wall-${id}` : ''),
    getEntityGlobalId: (id) => `gid-${id}`,
    getEntityDescription: () => '',
    getEntityObjectType: () => 'BasicWall',
    getEntityTag: () => '',
    getEntityTypeName: (id) => (known.has(id) ? 'IfcWall' : ''),
    getPropertySets: (id) => options.psets?.[id] ?? [],
    getQuantitySets: (id) => options.qsets?.[id] ?? [],
    getMaterialLayerSets: (id) => options.layers?.[id] ?? [],
  };
}

describe('mixed physical dimensions in list columns (#15617)', () => {
  it('flags conflicting quantity dimensions and refuses incompatible totals regardless of entity order', () => {
    const qsets: Record<number, QuantitySet[]> = {
      1: [{
        name: 'Takeoff',
        quantities: [
          { name: 'Size', value: 2, type: QuantityType.Length },
          { name: 'NetArea', value: 4, type: QuantityType.Area },
        ],
      }],
      2: [{
        name: 'Takeoff',
        quantities: [
          { name: 'Size', value: 3, type: QuantityType.Area },
          { name: 'NetArea', value: 6, type: QuantityType.Area },
        ],
      }],
    };
    const definition: ListDefinition = {
      id: 'mixed-qty',
      name: 'Mixed Quantities',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWall],
      groups: [],
      columns: [
        { id: 'type', source: 'attribute', propertyName: 'ObjectType' },
        { id: 'size', source: 'quantity', psetName: 'Takeoff', propertyName: 'Size' },
        { id: 'area', source: 'quantity', psetName: 'Takeoff', propertyName: 'NetArea' },
      ],
      grouping: { columnId: 'type', sumColumnIds: ['size', 'area'] },
    };

    for (const order of [[1, 2], [2, 1]] as const) {
      const result = executeList(definition, makeProvider({ walls: order, qsets }), 'm');
      const sizeCol = result.columns[1];
      const areaCol = result.columns[2];

      expect(Reflect.get(sizeCol, 'mixedDimensions')).toBe(true);
      expect(sizeCol.quantityType).toBeUndefined();
      expect(result.summary?.sums.size).toBeUndefined();
      expect(result.groups?.[0]?.sums.size).toBeUndefined();

      expect(Reflect.get(areaCol, 'mixedDimensions')).toBeUndefined();
      expect(areaCol.quantityType).toBe(QuantityType.Area);
      expect(result.summary?.sums.area).toBe(10);
      expect(result.groups?.[0]?.sums.area).toBe(10);
    }

    expect(definition.columns[1].quantityType).toBeUndefined();
    expect(Reflect.get(definition.columns[1], 'mixedDimensions')).toBeUndefined();
  });

  it('detects property measure conflicts while keeping compatible subtypes and non-measures summable', () => {
    const psets: Record<number, PropertySet[]> = {
      1: [{
        name: 'Pset_Takeoff',
        globalId: 'p1',
        properties: [
          { name: 'Mixed', type: PropertyValueType.Real, value: 2, dataType: 'IFCLENGTHMEASURE' },
          { name: 'MixedUntyped', type: PropertyValueType.Real, value: 2, dataType: 'IFCLENGTHMEASURE' },
          { name: 'CompatLen', type: PropertyValueType.Real, value: 2, dataType: 'IFCLENGTHMEASURE' },
          { name: 'PlainNum', type: PropertyValueType.Real, value: 2, dataType: 'IFCREAL' },
        ],
      }],
      2: [{
        name: 'Pset_Takeoff',
        globalId: 'p2',
        properties: [
          { name: 'Mixed', type: PropertyValueType.Real, value: 3, dataType: 'IFCAREAMEASURE' },
          { name: 'MixedUntyped', type: PropertyValueType.Real, value: 3, dataType: 'IFCREAL' },
          { name: 'CompatLen', type: PropertyValueType.Real, value: 3, dataType: 'IFCPOSITIVELENGTHMEASURE' },
          { name: 'PlainNum', type: PropertyValueType.Integer, value: 3, dataType: 'IFCINTEGER' },
        ],
      }],
    };
    const definition: ListDefinition = {
      id: 'prop-dims',
      name: 'Property Dimensions',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWall],
      groups: [],
      columns: [
        { id: 'type', source: 'attribute', propertyName: 'ObjectType' },
        { id: 'mixed', source: 'property', psetName: 'Pset_Takeoff', propertyName: 'Mixed' },
        { id: 'mixedUntyped', source: 'property', psetName: 'Pset_Takeoff', propertyName: 'MixedUntyped' },
        { id: 'compatLen', source: 'property', psetName: 'Pset_Takeoff', propertyName: 'CompatLen' },
        { id: 'plainNum', source: 'property', psetName: 'Pset_Takeoff', propertyName: 'PlainNum' },
      ],
      grouping: { columnId: 'type', sumColumnIds: ['mixed', 'mixedUntyped', 'compatLen', 'plainNum'] },
    };

    for (const order of [[1, 2], [2, 1]] as const) {
      const result = executeList(definition, makeProvider({ walls: order, psets }), 'm');
      expect(Reflect.get(result.columns[1], 'mixedDimensions')).toBe(true);
      expect(result.columns[1].dataType).toBeUndefined();
      expect(result.summary?.sums.mixed).toBeUndefined();

      expect(Reflect.get(result.columns[2], 'mixedDimensions')).toBe(true);
      expect(result.columns[2].dataType).toBeUndefined();
      expect(result.summary?.sums.mixedUntyped).toBeUndefined();

      expect(Reflect.get(result.columns[3], 'mixedDimensions')).toBeUndefined();
      expect(result.summary?.sums.compatLen).toBe(5);

      expect(Reflect.get(result.columns[4], 'mixedDimensions')).toBeUndefined();
      expect(result.summary?.sums.plainNum).toBe(5);
    }
  });
});

describe('public executeList refuses unreadableConditions (#15619)', () => {
  it('throws when migration leaves an unknown filter operator in unreadableConditions', () => {
    const migrated = migrateLegacyListDefinition({
      id: 'saved-unknown-op',
      name: 'Unknown Operator',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWall],
      conditions: [{ source: 'attribute', propertyName: 'Name', operator: 'futureEquals', value: 'A' }],
      columns: [{ id: 'name', source: 'attribute', propertyName: 'Name' }],
    });

    expect(migrated.groups).toEqual([]);
    expect(migrated.unreadableConditions).toHaveLength(1);
    expect(() => executeList(migrated, makeProvider({ walls: [1, 2] }), 'm')).toThrow(/unreadable/i);
  });

  it('still executes normally when unreadableConditions is empty', () => {
    const definition: ListDefinition = {
      id: 'empty-unreadable',
      name: 'Clean',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWall],
      groups: [],
      unreadableConditions: [],
      columns: [{ id: 'name', source: 'attribute', propertyName: 'Name' }],
    };

    const result = executeList(definition, makeProvider({ walls: [1, 2] }), 'm');
    expect(result.totalCount).toBe(2);
  });
});

describe('per-model entity ID deduplication (#15620)', () => {
  it('deduplicates expressIdsByModel snapshots in first-seen order without doubling totals', () => {
    const qsets: Record<number, QuantitySet[]> = {
      7: [{ name: 'Qto_WallBaseQuantities', quantities: [{ name: 'NetSideArea', value: 12, type: QuantityType.Area }] }],
      9: [{ name: 'Qto_WallBaseQuantities', quantities: [{ name: 'NetSideArea', value: 8, type: QuantityType.Area }] }],
    };
    const provider = makeProvider({ walls: [7, 9], qsets });
    const base: ListDefinition = {
      id: 'dedup-snapshot',
      name: 'Snapshot',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWall],
      expressIdsByModel: { M: [7, 7] },
      groups: [],
      materialLayers: false,
      columns: [
        { id: 'type', source: 'attribute', propertyName: 'ObjectType' },
        { id: 'area', source: 'quantity', psetName: 'Qto_WallBaseQuantities', propertyName: 'NetSideArea' },
      ],
      grouping: { columnId: 'type', sumColumnIds: ['area'] },
    };

    const single = executeList(base, provider, 'M');
    expect(single.totalCount).toBe(1);
    expect(single.rows.map((r) => r.entityId)).toEqual([7]);
    expect(single.summary?.count).toBe(1);
    expect(single.summary?.sums.area).toBe(12);

    const ordered = executeList({ ...base, expressIdsByModel: { M: [9, 7, 9, 7] } }, provider, 'M');
    expect(ordered.rows.map((r) => r.entityId)).toEqual([9, 7]);
    expect(ordered.summary?.count).toBe(2);
    expect(ordered.summary?.sums.area).toBe(20);
  });

  it('deduplicates repeated entityTypes while keeping genuine material-layer rows distinct', () => {
    const layers = {
      7: [{ name: 'WallSet', layers: [{ materialName: 'Brick', thickness: 0.1 }, { materialName: 'Insulation', thickness: 0.08 }] }],
    };
    const provider = makeProvider({ walls: [7], layers });
    const repeatedTypes: ListDefinition = {
      id: 'dedup-types',
      name: 'Repeated Types',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWall, IfcTypeEnum.IfcWall],
      groups: [],
      columns: [{ id: 'name', source: 'attribute', propertyName: 'Name' }],
    };
    expect(executeList(repeatedTypes, provider, 'M').rows.map((r) => r.entityId)).toEqual([7]);

    const layered: ListDefinition = {
      id: 'dedup-layers',
      name: 'Layers',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWall],
      expressIdsByModel: { M: [7, 7] },
      groups: [],
      materialLayers: true,
      columns: [
        { id: 'mat', source: 'material', propertyName: 'Material' },
        { id: 'thick', source: 'material', propertyName: 'LayerThickness' },
      ],
    };
    const layerResult = executeList(layered, provider, 'M');
    expect(layerResult.totalCount).toBe(2);
    expect(layerResult.rows.map((r) => r.values[0])).toEqual(['Brick', 'Insulation']);
  });
});
