/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What the page is told with every picture. */
import type { WorldOptions, WorldState } from './api.js';
import type { Level, Mode, Quality } from './contract.js';
import { STOPS } from './journey.js';
import { COUNT, poseIn, wrap } from './route.js';
import { halfHeight } from './scene.js';

export const opening = (start: number, quality: Quality): WorldState => ({
  p: wrap(start), stop: wrap(Math.round(start)), t: 0, lap: 0, metresPerPixel: 1, scaleDenominator: 1, ink: 'light',
  luminance: 0, ready: false, progress: 0, resting: false, mode: 'render', shown: 'render', quality,
});

export interface Moment {
  /** Position with all laps still in it. */
  p: number;
  aspect: number;
  /** CSS pixels. */
  height: number;
  laps: number;
  mode: Mode;
  shown: Mode;
  refine: number;
  start: number;
}

/** What is asked of the streamer. */
export interface Loaded {
  layer(near: number): { level: Pick<Level, 'look'> } | null | undefined;
  isReal(near: number): boolean;
  progress(start: number): number;
}

/** Brings the state up to date in place. Luminance and quality have their own sources. */
export function tell(state: WorldState, streamer: Loaded, { p, aspect, height, laps, mode, shown, refine, start }: Moment): void {
  const near = Math.round(p);
  const pose = poseIn(near, p, aspect);
  state.stop = wrap(near);
  state.t = p - near;
  state.p = wrap(p);
  state.lap = laps + Math.floor(near / COUNT);
  state.metresPerPixel = (pose.distance * STOPS[state.stop].unit * 2 * halfHeight(pose.fov, aspect)) / height;
  state.scaleDenominator = (state.metresPerPixel * 96) / 0.0254;
  state.ink = shown === 'drawing' ? 'dark' : shown === 'mesh' ? 'light' : streamer.layer(near)?.level.look.ink ?? 'light';
  state.ready = streamer.isReal(near);
  state.progress = Math.max(state.progress, streamer.progress(start));
  state.resting = refine === 1;
  state.mode = mode;
  state.shown = shown;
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
