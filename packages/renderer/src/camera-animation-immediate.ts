/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Vec3 } from './types.js';
import type { CameraInternalState } from './camera-state.js';
import { usableOrthoSize } from './camera-guards.js';

/** Whether a pose is animated over `duration` ms. One that is not is applied at once: with a duration of NaN or
 * infinity an animation would never end, nor would the promise that waits for it. */
export function isAnimatedOver(duration: number): boolean {
  return duration > 0 && Number.isFinite(duration);
}

/** Apply a capture-specific camera pose without entering the shared tween state. */
export function applyImmediateCameraPose(
  state: CameraInternalState,
  position: Vec3,
  target: Vec3,
  up: Vec3 | null,
  orthoSize: number | undefined,
  updateMatrices: () => void,
): void {
  state.camera.position = { ...position };
  state.camera.target = { ...target };
  if (up) state.camera.up = { ...up };
  const nextOrthoSize = orthoSize === undefined ? null : usableOrthoSize(orthoSize);
  if (nextOrthoSize !== null) state.orthoSize = nextOrthoSize;
  updateMatrices();
}
