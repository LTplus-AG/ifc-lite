/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The picture is given up once so many frames in a row have broken, */
export const ROW = 3;
/** and for so many milliseconds. Whoever only passes a level that cannot be drawn comes out on its other side. */
export const LONG = 2000;

/** Errors while drawing. One bad frame may pass, but when every frame breaks the picture would stand frozen for good. */
export class Faults {
  private row = 0;
  private since = 0;

  constructor(private readonly onEnd: (reason: string) => void) {}

  /** After a pause in which nothing was drawn, such as a hidden tab: its time says nothing about the picture. */
  restart(): void {
    this.row = 0;
  }

  /** Runs one frame. True when it broke and the next one is worth a try. */
  during(frame: () => void): boolean {
    try {
      frame();
      this.row = 0;
      return false;
    } catch (error) {
      const now = performance.now();
      if (this.row === 0) this.since = now;
      this.row += 1;
      const over = this.row >= ROW && now - this.since >= LONG;
      // Not every one of them: two seconds are more than a hundred frames.
      if (this.row === 1 || over) console.error('[world] a frame broke', error);
      if (over) this.end(error);
      return !over;
    }
  }

  /** There will be no picture any more. */
  end(error: unknown): void {
    this.onEnd(`The picture cannot be drawn: ${error instanceof Error ? error.message : String(error)}`);
  }
}
