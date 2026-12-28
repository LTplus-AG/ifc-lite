/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Where everything on the ruler stands. The build draws it, the page moves it: both count on this file. */
import type { WorldState } from '../world/api.ts';
import { STOPS } from '../world/journey.ts';

/** What the instruments read off the world. */
export type Reading = Pick<WorldState, 'stop' | 't' | 'metresPerPixel' | 'scaleDenominator'>;

const half = (fov: number): number => Math.tan((fov * Math.PI) / 360);

/** Metres from the top to the bottom of the picture when a stop is at rest. */
export const heights = STOPS.map(({ distance, fov, unit }) => 2 * distance * half(fov) * unit);
const top = Math.log10(heights[0]);
const span = top - Math.log10(heights[heights.length - 1]);

/** 0 at the largest stop, 1 at the smallest. */
export const place = (metres: number): number => (top - Math.log10(metres)) / span;

/** 1, 2 and 5 times every power of ten on the ruler. */
export function ticks(): number[] {
  const all: number[] = [];
  for (let power = Math.floor(top); place(10 ** power) <= 1; power -= 1) {
    for (const lead of [1, 2, 5]) all.push(place(lead * 10 ** power));
  }
  return all.filter((at) => at >= 0 && at <= 1);
}

/** Between the middles of two labels: 18 px of air and 11 px of letters. */
const PITCH = 29;

/** How far each label moves off its mark, in px, on a ruler of this height. Crowded ones share the shift evenly. */
export function nudges(height: number): number[] {
  const marks = heights.map((metres) => place(metres) * height);
  const pitch = Math.min(PITCH, height / (marks.length - 1));
  // Without the pitch the labels only have to keep their order, so a crowd settles on its mean.
  const crowds: { sum: number; count: number }[] = [];
  marks.forEach((mark, index) => {
    crowds.push({ sum: mark - index * pitch, count: 1 });
    for (let last = crowds.length - 1; last > 0; last -= 1) {
      const [above, below] = [crowds[last - 1], crowds[last]];
      if (above.sum / above.count <= below.sum / below.count) break;
      crowds.splice(last - 1, 2, { sum: above.sum + below.sum, count: above.count + below.count });
    }
  });
  const slack = height - (marks.length - 1) * pitch;
  const means = crowds.flatMap(({ sum, count }) => Array<number>(count).fill(Math.min(slack, Math.max(0, sum / count))));
  return marks.map((mark, index) => means[index] + index * pitch - mark);
}
