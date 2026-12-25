/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { STOPS } from '../world/journey.js';
import { opening, tell } from '../world/state.js';
import { resting } from './resting.js';

/** Phones on either side, a tablet, and wide screens past the shape of the plates. */
const SCREENS = [[360, 740], [390, 844], [430, 932], [820, 1180], [1440, 900], [2560, 1080]] as const;

test('the first figure at every stop is the one the world shows once it is there', () => {
  for (const [width, height] of SCREENS) {
    Object.assign(globalThis, { innerWidth: width, innerHeight: height });
    STOPS.forEach(({ id }, stop) => {
      const live = opening(stop, 'high');
      tell(live, { layer: () => null, isReal: () => true, isLost: () => false, progress: () => 1 },
        { p: stop, aspect: width / height, height, laps: 0, mode: 'render', refine: 0, start: stop });
      const first = resting(stop);
      assert.ok(Math.abs(first.metresPerPixel / live.metresPerPixel - 1) < 1e-9, `${id} at ${width}: ${first.metresPerPixel}, live ${live.metresPerPixel}`);
      assert.ok(Math.abs(first.scaleDenominator / live.scaleDenominator - 1) < 1e-9, `${id} at ${width}`);
    });
  }
});
