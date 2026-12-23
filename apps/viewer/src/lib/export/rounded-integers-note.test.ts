/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { roundedIntegersNote } from './changed-model-export.js';

describe('roundedIntegersNote (#14585)', () => {
  it('counts the integers whose exact value was lost, not those written with every digit', () => {
    const lost = { valueLost: true };
    const exact = { valueLost: false };
    assert.equal(roundedIntegersNote([]), '');
    assert.equal(roundedIntegersNote([exact, exact]), '');
    assert.equal(roundedIntegersNote([exact, lost]), ' — 1 integer beyond 2^53 was written rounded');
    assert.equal(roundedIntegersNote([lost, exact, lost]), ' — 2 integers beyond 2^53 were written rounded');
  });
});
