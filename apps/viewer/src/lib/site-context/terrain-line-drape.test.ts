/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { drapeLines, type DrapedLines, type DrapeMesh, type DrapePoint } from './terrain-line-drape';

/** A square terrain around the origin, `cells` wide, without the cells `missing` names. */
function terrain(cells: number, size: number, height: (x: number, z: number) => number, missing: (x: number, z: number) => boolean = () => false): DrapeMesh {
  const half = cells * size / 2, positions: number[] = [], indices: number[] = [];
  for (let row = 0; row <= cells; row++) for (let column = 0; column <= cells; column++) {
    const x = column * size - half, z = row * size - half;
    positions.push(x, height(x, z), z);
  }
  for (let row = 0; row < cells; row++) for (let column = 0; column < cells; column++) {
    if (missing((column + 0.5) * size - half, (row + 0.5) * size - half)) continue;
    const a = row * (cells + 1) + column, b = a + 1, c = a + cells + 1;
    indices.push(a, c, b, b, c, c + 1);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

type Piece = [start: number[], end: number[]];
function pieces({ localVertices, origin }: DrapedLines): Piece[] {
  const point = (at: number) => [0, 1, 2].map(axis => localVertices[at + axis] + origin[axis]);
  return Array.from({ length: localVertices.length / 6 }, (_, i): Piece => [point(i * 6), point(i * 6 + 3)]);
}
const lengthOf = (drawn: Piece[]) => drawn.reduce((sum, [a, b]) => sum + Math.hypot(b[0] - a[0], b[2] - a[2]), 0);
const near = (actual: number, expected: number, tolerance: number, message: string) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: ${actual} instead of ${expected}`);

test('a line follows the hills under it, along its whole length', async () => {
  const height = (x: number, z: number) => 400 + 8 * Math.sin(x / 9) + 5 * Math.cos(z / 7);
  const drawn = pieces(await drapeLines([terrain(50, 2, height)], [[[-47, -31], [41, 38]]], [0, 0]));
  near(lengthOf(drawn), Math.hypot(88, 69), 0.05, 'length');
  for (const [a, b] of drawn) for (const t of [0, 0.5, 1]) {
    const [x, y, z] = a.map((value, axis) => value + t * (b[axis] - value));
    // The 2 m triangles are themselves up to 0.1 m off the hills.
    near(y, height(x, z), 0.15, `height at ${x}, ${z}`);
  }
});

test('nothing is drawn over a gap or beyond the edge, and the missing length is told', async () => {
  const mesh = terrain(20, 5, () => 10, x => x > 0 && x < 15);
  const result = await drapeLines([mesh], [[[-20, 3], [70, 3]]], [0, 0]);
  assert.deepEqual(pieces(result).map(([a, b]) => [Math.round(a[0]), Math.round(b[0])]), [[-20, 0], [15, 50]]);
  near(result.gapMetres, 15 + 20, 0.01, 'missing length');
  assert.equal(result.limitMetres, null);
});

test('flat ground takes one piece, however fine its triangles, and an edge is drawn once', async () => {
  const result = await drapeLines([terrain(100, 1, x => 20 + x / 10)], [[[-40, 0], [40, 0]]], [0, 0]);
  assert.equal(result.localVertices.length, 6, 'one piece along the edges of the triangles');
  near(result.gapMetres, 0, 0.01, 'missing length');
});

test('a wall in the terrain and unusable heights draw nothing', async () => {
  const wall: DrapeMesh = { positions: Float32Array.of(0, 0, -5, 0, 0, 5, 0, 30, 0), indices: Uint32Array.of(0, 1, 2) };
  const noData = terrain(2, 10, () => NaN);
  const result = await drapeLines([wall, noData], [[[-8, 1], [8, 1]]], [0, 0]);
  assert.equal(result.localVertices.length, 0);
  near(result.gapMetres, 16, 0.01, 'missing length');
});

test('large and small triangles, and meshes with their own origins, form one surface', async () => {
  const coarse: DrapeMesh = { positions: Float32Array.of(-1000, 0, -1000, -1000, 0, 1000, 0, 0, 0), indices: Uint32Array.of(0, 1, 2), origin: [0, 50, 0] };
  const fine = { ...terrain(40, 1, () => 1), origin: [20, 49, 0] };
  const result = await drapeLines([coarse, fine], [[[-100, 2], [39, 2]]], [0, 0]);
  near(lengthOf(pieces(result)), 139 - 2, 0.05, 'length');
  for (const [a, b] of pieces(result)) for (const [, y] of [a, b]) near(y, 50, 0.05, 'height');
});

test('a terrain of half a million triangles is no limit', async () => {
  const mesh = terrain(500, 2, (x, z) => (x + z) / 20);
  assert.equal(mesh.indices.length / 3, 500_000);
  const lines: [DrapePoint, DrapePoint][] = Array.from({ length: 200 }, (_, i) => [[-490, i * 4 - 400], [490, i * 4 - 395]]);
  const result = await drapeLines([mesh], lines, [0, 0]);
  assert.equal(result.limitMetres, null);
  near(lengthOf(pieces(result)), 200 * Math.hypot(980, 5), 1, 'length');
});

test('a full drawing keeps the nearest lines, whole, and says how far it reaches', async () => {
  const mesh = terrain(60, 2, (x, z) => 3 * Math.sin(x) + z);
  const lines: [DrapePoint, DrapePoint][] = [40, -10, 30, 0, 20].map(z => [[-30, z], [30, z]]);
  const all = await drapeLines([mesh], lines, [0, 0]);
  const { localVertices, origin, limitMetres } = await drapeLines([mesh], lines, [0, 0], { maxPieces: Math.floor(all.localVertices.length / 6 * 0.7) });
  assert.equal(limitMetres, 30);
  const rows = new Set(pieces({ ...all, localVertices, origin }).map(([a]) => Math.round(a[2])));
  assert.deepEqual([...rows], [0, -10, 20], 'the nearest first');
  near(lengthOf(pieces({ ...all, localVertices, origin })), 3 * 60, 0.05, 'whole lines');
});

test('giving up stops the work', async () => {
  const stop = new Error('stop');
  await assert.rejects(drapeLines([terrain(4, 5, () => 0)], [[[-5, 0], [5, 0]]], [0, 0], { pause: () => { throw stop; } }), stop);
});
