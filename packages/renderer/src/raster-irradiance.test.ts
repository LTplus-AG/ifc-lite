/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { packEnvironmentUniforms, resolveEnvironment } from './environment.js';
import * as renderer from './index.js';

const width = 64;
const height = 32;
function image(texel: (row: number) => readonly number[]) {
  return Float32Array.from(Array.from({ length: width * height }, (_, i) => texel(Math.floor(i / width))).flat());
}

test('preserves constant HDR radiance across probe orientations (#13207)', () => {
  assert.equal(typeof renderer.projectRasterDiffuseIrradiance, 'function');
  const probe = renderer.projectRasterDiffuseIrradiance(width, height, image(() => [4, 1, 0.25]));
  const uniform = packEnvironmentUniforms(resolveEnvironment({ diffuseIrradiance: probe }));
  assert.equal(uniform[18], 1);
  for (const y of [-1, 0, 1]) {
    const terms = [1, Math.sqrt(1 - y * y), y, 0, y * Math.sqrt(1 - y * y), 0, 3 * y * y - 1, 0, 1 - y * y];
    for (const [c, expected] of [4, 1, 0.25].entries()) {
      const actual = terms.reduce((sum, term, i) => sum + term * uniform[20 + 4 * i + c], 0);
      assert.ok(Math.abs(actual - expected) < 0.006, `radiance ${actual} at y=${y}`);
    }
  }
});

test('lights a surface facing the bright half of the image (#13207)', () => {
  const probe = renderer.projectRasterDiffuseIrradiance(width, height, image((row) => row < height / 2 ? [1, 0, 0] : [0, 0, 0]));
  const uniform = packEnvironmentUniforms(resolveEnvironment({ diffuseIrradiance: probe }));
  const up = uniform[20] + uniform[28] + 2 * uniform[44];
  const down = uniform[20] - uniform[28] + 2 * uniform[44];
  assert.ok(up > 0.99);
  assert.ok(down < 0.01);
  packEnvironmentUniforms(resolveEnvironment(), uniform);
  assert.equal(uniform[18], 0);
  assert.ok(uniform.subarray(20).every((value) => value === 0));
});
