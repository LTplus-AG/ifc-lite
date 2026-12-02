/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { orthoPullback } from './photoreal-camera';

const box = { min: [-10, -10, -10] as [number, number, number], max: [10, 10, 10] as [number, number, number] };
const down: [number, number, number] = [0, -1, 0];

describe('orthoPullback (#12386)', () => {
  it('keeps an ortho camera that already sees the whole model where it is', () => {
    assert.equal(orthoPullback([0, 100, 0], down, box), 0);
  });

  it('pulls an ortho camera inside the model back past its nearest point', () => {
    const back = orthoPullback([0, 0, 0], down, box);
    const radius = Math.hypot(20, 20, 20) / 2;
    assert.ok(back > radius, `pulled back ${back}, needs more than ${radius}`);
  });

  it('does nothing without bounds', () => {
    assert.equal(orthoPullback([0, 0, 0], down, null), 0);
  });
});
