/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { CameraInternalState } from './camera-state.js';

const poseOf = ({ camera, orthoSize, projectionMode }: CameraInternalState): readonly number[] => [
  camera.position.x, camera.position.y, camera.position.z,
  camera.target.x, camera.target.y, camera.target.z,
  camera.up.x, camera.up.y, camera.up.z,
  camera.fov, orthoSize, projectionMode === 'orthographic' ? 1 : 0,
];

const isSame = (a: number, b: number): boolean => a === b || (Number.isNaN(a) && Number.isNaN(b));

/**
 * Counts the changes of the view that a caller made. The frames of a running
 * tween and of inertia change the pose too, but they carry out a move that has
 * already been counted. Aspect ratio and scene bounds are not part of the pose.
 */
export class CameraMoveCount {
  private pose: readonly number[];
  private moves = 0;

  constructor(private readonly state: CameraInternalState) { this.pose = poseOf(state); }

  get value(): number { return this.moves; }

  /** After every write to the camera state. An unusable (NaN) value set again is no move. */
  note(byCaller: boolean): void {
    const pose = poseOf(this.state);
    if (byCaller && pose.some((value, i) => !isSame(value, this.pose[i]))) this.moves++;
    this.pose = pose;
  }
}
