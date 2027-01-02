/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { extractGeometry } from './geometry-extractor.js';
import { ATTR, type ComposedNode, type UsdMesh } from './types.js';

it('#15438 keeps the mesh and owner but omits a non-string class code', () => {
  const mesh: UsdMesh = { points: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], faceVertexIndices: [0, 1, 2] };
  const nodes = new Map<string, ComposedNode>();
  const ids = new Map<string, number>();
  for (const [path, id, code] of [['bad', 1, 42], ['good', 2, 'IfcWall']] as const) {
    ids.set(path, id);
    const body: ComposedNode = {
      path: path + '-body', children: new Map(), attributes: new Map([[ATTR.MESH, mesh]]),
    };
    nodes.set(path, {
      path, children: new Map([['body', body]]),
      attributes: new Map<string, unknown>([[ATTR.CLASS, { code }]]),
    });
    nodes.set(body.path, body);
  }
  const result = extractGeometry(nodes, ids).sort((a, b) => a.expressId - b.expressId);
  assert.deepEqual(result.map(m => [m.expressId, m.ifcType, m.indices.length]),
    [[1, undefined, 3], [2, 'IfcWall', 3]]);
});
