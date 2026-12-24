/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * How far in front of the camera drawing starts. A depth buffer that cannot be reversed, as on many Android phones,
 * tells two surfaces apart the better the further out this is: too close, and thin things flicker. So it goes as far as
 * the route allows, about half way to the nearest thing on the screen, wide or upright.
 */
import { COUNT } from './route.js';
import { NEAR } from './scene.js';

/** Journey position and share of the camera distance; between two of them it changes evenly in its logarithm. */
const REACH: readonly (readonly [number, number])[] = [
  [0, 0.1],
  // On an upright screen the lake before the house reaches down to the lower edge.
  [1.7, 0.1], [1.9, 0.045], [1.96, 0.03], [2.04, 0.03], [2.1, 0.05], [2.2, 0.1],
  // Out of the room and along its steel.
  [4.36, 0.1], [4.46, 0.045], [4.5, 0.025], [4.54, 0.025], [4.6, 0.08], [4.66, 0.1],
  // The first level's sky is a ball of fixed size, and seen from this far off it is a small one.
  [9.2, 0.1], [9.4, 0.05], [9.6, 0.05], [9.7, 0.1],
  [COUNT, 0.1],
];
/** Turning by hand leaves the route and comes close to hills and walls. From here to there, as shares of the whole turn. */
const TURN = [0.16, 0.34] as const;
/** Degrees the hand can turn at most, and how far a zoom towards a click leans aside, as a share of the distance. */
const WHOLE = { azimuth: 26, elevation: 11, lean: 0.5 } as const;

export function nearAt(p: number, orbit = { azimuth: 0, elevation: 0 }, nudge = { x: 0, y: 0 }): number {
  const at = p - Math.floor(p / COUNT) * COUNT;
  const next = Math.max(1, REACH.findIndex(([stop]) => stop > at));
  const [[p0, near0], [p1, near1]] = [REACH[next - 1], REACH[next]];
  const free = Math.log(near0) + ((at - p0) / (p1 - p0)) * Math.log(near1 / near0);
  const turn = Math.max(Math.abs(orbit.azimuth) / WHOLE.azimuth, Math.abs(orbit.elevation) / WHOLE.elevation, Math.hypot(nudge.x, nudge.y) / WHOLE.lean);
  const kept = 1 - Math.min(1, Math.max(0, (turn - TURN[0]) / (TURN[1] - TURN[0])));
  return Math.exp(Math.log(NEAR) + (free - Math.log(NEAR)) * kept);
}
