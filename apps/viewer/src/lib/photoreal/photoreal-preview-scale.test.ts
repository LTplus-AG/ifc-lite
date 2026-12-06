/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { it } from 'node:test';
import assert from 'node:assert/strict';
import { PhotorealPreviewScale } from './photoreal-preview-scale.js';

const FRAME = 1000 / 60;

/** Present `count` previews `gap` ms apart; returns the scale changes. */
function present(scale: PhotorealPreviewScale, clock: { now: number }, gap: number, count: number): number[] {
  const changes: number[] = [];
  for (let i = 0; i < count; i++) {
    clock.now += gap;
    scale.displayed(clock.now);
    const next = scale.presented(clock.now);
    if (next !== undefined) changes.push(next);
  }
  return changes;
}

it('a moving Render preview steps up while it keeps the frame rate, up to its cap (#12386)', () => {
  const clock = { now: 0 };
  const scale = new PhotorealPreviewScale({ initial: 0.5, min: 0.35, max: 0.5625, window: 4 });
  assert.deepEqual(present(scale, clock, FRAME, 1 + 4), [], 'one smooth window is not enough');
  assert.deepEqual(present(scale, clock, FRAME, 4), [0.5625], 'two smooth windows step up one notch');
  assert.deepEqual(present(scale, clock, FRAME, 1 + 4 * 6), [], 'never above max');
  assert.equal(scale.scale, 0.5625);
});

it('a slow Render preview steps down and does not climb back to a scale that was too slow (#12386)', () => {
  const clock = { now: 0 };
  const scale = new PhotorealPreviewScale({ initial: 0.5, min: 0.35, max: 1, window: 4 });
  // The final render showed the display's pace before navigation.
  scale.displayed(clock.now += FRAME);
  scale.displayed(clock.now += FRAME);
  present(scale, clock, FRAME * 2, 1);
  assert.deepEqual(present(scale, clock, FRAME * 2, 4), [0.4375], 'uniformly missed frames step down one notch');
  // The window after a change warms up and is skipped.
  assert.deepEqual(present(scale, clock, FRAME * 2, 1 + 4), []);
  assert.deepEqual(present(scale, clock, FRAME, 4 * 2), [], 'still settling or one smooth window');
  assert.deepEqual(present(scale, clock, FRAME, 4 * 6), [], '0.5 proved too slow: the ceiling holds');
  assert.equal(scale.scale, 0.4375);

  scale.reset();
  present(scale, clock, FRAME, 1);
  assert.deepEqual(present(scale, clock, FRAME, 4 * 2), [0.5], 'a new viewport size forgets the ceiling');
});

it('a far too slow Render preview drops in proportion but never below its minimum (#12386)', () => {
  const clock = { now: 0 };
  const scale = new PhotorealPreviewScale({ initial: 1, min: 0.35, max: 1, window: 4 });
  scale.displayed(clock.now += FRAME);
  scale.displayed(clock.now += FRAME);
  present(scale, clock, FRAME * 4, 1);
  assert.deepEqual(present(scale, clock, FRAME * 4, 4), [0.5], 'four frames per preview halves the scale');
  present(scale, clock, FRAME * 16, 1 + 4);
  assert.deepEqual(present(scale, clock, FRAME * 16, 4), [0.35]);
  present(scale, clock, FRAME * 16, 1 + 4 * 4);
  assert.equal(scale.scale, 0.35);
});

it('a display slower than 60 Hz sets the preview pace (#12386)', () => {
  const clock = { now: 0 };
  const scale = new PhotorealPreviewScale({ initial: 0.5, min: 0.35, max: 1, window: 4 });
  present(scale, clock, FRAME * 2, 1);
  assert.deepEqual(present(scale, clock, FRAME * 2, 4 * 2), [0.5625], 'every frame of a 30 Hz display is kept');
});

it('a pause in navigation is not a slow Render preview (#12386)', () => {
  const clock = { now: 0 };
  const scale = new PhotorealPreviewScale({ initial: 0.5, min: 0.35, max: 1, window: 4 });
  present(scale, clock, FRAME, 3);
  scale.pause();
  clock.now += 5000;
  // The first window of the next drag warms up after the final render.
  assert.deepEqual(present(scale, clock, FRAME * 3, 1 + 4), []);
  assert.equal(scale.scale, 0.5);
});
