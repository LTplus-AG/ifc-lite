/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Alignment } from '../src/core/alignment.js';
import type { Camera } from '../src/types/viewer.js';
import type { Stage } from '../src/viewer/stage.js';
import { ID_OF } from './house.js';

type Part = Parameters<Stage['draw']>[0];
const idOf = (part: Part) => ('key' in part && ID_OF.get(part.key)) || 'from elsewhere';

interface Drawn { part: Part; place: Alignment | null; color: string; opacity: number; visible: boolean }

/** A picture without a graphics card: a list of what is drawn and how it looks. */
export class ListStage implements Stage {
  readonly drawn = new Map<number, Drawn>();
  text: string | null = null;
  /** What lies under the next click. Corner and edge only count if the caller asks for snapping, as on a real stage. */
  under: Awaited<ReturnType<Stage['hit']>> = null;
  /** What the camera was last made to show. null = nothing yet, or it was moved by hand since. */
  fitted: string[] | null = null;
  #next = 1;
  #camera: Camera = { from: { x: 10, y: 10, height: 10 }, to: { x: 0, y: 0, height: 0 }, scale: null };

  draw(part: Part, place?: Alignment): number {
    const handle = this.#next++;
    this.drawn.set(handle, { part, place: place ?? null, color: part.color, opacity: part.opacity, visible: true });
    return handle;
  }
  erase(handles: readonly number[]): void { for (const handle of handles) this.drawn.delete(handle); }
  look(handles: readonly number[], look: { color: string; opacity: number; visible: boolean }): void {
    for (const handle of handles) Object.assign(this.#get(handle), look);
  }
  camera(): Camera { return this.#camera; }
  moveTo(camera: Camera): void {
    this.#camera = camera;
    this.fitted = null;
  }
  fit(handles: readonly number[]): void {
    this.fitted = handles.map((handle) => idOf(this.#get(handle).part)).sort();
  }
  cut(): void { /* nothing to see in a list */ }
  async hit(_at: { clientX: number; clientY: number }, snap: boolean): ReturnType<Stage['hit']> {
    return this.under && { ...this.under, snapped: snap ? this.under.snapped : null };
  }
  notice(text: string | null): void { this.text = text; }
  async image(): Promise<Blob> { return new Blob(); }
  close(): void { this.drawn.clear(); }

  #get(handle: number): Drawn {
    const drawn = this.drawn.get(handle);
    if (!drawn) throw new Error(`Nothing is drawn under ${handle}.`);
    return drawn;
  }

  ids(): string[] { return [...this.drawn.values()].map(({ part }) => idOf(part)).sort(); }
  colors(): Record<string, string> { return Object.fromEntries([...this.drawn.values()].map(({ part, color }) => [idOf(part), color])); }
  handle(id: string): number {
    for (const [handle, { part }] of this.drawn) if (idOf(part) === id) return handle;
    throw new Error(`${id} isn't drawn.`);
  }
}
