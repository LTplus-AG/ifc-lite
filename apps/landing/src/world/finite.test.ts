/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SHRINK } from './shaders/lens.js';

type Light = readonly number[];

/**
 * What the glow takes from one pixel of the picture: the shader's own `at`, with the helpers it brings along, as
 * JavaScript. Only the types are taken off. `max` is as GLSL words it, which hands NaN on or not by its place.
 */
const taken = new Function('pixel', `
  const vec3 = (x) => [x, x, x], uvec3 = vec3;
  const floatBitsToUint = (light) => Array.from(new Uint32Array(new Float32Array(light).buffer));
  const masked = (bits, mask) => bits.map((x) => (x & mask) >>> 0);
  const equal = (a, b) => a.map((x, i) => x === b[i]), any = (list) => list.some(Boolean);
  const max = (a, b) => a.map((x, i) => (x < b[i] ? b[i] : x));
  ${(SHRINK.match(/^(bool broken|vec3 finite|vec3 at)\(.*$/gm) ?? []).join('\n')
    .replace(/^\w+ (\w+)\((.*?)\) \{/gm, (_, name: string, takes: string) => `function ${name}(${takes.replace(/\w+ (\w+)/g, '$1')}) {`)
    .replace(/texture\(source, .*? \* texel\)\.rgb/, 'pixel')
    .replace(/(0x[0-9a-f]+)u/g, '$1').replace(/(floatBitsToUint\(\w+\)) & (\w+)/g, 'masked($1, $2)')}
  return at(0, 0);`) as (pixel: Light) => Light;

test('no black block can grow from a pixel with NaN or infinity in any colour', () => {
  for (const value of [Number.NaN, Infinity, -Infinity]) {
    for (const light of [[value, 0.2, 0.3], [0.1, value, 0.3], [0.1, 0.2, value]]) {
      assert.deepEqual(taken(light), [0, 0, 0], String(light));
    }
  }
});

test('light from the darkest to the brightest a picture can hold passes as it is', () => {
  for (const light of [[0, 0, 0], [6e-8, 0.18, 1], [200, 65504, 3.4e38]]) assert.deepEqual(taken(light), light);
});

test('light below zero becomes none', () => {
  assert.deepEqual(taken([-0.5, 0.2, -1e-6]), [0, 0.2, 0]);
});
