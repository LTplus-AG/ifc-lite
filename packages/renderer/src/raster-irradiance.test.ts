/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { packEnvironmentUniforms, resolveEnvironment, type ResolvedEnvironment } from './environment.js';
import * as renderer from './index.js';
import { MathUtils } from './math.js';
import * as rasterResolve from './raster-resolve.js';

const width = 64;
const height = 32;
function image(texel: (row: number) => readonly number[]) {
  return Float32Array.from(Array.from({ length: width * height }, (_, i) => texel(Math.floor(i / width))).flat());
}

test('preserves constant HDR radiance across probe orientations (#13207)', () => {
  assert.equal(typeof renderer.projectRasterDiffuseIrradiance, 'function');
  const probe = renderer.projectRasterDiffuseIrradiance(4, 3, Float32Array.from(
    { length: 36 }, (_, i) => [4, 1, 0.25][i % 3],
  ));
  const uniform = packEnvironmentUniforms(resolveEnvironment({ diffuseIrradiance: probe }));
  assert.equal(uniform[18], 1);
  const diagonal = 1 / Math.sqrt(3);
  for (const [x, y, z] of [[0, 1, 0], [0, -1, 0], [1, 0, 0], [0, 0, 1], [diagonal, diagonal, diagonal]]) {
    const terms = [1, x, y, z, x * y, y * z, 3 * y * y - 1, x * z, x * x - z * z];
    for (const [c, expected] of [4, 1, 0.25].entries()) {
      const actual = terms.reduce((sum, term, i) => sum + term * uniform[20 + 4 * i + c], 0);
      assert.ok(Math.abs(actual - expected) < 1e-6, `radiance ${actual} for normal ${[x, y, z]}`);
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

test('distinguishes +X and +Z longitude patches in every non-zonal term (#13207)', () => {
  const patch = (column: number) => renderer.projectRasterDiffuseIrradiance(12, 6, Float32Array.from(
    { length: 216 }, (_, i) => i === (12 + column) * 3 ? 1 : 0,
  ));
  const x = patch(6), z = patch(8);
  for (const coefficients of [x, z]) {
    for (const term of [1, 3, 4, 5, 7]) assert.ok(coefficients[term * 3] > 0);
  }
  assert.ok(x[3] > x[9] && z[9] > z[3], 'dominant longitude faces +X or +Z');
  assert.ok(x[12] > x[15] && z[15] > z[12], 'vertical cross terms follow longitude');
  assert.ok(x[24] > 0 && z[24] < 0);
});

test('preserves the second-order Lambertian weight for a red polar cap (#13207)', () => {
  const image = Float32Array.from({ length: 36 }, (_, i) => i < 12 && i % 3 === 0 ? 1 : 0);
  const probe = renderer.projectRasterDiffuseIrradiance(4, 3, image);
  // A north polar cap to cos(theta) = 1/2 integrates (3y² - 1) to 3pi/4.
  // Multiplying by the squared SH normalization and Lambertian weight gives 15/256.
  assert.ok(Math.abs(probe[18] - 15 / 256) < 1e-9);
});

test('rejects malformed probes and clears reused uniform slots (#13207)', () => {
  const valid = Array<number>(27).fill(1);
  const uniform = packEnvironmentUniforms(resolveEnvironment({ diffuseIrradiance: valid }));
  const wrongLength = valid.slice(1);
  const holes = Array<number>(27);
  for (const invalid of [NaN, Infinity, 1e40, null, '', undefined]) {
    const malformed = [...valid];
    Reflect.set(malformed, '13', invalid);
    packEnvironmentUniforms(resolveEnvironment({ diffuseIrradiance: valid }), uniform);
    packEnvironmentUniforms(resolveEnvironment({ diffuseIrradiance: malformed }), uniform);
    assert.ok(uniform.subarray(18).every((value) => value === 0), String(invalid));
  }
  for (const malformed of [holes, wrongLength]) {
    packEnvironmentUniforms(resolveEnvironment({ diffuseIrradiance: valid }), uniform);
    packEnvironmentUniforms(resolveEnvironment({ diffuseIrradiance: malformed }), uniform);
    assert.ok(uniform.subarray(18).every((value) => value === 0));
  }
});

test('a probe change invalidates HDR history at a fixed camera (#13207)', () => {
  const key = rasterResolve.rasterTemporalAppearanceKey;
  assert.equal(typeof key, 'function');
  const probe = renderer.projectRasterDiffuseIrradiance(width, height, image(() => [1, 0, 0]));
  const frame = {
    width, height, geometryVersion: 1, visibilityVersion: 1,
    viewProjection: MathUtils.identity(), eye: [0, 0, 0] as const,
    appearanceKey: key(0, {}, resolveEnvironment({ diffuseIrradiance: probe })),
  };
  const history = new rasterResolve.RasterTemporalHistory();
  history.submitted(frame);
  assert.ok(history.reproject({ ...frame, appearanceKey: key(0, {}, resolveEnvironment({ diffuseIrradiance: [...probe] })) }));
  const replacement = renderer.projectRasterDiffuseIrradiance(width, height, image(() => [0, 1, 0]));
  assert.equal(history.reproject({ ...frame, appearanceKey: key(0, {}, resolveEnvironment({ diffuseIrradiance: replacement })) }), null);
  assert.equal(history.reproject({ ...frame, appearanceKey: key(0, {}, resolveEnvironment()) }), null);
});

test('accepts a resolved environment written before diffuse probes were introduced (#13207)', () => {
  const { diffuseIrradiance, ...previousEnvironment } = resolveEnvironment();
  assert.equal(diffuseIrradiance, null);
  const legacy: ResolvedEnvironment = previousEnvironment;
  assert.equal(packEnvironmentUniforms(legacy)[18], 0);
});
