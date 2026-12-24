/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Keeps the globe's camera above the ground.
 *
 * A model placed at height 0 on a plateau puts the camera deep below the terrain, so the floor can lift
 * it by a kilometre and more. When the ground height arrives, changes or goes away with the view already
 * on screen, the floor glides to its new place over a second instead of being there from one frame to the
 * next (#14679). The camera is drawn at the higher of the gliding floor and its own height.
 */

const GLIDE_MS = 1000;

export class CameraFloor {
  /** Floor and camera height of the previous frame; the floor is undefined before the first one. */
  private floor: number | null | undefined;
  private y = 0;
  /** How far the previous frame raised the camera. */
  private raised = 0;
  /** `from`: where the floor was at `since`. */
  private glide: { from: number; since: number } | null = null;

  /** How far to raise a camera at height `y` in the frame drawn at `now` (ms). Without a floor it goes down to its own height. */
  lift(floor: number | null, y: number, now: number): number {
    if (this.floor !== undefined && floor !== this.floor) this.glide = { from: this.start(floor, y), since: now };
    const t = this.glide ? Math.min(1, (now - this.glide.since) / GLIDE_MS) : 1;
    if (t === 1) this.glide = null;
    const goal = floor ?? y;
    const gap = this.glide ? (goal - this.glide.from) * (1 - t * t * (3 - 2 * t)) : 0;
    this.raised = Math.max(0, goal - gap - y);
    this.floor = floor;
    this.y = y;
    return this.raised;
  }

  /** Where the floor sets out from when it changes: where the camera is drawn, so that nothing jumps. */
  private start(floor: number | null, y: number): number {
    if (this.raised === 0) return Math.min(y, floor ?? y);
    // A new model height moves floor and camera alike, and the raised camera with them. Of any other move
    // the camera makes in the same frame, no more than the floor's own change counts.
    const change = floor === null ? 0 : floor - (this.floor ?? floor);
    const shared = Math.max(Math.min(0, change), Math.min(Math.max(0, change), y - this.y));
    return this.y + this.raised + shared;
  }
}
