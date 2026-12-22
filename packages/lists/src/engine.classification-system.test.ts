/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14403: an element classified in several systems gets one list column per
 * system, and a classification filter can be limited to one system. An empty
 * or absent system keeps the old every-system behaviour, so saved lists read
 * exactly as before.
 */

import { describe, it, expect } from 'vitest';
import { IfcTypeEnum } from '@ifc-lite/data';
import { Rule } from '@ifc-lite/rules';
import { executeList } from './engine.js';
import { listConditionMatcher } from './list-condition-matcher.js';
import type { ListClassificationRef, ListDataProvider, ListDefinition, PropertyCondition } from './types.js';

const ELEMENTS = new Map<number, { name: string; refs: ListClassificationRef[] }>([
  // Two systems on one wall: the issue's case.
  [1, { name: 'W1', refs: [
    { system: 'Uniclass 2015', code: 'Ss_25_10', name: 'Wall systems' },
    { system: 'eBKP-H', code: 'C2.1', name: 'Aussenwand' },
  ] }],
  // Only the second system.
  [2, { name: 'W2', refs: [{ system: 'eBKP-H', code: 'C2.2' }] }],
  // Only a system whose name starts with the first one's: must not leak into it.
  [3, { name: 'W3', refs: [{ system: 'Uniclass 2015 rev', code: 'Ss_99' }] }],
  // A reference without a system, and an element with none.
  [4, { name: 'W4', refs: [{ code: 'X1' }] }],
  [5, { name: 'W5', refs: [] }],
]);

const provider: ListDataProvider = {
  getEntitiesByType: (type) => (type === IfcTypeEnum.IfcWall ? [...ELEMENTS.keys()] : []),
  getEntityName: (id) => ELEMENTS.get(id)?.name ?? '',
  getEntityGlobalId: () => '',
  getEntityDescription: () => '',
  getEntityObjectType: () => '',
  getEntityTag: () => '',
  getEntityTypeName: () => 'IfcWall',
  getPropertySets: () => [],
  getQuantitySets: () => [],
  getAllEntityIds: () => [...ELEMENTS.keys()],
  getClassifications: (id) => ELEMENTS.get(id)?.refs ?? [],
};

const def = (over: Partial<ListDefinition>): ListDefinition => ({
  id: 'd', name: 'D', createdAt: 0, updatedAt: 0,
  entityTypes: [IfcTypeEnum.IfcWall], groups: [], legacyConditions: [], columns: [],
  ...over,
});

const NAME = { id: 'n', source: 'attribute' as const, propertyName: 'Name' };

describe('classification columns per system (#14403)', () => {
  const result = executeList(def({
    columns: [
      NAME,
      { id: 'all', source: 'classification', propertyName: 'Classification' },
      { id: 'uni', source: 'classification', psetName: 'Uniclass 2015', propertyName: 'Classification' },
      { id: 'bkp', source: 'classification', psetName: 'eBKP-H', propertyName: 'Classification' },
    ],
  }), provider);
  const cells = Object.fromEntries(result.rows.map((row) => [row.values[0], row.values.slice(1)]));

  it('splits an element with two systems into one cell per system', () => {
    expect(cells.W1).toEqual(['Ss_25_10, C2.1', 'Ss_25_10', 'C2.1']);
  });

  it('leaves a system column empty when the element has no reference in that system', () => {
    expect(cells.W2).toEqual(['C2.2', null, 'C2.2']);
    expect(cells.W4).toEqual(['X1', null, null]);
    expect(cells.W5).toEqual([null, null, null]);
  });

  it('matches the system by whole name, not by prefix', () => {
    expect(cells.W3).toEqual(['Ss_99', null, null]);
  });

  it('ignores case and surrounding spaces in the chosen system', () => {
    const rows = executeList(def({
      columns: [NAME, { id: 'u', source: 'classification', psetName: '  uniclass 2015 ', propertyName: 'Classification' }],
    }), provider).rows;
    expect(rows.find((row) => row.values[0] === 'W1')?.values[1]).toBe('Ss_25_10');
  });

  it('reads every system when the system is empty, exactly like a column saved without one', () => {
    const legacy = executeList(def({ columns: [NAME, { id: 'c', source: 'classification', propertyName: 'Classification' }] }), provider);
    const empty = executeList(def({ columns: [NAME, { id: 'c', source: 'classification', psetName: '', propertyName: 'Classification' }] }), provider);
    expect(empty.rows.map((row) => row.values)).toEqual(legacy.rows.map((row) => row.values));
    expect(legacy.rows.find((row) => row.values[0] === 'W1')?.values[1]).toBe('Ss_25_10, C2.1');
  });
});

describe('classification conditions per system (#14403)', () => {
  const condition = (operator: PropertyCondition['operator'], value: string, psetName?: string): PropertyCondition => ({
    source: 'classification', propertyName: 'Classification', operator, value,
    ...(psetName !== undefined ? { psetName } : {}),
  });
  const kept = (cond: PropertyCondition) => executeList(def({ legacyConditions: [cond], columns: [NAME] }), provider)
    .rows.map((row) => row.values[0]).sort();

  it('without a system, a code from any system matches (unchanged)', () => {
    expect(kept(condition('equals', 'C2.1'))).toEqual(['W1']);
    expect(kept(condition('exists', ''))).toEqual(['W1', 'W2', 'W3', 'W4']);
  });

  it('with a system, only that system\'s codes and names match', () => {
    expect(kept(condition('equals', 'C2.1', 'eBKP-H'))).toEqual(['W1']);
    // The code exists, but in the other system.
    expect(kept(condition('equals', 'C2.1', 'Uniclass 2015'))).toEqual([]);
    expect(kept(condition('contains', 'aussen', 'eBKP-H'))).toEqual(['W1']);
  });

  it('exists with a system keeps only elements classified in that system', () => {
    expect(kept(condition('exists', '', 'eBKP-H'))).toEqual(['W1', 'W2']);
    expect(kept(condition('exists', '', 'Uniclass 2015'))).toEqual(['W1']);
  });

  it('notEquals with a system drops elements with no reference in that system', () => {
    expect(kept(condition('notEquals', 'C2.1', 'eBKP-H'))).toEqual(['W2']);
  });

  it('the Rules group path (listCondition) reads the system the same way', () => {
    const matches = listConditionMatcher(provider);
    const rule = Rule.listCondition({ source: 'classification', psetName: 'eBKP-H', propertyName: 'Classification', operator: 'exists', value: '' });
    expect([...ELEMENTS.keys()].filter((id) => matches(id, rule))).toEqual([1, 2]);
    const anySystem = Rule.listCondition({ source: 'classification', propertyName: 'Classification', operator: 'exists', value: '' });
    expect([...ELEMENTS.keys()].filter((id) => matches(id, anySystem))).toEqual([1, 2, 3, 4]);
  });
});
