/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MathUtils } from './math.js';
import * as rasterResolve from './raster-resolve.js';
import type { TemporalRasterFrame } from './raster-temporal-history.js';
import { VisibilityEpochTracker } from './visibility-epoch.js';

const frame: TemporalRasterFrame = {
  width: 1280, height: 720, visibilityVersion: 0, geometryVersion: 0,
  viewProjection: MathUtils.identity(), eye: [1_000_000, 0, 0],
};

test('maps a moving eye into the previous frame before rounding the eye delta (#13207)', () => {
  assert.equal(typeof rasterResolve.RasterTemporalHistory, 'function');
  const history = new rasterResolve.RasterTemporalHistory();
  history.submitted(frame);
  const matrix = history.reproject({ ...frame, eye: [1_000_000.03125, 0, 0] });
  assert.ok(matrix);
  assert.equal(matrix[12], 0.03125);
});

test('rejects the previous frame after a stationary visibility edit (#13207)', () => {
  const visibility = new VisibilityEpochTracker();
  const hidden = new Set<number>();
  const current = () => ({ ...frame, visibilityVersion: visibility.update(hidden, undefined) });
  assert.equal(typeof rasterResolve.RasterTemporalHistory, 'function');
  const history = new rasterResolve.RasterTemporalHistory();
  history.submitted(current());
  assert.ok(history.reproject(current()));
  hidden.add(42);
  assert.equal(history.reproject(current()), null);
  history.submitted(current());
  assert.ok(history.reproject(current()));
  hidden.delete(42);
  assert.equal(history.reproject(current()), null);
});

test('restarts the full convergence window after lighting or target changes (#13207)', () => {
  const history = new rasterResolve.RasterTemporalHistory();
  const submit = (input: TemporalRasterFrame) => history.submitted(input, history.reproject(input) !== null);
  const dim = { ...frame, appearanceKey: 'dim' };
  for (let i = 0; i < 7; i++) assert.equal(submit(dim), true);
  const bright = { ...frame, appearanceKey: 'bright' };
  assert.equal(history.reproject(bright), null);
  for (let i = 0; i < 7; i++) assert.equal(submit(bright), true);
  assert.equal(submit(bright), false);
  assert.equal(submit(bright), false);
  assert.equal(submit({ ...bright, width: 640 }), true);
});
