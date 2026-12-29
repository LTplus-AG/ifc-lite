/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DAYLIGHT_GLSL } from './levels/site/daylight.js';
import { SHRINK } from './shaders/lens.js';
import { MERGE } from './shaders/merge.js';
import { STEADY } from './shaders/steady.js';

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

/**
 * What a pass takes for the pixel at 2 when the picture is this row of pixels: its own expression, with `mended` and
 * the helpers under it as they stand in the shader, distance and all. Reading past the end gives the last pixel.
 */
function shown(shader: string, taking: RegExp, row: readonly Light[]): Light {
  const helpers = ['bool broken', 'vec3 finite', 'vec3 mended'].map((head) => new RegExp(`^${head}\\([^]*?\\}$`, 'm').exec(shader)?.[0] ?? '').join('\n')
    .replace(/^\w+ (\w+)\((.*?)\) \{/gm, (_, name: string, takes: string) => `function ${name}(${takes.replace(/\w+ (\w+)/g, '$1')}) {`)
    .replace('vec3 light =', 'const light =').replace(/uv \+ (vec2\(.*?, 0\.0\))/, 'add(uv, $1)')
    .replace(/(0x[0-9a-f]+)u/g, '$1').replace(/(floatBitsToUint\(\w+\)) & (\w+)/g, 'masked($1, $2)');
  return new Function('row', `
    const vec2 = (x, y) => [x, y], vec3 = (x) => [x, x, x], uvec3 = vec3, float = Number;
    const floatBitsToUint = (light) => Array.from(new Uint32Array(new Float32Array(light).buffer));
    const masked = (bits, mask) => bits.map((x) => (x & mask) >>> 0);
    const equal = (a, b) => a.map((x, i) => x === b[i]), any = (list) => list.some(Boolean), add = (a, b) => a.map((x, i) => x + b[i]);
    const max = (a, b) => a.map((x, i) => (x < b[i] ? b[i] : x));
    const textureSize = () => ({ x: row.length });
    const texture = (picture, [x]) => ({ rgb: row[Math.max(0, Math.min(row.length - 1, Math.floor(x * row.length)))] });
    ${helpers}
    const uv = [2.5 / row.length, 0.5], vUv = uv, source = 0, parentColor = 0, childColor = 0;
    const parent = texture(0, uv), child = parent, color = parent;
    return ${taking.exec(shader)?.[1]};`)(row) as Light;
}

test('a broken pixel looks like the one two further on where levels are merged and thin lines calmed, not like a hole', () => {
  const places: [string, RegExp][] = [
    [MERGE, /parent\.rgb = min\((.*?) \* parentExposure/], [MERGE, /child\.rgb = min\((.*?) \* childExposure/],
    [STEADY, /color\.rgb = (.*);/], [STEADY, /vec3 c = squeeze\((.*?) \* exposure\)/],
  ];
  const [far, near, there]: Light[] = [[9, 9, 9], [8, 8, 8], [3, 4, 5]];
  for (const [shader, taking] of places) {
    for (const value of [Number.NaN, Infinity]) {
      const hole = [value, 1, 1];
      assert.deepEqual(shown(shader, taking, [far, far, hole, near, there, far, far, far]), there, String(taking));
      assert.deepEqual(shown(shader, taking, [far, far, hole, near, hole, far, far, far]), [0, 0, 0], 'broken there too: dark, but a number');
    }
    assert.deepEqual(shown(shader, taking, [far, far, [1, 2, 3], near, there, far]), [1, 2, 3], 'a sound pixel was replaced');
  }
});

test('a cosine that rounding made larger than 1 gives the sun on the water a number', () => {
  const grazing = new Function('cosine', `
    const halfway = 0, toSun = 0, dot = () => cosine, max = Math.max;
    const clamp = (x, low, high) => Math.min(high, Math.max(low, x));
    const pow = (x, y) => (x < 0 ? NaN : x ** y); // As GLSL words it: undefined below zero.
    return ${/float grazing = (.*);/.exec(DAYLIGHT_GLSL)?.[1]};`) as (cosine: number) => number;
  for (const cosine of [1.0000001, 1]) assert.equal(grazing(cosine), 0.02);
  assert.equal(grazing(-0.2), 1);
});
