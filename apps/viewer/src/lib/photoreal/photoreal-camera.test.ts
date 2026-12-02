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

  it('clears the tracer near plane, not just the eye', () => {
    // Nearest point sits 1 cm in front of the eye; a 5 cm near plane would clip it.
    const bounds = { min: [-3, -4, -12], max: [3, 4, 12] } satisfies typeof box;
    const eye: [number, number, number] = [0, 13.01, 0];
    assert.equal(orthoPullback(eye, down, bounds), 0);
    const back = orthoPullback(eye, down, bounds, 0.05);
    assert.ok(back > 0.04, `pulled back ${back}`);
  });
});
