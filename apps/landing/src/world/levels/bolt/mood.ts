/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** How light and surface change from the bolt's rest pose (s = 0) to the mesh's (s = 1) and on to the point (s = 2). */

export interface Mood {
  /** Strength of the sun's glint, of the room, and the share of the dark studio's light. */
  sun: number;
  /** 1 while the light rakes over the whole connection as it does in the node, 0 once two posts frame it. */
  open: number;
  /** 1 while the connection stop still shows this steel in its own light, 0 at the bolt. */
  early: number;
  room: number;
  studio: number;
  closeness: number;
  /** Millimetres round the hero vertex that have turned into triangles. */
  reach: number;
  /** 0..1, how far the metal has sunk into the background. */
  dusk: number;
  /** The same for washers, plate and beam: they are dark before the head stands alone. */
  aside: number;
  /** The same for all that lies below the hero vertex: it is dark before the next stop lays its ground there. */
  sink: number;
}

export const ramp = (from: number, to: number, x: number): number => {
  const k = Math.min(1, Math.max(0, (x - from) / (to - from)));
  return k * k * (3 - 2 * k);
};

const SUN = 7.5;

export function moodAt(s: number): Mood {
  const evening = ramp(0.3, 0.92, s);
  return {
    sun: SUN * (1 - evening),
    open: 1 - ramp(-0.6, -0.15, s),
    early: 1 - ramp(-0.36, -0.04, s),
    room: 1 - evening,
    studio: evening,
    closeness: ramp(0.1, 0.6, s),
    reach: 26 * ramp(0.42, 1.0, s) ** 1.6,
    dusk: ramp(1.3, 1.9, s),
    aside: ramp(0.4, 0.62, s),
    sink: ramp(1.03, 1.3, s),
  };
}
