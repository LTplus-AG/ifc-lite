// SPDX-License-Identifier: MPL-2.0
import { it } from 'node:test';
import assert from 'node:assert';
import { drawableOrigin, renderableCoordinates } from './renderable-coordinates.js';

it('accepts exactly the coordinates whose f32 rounding stays finite (#12668)', () => {
  const overflow = 2 ** 128 - 2 ** 103, below = overflow - 2 ** 75; // the next double down
  for (const v of [0, -1.5, 1e30, 3.4028234663852886e38, below, -below, overflow, -overflow, 2 ** 128, 1e39, NaN, Infinity, -Infinity]) {
    assert.strictEqual(renderableCoordinates([v, 0, 0]), Number.isFinite(Math.fround(v)), String(v));
  }
  assert.strictEqual(renderableCoordinates([0, 0]), false);
});

it('judges a mesh by its placed origin (#12668)', () => {
  assert.strictEqual(drawableOrigin(undefined), true);
  assert.strictEqual(drawableOrigin([3e38, 0, 0], [3e38, 0, 0]), false, 'two in-range parts can place it past f32');
  assert.strictEqual(drawableOrigin([3.5e38, 0, 0], [-1e38, 0, 0]), true);
  assert.strictEqual(drawableOrigin([Number.NaN, 0, 0]), false);
});
