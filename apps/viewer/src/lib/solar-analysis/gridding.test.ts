/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */


import assert from 'node:assert/strict';
import { it } from 'node:test';
import { cellOrigin, cellPoints } from './reference/cell-points.js';
import { gridFaces } from './reference/gridding.js';
import { TriangleBvh } from './reference/triangle-bvh.js';
import type { Source } from './types.js';

function source(triangles: number[], receiver = true): Source {
  return { id: 1, model: 'model', guid: 'roof', name: 'Roof', triangles: new Float32Array(triangles), receiver };
}

function quad(x: number, z: number, size = 1): number[] {
  const a = [x, 4, z], b = [x, 4, z + size], c = [x + size, 4, z + size], d = [x + size, 4, z];
  return [...a, ...b, ...c, ...a, ...c, ...d];
}

it('grids a connected roof with a true opening and clips its outer cells', () => {
  const triangles = [];
  for (let z = 0; z < 3; z++) {
    for (let x = 0; x < 3; x++) {
      if (x !== 1 || z !== 1) triangles.push(...quad(x, z));
    }
  }
  const [face] = gridFaces([source(triangles)], 0.5);
  assert.equal(face.areas[2 * face.nx + 2], 0);
  assert.equal(face.areas.reduce((a, b) => a + b), 8);
  assert.equal(gridFaces([source(quad(0, 0))], 0.75)[0].areas[3], 0.25 ** 2);
});

it('separates disconnected patches and pitched planes sharing a ridge', () => {
  const sloped = [1, 4, 0, 1, 4, 1, 2, 5, 0];
  const [flat, pitch, island] = gridFaces([source([...quad(0, 0), ...sloped, ...quad(3, 0)])], 0.6);
  assert.deepEqual(flat.origin, [0, 4, 1]);
  assert.ok(Math.abs(pitch.areas.reduce((a, b) => a + b) - Math.SQRT1_2) < 1e-10);
  assert.equal(Math.min(...pitch.triangles), 0);
  assert.equal(island.origin[0], 3);
});

it('ignores blockers and downward triangles and counts identical triangles once', () => {
  const down = [0, 3, 0, 1, 3, 0, 0, 3, 1];
  const [face, ...others] = gridFaces([source(quad(5, 5), false), source([...quad(0, 0), ...down, ...quad(0, 0)])], 1);
  assert.deepEqual(others, []);
  assert.deepEqual(face.areas, [1]);
});

it('rejects invalid spacing and unsafe grids before allocating cells', () => {
  for (const step of [0, -1, Infinity, NaN, 1e-12]) {
    assert.throws(() => gridFaces([source(quad(0, 0))], step), RangeError);
  }
});


// #13854: the same roof can arrive with two different triangulations.
it('counts the union of overlapping roof triangles across clipped grid cells', () => {
  const [a, b, c, d] = [[0, 4, 0], [0, 4, 1], [1, 4, 1], [1, 4, 0]];
  const [face, ...rest] = gridFaces([source([...quad(0, 0), ...a, ...b, ...d, ...b, ...c, ...d])], 0.75);
  assert.deepEqual(rest, []);
  assert.deepEqual(face.areas, [0.5625, 0.1875, 0.1875, 0.0625]);
});

it('joins a split edge at a roof T-junction (#13854)', () => {
  const a = [1, 4, 0], b = [1, 4, 0.5], c = [1, 4, 1], d = [2, 4, 0.5];
  const [face, ...rest] = gridFaces([source([...quad(0, 0), ...a, ...b, ...d, ...b, ...c, ...d])], 1);
  assert.deepEqual(rest, []);
  assert.deepEqual(face.areas, [1, 0.5]);
});

it('excludes projected receiver triangles from grazing shadows and retains nearby blockers (#13854)', () => {
  const a = [0, 4, 0], b = [0, 4, 1], c = [1, 4, 1], d = [1, 4.000003, 0];
  const receiver = source([...a, ...b, ...c, ...a, ...c, ...d]);
  const [face, ...rest] = gridFaces([receiver], 0.5);
  assert.deepEqual(rest, []);
  const origin = cellOrigin(face, 0.75, 0.75);
  // Descends from 10 µm above the plane, so the ray meets the neighbouring receiver triangle.
  const direction = [0, -0.0001, -1] satisfies [number, number, number];
  const blocker = { ...source([...a, ...c, ...d], false), id: 2 };
  assert.equal(new TriangleBvh([receiver]).blocked(origin, direction, face), false);
  assert.equal(new TriangleBvh([receiver, blocker]).blocked(origin, direction, face), true);
});

it('#13854 unions nested coplanar patches without shared vertices', () => {
  const faces = gridFaces([source([...quad(0, 0, 10), ...quad(2, 2, 6)])], 1);
  assert.equal(faces.length, 1);
  assert.equal(faces[0].areas.reduce((a, b) => a + b), 100);
  const higher = quad(2, 2, 6).map((value, i) => i % 3 === 1 ? value + 1 : value);
  assert.equal(gridFaces([source([...quad(0, 0, 10), ...higher])], 1).length, 2);
});

it('#13849 keeps separate pieces of the same product addressable', () => {
  const faces = gridFaces([source(quad(0, 0)), source(quad(3, 0))], 1);
  assert.equal(faces.length, 2);
  assert.notEqual(faces[0].key, faces[1].key);
});

it('#13854 joins a shared edge segment with neither endpoint in common', () => {
  const faces = gridFaces([source([...quad(0,0,10), ...quad(10,2,6)])], 1);
  assert.equal(faces.length, 1);
  assert.equal(faces[0].areas.reduce((sum,a) => sum+a, 0), 136);
});

it('keeps nearly parallel roofs with only one shared corner separate (#13854)', () => {
  const triangles = [0,0,0, 0,0,10, 10,0,10, 0,0,0, 10,0,9.99, 10,0,0];
  assert.equal(gridFaces([source(triangles)], 1).length, 2);
});

it('separates a narrow wedge touching the long roof edge at its endpoint (#13854)', () => {
  const triangles = [0,0,0, 0,0,1, 10,0,0, 0,0,0, 10,0,-0.01, 10,0,-0.02];
  assert.equal(gridFaces([source(triangles)], 1).length, 2);
});

it('#13854 joins adjacent fragments only within the same model and product', () => {
  const a = source(quad(0, 0)), b = source(quad(1, 0));
  const faces = gridFaces([a, b], 1);
  assert.equal(faces.length, 1);
  assert.deepEqual(faces[0].areas, [1, 1]);
  assert.equal(gridFaces([a, { ...b, model: 'other' }], 1).length, 2);
  assert.equal(gridFaces([a, { ...b, id: 2 }], 1).length, 2);
});

it('#13854 centres fully covered cells despite fractional grid rounding', () => {
  const [face] = gridFaces([source(quad(0, 0))], 0.3);
  const offset = 2 * (2 * face.nx + 2);
  assert.deepEqual([...cellPoints(face, 0.3).slice(offset, offset + 2)], [0.75, 0.75]);
});

it('#13849 separates point contacts with divergent edges inside one weld bucket', () => {
  const a = [0,0,0, 0,0,1, 1,0,0.00004];
  const b = [0,0,0, 1,0,-0.00004, 0,0,-1];
  for (const pair of [[a,b], [b,a]]) assert.equal(gridFaces([source(pair.flat())], 1).length, 2);
});

it('#13854 welds uneven seams and Float32 T-junctions in either order', () => {
  const right = quad(1, 0);
  for (let i = 0; i < right.length; i += 3) {
    if (right[i] === 1) right[i] += 0.00001 * (1 + right[i + 2]);
  }
  const junction = [[0,0,0, 0,0,1, 1,0,0.7], [0,0,0, 0.3,0,0.21, 1,0,0]];
  for (const [a, b] of [junction, [quad(0, 0), right]]) {
    for (const pair of [[a,b], [b,a]]) assert.equal(gridFaces([source(pair.flat())], 1).length, 1);
  }
});

it('#14190 splits triangles that leave the plane by more than the solver allows', () => {
  const a = [0, 4, 0], b = [0, 4, 1], c = [1, 4, 1], d = [1, 4.00015, 0];
  assert.equal(gridFaces([source([...a, ...b, ...c, ...a, ...c, ...d])], 0.5).length, 2);
});

it('#14190 samples beside an opening at the centre of a nearly full cell', () => {
  const r = 2 ** -19, lo = 0.5 - r, hi = 0.5 + r;
  const rectangle = (x0: number, y0: number, x1: number, y1: number) => [x0, y0, x1, y0, x1, y1, x0, y0, x1, y1, x0, y1];
  const [whole] = gridFaces([source(quad(0, 0))], 1);
  assert.deepEqual([...cellPoints(whole, 1)], [0.5, 0.5]);
  const [x, y] = cellPoints({ ...whole, areas: [1 - 4 * r * r], triangles: [
    ...rectangle(0, 0, 1, lo), ...rectangle(0, hi, 1, 1), ...rectangle(0, lo, lo, hi), ...rectangle(hi, lo, 1, hi),
  ] }, 1);
  assert.ok(x < lo || x > hi || y < lo || y > hi, `(${x}, ${y}) is in the opening`);
});

it('#14190 every cell with an area has a sample point, however thin the sliver', () => {
  const [face] = gridFaces([source([0, 4, 0, 0.40000004651428755, 4, 0.40000002599551865, 0.4480741667342386, 4, 4.6715445023437496e-7,
    0.40000001813190844, 4, 0.39999999204435144, 0.5358660793304444, 4, 0.5, 0.4947629308700562, 4, 0.29999977100992514])], 0.1);
  assert.ok(face.areas.some(area => area > 0 && area < 1e-30), 'the fixture holds a sliver');
  const points = cellPoints(face, 0.1);
  face.areas.forEach((area, i) => {
    if (area > 0) assert.ok(Number.isFinite(points[i * 2]) && Number.isFinite(points[i * 2 + 1]), `cell ${i}`);
  });
});
