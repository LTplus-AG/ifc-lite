/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import * as cadence from './continuousRenderThrottle.js';

it('keeps upload slices moving between long Manhattan redraws without delaying navigation or the last frame', () => {
  const defer = cadence.deferDrainRedraw;
  assert.equal(defer(0, 0, false, false, true), false);
  assert.equal(defer(15, 5, false, false, true), false);
  assert.equal(defer(150, 50, false, false, true), true);
  assert.equal(defer(150, 150, false, false, true), false);
  assert.equal(defer(500, 200, false, false, true), false);
  assert.equal(defer(150, 5, true, false, true), false);
  assert.equal(defer(150, 5, false, true, true), false);
  assert.equal(defer(150, 5, false, false, false), false);
});
