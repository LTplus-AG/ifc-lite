/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Sync } from '@meimu/mutracer';

/**
 * Tells MuTracer's RenderLoop that the camera is moving (#12386).
 *
 * Without it, the loop infers motion from consecutive ticks that both commit
 * a change. Camera edits arrive at the input rate, not the loop's tick rate:
 * a 60 Hz loop fed 30 Hz edits (or a 120 Hz display fed a 60 Hz mouse) sees
 * changed and unchanged ticks alternate, decides the motion stopped, and
 * starts the full-resolution final render on every edit. No final sample
 * completes before the next edit restarts it, so the canvas freezes on an
 * old preview mid-drag. Marking each camera edit as activity keeps the loop
 * on its preview for the whole drag; the final render starts once no edit
 * has arrived for `idleMs`.
 */
export class PhotorealNavigationSync extends Sync {
  /** The camera is written by the worker before the loop's commit. */
  update(): void {}

  /** A camera edit arrived: keep previewing for `idleMs` more. */
  moved(idleMs: number): void {
    this.activateFor(idleMs);
  }
}
