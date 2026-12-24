/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { STOPS } from '../world/journey.js';
import { restAt } from '../world/route.js';
import type { Reading } from './margin.js';

/** What the instruments show at a stop before the world is there to be read. It draws the same: see state.ts. */
export function resting(stop: number): Reading {
  const aspect = innerWidth / innerHeight;
  const { distance, fov } = restAt(stop, aspect);
  const cover = Math.min(1, 16 / 9 / aspect);
  const metresPerPixel = (2 * distance * Math.tan((fov * Math.PI) / 360) * cover * STOPS[stop].unit) / innerHeight;
  return { stop, t: 0, metresPerPixel, scaleDenominator: (metresPerPixel * 96) / 0.0254 };
}
