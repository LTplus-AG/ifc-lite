/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { IfcTypeEnum, QuantityType, type QuantitySet } from '@ifc-lite/data';
import type { ColumnDefinition, ListDataProvider, ListDefinition, ListResult } from '@ifc-lite/lists';
import { ProjectUnits, type IfcDataStore } from '@ifc-lite/parser';
import type { ModelTag } from '@ifc-lite/rules';
import { runListFederated, type ModelProviderPair } from './run-list.js';
import { mergeResultColumns } from './merge-result-columns.js';
import { buildExportModel } from './export/model.js';
import { toCsv } from './export/csv.js';
import { resolveListColumnUnits } from '../units/list-column-units.js';

function makePair(modelId: string, walls: readonly number[], qsetsByWall: Record<number, QuantitySet[]>): ModelProviderPair {
  const known = new Set(walls);
  const provider: ListDataProvider = {
    getEntitiesByType: (type) => (type === IfcTypeEnum.IfcWall ? [...walls] : []),
    getEntityName: (id) => (known.has(id) ? `${modelId}-W${id}` : ''),
    getEntityGlobalId: (id) => `${modelId}-gid-${id}`,
    getEntityDescription: () => '',
    getEntityObjectType: () => 'BasicWall',
    getEntityTag: () => '',
    getEntityTypeName: (id) => (known.has(id) ? 'IfcWall' : ''),
    getPropertySets: () => [],
    getQuantitySets: (id) => qsetsByWall[id] ?? [],
  };
  return { modelId, provider, store: {} as IfcDataStore };
}

function emptyState(modelIds: readonly string[]) {
  return {
    models: new Map(modelIds.map((id) => [id, {}] as const)),
    modelTags: new Map<string, ModelTag>(),
    modelTagAssignments: new Map<string, ReadonlySet<string>>(),
  };
}

describe('federated mixed-dimension conflicts (#15617)', () => {
  it('flags cross-model length vs area conflicts, refuses totals, and omits bogus unit labels in export and CSV', async () => {
    const pairLength = makePair('m-len', [1], {
      1: [{
        name: 'Takeoff',
        quantities: [
          { name: 'Size', value: 2, type: QuantityType.Length },
          { name: 'Area', value: 4, type: QuantityType.Area },
        ],
      }],
    });
    const pairArea = makePair('m-area', [2], {
      2: [{
        name: 'Takeoff',
        quantities: [
          { name: 'Size', value: 3, type: QuantityType.Area },
          { name: 'Area', value: 6, type: QuantityType.Area },
        ],
      }],
    });
    const definition: ListDefinition = {
      id: 'fed-mixed',
      name: 'Federated Mixed',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWall],
      groups: [],
      columns: [
        { id: 'type', source: 'attribute', propertyName: 'ObjectType' },
        { id: 'size', source: 'quantity', psetName: 'Takeoff', propertyName: 'Size', label: 'Size' },
        { id: 'area', source: 'quantity', psetName: 'Takeoff', propertyName: 'Area', label: 'Area' },
      ],
      grouping: { columnId: 'type', sumColumnIds: ['size', 'area'] },
    };

    const units = new Map([
      ['m-len', ProjectUnits.empty()],
      ['m-area', ProjectUnits.empty()],
    ]);

    for (const orderedPairs of [[pairLength, pairArea], [pairArea, pairLength]] as const) {
      const result = await runListFederated(definition, orderedPairs, emptyState(['m-len', 'm-area']));

      assert.equal(Reflect.get(result.columns[1], 'mixedDimensions'), true);
      assert.equal(result.columns[1].quantityType, undefined);
      assert.equal(result.summary?.sums.size, undefined);
      assert.equal(result.groups?.[0]?.sums.size, undefined);

      assert.equal(result.columns[2].quantityType, QuantityType.Area);
      assert.equal(result.summary?.sums.area, 10);

      const resolver = resolveListColumnUnits(result.columns, units, {});
      assert.equal(resolver.unitSymbol(1), null);
      assert.equal(resolver.unitSymbol(2), 'm²');

      const groupedExport = buildExportModel({
        title: 'Takeoff',
        columns: result.columns,
        rows: result.rows,
        grouping: definition.grouping,
        numericCols: [false, true, true],
        columnWidths: [120, 120, 120],
        generatedAt: 'now',
        modelUnits: units,
      });
      assert.equal(groupedExport.columns[1].unit, undefined);
      assert.equal(groupedExport.columns[1].label, 'Size');
      assert.equal(Reflect.get(groupedExport.columns[1], 'mixedDimensions'), true);
      assert.equal(groupedExport.columns[1].summed, false);
      assert.equal(groupedExport.totals.sums.size, undefined);
      assert.equal(groupedExport.totals.sums.area, 10);

      const csv = toCsv(groupedExport);
      assert.doesNotMatch(csv, /Size \(m/);
      assert.match(csv, /Area \(m²\)/);
      const totalLine = csv.split('\r\n').at(-1) ?? '';
      assert.equal(totalLine, 'TOTAL (2),,,10');

      const scheduleExport = buildExportModel({
        title: 'Takeoff Schedule',
        columns: result.columns,
        rows: result.rows,
        grouping: { ...definition.grouping!, view: 'schedule' },
        numericCols: [false, true, true],
        columnWidths: [120, 120, 120],
        generatedAt: 'now',
        modelUnits: units,
      });
      assert.equal(scheduleExport.totals.sums.size, undefined);
      assert.equal(scheduleExport.totals.sums.area, 10);
      assert.doesNotMatch(toCsv(scheduleExport), /Size \(m/);
    }
  });

  it('mergeResultColumns detects conflicting property measures and keeps compatible length measures', () => {
    const base: ColumnDefinition[] = [
      { id: 'm', source: 'property', psetName: 'Pset_X', propertyName: 'Size' },
      { id: 'l', source: 'property', psetName: 'Pset_X', propertyName: 'Width' },
    ];
    const part = (cols: ColumnDefinition[]): ListResult => ({ columns: cols, rows: [], totalCount: 0, executionTime: 0 });
    const partA = part([
      { ...base[0], dataType: 'IFCLENGTHMEASURE' },
      { ...base[1], dataType: 'IFCLENGTHMEASURE' },
    ]);
    const partB = part([
      { ...base[0], dataType: 'IFCAREAMEASURE' },
      { ...base[1], dataType: 'IFCPOSITIVELENGTHMEASURE' },
    ]);

    for (const parts of [[partA, partB], [partB, partA]]) {
      const merged = mergeResultColumns(parts, base);
      assert.equal(Reflect.get(merged[0], 'mixedDimensions'), true);
      assert.equal(merged[0].dataType, undefined);
      assert.equal(Reflect.get(merged[1], 'mixedDimensions'), undefined);
      assert.ok(merged[1].dataType !== undefined);
    }
  });
});

describe('federated per-model ID deduplication (#15620)', () => {
  it('deduplicates duplicates inside each model while keeping identical local IDs across models distinct', async () => {
    const qset: QuantitySet[] = [{
      name: 'Qto_WallBaseQuantities',
      quantities: [{ name: 'NetSideArea', value: 12, type: QuantityType.Area }],
    }];
    const pairA = makePair('a', [7], { 7: qset });
    const pairB = makePair('b', [7], { 7: qset });
    const definition: ListDefinition = {
      id: 'fed-dedup',
      name: 'Dedup',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWall],
      expressIdsByModel: { a: [7, 7], b: [7, 7] },
      groups: [],
      materialLayers: false,
      columns: [
        { id: 'type', source: 'attribute', propertyName: 'ObjectType' },
        { id: 'area', source: 'quantity', psetName: 'Qto_WallBaseQuantities', propertyName: 'NetSideArea' },
      ],
      grouping: { columnId: 'type', sumColumnIds: ['area'] },
    };

    const result = await runListFederated(definition, [pairA, pairB], emptyState(['a', 'b']));
    assert.equal(result.totalCount, 2);
    assert.deepEqual(
      result.rows.map((r) => [r.modelId, r.entityId]),
      [['a', 7], ['b', 7]],
    );
    assert.equal(result.summary?.count, 2);
    assert.equal(result.summary?.sums.area, 24);
  });
});
