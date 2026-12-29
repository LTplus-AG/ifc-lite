/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ROOF } from './levels/city/shading.js';

type Vector = readonly [number, number, number];

/**
 * The way a roof of the city faces, from how its place changes to the next pixel across and up. This is the shader's own
 * line, with the helpers it brings along, as JavaScript: types are taken off, and a vector times a number gets a name.
 */
const facing = new Function('across', 'up', `
  const vec3 = (...all) => all, scaled = (a, by) => a.map((x) => x * by);
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const inversesqrt = (x) => 1 / Math.sqrt(x), normalize = (a) => scaled(a, inversesqrt(dot(a, a)));
  const vMetres = 0, dFdx = () => across, dFdy = () => up;
  ${(/^vec3 headed[^]*?^vec3 facet.*$/m.exec(ROOF)?.[0] ?? '').replace(/^vec3 (\w+)\(vec3 (\w+), vec3 (\w+)\)/gm, 'function $1($2, $3)').replace(/\bfloat /g, 'const ').replace(/(\w+) \* (inversesqrt\(\w+\))/g, 'scaled($1, $2)')}
  return ${/vec3 normal = (.*);/.exec(ROOF)?.[1]};`) as (across: Vector, up: Vector) => Vector;

test('a roof faces square to how its place changes, however small a pixel is on it', () => {
  // Metres: a hill far away, a wall down the street, the nearest thing the camera of the journey ever passes.
  for (const pixel of [40, 0.05, 0.0005]) {
    facing([pixel, 0, 0], [0, pixel, 0]).forEach((value, i) => assert.ok(Math.abs(value - [0, 0, 1][i]) < 1e-6, `${pixel} m: ${value}`));
  }
});

test('a triangle that shows no slope faces up, it is not a direction without an answer', () => {
  // Seen edge on, both changes run the same way. Smaller than a pixel, there is none.
  assert.deepEqual(facing([0, 0, 0.3], [0, 0, 0.2]), [0, 1, 0]);
  assert.deepEqual(facing([0, 0, 0], [0, 0, 0]), [0, 1, 0]);
  assert.deepEqual(facing([Number.NaN, 0, 0], [0, 1, 0]), [0, 1, 0]);
});
