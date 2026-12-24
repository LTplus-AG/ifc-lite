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

import { divideByAxisScale, holdCameraY, type ViewerHeightFrame } from './viewer-up-scale';

const GLIDE_MS = 1000;
const WORLD: ViewerHeightFrame = { placementHeight: 0, modelCenterY: 0, viewerUpScale: 1 };

// Converting the same terrain sample through a new scale can change the last
// digits. Ignore sub-micrometre noise without delaying a real correction.
function floorChanged(previous: number | null, next: number | null): boolean {
  if (previous === null || next === null) return previous !== next;
  return Math.abs(next - previous) >= 1e-6;
}

export class CameraFloor {
  // All remembered heights are in world metres, including an unfinished glide.
  // Editing Scale or FactorZ changes the length of a viewer unit (#14679).
  private floor: number | null | undefined;
  private effectiveFloor: number | null = null;
  private glide: { from: number; since: number } | null = null;

  constructor(private readonly clearanceMetres = 0) {}

  /** Return the lift in viewer units. An outstanding read keeps the previous floor;
   *  a completed read without a height (null) lets the camera down. */
  lift(ground: number | null | undefined, y: number, now: number, frame: ViewerHeightFrame = WORLD): number {
    const camera = holdCameraY(y, frame, WORLD);
    const floor = ground === undefined ? this.floor ?? null
      : ground === null ? null : holdCameraY(ground, frame, WORLD) + this.clearanceMetres;
    const goal = floor ?? camera;
    if (this.floor !== undefined && floorChanged(this.floor, floor)) {
      this.glide = { from: this.effectiveFloor ?? Math.min(camera, goal), since: now };
    }
    const t = this.glide ? Math.min(1, (now - this.glide.since) / GLIDE_MS) : 1;
    if (t === 1) this.glide = null;
    const gap = this.glide ? (goal - this.glide.from) * (1 - t * t * (3 - 2 * t)) : 0;
    const drawn = goal - gap;
    // Even when flying above the floor, a dive on the next correction
    // frame must stop here. A disappearing floor only lasts while lifting.
    this.effectiveFloor = floor !== null || drawn > camera ? drawn : null;
    this.floor = floor;
    return divideByAxisScale(Math.max(0, drawn - camera), frame.viewerUpScale);
  }
}
