/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Keeps the globe's camera above the ground.
 *
 * A model placed at height 0 on a plateau puts the camera deep below the terrain, so the floor can lift
 * it by a kilometre and more. When the ground height arrives or changes with the view already on screen,
 * the change of that lift is spread over a second instead of happening from one frame to the next (#14679).
 */

const GLIDE_MS = 1000;

export class CameraFloor {
  /** The floor of the previous frame; undefined before the first one. */
  private floor: number | null | undefined;
  /** How far the previous frame raised the camera. */
  private raised = 0;
  private glide: { from: number; since: number } | null = null;

  /** How far to raise a camera at height `y` in the frame drawn at `now` (ms). */
  lift(floor: number | null, y: number, now: number): number {
    // The lift glides, not the floor: a new model height moves floor and camera alike and leaves it as it is.
    if (this.floor !== undefined && floor !== null && floor !== this.floor) this.glide = { from: this.raised, since: now };
    this.floor = floor;
    const missing = floor === null ? 0 : Math.max(0, floor - y);
    const t = floor === null || !this.glide ? 1 : Math.min(1, (now - this.glide.since) / GLIDE_MS);
    const from = this.glide?.from ?? 0;
    if (t === 1 || (missing === 0 && from === 0)) this.glide = null;
    this.raised = this.glide ? from + (missing - from) * t * t * (3 - 2 * t) : missing;
    return this.raised;
  }
}
