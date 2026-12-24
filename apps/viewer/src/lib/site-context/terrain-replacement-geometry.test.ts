/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MeshData } from '@ifc-lite/geometry';
import { subtractTerrain, terrainTriangles, type TerrainTriangle } from './terrain-replacement-geometry';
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
  // Every triangle of the first is under the coverage, on 20,001 vertices of its own. The second is clear of it and too large to keep.
  const everywhere: TerrainTriangle[] = [[[-1, -1], [9, -1], [-1, 9]]];
  const separate = { ...square(), positions: new Float32Array(60_003).map((_, i) => [0, 0, 0, 2, 0, 0, 0, 0, 2][i % 9]!),
    normals: new Float32Array(60_003), indices: Uint32Array.from({ length: 20_001 }, (_, i) => i) };
  await assert.rejects(subtractTerrain([separate], everywhere, [0, 0, 0]), /input budget/);
  const large = { ...square(), positions: new Float32Array(300_009), normals: new Float32Array(300_009), indices: Uint32Array.from({ length: 100_002 }, (_, i) => i) };
  await assert.rejects(subtractTerrain([large], [], [0, 0, 0]), /output budget/);
});
test('triangles clear of the coverage keep their shared vertices, and unused vertices are dropped (#14742)', async () => {
  const original = square();
  const [untouched] = await subtractTerrain([original], [[[5, 5], [6, 5], [5, 6]]], [0, 0, 0]);
  assert.deepEqual([untouched.positions, untouched.normals, untouched.indices], [original.positions, original.normals, original.indices]);
  assert.notEqual(untouched.positions, original.positions);
  const [gone] = await subtractTerrain([original], [[[-1, -1], [9, -1], [-1, 9]]], [0, 0, 0]);
  assert.deepEqual([gone.positions.length, gone.normals.length, gone.indices.length], [0, 0, 0]);
});
test('a value that is not finite is refused wherever it is in the mesh (#14742)', async () => {
  const farAway: TerrainTriangle[] = [[[50, 50], [60, 50], [50, 60]]];
  const uvs = new Float32Array(8);
  await subtractTerrain([{ ...square(), uvs }], farAway, [0, 0, 0]);
  for (const channel of ['positions', 'normals', 'uvs'] as const) for (const value of [Number.NaN, Infinity]) {
    const mesh = { ...square(), uvs };
    mesh[channel] = mesh[channel].slice();
    mesh[channel][1] = value;
    await assert.rejects(subtractTerrain([mesh], farAway, [0, 0, 0]), `${channel} ${value}`);
  }
});
// The square is clear of `beside`, so only a check before the split can notice what is wrong with it.
const beside: TerrainTriangle[] = [[[50, 50], [60, 50], [50, 60]]];
for (const value of [Number.NaN, Infinity, -Infinity, 1.1e12]) {
  test(`an outline, origin or translation with ${value} is refused with a readable reason (#14742)`, async () => {
    for (const axis of [0, 1]) {
      const outline: TerrainTriangle[] = [[[50, 50], [60, 50], [50, 60]]];
      outline[0]![2][axis] = value;
      await assert.rejects(subtractTerrain([square()], outline, [0, 0, 0]), /^Error: The outline to cut out/, `outline ${axis}`);
    }
    for (const axis of [0, 1, 2]) {
      const place: [number, number, number] = [0, 0, 0];
      place[axis] = value;
      await assert.rejects(subtractTerrain([{ ...square(), origin: place }], beside, [0, 0, 0]), /^Error: The position of the terrain/, `origin ${axis}`);
      await assert.rejects(subtractTerrain([square()], beside, place), /^Error: The position of the terrain/, `translation ${axis}`);
    }
  });
  test(`a vertex value of ${value} is refused with a readable reason, near the coverage and away from it (#14742)`, async () => {
    for (const coverage of [beside, [[[0, 0], [2, 0], [0, 2]]] as TerrainTriangle[]]) {
      for (const channel of ['positions', 'normals', 'uvs'] as const) {
        const mesh = { ...square(), uvs: new Float32Array(8) };
        mesh[channel][1] = value;
        await assert.rejects(subtractTerrain([mesh], coverage, [0, 0, 0]), /^Error: The terrain has a point/, channel);
      }
    }
  });
}
test('a point that only its origin takes over the limit is refused, and one just below it is cut (#14742)', async () => {
  const at = (x: number) => subtractTerrain([{ ...square(), positions: square().positions.map((value, i) => (i % 3 === 0 ? value * 4e11 : value)), origin: [x, 0, 0] }], beside, [0, 0, 0]);
  await assert.rejects(at(3e11), /^Error: The terrain has a point/);
  assert.equal((await at(1e11)).length, 1);
});
/** A square of 128 x 128 cells with shared vertices: 16,641 of them, or 98,304 if every triangle had its own. */
function grid(): MeshData {
  const positions: number[] = [];
  const indices: number[] = [];
  for (let z = 0; z <= 128; z += 1) for (let x = 0; x <= 128; x += 1) {
    const i = positions.length / 3;
    positions.push(x, 0, z);
    if (x < 128 && z < 128) indices.push(i, i + 1, i + 130, i, i + 130, i + 129);
  }
  return { expressId: 1, positions: new Float32Array(positions), normals: new Float32Array(positions.map((_, i) => (i % 3 === 1 ? 1 : 0))),
    indices: new Uint32Array(indices), color: [1, 1, 1, 1] };
}
const corner = (at: number): TerrainTriangle[] => [[[at, at], [at + 1, at], [at + 1, at + 1]], [[at, at], [at + 1, at + 1], [at, at + 1]]];
// Compatibility: these were cut before #14742 as well. The bounds of the coverage hold every triangle, so all come back on vertices of their own.
for (const [name, coverage, removed] of [
  ['in two opposite corners', [...corner(0), ...corner(127)], 2],
  ['that is a sliver from corner to corner', [[[0, 0], [128, 127.5], [128, 128]]], 32],
] as [string, TerrainTriangle[], number][]) {
  test(`coverage ${name} is cut without going over the output limit (#14742)`, async () => {
    const [clipped] = await subtractTerrain([grid()], coverage, [0, 0, 0]);
    assert.ok(Math.abs(area(clipped) - (128 * 128 - removed)) < 0.01, `area ${area(clipped)}`);
    assert.ok(clipped.positions.length / 3 <= 100_000);
  });
}
