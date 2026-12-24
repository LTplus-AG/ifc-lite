/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// #14869: the elements beneath a plain transform belong to the element above it, however many there are.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { RelationshipType } from '@ifc-lite/data';
import { parseIfcx } from './index.js';
import type { IfcxNode } from './index.js';

const classed = (path: string, code: string, children?: Record<string, string>): IfcxNode => ({
  path, ...(children ? { children } : {}), attributes: { 'bsi::ifc::class': { code, uri: '' } },
});

it('a plain transform with 200,000 children: the file opens and each element has the project as parent', async () => {
  // Each wall is listed 200 times, which keeps the import short.
  const walls = Array.from({ length: 1_000 }, (_, i) => `wall-${i}`);
  const children = Object.fromEntries(Array.from({ length: 200_000 }, (_, i) => [`child-${i}`, walls[i % walls.length]]));
  const data = [
    classed('project', 'IfcProject', { group: 'transform' }),
    { path: 'transform', children },
    ...walls.map(path => classed(path, 'IfcWall')),
  ];
  const model = await parseIfcx(new TextEncoder().encode(JSON.stringify({
    header: { id: 'many', ifcxVersion: 'ifcx_alpha', dataVersion: '1.0.0', author: '', timestamp: '2026-12-24T00:00:00Z' }, imports: [], schemas: {}, data,
  })).buffer);
  const project = model.pathToId.get('project')!;
  const below = [RelationshipType.Aggregates, RelationshipType.ContainsElements]
    .flatMap(type => model.relationships.getRelated(project, type, 'forward'));
  assert.deepEqual(below, walls.map(path => model.pathToId.get(path)), 'each once, in the order of the file');
});
