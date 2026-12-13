/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Camera } from '@ifc-lite/renderer';
import type { BasketView } from '@/store/slices/pinboardSlice';
import type { CameraViewpoint } from '@/store/types';
import { viewTransitionMs } from '@/store/basket/view-transition';
import { applyViewpointToCamera } from './apply-viewpoint';
import { presentationStepMs } from './playback';

type PathView = Pick<BasketView, 'transitionMs' | 'viewpoint'>;

function frameCount(durationMs: number, fps: number): number {
  return Math.max(2, Math.ceil((durationMs * fps) / 1000));
}

export function presentationFrameCount(views: readonly PathView[], fps: number): number {
  if (!views.some((view) => view.viewpoint)) return 0;
  return frameCount(views.reduce((duration, view) => duration + presentationStepMs(view), 0), fps);
}

/**
 * The saved-view sequence as the presentation player shows it, one camera per
 * frame at `fps` (#12438). It runs a renderer `Camera` on its own clock and
 * activates each view the way playback does (`applyViewpointToCamera` with the
 * view's transition), so the camera's own rules decide every frame: easing,
 * snapped projection, fov and ortho size, and value guards. Each view lasts
 * its playback step (`presentationStepMs`). The first view with a camera is on
 * screen from the first frame, where the live player would tween in from
 * wherever the camera was; a view without one keeps the current camera. The
 * last frame lands at `durationMs`, off the fps grid, and a path has two frames
 * at least (the opening and the end), so at a rate coarser than the sequence it
 * plays longer than `durationMs`.
 */
export function presentationPath(views: readonly PathView[], fps: number): { durationMs: number; frames: CameraViewpoint[] } {
  if (!(fps > 0) || !Number.isFinite(fps)) throw new RangeError(`Animation frame rate must be positive, not ${fps}.`);
  const opening = views.findIndex((view) => view.viewpoint);
  if (opening < 0) throw new Error('No presentation view has a saved camera.');
  const starts: number[] = [];
  let durationMs = 0;
  for (const view of views) {
    starts.push(durationMs);
    durationMs += presentationStepMs(view);
  }
  const camera = new Camera();
  let clock = 0;
  camera.setAnimationClock(() => clock);
  // Open on the first camera from the first frame. A perspective pass first puts
  // the camera on that pose, so an orthographic opening view without a saved
  // size derives it from its own pose, not from the fresh camera's.
  const first = views[opening].viewpoint!;
  applyViewpointToCamera(camera, { ...first, projectionMode: 'perspective' }, false, 0);
  applyViewpointToCamera(camera, first, false, 0);
  const frames: CameraViewpoint[] = [];
  const count = frameCount(durationMs, fps);
  let next = opening + 1;
  for (let frame = 0; frame < count; frame++) {
    // The last frame shows the end of the sequence: at a low rate the frame
    // grid can stop before the last view lands.
    const timeMs = frame === count - 1 ? durationMs : (frame * 1000) / fps;
    // Activate every view whose step began by now, each at its own start time,
    // after letting the previous tween finish there as playback's frames would.
    for (; next < views.length && starts[next] <= timeMs; next++) {
      const viewpoint = views[next].viewpoint;
      if (!viewpoint) continue;
      clock = starts[next];
      camera.update(0);
      applyViewpointToCamera(camera, viewpoint, true, viewTransitionMs(views[next]));
    }
    clock = timeMs;
    camera.update(0);
    frames.push(readViewpoint(camera));
  }
  camera.reset(); // ends any open tween and the completion poll that watches it
  return { durationMs, frames };
}

function readViewpoint(camera: Camera): CameraViewpoint {
  return {
    position: { ...camera.getPosition() },
    target: { ...camera.getTarget() },
    up: { ...camera.getUp() },
    fov: camera.getFOV(),
    projectionMode: camera.getProjectionMode(),
    orthoSize: camera.getOrthoSize(),
  };
}
