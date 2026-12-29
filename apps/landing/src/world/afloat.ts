/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Before the house the camera stands low over the lake. A hand that tilts it down, or a click it leans to, must not push it under. */
import { STOPS } from './journey.js';
import { COUNT, poseIn } from './route.js';

/** The stop at the shore, the part of the journey before and after it, and the lake there in metres. */
const SHORE = 2;
const STRETCH = [0.75, 3] as const;
/** High over the town there is room to spare: the limit comes in, and goes again, over this much of the way. */
const EASE = 0.25;
export const LAKE = -1.45;
/** Low over the water the camera keeps this share of its height; higher up, this share of its distance is enough. */
const KEEP = { height: 0.65, distance: 0.04 } as const;

const DEGREES = 180 / Math.PI;
/** Lets the first half of the way through and slows down over the rest, so the limit is not felt as a stop. */
const soft = (value: number, room: number): number =>
  value <= room / 2 ? value : room / 2 + (room / 2) * Math.tanh((2 * value - room) / Math.max(room, 1e-9));

interface Turned {
  p: number;
  aspect: number;
  orbit: { azimuth: number; elevation: number };
  nudge: { x: number; y: number };
}

/** The same turn and lean, held back where they would take the camera into the lake. */
export function afloat({ p, aspect, orbit, nudge }: Turned): Pick<Turned, 'orbit' | 'nudge'> {
  const at = p - Math.floor(p / COUNT) * COUNT;
  if (at <= STRETCH[0] || at >= STRETCH[1] || (orbit.elevation >= 0 && nudge.y >= 0)) return { orbit, nudge };
  const { unit } = STOPS[SHORE];
  // Heights add up along the stops, each in the units of the one before.
  const ground = STOPS[1].origin[1] * STOPS[0].unit + STOPS[SHORE].origin[1] * STOPS[1].unit;
  const { focus, distance, elevation } = poseIn(SHORE, at, aspect);
  const middle = (focus[1] - (LAKE - ground) / unit) / distance;
  const height = middle + Math.sin(elevation / DEGREES);
  // Runs from the one limit into the other without a corner, which would be seen as a jerk while travelling.
  const least = KEEP.distance * Math.tanh((height * KEEP.height) / KEEP.distance);
  const lowest = Math.asin(Math.min(1, Math.max(-1, least - middle))) * DEGREES;
  const inside = Math.min(1, (at - STRETCH[0]) / EASE, (STRETCH[1] - at) / EASE);
  const share = inside * inside * (3 - 2 * inside);
  const held = (value: number, room: number): number => (value < 0 ? value + (-soft(-value, room) - value) * share : value);
  const turned = held(orbit.elevation, Math.max(0, elevation - lowest));
  const spare = Math.max(0, middle + Math.sin((elevation + turned) / DEGREES) - least);
  return {
    orbit: { azimuth: orbit.azimuth, elevation: turned },
    nudge: { x: nudge.x, y: held(nudge.y, spare) },
  };
}
