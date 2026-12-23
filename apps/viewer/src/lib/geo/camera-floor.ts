/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Keeps the globe's camera above the ground.
 *
 * A model placed at height 0 on a plateau puts the camera deep below the terrain, so the floor can lift
 * it by a kilometre and more. When the ground height arrives after the view is already on screen, that
 * lift is spread over a second instead of happening from one frame to the next (#14679).
 */

const GLIDE_MS = 1000;

export class CameraFloor {
  /** A frame was drawn without a floor, and the camera has not been brought above it yet. */
  private loose = false;
  private since: number | null = null;

  /** How far to raise a camera at height `y` in the frame drawn at `now` (ms). */
  lift(floor: number | null, y: number, now: number): number {
    if (floor === null) {
      this.loose = true;
      this.since = null;
      return 0;
    }
    const missing = Math.max(0, floor - y);
    if (!this.loose) return missing;
    this.since ??= now;
    const t = Math.min(1, (now - this.since) / GLIDE_MS);
    if (missing === 0 || t === 1) this.loose = false;
    return missing * t * t * (3 - 2 * t);
  }
}
