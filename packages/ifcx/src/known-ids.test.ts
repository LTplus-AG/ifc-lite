/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import { parseFederatedIfcx, parseIfcx } from './index.js';
import type { IfcxNode } from './types.js';

const node = (path: string, code: string, children?: Record<string, string>): IfcxNode =>
  ({ path, ...(children ? { children } : {}), attributes: { 'bsi::ifc::class': { code, uri: 'u' } } });
const HEADER = { id: 't', ifcxVersion: 'ifcx-alpha', dataVersion: '1', author: 't', timestamp: '' };
const bytes = (data: IfcxNode[]) =>
  new TextEncoder().encode(JSON.stringify({ header: HEADER, imports: [], schemas: {}, data })).buffer as ArrayBuffer;
const ids = async (data: IfcxNode[], knownIds?: ReadonlyMap<string, number>) => (await parseIfcx(bytes(data), { knownIds })).pathToId;

describe('knownIds (#14699)', () => {
  const material = { path: 'concrete', attributes: { 'bsi::ifc::material': { code: 'CONCRETE' } } };
  const wall: IfcxNode = { ...node('wall', 'IfcWall'), inherits: { material: 'concrete' } };
  const file = [node('project', 'IfcProject', { a: 'storey' }), node('storey', 'IfcBuildingStorey', { x: 'x', wall: 'wall' }), node('x', 'IfcWall'), wall, material];

  it('keeps every id, materials included, and never gives a deleted one out again', async () => {
    const first = await ids(file);
    const changed = [file[0], node('storey', 'IfcBuildingStorey', { late: 'late', wall: 'wall' }), node('late', 'IfcWall'), wall, material];
    const second = await ids(changed, first);
    for (const path of ['project', 'storey', 'wall', 'concrete']) assert.equal(second.get(path), first.get(path), path);
    assert.equal(second.get('late'), 6);
    assert.equal(second.has('x'), false);
    const third = await ids(file, new Map([...first, ...second]));
    assert.deepEqual([...third].sort(), [...first].sort());
  });

  it('works for layered files too, and a table with gaps reads as any other', async () => {
    const known = new Map([['wall', 40], ['storey', 7]]);
    const { pathToId, entities } = await parseFederatedIfcx([{ buffer: bytes(file), name: 'a.ifcx' }], { knownIds: known });
    assert.equal(pathToId.get('wall'), 40);
    assert.equal(pathToId.get('storey'), 7);
    assert.ok(pathToId.get('project')! > 40);
    assert.deepEqual([40, 7].map((id) => entities.getTypeName(id)), ['IfcWall', 'IfcBuildingStorey']);
  });

  it('refuses numbers it cannot give out', async () => {
    for (const id of [0, -1, 1.5, NaN, 2 ** 31, 0xffffffff]) {
      await assert.rejects(ids(file, new Map([['wall', id]])), /knownIds: .* for "wall" is not a whole number from 1 to 2147483647/);
    }
    await assert.rejects(ids(file, new Map([['wall', 5], ['gone', 5]])), /knownIds: 5 is given to both "wall" and "gone"/);
    await assert.rejects(ids(file, new Map([['wall', 2 ** 31 - 1]])), /no number left/);
  });
});
