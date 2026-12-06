/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { it } from 'node:test';
import assert from 'node:assert/strict';
import { PHOTOREAL_LOOP_OPTIONS, PHOTOREAL_PREVIEW_SCALE, photorealCameraOnlyChange } from './photoreal-loop.js';
import { DEFAULT_PHOTOREAL_SETTINGS } from './photoreal-settings.js';
import type { PhotorealWorkerView } from './photoreal-worker-protocol.js';

it('Render navigates on a denoised preview that completes mid-drag (#12386)', () => {
  const { preview, final, coalesceSceneUpdates } = PHOTOREAL_LOOP_OPTIONS;
  assert.equal(coalesceSceneUpdates, true, 'continuous camera edits must not cancel every preview denoise');
  assert.equal(preview.denoiser.schedule, 'every-sample');
  assert.equal(preview.adaptiveResolution, false, 'one resolution controller: MuTracer\'s never steps up mid-drag');
  const { initial, min, max } = PHOTOREAL_PREVIEW_SCALE;
  assert.ok(min >= 0.35, 'the preview never drops to an unreadable resolution');
  // Measured on an RTX 5070 Ti: half resolution holds 60 previews a second,
  // three quarters only 30. A larger start or cap stutters the first drag.
  assert.ok(min <= initial && initial <= max, 'the preview starts inside its range');
  assert.ok(initial <= 0.5 && max <= 0.5625, 'the moving preview stays near the measured 60 fps ceiling');
  assert.equal(final.batchSamples, true);
  assert.equal(final.denoiser.schedule, 'progressive');
});

it('only a camera change keeps the Render loop running (#12386)', () => {
  const view = (patch: Partial<PhotorealWorkerView> = {}): PhotorealWorkerView => ({
    revision: 1, epoch: '1|sun|0|800x600', camera: { key: 'a' } as PhotorealWorkerView['camera'],
    sun: [0, 1, 0], settings: DEFAULT_PHOTOREAL_SETTINGS, width: 800, height: 600, ...patch,
  });
  assert.equal(photorealCameraOnlyChange(view(), view({ revision: 2, camera: { key: 'b' } as PhotorealWorkerView['camera'] })), true);
  assert.equal(photorealCameraOnlyChange(view(), view({ epoch: '2|sun|0|800x600' })), false);
  assert.equal(photorealCameraOnlyChange(view(), view({ width: 801 })), false);
});
