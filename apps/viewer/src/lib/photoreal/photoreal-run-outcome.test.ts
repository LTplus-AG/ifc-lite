/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { photorealLoopSettingsKey, photorealRunOutcome } from './photoreal-run-outcome';
import { DEFAULT_PHOTOREAL_SETTINGS as d } from './photoreal-settings';

const key = photorealLoopSettingsKey;
const outcome = (next: typeof d, change: { committed?: boolean; environmentChanged?: boolean; resized?: boolean; finished?: boolean } = {}) =>
  photorealRunOutcome({
    committed: change.committed ?? false,
    environmentChanged: change.environmentChanged ?? false,
    resized: change.resized ?? false,
    sameLoopSettings: key(next) === key(d),
    finished: change.finished ?? true,
  });

describe('Render keeps or restarts a finished image (#12609)', () => {
  it('keeps the finished image when nothing traced and no loop setting changed', () => {
    assert.equal(outcome({ ...d }), 'keep');
  });

  it('restarts when only quality changed, which engine.update() does not see', () => {
    assert.notEqual(key({ ...d, quality: 'high' }), key(d));
    assert.equal(outcome({ ...d, quality: 'high' }), 'restart');
  });

  it('keeps the image when only grading changed, since presenting it applies grading', () => {
    assert.equal(outcome({ ...d, exposureEv: 1 }), 'keep');
    assert.equal(outcome({ ...d, bloom: !d.bloom }), 'keep');
  });

  it('restarts when the environment changed something engine.update() missed', () => {
    assert.equal(outcome({ ...d }, { environmentChanged: true }), 'restart');
  });

  it('ignores settings the commit already covers', () => {
    // Lens settings reach MuTracer through the camera, so engine.update() reports them.
    assert.equal(key({ ...d, fStop: 11 }), key(d));
  });

  it('restarts after a resize, and traces on after a commit or an unchanged unfinished revision', () => {
    assert.equal(outcome({ ...d }, { resized: true }), 'restart');
    assert.equal(outcome({ ...d, quality: 'high' }, { finished: false }), 'restart');
    assert.equal(outcome({ ...d }, { finished: false }), 'trace', 'an unfinished image with unchanged inputs keeps its samples');
    assert.equal(outcome({ ...d, quality: 'high' }, { committed: true }), 'trace');
  });
});
