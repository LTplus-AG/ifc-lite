/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Nothing is drawn with a shader that is not ready. Whoever wants to draw asks here first. */
import type { WebGLRenderer } from 'three';
import { isLeft } from './again.js';
import { buildSteps, rehearse, type Step, type Turn } from './building.js';
import { drawFirst } from './first-draw.js';

/** Who goes first: what every picture needs, the level the visitor is at, what its picture lacks now, then the way to the next one. */
export const RANK = { picture: 0, here: 1, lacking: 1.9, merge: 2, bloom: 2.1, steady: 2.2, occlusion: 2.3, near: 3, ahead: 4, lens: 5, drawing: 6 } as const;

export class Ready {
  private readonly parts = new WeakMap<object, { state: 'building' | 'ready' | 'failed'; rank: number }>();
  private readonly closed = new AbortController();

  /** `again` asks for one more picture, now that something new can be drawn. */
  constructor(private readonly renderer: WebGLRenderer, private readonly again: () => void) {}

  /**
   * Whether `part` can be drawn. The first time this is asked its shaders are put in the line: those `draw` would use.
   * Asked with a smaller rank later on it moves up, because somebody waits for it now. A part whose shaders fail or take
   * too long stays out of the picture; `failed` is told. What belongs to a level has the turn of that level instead of
   * a rank, and is dropped with it.
   */
  has(part: object, when: number | Turn, draw: (stand: WebGLRenderer) => void, failed?: (error: unknown) => void): boolean {
    const rank = typeof when === 'number' ? when : 0;
    const known = this.parts.get(part);
    if (known) {
      known.rank = Math.min(known.rank, rank);
      return known.state === 'ready';
    }
    const made: { state: 'building' | 'ready' | 'failed'; rank: number } = { state: 'building', rank };
    const turn: Turn = typeof when === 'number' ? { rank: () => made.rank, signal: this.closed.signal } : when;
    this.parts.set(part, made);
    const steps = (): Step[] => rehearse(this.renderer, draw);
    const onBuilt = (step: Step): void => {
      drawFirst(this.renderer, step);
      this.again();
    };
    const built = async (): Promise<void> => buildSteps(this.renderer, part, steps(), { ...turn, onBuilt });
    built().then(() => {
      made.state = 'ready';
      this.again();
    }, (error: unknown) => {
      // Given up because the visitor has left the level or the page, not because it cannot be drawn: that would take a
      // chosen way of drawing back, or tell the page that there is no picture.
      if (turn.signal?.aborted || isLeft(error)) return;
      made.state = 'failed';
      console.warn('[world] a part of the picture stays away, its shaders are not ready', error);
      failed?.(error);
      // Whoever waits for it finds that out with the next picture.
      this.again();
    });
    return false;
  }

  /** Whether `part` will never be ready. */
  hasFailed(part: object): boolean {
    return this.parts.get(part)?.state === 'failed';
  }

  dispose(): void {
    this.closed.abort();
  }
}
