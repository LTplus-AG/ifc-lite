/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Nothing is drawn with a shader that is not ready. Whoever wants to draw asks here first. */
import type { WebGLRenderer } from 'three';
import { buildSteps, rehearse, type Step } from './building.js';

/** Who goes first: what every picture needs, then the level the visitor is at (1), then what the way to the next one needs. */
export const RANK = { picture: 0, here: 1, merge: 2, bloom: 2.1, steady: 2.2, occlusion: 2.3, near: 3, ahead: 4, lens: 5, drawing: 6 } as const;

export class Ready {
  private readonly states = new WeakMap<object, 'building' | 'ready' | 'failed'>();
  private readonly closed = new AbortController();

  /** `again` asks for one more picture, now that something new can be drawn. */
  constructor(private readonly renderer: WebGLRenderer, private readonly again: () => void) {}

  /**
   * Whether `part` can be drawn. The first time this is asked its shaders are put in the line: those `draw` would use.
   * A part whose shaders fail or take too long stays out of the picture; `failed` is told.
   */
  has(part: object, rank: number, draw: (stand: WebGLRenderer) => void, failed?: (error: unknown) => void): boolean {
    const state = this.states.get(part);
    if (state) return state === 'ready';
    this.states.set(part, 'building');
    const steps = (): Step[] => rehearse(this.renderer, draw);
    const built = async (): Promise<void> => buildSteps(this.renderer, part, steps(), { rank: () => rank, signal: this.closed.signal });
    built().then(() => {
      this.states.set(part, 'ready');
      this.again();
    }, (error: unknown) => {
      this.states.set(part, 'failed');
      if (this.closed.signal.aborted) return;
      console.warn('[world] a part of the picture stays away, its shaders are not ready', error);
      failed?.(error);
    });
    return false;
  }

  dispose(): void {
    this.closed.abort();
  }
}
