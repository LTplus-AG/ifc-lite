/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import { parseIfcx } from './index.js';
import type { IfcxNode } from './types.js';

const node = (path: string, code: string, children?: Record<string, string>): IfcxNode =>
  ({ path, ...(children ? { children } : {}), attributes: { 'bsi::ifc::class': { code, uri: 'u' } } });
const ids = async (data: IfcxNode[], idsInFileOrder?: boolean) => {
  const text = JSON.stringify({ header: { id: 't', ifcxVersion: 'ifcx-alpha', dataVersion: '1', author: 't', timestamp: '' }, imports: [], schemas: {}, data });
  const bytes = new TextEncoder().encode(text);
  return Object.fromEntries((await parseIfcx(bytes.buffer as ArrayBuffer, { idsInFileOrder })).pathToId);
};

describe('idsInFileOrder (#14699)', () => {
  const file = [
    node('project', 'IfcProject', { a: 'storey-a', b: 'storey-b' }),
    node('storey-a', 'IfcBuildingStorey'),
    node('storey-b', 'IfcBuildingStorey', { wall: 'wall' }),
    node('wall', 'IfcWall'),
  ];
  const grown = [...file, node('new', 'IfcWall'), { path: 'storey-a', children: { new: 'new' } }];

  it('keeps every id when an element is added at the end and placed in the tree', async () => {
    const before = await ids(file, true);
    assert.deepEqual(before, { project: 1, 'storey-a': 2, 'storey-b': 3, wall: 4 });
    assert.deepEqual(await ids(grown, true), { ...before, new: 5 });
  });

  it('is off by default: ids follow the tree', async () => {
    assert.notEqual((await ids(grown)).wall, (await ids(file)).wall);
  });
});
