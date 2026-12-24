/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Where the camera is at journey position p, in any level's own units.
 *
 * p is a stop index plus a fraction and runs on for ever: p = 10 is stop 0 of the second lap. Distance is
 * interpolated in its logarithm with a cyclic monotone cubic, so a zoom is steady and never backs up, and the
 * curve is C1 through every stop including the loop. Each level is drawn in its own units with its own copy of
 * the camera, so no coordinate is ever far from 1 and float precision never shows.
 */
import { STOPS, type Stop } from './journey.js';

export const COUNT = STOPS.length;

/** One unit of the first level measured in units of the last: how small the world is inside one lit bit. */
const LOOP_SCALE = 0.002;

export type Vec3 = [number, number, number];

export interface Pose {
  /** Look-at point and distance in the level's units, angles in degrees. */
  focus: Vec3;
  distance: number;
  azimuth: number;
  elevation: number;
  fov: number;
}

export const wrap = (k: number): number => ((k % COUNT) + COUNT) % COUNT;

/** Units of level k expressed in units of level k - 1. */
export function scaleInto(k: number): number {
  const i = wrap(k);
  return i === 0 ? LOOP_SCALE : STOPS[i].unit / STOPS[i - 1].unit;
}

/** Screens narrower than this, width over height, get the upright poses and stills. */
export const UPRIGHT = 0.8;

/** Where the camera rests at a stop. */
export interface Rest {
  distance: number;
  azimuth: number;
  elevation: number;
  fov: number;
  /** How far the subject stands right of and above the middle, as a share of the distance. */
  right: number;
  up: number;
}

/** Turning the subject one way is walking round it the other way, and drawing it smaller is standing further off. */
const restOf = ({ distance, azimuth, elevation, fov, upright }: Stop, tall: boolean): Rest => tall && upright
  ? { distance: distance / upright.scale, azimuth: azimuth - upright.turn, elevation, fov, right: upright.right / distance, up: upright.up / distance }
  : { distance, azimuth, elevation, fov, right: 0, up: 0 };

const RESTS: Record<'wide' | 'tall', readonly Rest[]> = {
  wide: STOPS.map((stop) => restOf(stop, false)),
  tall: STOPS.map((stop) => restOf(stop, true)),
};

/** The rest pose of stop k on a screen of this shape. */
export const restAt = (k: number, aspect: number): Rest => RESTS[aspect < UPRIGHT ? 'tall' : 'wide'][wrap(k)];

/** ln of how much closer stop k + 1 is than stop k. */
export const zoomInto = (k: number, rests = RESTS.wide): number =>
  Math.log(rests[wrap(k)].distance / (rests[wrap(k + 1)].distance * scaleInto(k + 1)));

/** Fritsch-Carlson tangent for evenly spaced knots: zero at a turn, never overshoots. */
const tangent = (before: number, after: number): number =>
  before * after > 0 ? (2 * before * after) / (before + after) : 0;

const hermite = (f: number, y0: number, y1: number, m0: number, m1: number): number => {
  const f2 = f * f;
  const f3 = f2 * f;
  return (2 * f3 - 3 * f2 + 1) * y0 + (f3 - 2 * f2 + f) * m0 + (3 * f2 - 2 * f3) * y1 + (f3 - f2) * m1;
};

function spline(k: number, f: number, value: (stop: number) => number): number {
  const [a, b, c, d] = [value(wrap(k - 1)), value(wrap(k)), value(wrap(k + 1)), value(wrap(k + 2))];
  return hermite(f, b, c, tangent(b - a, c - b), tangent(c - b, d - c));
}

/** Zoom rate at stop k, in e-folds per stop. */
const zoomRate = (k: number, rests: readonly Rest[]): number => tangent(zoomInto(k - 1, rests), zoomInto(k, rests));

/** Direction the focus slides at stop k, as a share of the camera distance per e-fold of zoom. */
function drift(k: number, rests: readonly Rest[]): Vec3 {
  const span = (n: number): number => rests[wrap(n)].distance - rests[wrap(n + 1)].distance * scaleInto(n + 1);
  const ahead = STOPS[wrap(k + 1)].origin.map((v) => v / span(k)) as Vec3;
  const behind = Math.hypot(...STOPS[wrap(k)].origin) / span(k - 1);
  const size = Math.hypot(...ahead);
  const keep = size > behind ? behind / size : 1;
  return ahead.map((v) => v * keep) as Vec3;
}

const smooth = (from: number, to: number, x: number): number => {
  const u = Math.min(1, Math.max(0, (x - from) / (to - from)));
  return u * u * (3 - 2 * u);
};

/** What `onward` adds a part f of the way after stop k, as shares of the distance. Zero, with zero speed, at both stops. */
export function onwardAt(k: number, f: number): { closer: number; down: number } {
  const { onward } = STOPS[wrap(k)];
  if (!onward) return { closer: 0, down: 0 };
  const share = smooth(...onward.in, f) * (1 - smooth(...onward.out, f));
  return { closer: onward.closer * share, down: onward.down * share };
}

/** The camera at p in the units of level floor(p). */
function poseInBase(k: number, f: number, rests: readonly Rest[]): Pose {
  const d0 = rests[wrap(k)].distance;
  const d1 = rests[wrap(k + 1)].distance * scaleInto(k + 1);
  const distance = d0 * Math.exp(-hermite(f, 0, zoomInto(k, rests), zoomRate(k, rests), zoomRate(k + 1, rests)));
  // Remaining distance, 1 at this stop and 0 at the next. The focus closes on the next origin in step with it,
  // plus a correction at each end that makes its velocity agree with the neighbouring segment.
  const w = Math.min(1, Math.max(0, (distance - d1) / (d0 - d1)));
  const next = STOPS[wrap(k + 1)].origin;
  const leave = drift(k, rests);
  const arrive = drift(k + 1, rests);
  const start = (1 - w) * w * w;
  const end = w * (1 - w) * (1 - w);
  const at = (key: keyof Rest): number => spline(k, f, (i) => rests[i][key]);
  const [azimuth, elevation] = [at('azimuth'), at('elevation')];
  const more = onwardAt(k, f);
  const seen = distance * (1 - more.closer);
  // Looking past the subject on one side shows it on the other.
  const aside = across(azimuth, elevation, -at('right') * seen, (more.down - at('up')) * seen);
  const focus = next.map((v, axis) => {
    const slope = v / (d0 - d1);
    return v * (1 - w) + (d0 - d1) * ((leave[axis] - slope) * start + (slope - arrive[axis]) * end) + aside[axis];
  }) as Vec3;
  return { focus, distance: seen, azimuth, elevation, fov: at('fov') };
}

/** The camera at p in the units of level k, for any k within a few stops of p, on a screen of this shape. */
export function poseIn(k: number, p: number, aspect = 1): Pose {
  let base = Math.floor(p);
  const pose = poseInBase(base, p - base, RESTS[aspect < UPRIGHT ? 'tall' : 'wide']);
  while (base < k) {
    base += 1;
    const scale = scaleInto(base);
    const origin = STOPS[wrap(base)].origin;
    pose.focus = pose.focus.map((v, axis) => (v - origin[axis]) / scale) as Vec3;
    pose.distance /= scale;
  }
  while (base > k) {
    const scale = scaleInto(base);
    const origin = STOPS[wrap(base)].origin;
    pose.focus = pose.focus.map((v, axis) => v * scale + origin[axis]) as Vec3;
    pose.distance *= scale;
    base -= 1;
  }
  return pose;
}

/** Unit vector from the focus to the camera. Azimuth 0 stands south and looks north, positive goes east. */
export function direction(azimuth: number, elevation: number): Vec3 {
  const az = (azimuth * Math.PI) / 180;
  const el = (elevation * Math.PI) / 180;
  return [Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)];
}

/** A step to the right and up in the picture, as a vector in level axes. */
export function across(azimuth: number, elevation: number, right: number, up: number): Vec3 {
  const az = (azimuth * Math.PI) / 180;
  const el = (elevation * Math.PI) / 180;
  return [
    Math.cos(az) * right - Math.sin(az) * Math.sin(el) * up,
    Math.cos(el) * up,
    -Math.sin(az) * right - Math.cos(az) * Math.sin(el) * up,
  ];
}
