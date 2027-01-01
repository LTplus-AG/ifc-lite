/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Part } from '../src/types/model.js';
import type { Camera } from '../src/types/viewer.js';
import type { Stage } from '../src/viewer/stage.js';

interface Drawn { part: Part; color: string; opacity: number; visible: boolean }

/** A picture without a graphics card: a list of what is drawn and how it looks. */
export class ListStage implements Stage {
  readonly drawn = new Map<number, Drawn>();
  text: string | null = null;
  /** What the next click finds. */
  nextHit: Awaited<ReturnType<Stage['hit']>> = null;
  #next = 1;
  #camera: Camera = { from: { x: 10, y: 10, height: 10 }, to: { x: 0, y: 0, height: 0 }, scale: null };

  draw(part: Part): number {
    const handle = this.#next++;
    this.drawn.set(handle, { part, color: part.color, opacity: part.opacity, visible: true });
    return handle;
  }
  erase(handles: readonly number[]): void { for (const handle of handles) this.drawn.delete(handle); }
  look(handles: readonly number[], look: { color: string; opacity: number; visible: boolean }): void {
    for (const handle of handles) {
      const drawn = this.drawn.get(handle);
      if (!drawn) throw new Error(`Nothing is drawn under ${handle}.`);
      Object.assign(drawn, look);
    }
  }
  camera(): Camera { return this.#camera; }
  moveTo(camera: Camera): void { this.#camera = camera; }
  cut(): void { /* nothing to see in a list */ }
  async hit(): ReturnType<Stage['hit']> { return this.nextHit; }
  notice(text: string | null): void { this.text = text; }
  async image(): Promise<Blob> { return new Blob(); }
  close(): void { this.drawn.clear(); }

  ids(): string[] { return [...this.drawn.values()].map(({ part }) => part.id).sort(); }
  colors(): Record<string, string> { return Object.fromEntries([...this.drawn.values()].map(({ part, color }) => [part.id, color])); }
  handle(id: string): number {
    for (const [handle, { part }] of this.drawn) if (part.id === id) return handle;
    throw new Error(`${id} isn't drawn.`);
  }
}
