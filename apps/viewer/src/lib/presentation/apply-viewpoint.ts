/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Camera } from '@ifc-lite/renderer';
import type { CameraViewpoint } from '@/store/types';

/**
 * Put a saved viewpoint on a camera: projection, fov and (orthographic only)
 * ortho size snap, and the pose tweens over `durationMs` or jumps. The viewport
 * and the offline presentation sampler (#12438) share this, so an exported
 * animation follows the same camera rules as playback.
 */
export function applyViewpointToCamera(camera: Camera, viewpoint: CameraViewpoint, animate: boolean, durationMs: number): void {
  camera.setProjectionMode(viewpoint.projectionMode);
  camera.setFOV(viewpoint.fov);
  if (viewpoint.projectionMode === 'orthographic' && typeof viewpoint.orthoSize === 'number' && Number.isFinite(viewpoint.orthoSize)) {
    camera.setOrthoSize(viewpoint.orthoSize);
  }
  if (animate) {
    void camera.animateToWithUp(viewpoint.position, viewpoint.target, viewpoint.up, durationMs);
  } else {
    camera.setPosition(viewpoint.position.x, viewpoint.position.y, viewpoint.position.z);
    camera.setTarget(viewpoint.target.x, viewpoint.target.y, viewpoint.target.z);
    camera.setUp(viewpoint.up.x, viewpoint.up.y, viewpoint.up.z);
  }
}
