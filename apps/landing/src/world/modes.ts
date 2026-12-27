/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** How the world is drawn, and the wipe from one way to another. */
import type { Mode } from './contract.js';

const WIPE_SECONDS = 0.9;

export class Modes {
  from: Mode = 'render';
  to: Mode = 'render';
  /** 0 to 1: how much of the picture the new way has taken. */
  wipe = 1;
  /** Chosen, but its shaders are not ready yet. The picture stays as it is until then. */
  private next: Mode | null = null;

  get chosen(): Mode {
    return this.next ?? this.to;
  }

  /** The photograph, and nothing else is on its way. */
  get plain(): boolean {
    return this.chosen === 'render' && this.wipe === 1;
  }

  /** All shaders have to be built anew: the photograph comes first, and what was chosen when it can be drawn. */
  restart(): void {
    const { chosen } = this;
    [this.from, this.to, this.wipe] = ['render', 'render', 1];
    this.choose(chosen);
  }

  choose(mode: Mode): void {
    this.next = mode === this.to ? null : mode;
  }

  /**
   * `can` tells whether what is on screen can be drawn in a mode; null: something there never can, and the choice is
   * taken back.
   * `lacks` tells whether a level is missing on screen because it can never be drawn in the mode shown: then the
   * photograph comes back at once, for a wipe would begin without that level. What else was chosen meanwhile stays so.
   * `has` tells whether all levels on screen can be drawn in a mode now. Where the mode a wipe comes from has not, there
   * is nothing to wipe away, and the new one is there at once: a wipe draws both, and would leave that level out.
   * Returns whether there is something new to draw or to tell.
   */
  step(dt: number, still: boolean, can: (mode: Mode) => boolean | null, lacks: (mode: Mode) => boolean, has: (mode: Mode) => boolean): boolean {
    if (this.to !== 'render' && lacks(this.to)) {
      [this.from, this.to, this.wipe] = ['render', 'render', 1];
      return true;
    }
    const before = this.wipe;
    this.wipe = before === 1 || !has(this.from) ? 1 : Math.min(1, before + dt / WIPE_SECONDS);
    const ready = this.next && can(this.next);
    if (!this.next || ready === false) return this.wipe !== before;
    if (ready === null) {
      this.next = null;
      return true;
    }
    [this.from, this.to, this.next] = [this.to, this.next, null];
    this.wipe = still || !has(this.from) ? 1 : 0;
    return true;
  }
}
