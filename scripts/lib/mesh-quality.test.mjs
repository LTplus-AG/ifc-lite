// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// analyzeMeshQuality and criticalIssues on hand-built meshes, without the wasm
// package and fixtures that scripts/test-geometry-regression.mjs needs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeMeshQuality, criticalIssues } from './mesh-quality.mjs';

/** A 1 m tetrahedron with unit normals, so no check has anything to report. */
function tetrahedron() {
  const positions = Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
  const s = Math.SQRT1_2;
  const normals = Float32Array.from([0, 0, -1, s, 0, s, 0, s, s, 0, 1, 0]);
  const indices = Uint32Array.from([0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]);
  return { positions, normals, indices, vertexCount: 4, triangleCount: 4 };
}

test('a clean tetrahedron has no issues', () => {
  assert.deepEqual(analyzeMeshQuality(tetrahedron()), []);
});

test('a non-finite vertex is reported with its index', () => {
  const mesh = tetrahedron();
  mesh.positions[3 * 2 + 1] = Number.NaN;
  const issues = analyzeMeshQuality(mesh);
  assert.deepEqual(criticalIssues(issues), ['Non-finite coordinates at vertex 2']);
});

test('a triangle index equal to the vertex count is reported, in any slot', () => {
  for (const slot of [0, 1, 2]) {
    const mesh = tetrahedron();
    mesh.indices[3 * 3 + slot] = 4;
    const issues = analyzeMeshQuality(mesh);
    assert.deepEqual(criticalIssues(issues), ['Invalid triangle indices at triangle 3'], `slot ${slot}`);
  }
});

test('degenerate triangles and bad normals are counted as warnings', () => {
  const mesh = tetrahedron();
  mesh.indices.set([0, 0, 1], 0);
  mesh.normals.set([0, 0, 2], 0);
  // A NaN normal reads "non-finite" in lowercase, which the critical filter must not match.
  mesh.normals[3] = Number.NaN;
  const issues = analyzeMeshQuality(mesh);
  assert.ok(issues.includes('1 degenerate triangles (zero or near-zero area)'), issues.join('; '));
  assert.ok(issues.includes('2 invalid normals (non-unit length or non-finite)'), issues.join('; '));
  assert.deepEqual(criticalIssues(issues), []);
});
