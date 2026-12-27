/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What the page is told with every picture. */
import type { WorldOptions, WorldState } from './api.js';
import type { LevelLook, Mode, Quality } from './contract.js';
import { STOPS } from './journey.js';
import { COUNT, poseIn, wrap } from './route.js';
import { halfHeight } from './scene.js';

export const opening = (start: number, quality: Quality): WorldState => ({
  p: wrap(start), scrolled: wrap(start), stop: wrap(Math.round(start)), t: 0, lap: 0, metresPerPixel: 1, scaleDenominator: 1, ink: 'light',
  luminance: 0, ready: false, coming: true, flying: false, progress: 0, resting: false, mode: 'render', shown: 'render', last: null, quality,
});

export interface Moment {
  /** Position with all laps still in it. */
  p: number;
  aspect: number;
  /** CSS pixels. */
  height: number;
  laps: number;
  mode: Mode;
  flying: boolean;
  refine: number;
  start: number;
}

/** What there is to be told of a picture. */
export interface Picture extends Pick<WorldState, 'shown' | 'last'> {
  /** For letters on the photograph of the nearest stop. */
  ink?: LevelLook['ink'];
}

/** What is asked of the streamer. */
export interface Loaded {
  isReal(near: number): boolean;
  isLost(near: number): boolean;
  progress(start: number): number;
}

/** Brings the state up to date in place. Luminance and quality have their own sources, and so has what is on the canvas. */
export function tell(state: WorldState, streamer: Loaded, { p, aspect, height, laps, mode, flying, refine, start }: Moment): void {
  const near = Math.round(p);
  const pose = poseIn(near, p, aspect);
  state.stop = wrap(near);
  state.t = p - near;
  state.p = wrap(p);
  state.lap = laps + Math.floor(near / COUNT);
  state.metresPerPixel = (pose.distance * STOPS[state.stop].unit * 2 * halfHeight(pose.fov, aspect)) / height;
  state.scaleDenominator = (state.metresPerPixel * 96) / 0.0254;
  state.ready = streamer.isReal(near);
  const { ready, stop, last } = state;
  const lacks = ready && last?.stop === stop && last.mode === mode ? last.lacks : stop;
  state.coming = lacks !== null && !streamer.isLost(lacks);
  state.flying = flying;
  state.progress = Math.max(state.progress, streamer.progress(start));
  state.resting = refine === 1;
  state.mode = mode;
}

/**
 * What is on the canvas, told apart from the place: only with a picture. Where none is drawn the last one stays, and with
 * it what was said of it. Also for an empty canvas, where the page puts its own still: a photograph.
 */
export function show(state: WorldState, { shown, last, ink }: Picture): void {
  state.shown = shown;
  state.last = last;
  state.ink = shown === 'drawing' ? 'dark' : shown === 'mesh' ? 'light' : ink ?? 'light';
}

/** The page's own callbacks, as long as it is open: whatever still comes in after that, nobody hears of it. */
export function whileOpen(closed: AbortSignal, options: WorldOptions): WorldOptions {
  const { onFrame, onHover, onLost, onFail } = options;
  return {
    ...options,
    onFrame: onFrame && ((state) => { if (!closed.aborted) onFrame(state); }),
    onHover: onHover && ((fact, at) => { if (!closed.aborted) onHover(fact, at); }),
    onLost: onLost && ((stop) => { if (!closed.aborted) onLost(stop); }),
    onFail: onFail && ((reason) => { if (!closed.aborted) onFail(reason); }),
  };
}
