/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Door and Window Schedule width/height (#12568).
 *
 * Most authored models carry an opening's size only as the native
 * `OverallWidth` / `OverallHeight` attributes. The schedule columns name
 * `Qto_DoorBaseQuantities.Width` etc., so they must fall back to those
 * attributes when no quantity set carries the value, while an authored
 * quantity (on the occurrence or its type) keeps winning.
 */

import { describe, it, expect } from 'vitest';
import { IfcTypeEnum } from '@ifc-lite/data';
import type { QuantitySet } from '@ifc-lite/data';
import { executeList, summariseListRows } from './engine.js';
import { expandMaterialLayers } from './material-layers.js';
import type { ListDataProvider, ListDefinition } from './types.js';

const attributes = new Map<string, number | null>([
  ['1.OverallWidth', 0.9], ['1.OverallHeight', 2.1],
  ['2.OverallWidth', 1.0], ['2.OverallHeight', 2.2], // authored Qto on the occurrence says 0.95 x 2.05
  ['3.OverallWidth', 1.2], ['3.OverallHeight', null], // IfcDoorStandardCase, height unset
  ['4.OverallWidth', 1.5], ['4.OverallHeight', 1.1], // IfcWindow
  ['5.OverallWidth', 7], ['5.OverallHeight', 7], // IfcWall must never read the opening fallback
]);
const classes: Record<number, string> = { 1: 'IfcDoor', 2: 'IfcDoor', 3: 'IfcDoorStandardCase', 4: 'IfcWindow', 5: 'IfcWall' };
const authored: Record<number, QuantitySet[]> = {
  2: [{ name: 'Qto_DoorBaseQuantities', quantities: [{ name: 'Width', value: 0.95, type: 0 }, { name: 'Height', value: 2.05, type: 0 }] }],
};

function provider(withAttributes = true): ListDataProvider {
  return {
    getEntitiesByType: (t) => (t === IfcTypeEnum.IfcDoor ? [1, 2, 3] : t === IfcTypeEnum.IfcWindow ? [4] : t === IfcTypeEnum.IfcWall ? [5] : []),
    getEntityName: (id) => `E-${id}`,
    getEntityGlobalId: (id) => `guid-${id}`,
    getEntityDescription: () => '',
    getEntityObjectType: () => '',
    getEntityTag: () => '',
    getEntityTypeName: (id) => classes[id],
    getPropertySets: () => [],
    getQuantitySets: (id) => authored[id] ?? [],
    ...(withAttributes ? { getEntityNumericAttribute: (id: number, name: string) => attributes.get(`${id}.${name}`) ?? null } : {}),
  };
}

function list(type: IfcTypeEnum, qset: string, ...names: string[]): ListDefinition {
  return {
    id: 't', name: 'T', createdAt: 0, updatedAt: 0, entityTypes: [type], groups: [],
    columns: names.map((n) => ({ id: n, source: 'quantity' as const, psetName: qset, propertyName: n })),
  };
}

describe('opening dimensions fall back to OverallWidth / OverallHeight (#12568)', () => {
  it('fills Width and Height of doors that carry no quantity set, and keeps an authored quantity', () => {
    const result = executeList(list(IfcTypeEnum.IfcDoor, 'Qto_DoorBaseQuantities', 'Width', 'Height'), provider());
    expect(result.rows.map((r) => r.values)).toEqual([[0.9, 2.1], [0.95, 2.05], [1.2, null]]);
    expect(result.columns[0].quantityType).toBe(0);
  });

  it('does the same for windows', () => {
    const result = executeList(list(IfcTypeEnum.IfcWindow, 'Qto_WindowBaseQuantities', 'Width', 'Height'), provider());
    expect(result.rows.map((r) => r.values)).toEqual([[1.5, 1.1]]);
  });

  it('never reads the attribute for another class or another quantity', () => {
    expect(executeList(list(IfcTypeEnum.IfcWall, 'Qto_DoorBaseQuantities', 'Width'), provider()).rows[0].values).toEqual([null]);
    expect(executeList(list(IfcTypeEnum.IfcDoor, 'Qto_DoorBaseQuantities', 'Area'), provider()).rows.map((r) => r.values[0])).toEqual([null, null, null]);
    expect(executeList(list(IfcTypeEnum.IfcDoor, 'Qto_WindowBaseQuantities', 'Width'), provider()).rows.map((r) => r.values[0])).toEqual([null, null, null]);
  });

  it('leaves the cell empty for a provider that cannot read attributes', () => {
    const result = executeList(list(IfcTypeEnum.IfcDoor, 'Qto_DoorBaseQuantities', 'Width'), provider(false));
    expect(result.rows.map((r) => r.values[0])).toEqual([null, 0.95, null]);
  });

  it('filters on the fallback value as well', () => {
    const definition: ListDefinition = {
      ...list(IfcTypeEnum.IfcDoor, 'Qto_DoorBaseQuantities', 'Width'),
      legacyConditions: [{ source: 'quantity', psetName: 'Qto_DoorBaseQuantities', propertyName: 'Width', operator: 'gt', value: '1' }],
    };
    expect(executeList(definition, provider()).rows.map((r) => r.values[0])).toEqual([1.2]);
  });
});

it('does not multiply an opening height across three material layers', () => {
  const door = provider();
  door.getEntitiesByType = () => [1];
  door.getMaterialLayerSets = () => [{ layers: [{}, {}, {}] }];
  const def = list(IfcTypeEnum.IfcDoor, 'Qto_DoorBaseQuantities', 'Height');
  def.columns.push({ id: 'native', source: 'attribute', propertyName: 'OverallHeight' });
  def.grouping = { columnId: 'native', sumColumnIds: ['Height', 'native'] };
  expect(executeList(def, door).summary?.sums.Height).toBe(2.1);
  const result = executeList({ ...def, materialLayers: true }, door);
  expect(result.groups).toMatchObject([{ count: 3, sums: { Height: 0, native: 0 } }]);
  expect(result.summary).toEqual({ count: 3, sums: { Height: 0, native: 0 } });
  expect(result.rows.map(row => row.values)).toEqual([[null, null], [null, null], [null, null]]);
});

it('also suppresses numeric attributes supplied directly to material expansion', () => {
  const door = provider();
  door.getMaterialLayerSets = () => [{ layers: [{}, {}, {}] }];
  const def = list(IfcTypeEnum.IfcDoor, 'Qto_DoorBaseQuantities');
  def.columns.push({ id: 'h', source: 'attribute', propertyName: 'OverallHeight' });
  def.grouping = { columnId: 'h', sumColumnIds: ['h'] };
  const { rows } = expandMaterialLayers([{ modelId: 'm', entityId: 1, values: [2.1] }], door, def.columns, true);
  const { groups, summary } = summariseListRows(def, rows);
  expect(groups).toMatchObject([{ count: 3, sums: { h: 0 } }]);
  expect(summary).toEqual({ count: 3, sums: { h: 0 } });
});
