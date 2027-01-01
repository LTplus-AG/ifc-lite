/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { resetFeaturesForTest } from '@/lib/features';
import { cleanup, render } from '@/test/render.js';
import { ReviewStart } from './ReviewStart.js';

afterEach(() => { cleanup(); resetFeaturesForTest(); });

it('offers only the checks the host left on', () => {
  assert.equal(render(<ReviewStart />).querySelectorAll('button').length, 3);
  cleanup();
  resetFeaturesForTest({ default: 'all', disable: ['check.compare', 'check.clash'] });
  assert.equal(render(<ReviewStart />).querySelectorAll('button').length, 1);
});
