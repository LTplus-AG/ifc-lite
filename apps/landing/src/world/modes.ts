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

  choose(mode: Mode): void {
    this.next = mode === this.to ? null : mode;
  }

  /** `ready` tells whether what is on screen can be drawn in a mode. Returns whether the picture changes. */
  step(dt: number, still: boolean, ready: (mode: Mode) => boolean): boolean {
    const before = this.wipe;
    this.wipe = Math.min(1, before + dt / WIPE_SECONDS);
    if (!this.next || !ready(this.next)) return this.wipe !== before;
    [this.from, this.to, this.next] = [this.to, this.next, null];
    this.wipe = still ? 1 : 0;
    return true;
  }
}
