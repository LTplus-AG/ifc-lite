/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Answers questions about the picture: what is under a point, and how bright a part of the screen is. */
import { Raycaster, Vector2 } from 'three';
import type { HoverPoint } from './api.js';
import type { IfcFact } from './contract.js';
import { type Pipeline, PROBE_HEIGHT, PROBE_WIDTH } from './pipeline.js';
import { nearest } from './picking.js';
import type { LevelScene } from './scene.js';

/** Milliseconds between two looks under a moving pointer. */
const HOVER_PAUSE = 90;
/** How far the journey may move, in stops, before something shown by a tap goes away. */
const PIN_REACH = 0.03;
/** Where to look for a stop's main object: at its focus, then a little around it. Shares of the screen height. */
const AROUND = [[0, 0], [0, 0.06], [0.08, 0], [-0.08, 0], [0, -0.06], [0.16, 0.1], [-0.16, 0.1], [0, 0.18]] as const;

type Look = (at: HoverPoint) => IfcFact | null;
const keyOf = (fact: IfcFact | null): string | null => fact && JSON.stringify([fact.expressId, fact.name, fact.properties]);

export class Eyes {
  private readonly ray = new Raycaster();
  private readonly bytes = new Uint8Array(PROBE_WIDTH * PROBE_HEIGHT * 4);
  private reading = false;
  private next: (() => void) | null = null;
  private hovered: string | null = null;
  private looked = 0;
  private pin: { p: number } | null = null;

  constructor(private readonly onHover?: (fact: IfcFact | null, at: HoverPoint | null) => void) {}

  /** `x` and `y` in CSS pixels of a canvas `width` by `height`. Levels are asked front one first. */
  pick(layers: readonly LevelScene[], x: number, y: number, width: number, height: number): IfcFact | null {
    const at = new Vector2((x / width) * 2 - 1, 1 - (y / height) * 2);
    for (const { level, camera } of layers) {
      if (!level.pickables?.length || !level.describe) continue;
      this.ray.setFromCamera(at, camera);
      const hit = nearest(level.pickables, this.ray);
      const fact = hit ? level.describe(hit.object, hit.face) : null;
      if (fact) return fact;
    }
    return null;
  }

  /** Reports a change of what is said about the thing under the pointer, not too often. */
  hover(now: number, at: HoverPoint | null, p: number, busy: boolean, look: Look): void {
    if (!this.onHover || now - this.looked < HOVER_PAUSE) return;
    this.looked = now;
    if (this.pin && !at && !busy && Math.abs(p - this.pin.p) < PIN_REACH) return;
    this.pin = null;
    this.show(at && !busy ? look(at) : null, at);
  }

  /** Shows what was tapped until the view moves on. The same thing once more, or nothing there, puts it away. */
  tap(at: HoverPoint, p: number, look: Look): void {
    const fact = look(at);
    const fresh = fact !== null && keyOf(fact) !== this.hovered;
    this.pin = fresh ? { p } : null;
    this.show(fresh ? fact : null, at);
  }

  /** The same for whatever stands at the middle of the picture, for the keyboard. */
  tapMiddle(width: number, height: number, p: number, look: Look): void {
    const spots = AROUND.map(([x, y]) => ({ x: width / 2 + x * height, y: height / 2 + y * height }));
    this.tap(spots.find((spot) => look(spot)) ?? spots[0], p, look);
  }

  putAway(): void {
    this.pin = null;
    this.show(null, null);
  }

  private show(fact: IfcFact | null, at: HoverPoint | null): void {
    const key = keyOf(fact);
    if (key === this.hovered) return;
    this.hovered = key;
    this.onHover?.(fact, fact && at ? { ...at } : null);
  }

  /** Reads the last picture back without waiting for it. Asked again meanwhile, it reads once more afterwards. */
  measure(pipeline: Pipeline, done: (luminance: number) => void): void {
    if (this.reading) {
      this.next = () => this.measure(pipeline, done);
      return;
    }
    this.reading = true;
    pipeline.probe(this.bytes).then(
      () => done(this.luminance(0, 0, 1, 1)),
      (error: unknown) => console.warn('[world] could not read the picture back', error),
    ).finally(() => {
      this.reading = false;
      const { next } = this;
      this.next = null;
      next?.();
    });
  }

  /** Mean brightness 0..1 of a part of the screen, given in fractions of it. */
  luminance(left: number, top: number, right: number, bottom: number): number {
    let sum = 0;
    let count = 0;
    for (let row = 0; row < PROBE_HEIGHT; row += 1) {
      const y = 1 - (row + 0.5) / PROBE_HEIGHT;
      if (y < top || y > bottom) continue;
      for (let column = 0; column < PROBE_WIDTH; column += 1) {
        const x = (column + 0.5) / PROBE_WIDTH;
        if (x < left || x > right) continue;
        const i = (row * PROBE_WIDTH + column) * 4;
        sum += this.bytes[i] * 0.2126 + this.bytes[i + 1] * 0.7152 + this.bytes[i + 2] * 0.0722;
        count += 1;
      }
    }
    return count ? sum / count / 255 : 0;
  }
}
