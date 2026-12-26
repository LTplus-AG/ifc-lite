/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The world: one canvas, an endless zoom through ten places, each inside the one before, the first inside the last.
 *
 *   const world = createWorld(canvas, { track, sections, onFrame, onHover, onFail });
 *
 * onFrame(state) runs with every drawn picture, and when a flight, a jump or a choice begins: { p, stop, t, lap,
 * metresPerPixel, scaleDenominator, ink, luminance, ready, progress, resting, mode, quality }. setMode, flyTo,
 * setPosition, pick, inspect, luminanceIn, setCovered and dispose steer it. Types and comments are in api.ts; what a level hands in is in contract.ts.
 *
 * With a `track` the page's own scrolling moves the camera (scroll.ts). Nothing is drawn while nothing changes.
 */
import { WebGLRenderer } from 'three';
import type { World, WorldOptions } from './api.js';
import { Engine } from './engine.js';
import { opening } from './state.js';

export type { World, WorldOptions } from './api.js';
export { STOPS } from './journey.js';

const NOTHING: Omit<World, 'state'> = {
  setMode() {},
  flyTo: async () => false,
  setPosition() {},
  pick: () => null,
  inspect() {},
  luminanceIn: () => 0.5,
  setCovered() {},
  dispose() {},
};

export function createWorld(canvas: HTMLCanvasElement, options: WorldOptions = {}): World {
  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: 'high-performance', reversedDepthBuffer: true });
  } catch (error) {
    options.onFail?.(error instanceof Error ? error.message : String(error));
    return {
      ...NOTHING,
      state: { ...opening(options.start ?? 0, 'low'), metresPerPixel: 0, scaleDenominator: 0 },
    };
  }
  // three would ask after every new shader whether it is sound, and the page waits for each answer.
  renderer.debug.checkShaderErrors = import.meta.env.DEV;
  return new Engine(canvas, renderer, options);
}
