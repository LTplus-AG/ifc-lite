/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { it } from 'node:test';
import assert from 'node:assert/strict';
import type { CameraViewpoint } from '@/store/types';
import { photorealVideoCameras, photorealVideoRefusal, photorealVideoSize } from './photoreal-video.js';

const viewpoint = (extra: Partial<CameraViewpoint> = {}): CameraViewpoint => ({
  position: { x: 1, y: 2, z: 3 }, target: { x: 0, y: 0, z: 0 }, up: { x: 0, y: 0, z: 1 }, fov: Math.PI / 4, projectionMode: 'perspective', ...extra,
});

it('gives the encoder even sides (#12438)', () => {
  assert.deepEqual(photorealVideoSize({ width: 1921, height: 1081 }), { width: 1920, height: 1080 });
  assert.deepEqual(photorealVideoSize({ width: 1920, height: 1080 }), { width: 1920, height: 1080 });
  assert.deepEqual(photorealVideoSize({ width: 800.5, height: 601 }), { width: 800.5, height: 600 }, 'a fraction is left for the size check to refuse');
});

it('reads sampled cameras as the worker reads the viewer camera (#12438)', () => {
  const [perspective, ortho] = photorealVideoCameras([
    viewpoint(), viewpoint({ projectionMode: 'orthographic', orthoSize: 12 }),
  ], { x: 0.1, y: -0.2 });
  assert.equal(perspective.fovDeg, 45, 'radians to degrees');
  assert.deepEqual([perspective.shiftX, perspective.shiftY], [0.1, -0.2], 'playback keeps the viewer lens shift');
  assert.deepEqual(perspective.u, { x: 0, y: 0, z: 1 });
  assert.equal(ortho.orthographic, true);
  assert.equal(ortho.orthoSize, 12);
  assert.deepEqual([ortho.shiftX, ortho.shiftY], [0, 0], 'lens shift is perspective-only');
});

it('refuses with a reason when the browser has no WebCodecs (#12438)', async () => {
  assert.equal(typeof (globalThis as { VideoEncoder?: unknown }).VideoEncoder, 'undefined', 'Node has no WebCodecs');
  assert.equal(await photorealVideoRefusal({ width: 1920, height: 1080 }, 30), 'webcodecs');
});
