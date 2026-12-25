/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** So many frames in a row may break before the picture is given up. */
export const ROW = 3;

/** Errors while drawing. One bad frame may pass, but when every frame breaks the picture would stand frozen for good. */
export class Faults {
  private row = 0;

  constructor(private readonly onEnd: (reason: string) => void) {}

  /** Runs one frame. True when it broke and the next one is worth a try. */
  during(frame: () => void): boolean {
    try {
      frame();
      this.row = 0;
      return false;
    } catch (error) {
      this.row += 1;
      console.error('[world] a frame broke', error);
      if (this.row < ROW) return true;
      this.onEnd(`The picture cannot be drawn: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }
}
