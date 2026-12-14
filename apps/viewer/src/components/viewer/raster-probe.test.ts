/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DataUtils } from 'three';
import { rasterProbe } from './raster-probe.js';

test('GGX filtering preserves constant radiance above display white at every roughness', () => {
  const { specularMipmaps } = rasterProbe(Float32Array.of(4, 1, 0.25, 1), 1, 1, 0);
  assert.equal(specularMipmaps.length, 7);
  for (const level of specularMipmaps) {
    for (let i = 0; i < level.length; i += 4) {
      assert.equal(DataUtils.fromHalfFloat(level[i]), 4);
      assert.equal(DataUtils.fromHalfFloat(level[i + 2]), 0.25);
    }
  }
});

test('a bright strip rotates with diffuse light and spreads over rough reflections', () => {
  const pixels = new Float32Array(16 * 4);
  pixels[8 * 4] = 8;
  const { specularMipmaps: levels, diffuseIrradiance } = rasterProbe(pixels, 16, 1, 90);
  assert.ok(diffuseIrradiance[9] < 0); // +X rotated to -Z
  assert.equal(DataUtils.fromHalfFloat(levels[0][64 * 4]), 8);
  assert.equal(levels[0][128 * 4], 0);
  const rough = Array.from(levels[6]).filter((_, i) => i % 4 === 0).map(x => DataUtils.fromHalfFloat(x));
  assert.ok(rough.some(x => x > 0) && Math.max(...rough) < 8);
});

test('a narrow HDR source contributes its full radiance before half-float clamping (#13687)', () => {
  const pixels = new Float32Array(512 * 4);
  pixels[0] = 98304;
  pixels[1] = 200000;
  const [sharp] = rasterProbe(pixels, 512, 1, 0).specularMipmaps;
  assert.equal(DataUtils.fromHalfFloat(sharp[0]), 49152);
  assert.equal(DataUtils.fromHalfFloat(sharp[1]), 65504);
});
