/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MeshData } from '@ifc-lite/geometry';
import { subtractTerrain, terrainTriangles } from './terrain-replacement-geometry';
function square(): MeshData {
  return { expressId: 1, positions: new Float32Array([0, 0, 0, 2, 2, 0, 2, 4, 2, 0, 2, 2]),
    normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2, 0, 2, 3]), color: [1, 1, 1, 1] };
}
function area(mesh: MeshData): number {
  let value = 0;
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const [a, b, c] = [...mesh.indices.slice(i, i + 3)].map(i => [mesh.positions[i * 3], mesh.positions[i * 3 + 2]]);
    value += Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2;
  }
  return value;
}
// P3 invariant: the real WASM operation removes received triangle footprints,
// never their containing dataset rectangle; elevation is interpolated at cuts.
test('received triangular coverage retains the uncovered half and source buffers', async () => {
  const original = square();
  const [clipped] = await subtractTerrain([original], [[[0, 0], [2, 0], [0, 2]]], [0, 0, 0]);
  assert.equal(area(clipped), 2);
  assert.equal(area(original), 4);
  assert.notEqual(clipped.positions, original.positions);
  for (let i = 0; i < clipped.positions.length; i += 3) assert.equal(clipped.positions[i + 1], clipped.positions[i] + clipped.positions[i + 2]);
});
test('mesh origins and scene placement translations share one clipping frame', async () => {
  const original = { ...square(), origin: [100, 0, 200] as [number, number, number] };
  const triangles = terrainTriangles([original], [10, 0, -20]);
  assert.deepEqual(triangles[0], [[110, 180], [112, 180], [112, 182]]);
  const [clipped] = await subtractTerrain([original], triangles, [10, 0, -20]);
  assert.equal(clipped.indices.length, 0);
});
test('oversized decoded surfaces refuse before dispatch instead of truncating replacement', async () => {
  // Every triangle of the first is under the coverage, on 20,001 vertices of its own. The second is too large to keep.
  const everywhere: Parameters<typeof subtractTerrain>[1] = [[[-1, -1], [9, -1], [-1, 9]]];
  const separate = { ...square(), positions: new Float32Array(60_003).map((_, i) => [0, 0, 0, 2, 0, 0, 0, 0, 2][i % 9]!),
    normals: new Float32Array(60_003), indices: Uint32Array.from({ length: 20_001 }, (_, i) => i) };
  await assert.rejects(subtractTerrain([separate], everywhere, [0, 0, 0]), /input budget/);
  await assert.rejects(subtractTerrain([{ ...square(), positions: new Float32Array(300_003) }], [], [0, 0, 0]), /output budget/);
});
test('triangles clear of the coverage keep their shared vertices, and the source vertices lead the result (#14742)', async () => {
  const original = square();
  const [untouched] = await subtractTerrain([original], [[[5, 5], [6, 5], [5, 6]]], [0, 0, 0]);
  assert.deepEqual([untouched.positions, untouched.normals, untouched.indices], [original.positions, original.normals, original.indices]);
  assert.notEqual(untouched.positions, original.positions);
  const [clipped] = await subtractTerrain([original], [[[0, 0], [2, 0], [0, 2]]], [0, 0, 0]);
  assert.deepEqual(clipped.positions.slice(0, original.positions.length), original.positions);
});
