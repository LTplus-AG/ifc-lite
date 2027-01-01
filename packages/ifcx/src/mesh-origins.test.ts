/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { parseFederatedIfcx, parseIfcx } from './index.js';

function triangle(x: number, placed: boolean) {
  const dx = placed ? x : 0;
  const start = placed ? 0 : x;
  return new TextEncoder().encode(JSON.stringify({
    header: { ifcxVersion: 'ifcx_alpha' }, imports: [], schemas: {},
    data: [{ path: 'wall', attributes: {
      'bsi::ifc::class': { code: 'IfcWall', uri: 'https://example.org/IfcWall' },
      'usd::xformop': { transform: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [dx, 0, 0, 1]] },
      'usd::usdgeom::mesh': {
        points: [[start, 3, 4], [start + 0.2, 3, 4], [start, 4, 4]], faceVertexIndices: [0, 1, 2],
      },
    } }],
  })).buffer;
}

for (const placed of [false, true]) {
  it(`#16156 preserves distant ${placed ? 'placements' : 'points'} only in the requested frame`, async () => {
    const x = 2_600_000.125;
    const buffer = triangle(x, placed);
    const plain = await parseIfcx(buffer);
    assert.equal(plain.meshes.length, 1);
    assert.ok(!('origin' in plain.meshes[0]));
    assert.deepEqual([...plain.meshes[0].positions], [2600000, 4, -3, 2600000.25, 4, -3, 2600000, 4, -4]);
    assert.deepEqual((await parseIfcx(buffer, { useMeshOrigins: false })).meshes, plain.meshes);
    const options = { useMeshOrigins: true };
    const single = await parseIfcx(buffer, options);
    const stack = await parseFederatedIfcx([{ buffer, name: 'one.ifcx' }], options);
    for (const result of [single, stack]) {
      assert.equal(result.meshes.length, 1);
      const [mesh] = result.meshes;
      assert.ok(mesh.origin);
      const expected = [x, 4, -3, x + 0.2, 4, -3, x, 4, -4];
      assert.equal(mesh.positions.length, expected.length);
      for (const [i, value] of expected.entries()) {
        assert.ok(Math.abs(mesh.positions[i] + mesh.origin[i % 3] - value) < 1e-5);
      }
      assert.deepEqual(mesh.indices, plain.meshes[0].indices);
      assert.deepEqual(mesh.normals, plain.meshes[0].normals);
    }
    const near = triangle(0.125, placed);
    assert.deepEqual((await parseIfcx(near, options)).meshes, (await parseIfcx(near)).meshes);
  });
}

it('#16156 ignores a leading unused zero when locating distant triangles', async () => {
  const x = 2_600_000.125;
  const data = [{ path: 'wall', attributes: {
    'bsi::ifc::class': { code: 'IfcWall', uri: 'https://example.org/IfcWall' },
    'usd::usdgeom::mesh': {
      points: [[0, 0, 0], [x, 0, 0], [x + 0.2, 0, 0], [x, 1, 0]], faceVertexIndices: [1, 2, 3],
    },
  } }];
  const buffer = new TextEncoder().encode(JSON.stringify({ header: { ifcxVersion: 'ifcx_alpha' }, imports: [], schemas: {}, data })).buffer;
  const { meshes: [mesh] } = await parseIfcx(buffer, { useMeshOrigins: true });
  assert.ok(mesh.origin);
  assert.ok(Math.abs(mesh.origin[0] + mesh.positions[3] - x) < 1e-5);
  assert.ok(Math.abs(mesh.positions[6] - mesh.positions[3] - 0.2) < 1e-5);
});
