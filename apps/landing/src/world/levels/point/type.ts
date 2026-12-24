/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The type case: sizes shared by the layout, the shaders and world/point/type.py. Lengths in level units (0.1 mm). */

/** Type size of the hero line; every band behind it is set larger. */
export const EM = 0.33;
export const ADVANCE = 0.618;
/** Row pitch and height of the metal, in em. */
export const PITCH = 1.56;
export const RELIEF = 0.11;
/** Baseline above the front edge of a row, in em. */
export const BASELINE = 0.44;
/** The full stop of Fragment Mono is a square: side and lower edge in em. */
export const DOT = { side: 0.136, centre: 0.068 };

/**
 * The table the sphere rests on. The hero line lies in front of the sphere, so all of it can be read, and both lie in the
 * upper half of the frame: the lower half belongs to the page. Stop `point` in journey.ts is set from BALL.
 */
export const SPHERE = 0.8;
export const TABLE = -SPHERE;
export const BALL: [number, number, number] = [1.1, 0, -4.75];
export const HERO_Z = -3.15;
/** Where the decimal point sits, for every layout: the camera falls into it, so it may not move. */
export const DOT_X = 0;

/** Centre of the top face of the decimal point: the origin of level `bits` in this level. */
export const DOT_ORIGIN: [number, number, number] = [
  DOT_X,
  TABLE + RELIEF * EM,
  HERO_Z + (PITCH / 2 - BASELINE - DOT.centre) * EM,
];

/** How a letter is lit. Kept in the second channel of the character grid, times 64. */
export const Ink = {
  Plain: 0,
  /** A record in the chain of citations. */
  Owner: 1,
  /** The hero line, and its coordinates, which appear first. */
  Hero: 2,
  Coordinates: 3,
} as const;
export type Ink = (typeof Ink)[keyof typeof Ink];

/** The table runs flat past the sphere, then falls away, so that it ends in a horizon. Slope in degrees over arc length. */
export const FALL = { from: 10, to: 34, slope: 7 };

/** Height and depth of the table surface `v` units behind the hero line, and its slope in radians. */
export function surface(v: number): { y: number; z: number; slope: number } {
  if (v <= FALL.from) return { y: TABLE, z: HERO_Z - v, slope: 0 };
  let y = TABLE;
  let z = HERO_Z - FALL.from;
  const steps = 48;
  const ease = (at: number): number => {
    const k = Math.min(1, Math.max(0, (at - FALL.from) / (FALL.to - FALL.from)));
    return ((FALL.slope * Math.PI) / 180) * k * k * (3 - 2 * k);
  };
  const end = Math.min(v, FALL.to);
  const step = (end - FALL.from) / steps;
  for (let i = 0; i < steps; i += 1) {
    const slope = ease(FALL.from + (i + 0.5) * step);
    y -= Math.sin(slope) * step;
    z -= Math.cos(slope) * step;
  }
  const slope = ease(v);
  const rest = Math.max(0, v - FALL.to);
  return { y: y - Math.sin(slope) * rest, z: z - Math.cos(slope) * rest, slope };
}
