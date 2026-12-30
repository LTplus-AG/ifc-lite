/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest';
import {
  EntityTableBuilder,
  IfcTypeEnum,
  PropertyValueType,
  StringTable,
  type EntityTable,
} from '@ifc-lite/data';
import {
  BulkQueryEngine,
  CsvConnector,
  MutablePropertyView,
  effectiveClass,
  type DataMapping,
} from '../src/index.js';

function buildEntities(count: number, typeName = 'IFCWALL'): {
  entities: EntityTable;
  strings: StringTable;
} {
  const strings = new StringTable();
  const builder = new EntityTableBuilder(count, strings);
  for (let i = 1; i <= count; i++) {
    builder.add(i, typeName, `guid-${i}`, `Wall-${i}`, '', '', true, false);
  }
  return { entities: builder.build(), strings };
}

describe('mutations large-model lookup & zero-exposure performance', () => {
  it('CsvConnector property matching asks named extractors only for the target pset', () => {
    const count = 60;
    const noiseSets = 9;
    const { entities, strings } = buildEntities(count);
    const view = new MutablePropertyView(null, 'm1');
    let decodedSetCount = 0;

    view.setOnDemandExtractor((entityId, _view, _occId, options) => {
      const asked = options?.asked;
      const out = [];
      for (let n = 0; n < noiseSets; n++) {
        const name = `Pset_Noise${n}`;
        if (asked && !asked(name)) continue;
        decodedSetCount++;
        out.push({
          name,
          properties: [{ name: 'Unused', type: PropertyValueType.String, value: `x-${entityId}` }],
        });
      }
      if (!asked || asked('Pset_Target')) {
        decodedSetCount++;
        out.push({
          name: 'Pset_Target',
          properties: [{ name: 'Code', type: PropertyValueType.String, value: `C-${entityId}` }],
        });
      }
      return out;
    }, { readsByName: true });

    const connector = new CsvConnector(entities, view, strings);
    const mapping: DataMapping = {
      matchStrategy: { type: 'property', psetName: 'Pset_Target', propName: 'Code', column: 'Code' },
      propertyMappings: [],
    };
    const matches = connector.match([{ Code: 'C-1' }, { Code: 'C-42' }], mapping);

    expect(matches[0].matchedEntityIds).toEqual([1]);
    expect(matches[1].matchedEntityIds).toEqual([42]);
    // Without `{ asked }`, all 10 psets x 60 entities = 600 sets are decoded.
    expect(decodedSetCount).toBe(count);
  });

  it('CsvConnector and BulkQueryEngine read overlay-created entities without exposing attribute arrays', () => {
    const { entities, strings } = buildEntities(10);
    const view = new MutablePropertyView(null, 'm1');
    view.setOnDemandExtractor(() => []);
    view.setExpressIdWatermark(10);

    const createdIds: number[] = [];
    for (let i = 0; i < 80; i++) {
      const created = view.createEntity('IfcWall', [`created-guid-${i}`, null, `CreatedWall-${i}`, null, null, null, null, `TAG-${i}`]);
      createdIds.push(created.expressId);
    }
    expect(view.getReferenceLookupSize()).toBe(0);

    const connector = new CsvConnector(entities, view, strings);
    const nameMatches = connector.match(
      [{ Name: 'CreatedWall-5' }, { Name: 'CreatedWall-79' }],
      { matchStrategy: { type: 'name', column: 'Name' }, propertyMappings: [] },
    );
    expect(nameMatches[0].matchedEntityIds).toEqual([createdIds[5]]);
    expect(nameMatches[1].matchedEntityIds).toEqual([createdIds[79]]);

    const engine = new BulkQueryEngine(entities, view, null, strings);
    expect(engine.select({ namePattern: '^CreatedWall-7[0-9]$' })).toHaveLength(10);
    expect(effectiveClass(entities, view, createdIds[0])).toBe('IfcWall');

    // Reading created entities via readNewEntity / getNewEntityType must not mark them exposed.
    expect(view.getReferenceLookupSize()).toBe(0);
  });

  it('CsvConnector.generateMutations skips effectiveClass table lookups when no targetPset uses {Class}', () => {
    const count = 80;
    const { entities: baseEntities, strings } = buildEntities(count);
    const view = new MutablePropertyView(null, 'm1');
    view.setOnDemandExtractor(() => []);

    let typeLookupCalls = 0;
    const entities: EntityTable = {
      ...baseEntities,
      getExactTypeName: (id: number) => {
        typeLookupCalls++;
        return baseEntities.getExactTypeName ? baseEntities.getExactTypeName(id) : baseEntities.getTypeName(id);
      },
      getTypeName: (id: number) => {
        typeLookupCalls++;
        return baseEntities.getTypeName(id);
      },
    };

    const connector = new CsvConnector(entities, view, strings);
    const rows = Array.from({ length: count }, (_, i) => ({ GlobalId: `guid-${i + 1}`, Rating: 'REI60' }));
    const plainMapping: DataMapping = {
      matchStrategy: { type: 'globalId', column: 'GlobalId' },
      propertyMappings: [{
        sourceColumn: 'Rating',
        targetPset: 'Pset_WallCommon',
        targetProperty: 'FireRating',
        valueType: PropertyValueType.String,
      }],
    };
    const matches = connector.match(rows, plainMapping);
    // Reset after matching so we measure only applyMatches / generateMutations.
    typeLookupCalls = 0;

    const mutations = connector.generateMutations(matches, plainMapping);
    expect(mutations).toHaveLength(count);
    expect(typeLookupCalls).toBe(0);

    // Control: `{Class}` mappings still resolve per entity class.
    const classMapping: DataMapping = {
      matchStrategy: { type: 'globalId', column: 'GlobalId' },
      propertyMappings: [{
        sourceColumn: 'Rating',
        targetPset: 'Pset_{Class}Common',
        targetProperty: 'FireRating',
        valueType: PropertyValueType.String,
      }],
    };
    const classMatches = connector.match([{ GlobalId: 'guid-1', Rating: 'REI90' }], classMapping);
    typeLookupCalls = 0;
    const classMutations = connector.generateMutations(classMatches, classMapping);
    expect(classMutations).toHaveLength(1);
    expect(classMutations[0].psetName).toBe('Pset_WallCommon');
    expect(typeLookupCalls).toBe(1);
  });

  it('BulkQueryEngine.select({ expressIds }) resolves narrow selections without scanning all N entities', () => {
    const count = 500;
    const { entities, strings } = buildEntities(count, 'IFCWALL');
    const view = new MutablePropertyView(null, 'm1');
    view.setOnDemandExtractor(() => []);
    view.setExpressIdWatermark(count);

    // Add a tombstone, a retype, and two overlay-created entities to verify exact parity.
    view.deleteEntity(200);
    view.setEntityType(300, 'IfcColumn');
    const c1 = view.createEntity('IfcWall', ['c-guid-1', null, 'C1']);
    const c2 = view.createEntity('IfcColumn', ['c-guid-2', null, 'C2']);

    const engine = new BulkQueryEngine(entities, view, null, strings);
    const isDeletedSpy = vi.spyOn(view, 'isDeleted');
    let selected: number[];
    let firstCalls: number;
    let onlyColumns: number[];
    let secondCalls: number;
    try {
      selected = engine.select({
        expressIds: [c2.expressId, 400, 12, 200, 300, 400, 99999, c1.expressId],
      });
      firstCalls = isDeletedSpy.mock.calls.length;

      isDeletedSpy.mockClear();
      onlyColumns = engine.select({
        entityTypes: [IfcTypeEnum.IfcColumn],
        expressIds: [c2.expressId, 12, 300, c1.expressId],
      });
      secondCalls = isDeletedSpy.mock.calls.length;
    } finally {
      isDeletedSpy.mockRestore();
    }

    expect(selected).toEqual([12, 300, 400, c1.expressId, c2.expressId]);
    // Full scan calls view.isDeleted >= 500 times; narrow lookup checks only unique requested IDs.
    expect(firstCalls).toBeLessThan(20);
    expect(onlyColumns).toEqual([300, c2.expressId]);
    expect(secondCalls).toBeLessThan(15);
  });

  it('BulkQueryEngine.select({ expressIds }) preserves first-occurrence order when source IDs repeat', () => {
    const strings = new StringTable();
    const rawIds = [1, 2, 1, 3, 4, 5, 6, 7, 8, 9];
    const builder = new EntityTableBuilder(rawIds.length, strings);
    for (let i = 0; i < rawIds.length; i++) {
      builder.add(rawIds[i], 'IFCWALL', `dup-guid-${i}`, `Dup-${i}`, '', '', true, false);
    }
    const entities = builder.build();
    const view = new MutablePropertyView(null, 'm1');
    view.setOnDemandExtractor(() => []);
    const engine = new BulkQueryEngine(entities, view, null, strings);

    expect(engine.select({ expressIds: [2, 1] })).toEqual([1, 2]);
  });
});
