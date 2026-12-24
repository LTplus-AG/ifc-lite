/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FINITE } from './shaders/common.js';
import { SURFACE } from './shaders/drawing.js';
import { FINISH } from './shaders/finish.js';
import { LENS_PREPARE, SHRINK } from './shaders/lens.js';
import { MERGE } from './shaders/merge.js';
import { STEADY } from './shaders/steady.js';

const FIRST_READERS = { SURFACE, FINISH, LENS_PREPARE, SHRINK, MERGE, STEADY };

test('whatever reads a level\'s light reads it through finite()', () => {
  for (const [name, shader] of Object.entries(FIRST_READERS)) {
    assert.ok(shader.includes(FINITE), `${name} has finite()`);
    // The rest of the shader, line by line: a read either goes into finite() at once or into a variable that does on a line below.
    const lines = shader.replace(FINITE, '').split('\n');
    const reads = lines.flatMap((line, at) => (/texture\((source|painted|parentColor|childColor),/.test(line) ? [at] : []));
    assert.ok(reads.length > 0, `${name} reads a picture`);
    for (const at of reads) {
      const into = /(?:vec[34] )?(\w+)(?:\.rgb)? = texture\(/.exec(lines[at])?.[1];
      const both = [into, /, (\w+) = texture\(/.exec(lines[at])?.[1]].filter(Boolean);
      const cleaned = /finite\(texture\(/.test(lines[at]) || (both.length > 0 && both.every((variable) => lines.slice(at + 1, at + 4).some((line) => line.includes(`finite(${variable}`))));
      assert.ok(cleaned, `${name}: ${lines[at].trim()}`);
    }
  }
});

test('the test for a broken value knows NaN and infinity by their bits, and nothing else', () => {
  const [, mask] = /& (0x[0-9a-f]+)u/.exec(FINITE) ?? [];
  const broken = (value: number): boolean => (new Uint32Array(new Float32Array([value]).buffer)[0] & Number(mask)) >>> 0 === Number(mask);
  for (const value of [Number.NaN, -Number.NaN, Infinity, -Infinity]) assert.equal(broken(value), true, String(value));
  for (const value of [0, -0, 1e-40, -1, 1, 65504, 3.4e38]) assert.equal(broken(value), false, String(value));
});
