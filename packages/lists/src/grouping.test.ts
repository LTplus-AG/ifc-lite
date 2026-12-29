/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { summariseListRows, toScheduleRows } from './grouping.js';
import type { ListDefinition } from './types.js';

it('sums each selected column once per row at every grouping level (#1790)', () => {
  const definition: ListDefinition = {
    id: 'lengths', name: 'Lengths', createdAt: 0, updatedAt: 0, entityTypes: [], groups: [],
    columns: [
      { id: 'storey', source: 'spatial', propertyName: 'Storey' },
      { id: 'class', source: 'attribute', propertyName: 'Class' },
      { id: 'length', source: 'quantity', propertyName: 'Length' },
      { id: 'area', source: 'quantity', propertyName: 'Area' },
    ],
    grouping: {
      columnId: 'storey', columnIds: ['storey', 'class'],
      sumColumnIds: ['length', 'area', 'length'],
    },
  };
  const { groups, summary } = summariseListRows(definition, [
    { entityId: 1, modelId: 'm', values: ['L1', 'IfcWall', 3, 7] },
    { entityId: 2, modelId: 'm', values: ['L1', 'IfcWall', 3, 5] },
    { entityId: 3, modelId: 'm', values: ['L1', 'IfcSlab', null, 9] },
  ]);

  expect(summary).toEqual({ count: 3, sums: { length: 6, area: 21 } });
  expect(groups?.[0]).toMatchObject({ path: ['L1'], count: 3, sums: { length: 6, area: 21 } });
  expect(toScheduleRows(groups, 2)).toMatchObject([
    { path: ['L1', 'IfcWall'], count: 2, sums: { length: 6, area: 12 } },
    { path: ['L1', 'IfcSlab'], count: 1, sums: { length: 0, area: 9 } },
  ]);
});
