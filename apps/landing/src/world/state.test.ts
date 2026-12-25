/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Color } from 'three';
import { STOPS } from './journey.js';
import { opening, tell } from './state.js';

const reading = (p: number, aspect: number) => {
  const state = opening(0, 'high');
  tell(state, { layer: () => ({ level: { look: { exposure: 1, ink: 'light', background: new Color(0) } } }), isReal: () => true, isLost: () => false, progress: () => 1 },
    { p, aspect, height: 900, laps: 0, mode: 'render', refine: 0, start: 0 });
  return state;
};

test('where an upright screen shows a stop smaller, each pixel is more metres and the scale follows', () => {
  STOPS.forEach(({ id, upright }, k) => {
    const [wide, tall] = [reading(k, 1), reading(k, 0.5)];
    const scale = upright?.scale ?? 1;
    assert.ok(Math.abs(tall.metresPerPixel * scale / wide.metresPerPixel - 1) < 1e-9, id);
    assert.ok(Math.abs(tall.scaleDenominator * scale / wide.scaleDenominator - 1) < 1e-9, id);
  });
});
