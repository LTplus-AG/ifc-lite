/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { linearDeterminant, normalMap, reverseTriangles, transformNormals, type LinearMap } from './linear-map.js';

type V = [number, number, number];
const apply = (l: LinearMap, [x, y, z]: V): V =>
  [l[0] * x + l[3] * y + l[6] * z, l[1] * x + l[4] * y + l[7] * z, l[2] * x + l[5] * y + l[8] * z];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (v: V): V => v.map(x => x / Math.hypot(...v)) as V;
const turned = (l: LinearMap, n: V): number[] => {
  const out = new Float32Array(3);
  transformNormals(normalMap(l), Float32Array.from(n), out);
  return [...out];
};
const close = (got: number[], want: number[]) => got.forEach((g, i) => expect(g).toBeCloseTo(want[i], 6));

// Two edges of a slanted face.
const U: V = [1, 1, 0], W: V = [0, 0.3, 1];
const STRETCH: LinearMap = [3, 0, 0, 0, 0.2, 0, 0, 0, 1];
const SHEAR_AND_TURN: LinearMap = [0.6, 0.8, 0.1, -1.6, 1.2, 0, 0.3, 0.2, 0.5];

describe('normals under a linear map', () => {
  it.each([['stretched 3 x 0.2 x 1', STRETCH], ['sheared and turned', SHEAR_AND_TURN]])('stay square to a face that is %s', (_, l) => {
    expect(linearDeterminant(l)).toBeGreaterThan(0);
    close(turned(l, unit(cross(U, W))), unit(cross(apply(l, U), apply(l, W))));
  });

  it('keep to the outside when the map mirrors, where the triangle order turns over', () => {
    const mirror: LinearMap = [-3, 0, 0, 0, 0.2, 0, 0, 0, 1];
    expect(linearDeterminant(mirror)).toBeLessThan(0);
    close(turned(mirror, unit(cross(U, W))), unit(cross(apply(mirror, W), apply(mirror, U))));
  });

  it('stay finite under a map that flattens, with the normal of the plane', () => {
    close(turned([1, 0, 0, 0, 1, 0, 0, 0, 0], unit([1, 1, 1])), [0, 0, 1]);
  });

  it('write one range at an offset and leave the rest alone', () => {
    const target = new Float32Array(9);
    transformNormals(normalMap(STRETCH), Float32Array.from([1, 0, 0, 0, 1, 0]), target, 3, 3, 6);
    expect([...target]).toEqual([0, 0, 0, 0, 0, 0, 0, 1, 0]);
  });
});

it('reverseTriangles swaps the second and third corners in place', () => {
  const indices = Uint32Array.from([0, 1, 2, 3, 4, 5]);
  expect(reverseTriangles(indices)).toBe(indices);
  expect([...indices]).toEqual([0, 2, 1, 3, 5, 4]);
});
